import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isengardHome, prepareCodexHome } from "../home.ts";
import type { Limit, ProviderQuota } from "../quota.ts";
import { asObject, objectFromJson, requestCodexRateLimits } from "./codex-app-server.ts";
import { codexSignInBusy, isOwnCodexHold, tryHoldCodex, withCodexSignIn } from "./codex-hold.ts";
import { codexProgram } from "./executable.ts";

type WindowLabel = "5-hour" | "7-day";

interface Reading {
  readonly readAt: string;
  readonly limits: readonly WindowReading[];
}

interface WindowReading {
  readonly label: WindowLabel;
  readonly remaining: number;
  readonly resetsAt: string;
}

const codexQuotaFile = () => join(isengardHome(), "quota", "codex.json");

function toWindow(
  label: unknown,
  remaining: unknown,
  resetsAt: unknown,
): WindowReading | undefined {
  if (label !== "5-hour" && label !== "7-day") return undefined;
  if (typeof remaining !== "number" || !(remaining >= 0 && remaining <= 1)) return undefined;
  if (typeof resetsAt !== "string" || !Number.isFinite(Date.parse(resetsAt))) return undefined;
  return { label, remaining, resetsAt };
}

function windowFromReply(value: unknown, session: boolean): WindowReading | undefined {
  const window = asObject(value);
  if (window === undefined) return undefined;
  const mins = session ? window.window_minutes : window.windowDurationMins;
  const label = mins === 300 ? "5-hour" : mins === 10080 ? "7-day" : undefined;
  const used = session ? window.used_percent : window.usedPercent;
  const reset = session ? window.resets_at : window.resetsAt;
  if (typeof used !== "number" || typeof reset !== "number") return undefined;
  const time = new Date(reset * 1000);
  if (!Number.isFinite(time.getTime())) return undefined;
  return toWindow(label, (100 - used) / 100, time.toISOString());
}

function readingFromReply(value: unknown, readAt: unknown, session: boolean): Reading | undefined {
  const reply = asObject(value);
  if (reply === undefined || typeof readAt !== "string" || !Number.isFinite(Date.parse(readAt))) {
    return undefined;
  }
  const windows = [
    windowFromReply(reply.primary, session),
    windowFromReply(reply.secondary, session),
  ];
  const limits = Array.from(
    new Map(windows.filter((w) => w !== undefined).map((w) => [w.label, w])).values(),
  );
  return limits.length === 0 ? undefined : { readAt, limits };
}

function readSaved(): Reading | undefined {
  try {
    const saved = objectFromJson(readFileSync(codexQuotaFile(), "utf8"));
    if (typeof saved?.readAt !== "string" || !Number.isFinite(Date.parse(saved.readAt)))
      return undefined;
    if (!Array.isArray(saved.limits)) return undefined;
    const limits = saved.limits
      .map((value: unknown) => {
        const window = asObject(value);
        return toWindow(window?.label, window?.remaining, window?.resetsAt);
      })
      .filter((w) => w !== undefined);
    return limits.length === 0 ? undefined : { readAt: saved.readAt, limits };
  } catch {
    return undefined;
  }
}

/** Cache readers can run concurrently with the writer and must see one complete reading. */
function save(reading: Reading): void {
  const previous = readSaved();
  if (previous !== undefined && Date.parse(previous.readAt) > Date.parse(reading.readAt)) return;
  const file = codexQuotaFile();
  const temp = `${file}.${randomUUID()}`;
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(temp, JSON.stringify(reading), { mode: 0o600, flag: "wx" });
    renameSync(temp, file);
  } catch {
    // Quota reporting is best effort, including when a session has already been saved.
    try {
      rmSync(temp, { force: true });
    } catch {
      // The quota directory may be unavailable.
    }
  }
}

/** Records the last Codex subscription reading in a captured rollout before a later role cleans the sign-in home. */
export function recordCodexSessionQuota(text: string): void {
  for (const line of text.split("\n").reverse()) {
    const event = objectFromJson(line);
    const payload = asObject(event?.payload);
    if (event?.type !== "event_msg" || payload?.type !== "token_count") continue;
    const rateLimits = asObject(payload.rate_limits);
    if (rateLimits?.limit_id !== "codex") continue;
    const reading = readingFromReply(rateLimits, event.timestamp, true);
    if (reading === undefined) continue;
    save(reading);
    return;
  }
}

function unknown(reason: string): ProviderQuota {
  return { provider: "codex", limits: [], unknown: reason };
}

function quotaFromReading(reading: Reading, now: Date): ProviderQuota {
  const limits = reading.limits.map((window): Limit => {
    const limit = { ...window, readAt: reading.readAt };
    if (Date.parse(window.resetsAt) > now.getTime()) return limit;
    return { ...limit, remaining: null, note: "reset since this figure was seen" };
  });
  return { provider: "codex", limits };
}

function savedQuota(now: Date): ProviderQuota {
  const saved = readSaved();
  if (saved === undefined) return unknown("Codex is in use and no saved figures could be read");
  return quotaFromReading(saved, now);
}

async function liveQuota(now: Date, signal?: AbortSignal): Promise<ProviderQuota> {
  if (signal?.aborted) return unknown("Codex quota reading stopped");
  const codex = codexProgram();
  if ("refusal" in codex) return unknown(codex.refusal);
  const home = resolve(prepareCodexHome());
  const reply = asObject(await requestCodexRateLimits(codex.program, home, signal));
  const reading = readingFromReply(reply?.rateLimits, now.toISOString(), false);
  if (reading === undefined) return unknown("Codex app-server did not return usable limits");
  save(reading);
  return quotaFromReading(reading, now);
}

export async function codexQuota(now: Date, signal?: AbortSignal): Promise<ProviderQuota> {
  if (codexSignInBusy()) return savedQuota(now);
  const hold = tryHoldCodex({ kind: "quota" });
  if (!hold.taken && !(hold.holder.kind === "work" && isOwnCodexHold(hold.holder)))
    return savedQuota(now);
  try {
    return await withCodexSignIn(() => liveQuota(now, signal));
  } finally {
    if (hold.taken) hold.handle.release();
  }
}
