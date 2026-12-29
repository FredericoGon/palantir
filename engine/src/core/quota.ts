export type ModelGroup = "gemini" | "claude-and-gpt";

export interface QuotaLimit {
  readonly label: string;
  readonly group?: string;
  readonly remaining: number | null;
  readonly resetsAt: string | null;
  readonly readAt: string | null;
}

export interface ProviderQuotaReading {
  readonly provider: string;
  readonly limits: readonly QuotaLimit[];
  readonly unknown?: string;
}

export interface HitLimit {
  readonly provider: string;
  readonly model: string | null;
  readonly limit?: string;
  readonly resetsAt: string | null;
  readonly hitAt: string;
  readonly session: string;
}

export interface QuotaCheckInput {
  readonly provider: string;
  readonly model: string | null;
  readonly minQuotaPercent: number;
  readonly now: Date;
  readonly quota: ProviderQuotaReading | undefined;
  readonly hitLimits?: readonly HitLimit[];
  readonly currentSession?: string;
}

export interface LowLimit {
  readonly provider: string;
  readonly limit: string;
  readonly remaining: number;
  readonly remainingPercent: number;
  readonly minQuotaPercent: number;
  readonly resetsAt: string | null;
  readonly reason: string;
}

export type QuotaCheckResult =
  { readonly ok: true } | { readonly ok: false; readonly low: LowLimit };

/** Low fixer-model quota detected from a provider's known quota readings. */
export interface FixerAdvisory {
  readonly model: string;
  readonly limit: string;
  readonly remainingPercent: number;
}

export interface FixerAdvisoryInput {
  readonly provider: string;
  readonly model: string | undefined;
  readonly minQuotaPercent: number;
  readonly now: Date;
  readonly quota: ProviderQuotaReading | undefined;
}

interface LowCandidate {
  readonly label: string;
  readonly remaining: number;
  readonly resetsAt: string | null;
  readonly resetMs: number | null;
}

const ANTIGRAVITY = "antigravity";

/** Maps an Antigravity model name to its quota group, or undefined when the group is unknown. */
export function antigravityModelGroup(model: string | null): ModelGroup | undefined {
  if (!model) return undefined;
  if (/^gemini-/i.test(model)) return "gemini";
  if (/^(?:claude|gpt)-/i.test(model)) return "claude-and-gpt";
  return undefined;
}

/** Maps an Antigravity quota reading's group field to its model group, without parsing labels. */
export function antigravityLimitGroup(group: string | undefined): ModelGroup | undefined {
  if (!group) return undefined;
  const hasGemini = /\bgemini\b/i.test(group);
  const hasThirdParty = /\b(?:claude|gpt)\b/i.test(group);
  if (hasGemini && !hasThirdParty) return "gemini";
  if (hasThirdParty && !hasGemini) return "claude-and-gpt";
  return undefined;
}

