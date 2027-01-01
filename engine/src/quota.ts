import { execFile, type ExecException } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AgentProvider } from "@ai-hero/sandcastle";
import { formatRoleModelSwitch, withAntigravitySwitches } from "./adapters/antigravity-switches.ts";
import { codexQuota } from "./adapters/codex-quota.ts";
import { formatFixerAdvisory, withFixerAdvisories } from "./adapters/fixer-advisory.ts";
import { resolveProviderSuggestion } from "./adapters/provider-suggestion.ts";
import type { ProviderSuggestion } from "./choice.ts";
import { loadConfig } from "./config.ts";
import { formatLocalDateTime, type FixerAdvisory, type RoleModelSwitch } from "./core/quota.ts";
import { antigravityEnv, antigravityHome, antigravityTokenFile, isengardHome } from "./home.ts";

export type { FixerAdvisory, RoleModelSwitch } from "./core/quota.ts";

/** One limit of a provider. `remaining` is the part left, from 0 to 1, or null when unknown; times are ISO. */
export interface Limit {
  label: string;
  /** Which group of models this limit applies to, when the provider groups its limits. */
  group?: string;
  remaining: number | null;
  resetsAt: string | null;
  readAt: string | null;
  /** Why `remaining` is unknown although a figure was seen, when there is a reason worth saying. */
  note?: string;
}

/** What is left on one provider. When `unknown` is set, no limit could be read and it says why. */
export interface ProviderQuota {
  provider: string;
  limits: Limit[];
  unknown?: string;
  /** For an unknown figure: when the last one was seen, if ever. */
  lastSeenAt?: string;
  /** Present when a known limit on this provider's configured fixer model is below the project's quota minimum. */
  fixerAdvisory?: FixerAdvisory;
  /** Antigravity only: the roles that would run on their second model now. Absent when none would. */
  switches?: RoleModelSwitch[];
}

export interface QuotaReport {
  schemaVersion: 1;
  quotas: ProviderQuota[];
  suggestion?: ProviderSuggestion;
}

const CLAUDE_CODE = "claude-code";
const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const fraction = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : null);
const iso = (ms: number) => new Date(ms).toISOString();

/** Where the last Claude Code limit event is kept. */
export const claudeCodeQuotaFile = () => join(isengardHome(), "quota", "claude-code.json");

/**
 * Wraps the Claude Code agent to keep the last `rate_limit_event` line of its stream, with the time it was seen,
 * in Isengard's home. Other providers are returned untouched. A failed write never affects the run.
 */
export function withQuotaRecording(agent: AgentProvider, now: () => Date = () => new Date()): AgentProvider {
  if (agent.name !== CLAUDE_CODE) return agent;
  return {
    ...agent,
    parseStreamLine: (line) => {
      if (line.startsWith("{") && line.includes("rate_limit_event")) {
        try {
          const obj = JSON.parse(line);
          if (obj?.type === "rate_limit_event" && isRecord(obj.rate_limit_info)) {
            const file = claudeCodeQuotaFile();
            mkdirSync(dirname(file), { recursive: true });
            writeFileSync(file, `${JSON.stringify({ seenAt: now().toISOString(), info: obj.rate_limit_info })}\n`);
          }
        } catch {
          // The figure is only informational.
        }
      }
      return agent.parseStreamLine(line);
    },
  };
}

const WINDOW_LABELS: Record<string, string> = { five_hour: "5-hour", seven_day: "7-day" };

