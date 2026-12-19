export const CLAIM_SCHEMA_VERSION = 1;

export type ClaimCommand = "run" | "plan" | "merge" | "watch" | "answer" | "fix";

/** What the claim file holds: who took the project and when. No paths, hostnames or user names. */
export interface Claim {
  schemaVersion: typeof CLAIM_SCHEMA_VERSION;
  pid: number;
  /** When the process started, as the process check writes it; null when it could not be read. */
  processStart: string | null;
  command: ClaimCommand;
  claimedAt: string;
}

/** What the project's claim file holds right now. `claim` is undefined when the text is not a claim. */
export interface StoredClaim {
  raw: string;
  claim: Claim | undefined;
}

/** Where the claim lives. Writes are complete or absent, and never rewrite a claim. */
export interface ClaimStore {
  /** Creates the claim only when none exists; false when one does. */
  create(claim: Claim): boolean;
  read(): StoredClaim | undefined;
  /**
   * Replaces the stored claim, only while it still holds `expectedRaw`, so that of several commands finding the same
   * stale claim exactly one succeeds. "changed" means the claim is no longer the one seen.
   */
  replace(expectedRaw: string, claim: Claim): "replaced" | "changed";
  /** Removes the stored claim when it is this one; another's is left alone. */
  removeIfSame(claim: Claim): void;
}

export type ProcessState = { state: "gone" } | { state: "alive"; start: string | null };

export interface ProcessCheck {
  inspect(pid: number): ProcessState;
  /** This process's id and its start time as `inspect` would give it. */
  self(): { pid: number; start: string | null };
}

/** A claim is stale when its process is gone, or when that id now belongs to a process that started at another time. */
export function isStale(stored: StoredClaim, processes: ProcessCheck): boolean {
  const claim = stored.claim;
  if (!claim) return true;
  const state = processes.inspect(claim.pid);
  if (state.state === "gone") return true;
  return state.start !== null && claim.processStart !== null && state.start !== claim.processStart;
}

export interface ClaimHandle {
  claim: Claim;
  /** Gives the claim up; harmless when called again. */
  release(): void;
}

export type ClaimResult =
  | { taken: true; handle: ClaimHandle; takeover: string | undefined }
  | { taken: false; holder: Claim };

const ATTEMPTS = 20;

/** Takes the project's claim, replacing a stale one. `takeover` is the line to print when a stale claim was replaced. */
export function takeClaim(
  store: ClaimStore,
  processes: ProcessCheck,
  command: ClaimCommand,
  now: () => Date,
): ClaimResult {
  const self = processes.self();
  const mine: Claim = {
    schemaVersion: CLAIM_SCHEMA_VERSION,
    pid: self.pid,
    processStart: self.start,
    command,
    claimedAt: now().toISOString(),
  };
  const handle: ClaimHandle = {
    claim: mine,
    release: () => {
      store.removeIfSame(mine);
    },
  };
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    if (store.create(mine)) return { taken: true, handle, takeover: undefined };
    const current = store.read();
    if (!current) continue;
    if (current.claim && !isStale(current, processes))
      return { taken: false, holder: current.claim };
    if (store.replace(current.raw, mine) === "replaced")
      return { taken: true, handle, takeover: takeoverLine(current.claim) };
  }
  throw new Error("Could not take the project's claim: it kept changing. Run the command again.");
}

function takeoverLine(stale: Claim | undefined): string {
  const who = stale ? ` (pid ${String(stale.pid)}, isengard ${stale.command})` : "";
  return `The last session${who} ended without finishing; carrying on.`;
}

/** Whether a live claim is held, without taking or changing anything. */
export function liveHolder(store: ClaimStore, processes: ProcessCheck): Claim | undefined {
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
