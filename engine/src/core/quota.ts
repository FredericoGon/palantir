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

/** The usual model and low-quota reason recorded when Antigravity runs a role on its second model. */
export interface SwitchedFrom {
  readonly model: string;
  readonly reason: string;
}

/** A role that would run on its second Antigravity model if it started now, and why. */
export interface RoleModelSwitch {
  readonly role: string;
  readonly from: string;
  readonly to: string;
  readonly reason: string;
}

export interface ModelChoiceInput {
  readonly provider: string;
  readonly model: string;
  readonly secondModel?: string | undefined;
  readonly minQuotaPercent: number;
  readonly now: Date;
  readonly quota: ProviderQuotaReading | undefined;
  readonly hitLimits?: readonly HitLimit[] | undefined;
  readonly currentSession?: string | undefined;
}

export type ModelChoiceResult =
  | { readonly ok: true; readonly model: string; readonly switchedFrom?: SwitchedFrom }
  | { readonly ok: false; readonly model: string; readonly low: LowLimit };

export interface RestartQuotaInput {
  readonly provider: string;
  readonly usualModel: string;
  readonly secondModel?: string | undefined;
  readonly currentModel: string;
  readonly minQuotaPercent: number;
  readonly ignoreQuota?: boolean | undefined;
  readonly now: Date;
  readonly quota: ProviderQuotaReading | undefined;
  readonly hitLimits?: readonly HitLimit[] | undefined;
  readonly currentSession?: string | undefined;
}

export type RestartQuotaResult =
  { readonly ok: true; readonly model: string } | { readonly ok: false; readonly low?: LowLimit };

/** Low fixer-model quota detected from a provider's known quota readings. */
export interface FixerAdvisory {
  readonly model: string;
  readonly limit: string;
  readonly remainingPercent: number;
}

