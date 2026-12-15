import {
  liveHolder,
  refusal,
  takeClaim,
  type Claim,
  type ClaimCommand,
  type ClaimHandle,
} from "../core/claim.ts";
import { readStatus } from "../status.ts";
import { claimFileStore, realProcesses } from "./claim-files.ts";

/** The local date and time, as a refusal says when a session started. */
function localTime(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Why the project is held: the live claim's holder, or undefined when it is free. */
function heldBy(cwd: string): string | undefined {
  const holder = liveHolder(claimFileStore(cwd), realProcesses);
  return holder ? describe(holder, readStatus(cwd)) : undefined;
}

function describe(holder: Claim, status: ReturnType<typeof readStatus>): string {
  const working =
    status?.pid === holder.pid && status.state === "running" ? status.current?.ticket : undefined;
  return refusal(
    holder,
    working ? `working on ${working}` : "no ticket started yet",
    localTime(holder.claimedAt),
  );
}

/** Throws the refusal when a session or watch holds the project; takes and changes nothing. */
export function refuseIfHeld(cwd: string): void {
  const why = heldBy(cwd);
  if (why) throw new Error(why);
}

/**
 * Claims the project for this process, or throws the refusal naming who holds it. The claim is given up when the
 * returned handle is released, and also when the process ends.
 */
export function claimProject(
  cwd: string,
  command: ClaimCommand,
  log: (line: string) => void,
): ClaimHandle {
  const result = tryClaimProject(cwd, command, log);
  if (!result.taken) throw new Error(result.refusal);
  return result.handle;
}

/** `claimProject`, but a project that is held gives back the refusal instead of throwing it. */
export function tryClaimProject(
  cwd: string,
  command: ClaimCommand,
  log: (line: string) => void,
): { taken: true; handle: ClaimHandle } | { taken: false; refusal: string } {
  const store = claimFileStore(cwd);
  const result = takeClaim(store, realProcesses, command, () => new Date());
  if (!result.taken) return { taken: false, refusal: describe(result.holder, readStatus(cwd)) };
  const handle = result.handle;
  if (result.takeover) log(result.takeover);
  const onExit = () => {
    handle.release();
  };
  const onSignal = (code: number) => () => {
    handle.release();
    process.exit(code);
  };
  const onTerm = onSignal(143);
  const onHup = onSignal(129);
  const onInterrupt = onSignal(130);
  const onInt = () => {
    // Only until something else handles Ctrl-C, such as the provider question or the session's own stop.
    if (process.listenerCount("SIGINT") === 1) onInterrupt();
  };
  process.on("exit", onExit);
  process.on("SIGTERM", onTerm);
  process.on("SIGHUP", onHup);
  process.on("SIGINT", onInt);
  return {
    taken: true,
    handle: {
      claim: handle.claim,
      release: () => {
        process.off("exit", onExit);
        process.off("SIGTERM", onTerm);
        process.off("SIGHUP", onHup);
        process.off("SIGINT", onInt);
        handle.release();
      },
    },
  };
}

/** The pid of the live claim's holder, for `isengard stop`. */
export function claimHolder(cwd: string): Claim | undefined {
  return liveHolder(claimFileStore(cwd), realProcesses);
}

/**
 * Runs `work` under the project's claim: the one the caller already holds (`alreadyHeld`), or else a claim taken here and given up
 * afterwards, however `work` ends.
 */
export async function underClaim<T>(
  cwd: string,
  command: ClaimCommand,
  log: (line: string) => void,
  alreadyHeld: boolean,
  work: () => Promise<T>,
): Promise<T> {
  if (alreadyHeld) return work();
  const own = claimProject(cwd, command, log);
  try {
    return await work();
  } finally {
    own.release();
  }
}
