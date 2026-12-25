import { mkdirSync } from "node:fs";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  acquireClaim,
  liveHolder,
  type AtomicStore,
  type OwnedRecord,
  type ProcessCheck,
} from "../core/claim.ts";
import { isengardHome } from "../home.ts";
import { atomicFileStore, realProcesses } from "./claim-files.ts";

export const CODEX_HOLD_SCHEMA_VERSION = 1;
export const CODEX_HOLD_FILE = "codex-hold.json";
export const CODEX_QUOTA_TIMEOUT_MS = 10_000;
const CODEX_HOLD_LOCK = "codex-hold.lock";

export type CodexHoldKind = "work" | "quota" | "login" | "remove";

const HOLD_KINDS = new Set<string>(["work", "quota", "login", "remove"]);

/** What Isengard's local Codex hold file records. Stays in Isengard's home outside the sign-in folder. */
export interface CodexHold extends OwnedRecord {
  schemaVersion: typeof CODEX_HOLD_SCHEMA_VERSION;
  kind: CodexHoldKind;
  /** Project folder name (basename only), present for ticket or project work. */
  project?: string;
  /** Ticket or plan identifier (for example `feature/03` or `feature/plan`), present for ticket work. */
  ticket?: string;
}

export type CodexHoldOwner =
  | { readonly kind: "work"; readonly project: string; readonly ticket?: string | undefined }
  | { readonly kind: "quota" }
  | { readonly kind: "login" }
  | { readonly kind: "remove" };

export interface CodexHoldHandle {
  readonly hold: CodexHold;
  /** Releases this hold if still owned by this handle; harmless when called again. */
  release(): void;
}

export type CodexHoldResult =
  | { readonly taken: true; readonly handle: CodexHoldHandle; readonly tookOver: boolean }
  | { readonly taken: false; readonly holder: CodexHold; readonly refusal: string };

export interface CodexHoldOptions {
  readonly processes?: ProcessCheck | undefined;
  readonly now?: (() => Date) | undefined;
}

/** Path to the Codex hold file in Isengard's home, outside `<Isengard's home>/codex/`. */
export function codexHoldPath(): string {
  return join(isengardHome(), CODEX_HOLD_FILE);
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validOptionalStrings(obj: Record<string, unknown>): boolean {
  return (
    (obj.project === undefined || typeof obj.project === "string") &&
    (obj.ticket === undefined || typeof obj.ticket === "string")
  );
}

function validBaseHold(obj: Record<string, unknown>): boolean {
  const { schemaVersion, pid, processStart, claimedAt, kind } = obj;
  return (
    schemaVersion === CODEX_HOLD_SCHEMA_VERSION &&
    typeof pid === "number" &&
    Number.isInteger(pid) &&
    (typeof processStart === "string" || processStart === null) &&
    typeof claimedAt === "string" &&
    typeof kind === "string" &&
    HOLD_KINDS.has(kind)
  );
}

function parseCodexHold(raw: string): CodexHold | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isJsonObject(parsed) || !validBaseHold(parsed) || !validOptionalStrings(parsed)) {
      return undefined;
    }
    const hold: CodexHold = {
      schemaVersion: CODEX_HOLD_SCHEMA_VERSION,
      pid: parsed.pid as number,
      processStart: parsed.processStart as string | null,
      claimedAt: parsed.claimedAt as string,
      kind: parsed.kind as CodexHoldKind,
    };
    if (typeof parsed.project === "string") hold.project = parsed.project;
    if (typeof parsed.ticket === "string") hold.ticket = parsed.ticket;
    return hold;
  } catch {
    return undefined;
  }
}

/** Atomic file store for Isengard's Codex hold in Isengard's home. */
export function codexHoldStore(): AtomicStore<CodexHold> {
  const dir = isengardHome();
  return atomicFileStore<CodexHold>({
    dir,
    fileName: CODEX_HOLD_FILE,
    lockName: CODEX_HOLD_LOCK,
    ensureDir: () => {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
    },
    parse: parseCodexHold,
    mode: 0o600,
  });
}

function describeWorkHold(holder: CodexHold): string {
  const { project, ticket } = holder;
  if (project && ticket) {
    const scope = ticket.endsWith("/plan") ? ticket : `ticket ${ticket}`;
    return `Codex is in use by ${project} (${scope}).`;
  }
  if (project) return `Codex is in use by ${project}.`;
  return `Codex is in use by another run (pid ${String(holder.pid)}).`;
}

/** Human-readable refusal naming who holds Codex. */
export function describeCodexHold(holder: CodexHold): string {
  if (holder.kind === "work") return describeWorkHold(holder);
  if (holder.kind === "quota") {
    return `Codex is in use by a quota reading (pid ${String(holder.pid)}).`;
  }
  if (holder.kind === "remove") {
    return `Codex is in use by \`isengard login codex --remove\` (pid ${String(holder.pid)}).`;
  }
  return `Codex is in use by \`isengard login codex\` (pid ${String(holder.pid)}).`;
}

function buildHold(
  owner: CodexHoldOwner,
  self: { pid: number; start: string | null },
  claimedAt: string,
): CodexHold {
  const hold: CodexHold = {
    schemaVersion: CODEX_HOLD_SCHEMA_VERSION,
    pid: self.pid,
    processStart: self.start,
    claimedAt,
    kind: owner.kind,
  };
  if (owner.kind !== "work") return hold;
  const project = basename(owner.project);
  if (project !== "") hold.project = project;
  if (owner.ticket !== undefined && owner.ticket !== "") hold.ticket = owner.ticket;
  return hold;
}

