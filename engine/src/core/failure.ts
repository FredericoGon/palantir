export const FAILURE_KINDS = [
  "limit-reached",
  "went-silent",
  "did-not-start",
  "stopped",
  "other",
] as const;

export type FailureKind = (typeof FAILURE_KINDS)[number];

export interface RunFailure {
  readonly kind: FailureKind;
  readonly message: string;
  /** The limit's name when known, for `limit-reached`. */
  readonly limit?: string;
  /** ISO timestamp when the limit resets when known, for `limit-reached`. */
  readonly resetsAt?: string;
}

export interface RateLimitWindowInfo {
  readonly status?: string;
  readonly resetsAt?: number;
}

export interface RateLimitEventInfo {
  readonly status?: string;
  readonly rateLimitType?: string;
  readonly resetsAt?: number;
  readonly unifiedWindows?: Readonly<Record<string, RateLimitWindowInfo>>;
}

export interface QuotaLimitHint {
  readonly label: string;
  readonly remaining: number | null;
  readonly resetsAt: string | null;
}

export interface FailureInput {
  readonly provider: string | null;
  readonly model?: string | null;
  readonly errorMessage: string;
  readonly errorName?: string;
  readonly aborted: boolean;
  readonly started: boolean;
  readonly endedAt: Date;
  /** Structured error event from the provider's stream (`{ type: "error" }`). */
  readonly streamError?: string;
  /** Text the agent itself wrote (never treated as a provider error). */
  readonly agentOutputs?: readonly string[];
  /** The last `rate_limit_event.rate_limit_info` seen in this run's stream. */
  readonly lastRateLimitEvent?: RateLimitEventInfo;
  /** Current quota limits for the provider, used only when a limit failure has no reset time. */
  readonly quotaLimits?: readonly QuotaLimitHint[];
}

export const FAILURE_MESSAGE_LIMIT = 500;

const WINDOW_LABELS: Readonly<Record<string, string>> = {
  five_hour: "5-hour",
  seven_day: "7-day",
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Keeps the first lines of a failure message, up to `maxLength` characters. */
export function truncateFailureMessage(text: string, maxLength = FAILURE_MESSAGE_LIMIT): string {
  const normalized = text.replaceAll("\r\n", "\n").trim();
  if (normalized.length <= maxLength) return normalized;
  return normalized.slice(0, maxLength).trimEnd();
}

/** Parses a Claude Code `rate_limit_event` stream line, or returns undefined for any other line. */
export function parseRateLimitEventLine(line: string): RateLimitEventInfo | undefined {
  if (!line.startsWith("{") || !line.includes("rate_limit_event")) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (
    !isRecord(parsed) ||
    parsed.type !== "rate_limit_event" ||
    !isRecord(parsed.rate_limit_info)
  ) {
    return undefined;
  }
  return extractRateLimitInfo(parsed.rate_limit_info);
}

function extractRateLimitInfo(raw: Record<string, unknown>): RateLimitEventInfo {
  const unifiedWindows = isRecord(raw.unifiedWindows)
    ? extractUnifiedWindows(raw.unifiedWindows)
    : undefined;
  return {
    ...(typeof raw.status === "string" ? { status: raw.status } : {}),
    ...(typeof raw.rateLimitType === "string" ? { rateLimitType: raw.rateLimitType } : {}),
    ...(typeof raw.resetsAt === "number" && Number.isFinite(raw.resetsAt)
      ? { resetsAt: raw.resetsAt }
      : {}),
    ...(unifiedWindows ? { unifiedWindows } : {}),
  };
}

function extractUnifiedWindows(
  raw: Record<string, unknown>,
): Record<string, RateLimitWindowInfo> | undefined {
  const windows: Record<string, RateLimitWindowInfo> = {};
  let count = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (!isRecord(value)) continue;
    windows[key] = {
      ...(typeof value.status === "string" ? { status: value.status } : {}),
      ...(typeof value.resetsAt === "number" && Number.isFinite(value.resetsAt)
        ? { resetsAt: value.resetsAt }
        : {}),
    };
    count++;
  }
  return count > 0 ? windows : undefined;
}