/** Formats an ISO timestamp as local date and time (`YYYY-MM-DD HH:MM`). */
export function formatLocalDateTime(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function parseIsoMs(iso: string | null): number | null {
  if (iso === null) return null;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
}

function limitWindow(text: string): "5-hour" | "weekly" | undefined {
  if (/5-?hour|five[- ]hour|\b5h\b/i.test(text)) return "5-hour";
  if (/weekly|7-?day|seven[- ]day/i.test(text)) return "weekly";
  return undefined;
}

function hitMatchesReading(hit: HitLimit, reading: QuotaLimit): boolean {
  if (hit.limit !== undefined) {
    if (reading.label.toLowerCase() === hit.limit.toLowerCase()) return true;
    const hitWin = limitWindow(hit.limit);
    const readWin = limitWindow(reading.label);
    return hitWin !== undefined && hitWin === readWin;
  }
  const hitReset = parseIsoMs(hit.resetsAt);
  const readReset = parseIsoMs(reading.resetsAt);
  return hitReset !== null && readReset !== null && hitReset === readReset;
}

function isFreshKnownReading(reading: QuotaLimit, nowMs: number): boolean {
  if (reading.remaining === null || !Number.isFinite(reading.remaining)) return false;
  const resetMs = parseIsoMs(reading.resetsAt);
  return resetMs === null || resetMs > nowMs;
}

function isNewerThanHit(reading: QuotaLimit, hitAtMs: number | null, nowMs: number): boolean {
  if (!isFreshKnownReading(reading, nowMs)) return false;
  const readAtMs = parseIsoMs(reading.readAt);
  return readAtMs !== null && (hitAtMs === null || readAtMs > hitAtMs);
}

function isHitSuperseded(hit: HitLimit, readings: readonly QuotaLimit[], nowMs: number): boolean {
  const hitAtMs = parseIsoMs(hit.hitAt);
  if (hit.limit !== undefined) {
    return readings.some((r) => hitMatchesReading(hit, r) && isNewerThanHit(r, hitAtMs, nowMs));
  }
  if (readings.some((r) => hitMatchesReading(hit, r) && isNewerThanHit(r, hitAtMs, nowMs))) {
    return true;
  }
  return readings.length > 0 && readings.every((r) => isNewerThanHit(r, hitAtMs, nowMs));
}

function hitGroup(hit: HitLimit): ModelGroup | undefined {
  if (hit.limit !== undefined && /\bthird-party\b/i.test(hit.limit)) return "claude-and-gpt";
  return antigravityModelGroup(hit.model);
}

function isHitActive(
  hit: HitLimit,
  input: QuotaCheckInput,
  targetGroup: ModelGroup | undefined,
  nowMs: number,
): boolean {
  if (hit.provider !== input.provider) return false;
  if (input.provider === ANTIGRAVITY && hitGroup(hit) !== targetGroup) return false;
  const resetMs = parseIsoMs(hit.resetsAt);
  if (resetMs !== null) return resetMs > nowMs;
  return input.currentSession !== undefined && hit.session === input.currentSession;
}

function applicableReadings(
  input: QuotaCheckInput,
  targetGroup: ModelGroup | undefined,
): readonly QuotaLimit[] {
  const quota = input.quota;
  if (!quota || quota.unknown !== undefined || quota.provider !== input.provider) return [];
  if (input.provider !== ANTIGRAVITY) return quota.limits;
  return quota.limits.filter((l) => antigravityLimitGroup(l.group) === targetGroup);
}

function collectLowCandidates(
  readings: readonly QuotaLimit[],
  activeHits: readonly HitLimit[],
  minQuotaPercent: number,
  nowMs: number,
): LowCandidate[] {
  const minFraction = minQuotaPercent / 100;
  const candidates: LowCandidate[] = [];
  for (const r of readings) {
    if (!isFreshKnownReading(r, nowMs) || r.remaining === null) continue;
    // A newer active hit on the same limit replaces the stale reading below.
    if (activeHits.some((h) => hitMatchesReading(h, r))) continue;
    if (r.remaining < minFraction) {
      const resetMs = parseIsoMs(r.resetsAt);
      candidates.push({
        label: r.label,
        remaining: r.remaining,
        resetsAt: resetMs === null ? null : r.resetsAt,
        resetMs,
      });
    }
  }
  for (const h of activeHits) {
    const matched = readings.find((r) => hitMatchesReading(h, r));
    const resetMs = parseIsoMs(h.resetsAt);
    candidates.push({
      label: matched?.label ?? h.limit ?? "limit",
      remaining: 0,
      resetsAt: resetMs === null ? null : h.resetsAt,
      resetMs,
    });
  }
  return candidates;
}

function pickReportedLow(candidates: readonly LowCandidate[]): LowCandidate {
  const unknownReset = candidates.filter((c) => c.resetMs === null);
  if (unknownReset.length > 0) {
    return unknownReset.reduce((best, cur) => (cur.remaining < best.remaining ? cur : best));
  }
  return candidates.reduce((best, cur) => {
    const curMs = cur.resetMs ?? 0;
    const bestMs = best.resetMs ?? 0;
    if (curMs !== bestMs) return curMs > bestMs ? cur : best;
    return cur.remaining < best.remaining ? cur : best;
  });
}

function formatRemainingPercent(remaining: number, minQuotaPercent: number): number {
  const rounded = Math.round(remaining * 100);
  return rounded >= minQuotaPercent ? Math.floor(remaining * 100 + 1e-9) : rounded;
}

/**
 * Decides whether a provider's quota is enough to start a run for a role's model.
 * Unknown figures, unreadable providers, unknown model groups, and expired readings never block.
 */
export function checkQuota(input: QuotaCheckInput): QuotaCheckResult {
  if (input.minQuotaPercent <= 0) return { ok: true };
  const targetGroup =
    input.provider === ANTIGRAVITY ? antigravityModelGroup(input.model) : undefined;
  if (input.provider === ANTIGRAVITY && targetGroup === undefined) return { ok: true };

  const nowMs = input.now.getTime();
  const readings = applicableReadings(input, targetGroup);
  const activeHits = (input.hitLimits ?? []).filter(
    (h) => isHitActive(h, input, targetGroup, nowMs) && !isHitSuperseded(h, readings, nowMs),
  );
  const lowCandidates = collectLowCandidates(readings, activeHits, input.minQuotaPercent, nowMs);
  if (lowCandidates.length === 0) return { ok: true };

  const chosen = pickReportedLow(lowCandidates);
  const remainingPercent = formatRemainingPercent(chosen.remaining, input.minQuotaPercent);
  const resetText =
    chosen.resetsAt !== null
      ? `resets ${formatLocalDateTime(chosen.resetsAt)}`
      : "reset time unknown";
  const reason = `${input.provider}'s ${chosen.label} is at ${String(remainingPercent)}% (minimum ${String(input.minQuotaPercent)}%), ${resetText}`;
  return {
    ok: false,
    low: {
      provider: input.provider,
      limit: chosen.label,
      remaining: chosen.remaining,
      remainingPercent,
      minQuotaPercent: input.minQuotaPercent,
      resetsAt: chosen.resetsAt,
      reason,
    },
  };
}

/**
 * Evaluates a provider's known quota reading against its resolved fixer model and project minimum.
 * Returns an advisory when a fresh known applicable limit is below the minimum, or undefined otherwise.
 */
export function evaluateFixerAdvisory(input: FixerAdvisoryInput): FixerAdvisory | undefined {
  if (input.model === undefined || input.model === "") return undefined;
  const checked = checkQuota({
    provider: input.provider,
    model: input.model,
    minQuotaPercent: input.minQuotaPercent,
    now: input.now,
    quota: input.quota,
  });
  if (checked.ok) return undefined;
  return {
    model: input.model,
    limit: checked.low.limit,
    remainingPercent: checked.low.remainingPercent,
  };
}