export interface FixerAdvisoryInput {
  readonly provider: string;
  readonly model: string | undefined;
  readonly secondModel?: string | undefined;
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

function formatLowLimit(provider: string, chosen: LowCandidate, minQuotaPercent: number): LowLimit {
  const remainingPercent = formatRemainingPercent(chosen.remaining, minQuotaPercent);
  const resetText =
    chosen.resetsAt !== null
      ? `resets ${formatLocalDateTime(chosen.resetsAt)}`
      : "reset time unknown";
  const minText = minQuotaPercent > 0 ? ` (minimum ${String(minQuotaPercent)}%)` : "";
  const reason = `${provider}'s ${chosen.label} is at ${String(remainingPercent)}%${minText}, ${resetText}`;
  return {
    provider,
    limit: chosen.label,
    remaining: chosen.remaining,
    remainingPercent,
    minQuotaPercent,
    resetsAt: chosen.resetsAt,
    reason,
  };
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
  return {
    ok: false,
    low: formatLowLimit(input.provider, chosen, input.minQuotaPercent),
  };
}

/**
 * Evaluates a provider's known quota reading against its resolved fixer model and project minimum.
 * Returns an advisory when a fresh known applicable limit is below the minimum, or undefined otherwise.
 */
export function evaluateFixerAdvisory(input: FixerAdvisoryInput): FixerAdvisory | undefined {
  if (input.model === undefined || input.model === "") return undefined;
  const checked = chooseModel({
    provider: input.provider,
    model: input.model,
    secondModel: input.secondModel,
    minQuotaPercent: input.minQuotaPercent,
    now: input.now,
    quota: input.quota,
  });
  if (checked.ok) return undefined;
  return {
    model: checked.model,
    limit: checked.low.limit,
    remainingPercent: checked.low.remainingPercent,
  };
}

const DEFAULT_SECOND_MODELS: ReadonlyMap<string, Readonly<Record<ModelGroup, string>>> = new Map([
  ["implementer", { "claude-and-gpt": "gemini-4-neon-high", gemini: "claude-sonnet-5-5-medium" }],
  ["reviewer", { "claude-and-gpt": "gemini-4-neon-high", gemini: "claude-sonnet-5-5-medium" }],
  ["planner", { "claude-and-gpt": "gemini-4-neon-high", gemini: "claude-opus-5-5-medium" }],
  ["fixer", { "claude-and-gpt": "gemini-4-neon-high", gemini: "claude-opus-5-5-medium" }],
  ["merger", { "claude-and-gpt": "gemini-4-neon-high", gemini: "claude-opus-5-5-medium" }],
]);

/** Returns Antigravity's default second model for a built-in role from the other model group, or undefined. */
export function defaultAntigravitySecondModel(
  role: string,
  usualModel: string | null,
): string | undefined {
  const group = antigravityModelGroup(usualModel);
  if (group === undefined) return undefined;
  const byGroup = DEFAULT_SECOND_MODELS.get(role);
  return byGroup === undefined ? undefined : byGroup[group];
}

function quotaInputFor(
  input: Pick<
    ModelChoiceInput,
    "provider" | "minQuotaPercent" | "now" | "quota" | "hitLimits" | "currentSession"
  >,
  model: string,
): QuotaCheckInput {
  return {
    provider: input.provider,
    model,
    minQuotaPercent: input.minQuotaPercent,
    now: input.now,
    quota: input.quota,
    ...(input.hitLimits !== undefined ? { hitLimits: input.hitLimits } : {}),
    ...(input.currentSession !== undefined ? { currentSession: input.currentSession } : {}),
  };
}

function pickEarlierResetLow(usual: LowLimit, second: LowLimit): LowLimit {
  const usualMs = parseIsoMs(usual.resetsAt);
  const secondMs = parseIsoMs(second.resetsAt);
  if (usualMs === null && secondMs === null) return usual;
  if (usualMs === null) return second;
  if (secondMs === null) return usual;
  return secondMs < usualMs ? second : usual;
}

function combineLowLimits(usual: LowLimit, second: LowLimit, reported: LowLimit): LowLimit {
  const resetsAt = parseIsoMs(reported.resetsAt) === null ? null : reported.resetsAt;
  const base = `${usual.reason}; ${second.reason}`;
  const reason = resetsAt !== null ? `${base}; first reset ${formatLocalDateTime(resetsAt)}` : base;
  return {
    ...reported,
    resetsAt,
    reason,
  };
}

/** Chooses the model for a role, switching to an Antigravity second model when only the usual model is low. */
export function chooseModel(input: ModelChoiceInput): ModelChoiceResult {
  const usual = checkQuota(quotaInputFor(input, input.model));
  if (usual.ok) return { ok: true, model: input.model };
  if (input.provider !== ANTIGRAVITY || !input.secondModel) {
    return { ok: false, model: input.model, low: usual.low };
  }
  const second = checkQuota(quotaInputFor(input, input.secondModel));
  if (second.ok) {
    return {
      ok: true,
      model: input.secondModel,
      switchedFrom: { model: input.model, reason: usual.low.reason },
    };
  }
  const reported = pickEarlierResetLow(usual.low, second.low);
  return {
    ok: false,
    model: reported === usual.low ? input.model : input.secondModel,
    low: combineLowLimits(usual.low, second.low, reported),
  };
}

/** Formats the one-line terminal announcement when a role runs on another model instead of its usual one. */
export function formatModelSwitchLine(
  role: string,
  model: string,
  switchedFrom: SwitchedFrom,
): string {
  const detail = switchedFrom.reason.trimEnd();
  const suffix = detail.endsWith(".") ? "" : ".";
  return `The ${role} runs on ${model} instead of ${switchedFrom.model}: ${detail}${suffix}`;
}

function checkActiveHitsOnly(
  input: RestartQuotaInput,
  otherModel: string,
  targetGroup: ModelGroup,
): QuotaCheckResult {
  const checkInput = quotaInputFor({ ...input, quota: undefined }, otherModel);
  const nowMs = input.now.getTime();
  const activeHits = (input.hitLimits ?? []).filter((h) =>
    isHitActive(h, checkInput, targetGroup, nowMs),
  );
  const lowCandidates = collectLowCandidates([], activeHits, 0, nowMs);
  if (lowCandidates.length === 0) return { ok: true };
  return {
    ok: false,
    low: formatLowLimit(input.provider, pickReportedLow(lowCandidates), input.minQuotaPercent),
  };
}

/** Decides whether a role that hit a limit during a run can restart once on Antigravity's other model. */
export function checkRestartQuota(input: RestartQuotaInput): RestartQuotaResult {
  if (input.provider !== ANTIGRAVITY || !input.secondModel) return { ok: false };
  if (antigravityModelGroup(input.usualModel) === undefined) return { ok: false };
  const otherModel = input.currentModel === input.usualModel ? input.secondModel : input.usualModel;
  const otherGroup = antigravityModelGroup(otherModel);
  if (otherGroup === undefined) return { ok: false };
  const checked =
    input.ignoreQuota === true || input.minQuotaPercent <= 0
      ? checkActiveHitsOnly(input, otherModel, otherGroup)
      : checkQuota(quotaInputFor(input, otherModel));
  return checked.ok ? { ok: true, model: otherModel } : { ok: false, low: checked.low };
}