/** Parses a `Resets in <duration>` phrase (such as `4h3m32s` or `43m33s`) into milliseconds. */
export function parseResetDurationMs(text: string): number | undefined {
  const match = /\bresets?\s+in\s+([^\n.,;]+)/i.exec(text);
  const raw = match?.[1]?.trim();
  if (!raw) return undefined;
  const parts =
    /^(?:(\d+)\s*d(?![a-z])\s*)?(?:(\d+)\s*h(?![a-z])\s*)?(?:(\d+)\s*m(?![a-z])\s*)?(?:(\d+(?:\.\d+)?)\s*s(?![a-z]))?/i.exec(
      raw,
    );
  if (!parts || parts[0].trim() === "") return undefined;
  const days = parts[1] ? Number(parts[1]) : 0;
  const hours = parts[2] ? Number(parts[2]) : 0;
  const minutes = parts[3] ? Number(parts[3]) : 0;
  const seconds = parts[4] ? Number(parts[4]) : 0;
  const totalMs = Math.round((((days * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000);
  return totalMs > 0 ? totalMs : undefined;
}

function isIdleTimeout(errorName: string | undefined, errorMessage: string): boolean {
  if (errorName?.includes("AgentIdleTimeoutError")) return true;
  return /^Agent idle for \d+(?:\.\d+)? seconds\b.*no output received/i.test(errorMessage);
}

/**
 * Extracts only the provider-originated error text, stripping any text or raw stream lines
 * that the agent itself wrote (which Sandcastle can include as a fallback on non-zero exit).
 */
function providerErrorText(
  errorMessage: string,
  streamError: string | undefined,
  agentOutputs: readonly string[] | undefined,
): string {
  const detail = errorMessage.replace(
    /^[^\n]+ (?:exited with code \d+|reported an error):\r?\n/,
    "",
  );
  const nonAgentDetail = filterOutAgentOutputs(detail, agentOutputs);
  return [streamError, nonAgentDetail]
    .filter((part): part is string => typeof part === "string" && part.trim() !== "")
    .join("\n");
}

/**
 * Whether a line is a raw event of the agent's JSON stream. It can hold a tool call or a tool result
 * that mentions a limit; a provider's own error comes as `streamError` or as plain text instead.
 */
const isStreamLine = (line: string): boolean => line.trimStart().startsWith("{");

function filterOutAgentOutputs(
  detail: string,
  agentOutputs: readonly string[] | undefined,
): string {
  const outputs = new Set((agentOutputs ?? []).map((entry) => entry.trim()).filter(Boolean));
  if (outputs.has(detail.trim())) return "";
  return detail
    .split("\n")
    .filter((line) => !isStreamLine(line) && !outputs.has(line.trim()))
    .join("\n");
}

interface AgyErrorLineResult {
  readonly exhausted: boolean;
  readonly message?: string;
  readonly resetTime?: string;
}

function parseAgyErrorLines(text: string): AgyErrorLineResult | undefined {
  let seen = false;
  let last: AgyErrorLineResult | undefined;
  for (const line of text.split("\n")) {
    const trimmed = line.trimStart();
    if (!trimmed.startsWith("AGY_ERROR:")) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed.slice("AGY_ERROR:".length).trim());
    } catch {
      continue;
    }
    if (!isRecord(parsed)) continue;
    seen = true;
    const exhausted = parsed.status === "RESOURCE_EXHAUSTED" || parsed.error_code === 429;
    const resetTime =
      typeof parsed.reset_time === "string" && !Number.isNaN(Date.parse(parsed.reset_time))
        ? new Date(parsed.reset_time).toISOString()
        : undefined;
    const entry: AgyErrorLineResult = {
      exhausted,
      ...(typeof parsed.message === "string" ? { message: parsed.message } : {}),
      ...(resetTime ? { resetTime } : {}),
    };
    if (exhausted) return entry;
    last = entry;
  }
  return seen ? last : undefined;
}

interface LimitMatch {
  readonly limit?: string;
  readonly resetsAt?: string;
}

function formatWindowName(rateLimitType: string): string {
  return WINDOW_LABELS[rateLimitType] ?? rateLimitType.replaceAll("_", " ");
}

function unixSecondsToIso(seconds: number | undefined): string | undefined {
  if (typeof seconds !== "number" || !Number.isFinite(seconds)) return undefined;
  return new Date(seconds * 1000).toISOString();
}

function classifyClaudeLimitEvent(event: RateLimitEventInfo | undefined): LimitMatch | undefined {
  if (!event) return undefined;
  const rejectedWindows = Object.entries(event.unifiedWindows ?? {}).filter(
    ([, info]) => info.status === "rejected",
  );
  if (event.status !== "rejected" && rejectedWindows.length === 0) return undefined;

  if (event.rateLimitType) {
    const windowReset = event.unifiedWindows?.[event.rateLimitType]?.resetsAt;
    const resetsAt = unixSecondsToIso(event.resetsAt ?? windowReset);
    return {
      limit: formatWindowName(event.rateLimitType),
      ...(resetsAt ? { resetsAt } : {}),
    };
  }
  return pickRejectedWindow(rejectedWindows, event.resetsAt);
}

function pickRejectedWindow(
  rejectedWindows: readonly [string, RateLimitWindowInfo][],
  fallbackResetsAt: number | undefined,
): LimitMatch {
  if (rejectedWindows.length === 0) {
    const resetsAt = unixSecondsToIso(fallbackResetsAt);
    return resetsAt ? { resetsAt } : {};
  }
  const hasUnknown = rejectedWindows.some(([, info]) => info.resetsAt === undefined);
  const latest = rejectedWindows.reduce((best, cur) =>
    (cur[1].resetsAt ?? 0) > (best[1].resetsAt ?? 0) ? cur : best,
  );
  const resetsAt = hasUnknown ? undefined : unixSecondsToIso(latest[1].resetsAt);
  return {
    limit: formatWindowName(latest[0]),
    ...(resetsAt ? { resetsAt } : {}),
  };
}

function extractAntigravityLimitName(text: string): string | undefined {
  const usage = /(?:(5-hour|five[- ]hour|weekly)\s+)?(third-party\s+)?usage limit reached\b/i.exec(
    text,
  );
  if (usage) {
    const windowPart = usage[1] ? (/weekly/i.test(usage[1]) ? "weekly" : "5-hour") : undefined;
    const parts = [windowPart, usage[2] ? "third-party" : undefined].filter(
      (part): part is string => part !== undefined,
    );
    return parts.length > 0 ? parts.join(" ") : undefined;
  }
  if (/\b(?:5-hour|five[- ]hour)\b/i.test(text)) return "5-hour";
  if (/\bweekly\b/i.test(text)) return "weekly";
  return undefined;
}

function resetFromDuration(text: string, endedAt: Date): string | undefined {
  const ms = parseResetDurationMs(text);
  return ms === undefined ? undefined : new Date(endedAt.getTime() + ms).toISOString();
}

function classifyAntigravityText(text: string, endedAt: Date): LimitMatch | undefined {
  const isUsageLimit =
    /(?:(?:5-hour|five[- ]hour|weekly)\s+)?(?:third-party\s+)?usage limit reached\b/i.test(text);
  const isIndividualQuota = /\bindividual quota reached\b/i.test(text);
  if (!isUsageLimit && !isIndividualQuota) return undefined;
  const limit = extractAntigravityLimitName(text);
  const resetsAt = resetFromDuration(text, endedAt);
  return {
    ...(limit ? { limit } : {}),
    ...(resetsAt ? { resetsAt } : {}),
  };
}

function buildLimitFailure(message: string, match: LimitMatch): RunFailure {
  return {
    kind: "limit-reached",
    message,
    ...(match.limit ? { limit: match.limit } : {}),
    ...(match.resetsAt ? { resetsAt: match.resetsAt } : {}),
  };
}

function classifyLimit(input: FailureInput, message: string): RunFailure | undefined {
  // The Codex trial captured quota readings only. Its limit errors still need a real example.
  if (input.provider === "codex") return undefined;
  const providerText = providerErrorText(input.errorMessage, input.streamError, input.agentOutputs);
  // 1. Provider's own structured signal decides first.
  const agyError = parseAgyErrorLines(providerText);
  if (agyError !== undefined) {
    if (!agyError.exhausted) return { kind: "other", message };
    const combined = [providerText, agyError.message].filter(Boolean).join("\n");
    const limit = extractAntigravityLimitName(combined);
    const resetsAt = agyError.resetTime ?? resetFromDuration(combined, input.endedAt);
    return buildLimitFailure(message, {
      ...(limit ? { limit } : {}),
      ...(resetsAt ? { resetsAt } : {}),
    });
  }
  const claudeMatch = classifyClaudeLimitEvent(input.lastRateLimitEvent);
  if (claudeMatch !== undefined) return buildLimitFailure(message, claudeMatch);

  // 2. Real provider messages from "What was checked" come second (never agent-written text).
  const textMatch = classifyAntigravityText(providerText, input.endedAt);
  if (textMatch !== undefined) return buildLimitFailure(message, textMatch);

  return undefined;
}

/** Classifies why a run failed, using provider signals first and never guessing on unknown errors. */
export function classifyFailure(input: FailureInput): RunFailure {
  const message = truncateFailureMessage(input.errorMessage);
  if (input.aborted || input.errorName === "AbortError") return { kind: "stopped", message };
  if (!input.started) return { kind: "did-not-start", message };
  if (isIdleTimeout(input.errorName, input.errorMessage)) {
    return { kind: "went-silent", message };
  }
  const limitFailure = classifyLimit(input, message);
  if (!limitFailure) return { kind: "other", message };
  if (limitFailure.kind !== "limit-reached" || !input.quotaLimits) return limitFailure;
  return applyQuotaReset(limitFailure, {
    provider: input.provider,
    ...(input.model !== undefined ? { model: input.model } : {}),
    endedAt: input.endedAt,
    quotaLimits: input.quotaLimits,
  });
}

function modelGroupHint(
  limit: string | undefined,
  model: string | null | undefined,
): string | undefined {
  if (limit && /third-party/i.test(limit)) return "claude and gpt";
  if (!model) return undefined;
  if (/^gemini-/i.test(model)) return "gemini";
  if (/^(?:claude|gpt)-/i.test(model)) return "claude and gpt";
  return undefined;
}

function matchesWindow(label: string, limit: string): boolean {
  if (/5-hour|five[- ]hour/i.test(limit)) return /5-?hour|five[- ]hour|\b5h\b/i.test(label);
  if (/weekly|7-day/i.test(limit)) return /weekly|7-?day/i.test(label);
  return false;
}

const soleReset = (entries: readonly QuotaLimitHint[]): string | undefined =>
  entries.length === 1 ? (entries[0]?.resetsAt ?? undefined) : undefined;

function findMatchingQuotaReset(
  future: readonly QuotaLimitHint[],
  limit: string | undefined,
  model: string | null | undefined,
): string | undefined {
  if (limit) {
    const exact = future.find((entry) => entry.label.toLowerCase() === limit.toLowerCase());
    if (exact?.resetsAt) return exact.resetsAt;
  }
  const group = modelGroupHint(limit, model);
  const scoped = group
    ? future.filter((entry) => entry.label.toLowerCase().includes(group))
    : future;
  if (limit) return soleReset(scoped.filter((entry) => matchesWindow(entry.label, limit)));
  return group ? soleReset(scoped.filter((entry) => entry.remaining === 0)) : undefined;
}

/** Fills in `resetsAt` from a provider's quota reading when a `limit-reached` failure has none. */
export function applyQuotaReset(
  failure: RunFailure,
  options: {
    readonly provider: string | null;
    readonly model?: string | null;
    readonly endedAt: Date;
    readonly quotaLimits: readonly QuotaLimitHint[];
  },
): RunFailure {
  if (failure.kind !== "limit-reached" || failure.resetsAt !== undefined) return failure;
  const future = options.quotaLimits.filter(
    (entry) => entry.resetsAt !== null && Date.parse(entry.resetsAt) > options.endedAt.getTime(),
  );
  if (future.length === 0) return failure;
  const resetsAt = findMatchingQuotaReset(future, failure.limit, options.model);
  return resetsAt ? { ...failure, resetsAt } : failure;
}