function claudeCodeQuota(now: Date): ProviderQuota {
  const file = claudeCodeQuotaFile();
  if (!existsSync(file)) return { provider: CLAUDE_CODE, limits: [], unknown: "no Claude Code limit event has been seen yet; one is recorded during any Claude Code run" };
  let saved: unknown;
  try {
    saved = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return { provider: CLAUDE_CODE, limits: [], unknown: `${file} could not be read` };
  }
  const seenAt = isRecord(saved) && typeof saved.seenAt === "string" ? saved.seenAt : null;
  const info = isRecord(saved) && isRecord(saved.info) ? saved.info : {};
  const limit = (label: string, entry: Record<string, unknown>): Limit => {
    const utilization = fraction(entry.utilization);
    const resets = typeof entry.resetsAt === "number" && Number.isFinite(entry.resetsAt) ? iso(entry.resetsAt * 1000) : null;
    // A figure from before its limit reset says nothing about now, and the developer may have used Claude Code since.
    if (resets !== null && Date.parse(resets) <= now.getTime()) {
      return { label, remaining: null, resetsAt: resets, readAt: seenAt, note: "reset since this figure was seen" };
    }
    return { label, remaining: utilization === null ? null : Math.round((1 - utilization) * 10000) / 10000, resetsAt: resets, readAt: seenAt };
  };
  const limits: Limit[] = [];
  const windows = isRecord(info.unifiedWindows) ? info.unifiedWindows : {};
  for (const [key, label] of Object.entries(WINDOW_LABELS)) {
    if (isRecord(windows[key])) limits.push(limit(label, windows[key]));
  }
  if (limits.length === 0 && typeof info.rateLimitType === "string") {
    limits.push(limit(WINDOW_LABELS[info.rateLimitType] ?? info.rateLimitType.replaceAll("_", " "), info));
  }
  if (limits.length === 0) {
    return { provider: CLAUDE_CODE, limits: [], unknown: "the last limit event had no limits Isengard recognises", ...(seenAt ? { lastSeenAt: seenAt } : {}) };
  }
  return { provider: CLAUDE_CODE, limits };
}

const SIGN_IN = "run `isengard login antigravity`";

const unknownAntigravity = (reason: string): ProviderQuota => ({ provider: "antigravity", limits: [], unknown: reason });

function antigravityUsageFailure(error: ExecException, stderr: string): ProviderQuota {
  if (error.code === "ABORT_ERR") return unknownAntigravity("Antigravity quota reading stopped");
  if (error.code === "ENOENT") return unknownAntigravity("agy was not found on your PATH");
  if (typeof error.code === "string") return unknownAntigravity(`agy usage failed: ${error.message}`);
  if (error.killed) return unknownAntigravity("agy usage timed out");
  const detail = stderr.trim().split("\n")[0] ?? "";
  return unknownAntigravity(`agy usage failed (exit ${error.code ?? "none"})${detail ? `: ${detail}` : ""}; if you are not signed in, ${SIGN_IN}`);
}

async function antigravityQuota(now: Date, signal?: AbortSignal): Promise<ProviderQuota> {
  if (!existsSync(antigravityTokenFile())) return unknownAntigravity(`not signed in: ${SIGN_IN}`);
  const { error, stdout, stderr } = await new Promise<{ error: ExecException | null; stdout: string; stderr: string }>((resolve) => {
    execFile("agy", ["usage", "--json"], { cwd: antigravityHome(), env: antigravityEnv(), encoding: "utf8", timeout: 30_000, signal }, (error, stdout, stderr) => {
      resolve({ error, stdout, stderr });
    });
  });
  return error ? antigravityUsageFailure(error, stderr) : parseAntigravityQuota(stdout, now);
}

function parseAntigravityQuota(stdout: string, now: Date): ProviderQuota {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return unknownAntigravity("agy usage printed output Isengard could not read");
  }
  const groups = isRecord(parsed) && isRecord(parsed.command) && isRecord(parsed.command.data) ? parsed.command.data.groups : undefined;
  if (!Array.isArray(groups)) return unknownAntigravity("agy usage had no groups of limits");
  const readAt = now.toISOString();
  const limits: Limit[] = [];
  for (const group of groups) {
    if (!isRecord(group) || !Array.isArray(group.buckets)) continue;
    const groupName = typeof group.name === "string" && group.name !== "" ? group.name : undefined;
    for (const bucket of group.buckets) {
      if (!isRecord(bucket)) continue;
      const name = typeof bucket.name === "string" ? bucket.name : typeof bucket.window === "string" ? bucket.window : "limit";
      limits.push({
        label: groupName ? `${groupName}: ${name}` : name,
        ...(groupName ? { group: groupName } : {}),
        remaining: fraction(bucket.remaining_fraction),
        resetsAt: typeof bucket.reset_time === "string" && bucket.reset_time !== "" ? bucket.reset_time : null,
        readAt,
      });
    }
  }
  return limits.length === 0 ? unknownAntigravity("agy usage had no limits") : { provider: "antigravity", limits };
}

