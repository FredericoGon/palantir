import {
  liveHolder,
  refusal,
  takeClaim,
  type Claim,
  type ClaimCommand,
  type ClaimHandle,
} from "../core/claim.ts";
import { runningSession } from "../status.ts";
import { claimFileStore, realProcesses } from "./claim-files.ts";

/** The local date and time, as a refusal says when a session started. */
function localTime(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Why the project is held: the claim's holder, or else a session or watch only the live status shows. */
function heldBy(cwd: string): string | undefined {
  const holder = liveHolder(claimFileStore(cwd), realProcesses);
  const status = runningSession(cwd);
  if (holder) return describe(holder, status);
  if (status?.watch) {
    return refusal(
      {
        schemaVersion: 1,
        pid: status.watch.pid,
        processStart: null,
        command: "watch",
        claimedAt: status.watch.startedAt,
      },
      "",
      localTime(status.watch.startedAt),
    );
  }
  if (status?.state === "running") {
    return refusal(
      {
        schemaVersion: 1,
        pid: status.pid,
        processStart: null,
        command: "run",
        claimedAt: status.startedAt,
      },
      `working on ${status.current?.ticket ?? "a ticket"}`,
      localTime(status.startedAt),
    );
  }
  return undefined;
}

function describe(holder: Claim, status: ReturnType<typeof runningSession>): string {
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
  const store = claimFileStore(cwd);
  const result = takeClaim(store, realProcesses, command, () => new Date());
  if (!result.taken) throw new Error(describe(result.holder, runningSession(cwd)));
  const handle = result.handle;
  const other = runningSession(cwd);
  if (other && (other.watch || other.state === "running")) {
    handle.release();
    throw new Error(heldBy(cwd) ?? "A session is running in this project.");
  }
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
    claim: handle.claim,
    release: () => {
      process.off("exit", onExit);
      process.off("SIGTERM", onTerm);
      process.off("SIGHUP", onHup);
      process.off("SIGINT", onInt);
      handle.release();
    },
  };
}

/** The pid of the live claim's holder, for `isengard stop`. */
export function claimHolder(cwd: string): Claim | undefined {
  return liveHolder(claimFileStore(cwd), realProcesses);
}
