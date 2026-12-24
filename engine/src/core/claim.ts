export const CLAIM_SCHEMA_VERSION = 1;

export type ClaimCommand = "run" | "plan" | "merge" | "watch" | "answer" | "fix";

/** Minimum process identity any atomic claim or hold file records. */
export interface OwnedRecord {
  pid: number;
  /** When the process started, as the process check writes it; null when it could not be read. */
  processStart: string | null;
  claimedAt: string;
}

/** What the claim file holds: who took the project and when. No paths, hostnames or user names. */
export interface Claim extends OwnedRecord {
  schemaVersion: typeof CLAIM_SCHEMA_VERSION;
  command: ClaimCommand;
}

/** What a claim or hold file holds right now. `claim` is undefined when the text cannot be parsed. */
export interface StoredRecord<T> {
  raw: string;
  claim: T | undefined;
}

/** What the project's claim file holds right now. `claim` is undefined when the text is not a claim. */
export type StoredClaim = StoredRecord<Claim>;

/** Where a process-owned claim or hold lives. Writes are complete or absent, and never rewrite in place. */
export interface AtomicStore<T extends OwnedRecord> {
  /** Creates the record only when none exists; false when one does. */
  create(claim: T): boolean;
  read(): StoredRecord<T> | undefined;
  /**
   * Replaces the stored record, only while it still holds `expectedRaw`, so that of several commands finding the same
   * stale record exactly one succeeds. "changed" means the record is no longer the one seen.
   */
  replace(expectedRaw: string, claim: T): "replaced" | "changed";
  /** Removes the stored record when it is this one; another's is left alone. */
  removeIfSame(claim: T): void;
}

/** Where the claim lives. Writes are complete or absent, and never rewrite a claim. */
export type ClaimStore = AtomicStore<Claim>;

export type ProcessState = { state: "gone" } | { state: "alive"; start: string | null };

export interface ProcessCheck {
  inspect(pid: number): ProcessState;
  /** This process's id and its start time as `inspect` would give it. */
  self(): { pid: number; start: string | null };
}

/** A claim is stale when its process is gone, or when that id now belongs to a process that started at another time. */
export function isStale<T extends OwnedRecord>(
  stored: StoredRecord<T>,
  processes: ProcessCheck,
): boolean {
  const claim = stored.claim;
  if (!claim) return true;
  const state = processes.inspect(claim.pid);
  if (state.state === "gone") return true;
  return state.start !== null && claim.processStart !== null && state.start !== claim.processStart;
}

export interface RecordHandle<T extends OwnedRecord> {
  claim: T;
  /** Gives the claim up; harmless when called again. */
  release(): void;
}

export type ClaimHandle = RecordHandle<Claim>;

export type AcquireResult<T extends OwnedRecord> =
  | { taken: true; handle: RecordHandle<T>; stale: T | undefined; tookOver: boolean }
  | { taken: false; holder: T };

export type ClaimResult =
  | { taken: true; handle: ClaimHandle; takeover: string | undefined }
  | { taken: false; holder: Claim };

const ATTEMPTS = 20;

/** Takes an atomic process-owned record, replacing a stale one when its process is gone or reused. */
export function acquireClaim<T extends OwnedRecord>(
  store: AtomicStore<T>,
  processes: ProcessCheck,
  build: (self: { pid: number; start: string | null }, claimedAt: string) => T,
  now: () => Date,
  what = "the claim",
): AcquireResult<T> {
  const self = processes.self();
  const mine = build(self, now().toISOString());
  const handle: RecordHandle<T> = {
    claim: mine,
    release: () => {
      store.removeIfSame(mine);
    },
  };
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    if (store.create(mine)) return { taken: true, handle, stale: undefined, tookOver: false };
    const current = store.read();
    if (!current) continue;
    if (current.claim && !isStale(current, processes))
      return { taken: false, holder: current.claim };
    if (store.replace(current.raw, mine) === "replaced")
      return { taken: true, handle, stale: current.claim, tookOver: true };
  }
  throw new Error(`Could not take ${what}: it kept changing. Run the command again.`);
}

/** Takes the project's claim, replacing a stale one. `takeover` is the line to print when a stale claim was replaced. */
export function takeClaim(
  store: ClaimStore,
  processes: ProcessCheck,
  command: ClaimCommand,
  now: () => Date,
): ClaimResult {
  const result = acquireClaim<Claim>(
    store,
    processes,
    (self, claimedAt) => ({
      schemaVersion: CLAIM_SCHEMA_VERSION,
      pid: self.pid,
      processStart: self.start,
      command,
      claimedAt,
    }),
    now,
    "the project's claim",
  );
  if (!result.taken) return result;
  return {
    taken: true,
    handle: result.handle,
    takeover: result.tookOver ? takeoverLine(result.stale) : undefined,
  };
}

function takeoverLine(stale: Claim | undefined): string {
  const who = stale ? ` (pid ${String(stale.pid)}, isengard ${stale.command})` : "";
  return `The last session${who} ended without finishing; carrying on.`;
}

/** Whether a live claim is held, without taking or changing anything. */
export function liveHolder<T extends OwnedRecord>(
  store: AtomicStore<T>,
  processes: ProcessCheck,
): T | undefined {
  const current = store.read();
  return current?.claim && !isStale(current, processes) ? current.claim : undefined;
}

/** The refusal a command gives when another holds the project. `what` is the ticket at work, or says none has started. */
export function refusal(holder: Claim, what: string, since: string): string {
  if (holder.command === "watch") {
    return `A watch is running in this project (pid ${String(holder.pid)}, since ${since}). Stop it with \`isengard stop\` first.`;
  }
  return `A session is running in this project (pid ${String(holder.pid)}, isengard ${holder.command}, since ${since}, ${what}). Wait for it or run \`isengard stop\`.`;
}