/** Returns the current live Codex holder without taking or modifying anything. */
export function codexHoldHolder(processes: ProcessCheck = realProcesses): CodexHold | undefined {
  return liveHolder(codexHoldStore(), processes);
}

/** Whether `holder` belongs to this process. */
export function isOwnCodexHold(
  holder: CodexHold,
  processes: ProcessCheck = realProcesses,
): boolean {
  const self = processes.self();
  if (holder.pid !== self.pid) return false;
  return holder.processStart === null || self.start === null || holder.processStart === self.start;
}

function attachExitGuards(rawRelease: () => void): () => void {
  let released = false;
  let onInt: (() => void) | undefined;
  const releaseOnce = (): void => {
    if (released) return;
    released = true;
    process.off("exit", onExit);
    process.off("SIGTERM", onTerm);
    process.off("SIGHUP", onHup);
    if (onInt) process.off("SIGINT", onInt);
    rawRelease();
  };
  const onExit = (): void => {
    rawRelease();
  };
  const onSignal = (signal: NodeJS.Signals, code: number) => (): void => {
    // Only exit when no other listener (such as an interactive child runner or project claim) owns this signal.
    if (process.listenerCount(signal) === 1) {
      process.exit(code);
    }
  };
  const onTerm = onSignal("SIGTERM", 143);
  const onHup = onSignal("SIGHUP", 129);
  if (process.listenerCount("SIGINT") === 0) {
    onInt = onSignal("SIGINT", 130);
    process.on("SIGINT", onInt);
  }
  process.on("exit", onExit);
  process.on("SIGTERM", onTerm);
  process.on("SIGHUP", onHup);
  return releaseOnce;
}

/**
 * Tries to take Isengard's Codex hold atomically, replacing a stale hold whose process is gone or reused.
 * Installs process exit and signal cleanup until `handle.release()` is called.
 */
export function tryHoldCodex(owner: CodexHoldOwner, options?: CodexHoldOptions): CodexHoldResult {
  const processes = options?.processes ?? realProcesses;
  const now = options?.now ?? (() => new Date());
  const result = acquireClaim(
    codexHoldStore(),
    processes,
    (self, claimedAt) => buildHold(owner, self, claimedAt),
    now,
    "the Codex hold",
  );
  if (!result.taken) {
    return { taken: false, holder: result.holder, refusal: describeCodexHold(result.holder) };
  }
  const release = attachExitGuards(() => {
    result.handle.release();
  });
  return {
    taken: true,
    tookOver: result.tookOver,
    handle: { hold: result.handle.claim, release },
  };
}

/** Takes Isengard's Codex hold, or throws the refusal naming who holds it. */
export function holdCodex(owner: CodexHoldOwner, options?: CodexHoldOptions): CodexHoldHandle {
  const result = tryHoldCodex(owner, options);
  if (!result.taken) throw new Error(result.refusal);
  return result.handle;
}

/** Ticket work can wait for a quota reading. Other users of the sign-in still cause immediate refusal. */
export async function tryHoldCodexForWork(
  owner: Extract<CodexHoldOwner, { kind: "work" }>,
  options?: CodexHoldOptions,
): Promise<CodexHoldResult> {
  const deadline = performance.now() + CODEX_QUOTA_TIMEOUT_MS;
  let result = tryHoldCodex(owner, options);
  while (!result.taken && result.holder.kind === "quota") {
    const remaining = deadline - performance.now();
    if (remaining <= 0) break;
    await delay(Math.min(50, remaining));
    result = tryHoldCodex(owner, options);
  }
  return result;
}

let signInUse: Promise<unknown> | undefined;

/** Whether this process already has an agent or an app-server using the sign-in under its hold. */
export function codexSignInBusy(): boolean {
  return signInUse !== undefined;
}

/** Keeps all sign-in preparation and use exclusive within the process that owns the hold. */
export async function withCodexSignIn<T>(use: () => Promise<T>): Promise<T> {
  while (signInUse !== undefined) await signInUse.catch(() => undefined);
  const active = Promise.resolve().then(use);
  signInUse = active;
  try {
    return await active;
  } finally {
    signInUse = undefined;
  }
}

/** What an entry point needs to hold Codex for one piece of work on a ticket or a plan. */
export interface CodexWork {
  /** The project's root directory; only its folder name is recorded. */
  readonly cwd: string;
  /** The ticket id, or `<feature>/plan`. */
  readonly ticket: string;
  /** The provider the work runs on: only `codex` is held. */
  readonly provider: string;
  /** The hold the caller already took for this work, as when an answer continues it: then nothing is taken again. */
  readonly held?: CodexHoldHandle | undefined;
  readonly now?: (() => Date) | undefined;
}

/**
 * Takes the Codex hold for work that runs on Codex, or throws the refusal naming who holds it. Returns undefined when
 * there is nothing to release: the work runs on another provider, or the caller holds Codex for it already.
 */
export async function holdCodexForWork(work: CodexWork): Promise<CodexHoldHandle | undefined> {
  if (work.provider !== "codex" || work.held !== undefined) return undefined;
  const result = await tryHoldCodexForWork(
    { kind: "work", project: work.cwd, ticket: work.ticket },
    work.now ? { now: work.now } : undefined,
  );
  if (!result.taken) throw new Error(result.refusal);
  return result.handle;
}

/** Runs the steps after a hold was taken and before the work's own cleanup starts; releases the hold if they throw. */
export async function releaseIfThrows<T>(
  hold: CodexHoldHandle | undefined,
  steps: () => T | Promise<T>,
): Promise<T> {
  try {
    return await steps();
  } catch (error) {
    hold?.release();
    throw error;
  }
}