/** What is left on each of the given providers. Never throws: a quota that can't be read is unknown with its reason. */
export async function readQuotas(providers: readonly string[], now: Date = new Date(), signal?: AbortSignal): Promise<QuotaReport> {
  const quotas: ProviderQuota[] = [];
  for (const provider of providers) {
    if (signal?.aborted) break;
    quotas.push(await readProviderQuota(provider, now, signal));
  }
  return { schemaVersion: 1, quotas };
}

export async function readProviderQuota(provider: string, now: Date, signal?: AbortSignal): Promise<ProviderQuota> {
  try {
    if (provider === CLAUDE_CODE) return claudeCodeQuota(now);
    if (provider === "antigravity") return await antigravityQuota(now, signal);
    if (provider === "codex") return await codexQuota(now, signal);
    return { provider, limits: [], unknown: "Isengard cannot read this provider's limits" };
  } catch (error) {
    return { provider, limits: [], unknown: `the limits could not be read: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/** The quotas of the project's listed providers (the one provider when there is no list), with the shared suggestion. */
export async function projectQuotas(cwd: string, now: Date = new Date()): Promise<QuotaReport> {
  const config = loadConfig(cwd);
  const report = await readQuotas(config.providers, now);
  return {
    ...report,
    quotas: withAntigravitySwitches(withFixerAdvisories(report.quotas, config, now), config, cwd, now),
    suggestion: resolveProviderSuggestion({ cwd, config, quotas: report.quotas, now }),
  };
}

/** A time in local time, or as it came when it is not a date. */
const localTime = (iso: string) => (Number.isNaN(Date.parse(iso)) ? iso : formatLocalDateTime(iso));

/** Why a quota is unknown, unless the reason shown below it already says so (there without the final full stop). */
const unknownText = (unknown: string, reason: string | undefined) =>
  reason?.includes(unknown.trim().replace(/\.+$/, "")) ? "see the reason below" : unknown;

const switchLines = (q: ProviderQuota) => (q.switches ?? []).map((s) => `  ${formatRoleModelSwitch(s)}`);

/** A short text form, small enough to print above a question. `reason` is the suggestion's reason, when it is shown below. */
export function formatQuotas(
  report: QuotaReport,
  reason?: string,
  options?: { readonly showFixerAdvisories: boolean },
): string {
  const lines: string[] = [];
  for (const q of report.quotas) {
    lines.push(q.provider);
    if (q.unknown !== undefined) {
      lines.push(`  unknown: ${unknownText(q.unknown, reason)}${q.lastSeenAt ? ` (last figure seen ${localTime(q.lastSeenAt)})` : ""}`, ...switchLines(q));
      continue;
    }
    for (const l of q.limits) {
      const left = l.remaining === null ? `unknown${l.note ? ` (${l.note})` : ""}` : `${Math.round(l.remaining * 100)}% left`;
      const reset = l.resetsAt === null ? "reset unknown" : `resets ${localTime(l.resetsAt)}`;
      lines.push(`  ${l.label}: ${left}, ${reset}${l.readAt ? `, read ${localTime(l.readAt)}` : ""}`);
    }
    if (options?.showFixerAdvisories && q.fixerAdvisory !== undefined) {
      lines.push(`  ${formatFixerAdvisory(q.provider, q.fixerAdvisory)}`);
    }
    lines.push(...switchLines(q));
  }
  return lines.join("\n");
}
