import { claimHolder } from "./adapters/project-claim.ts";

export interface StopOptions {
  /** The project's root directory. */
  cwd: string;
  /** Stops at once (two SIGINTs) instead of after the current ticket (one). */
  now?: boolean;
  log?: (line: string) => void;
}

export interface StopResult {
  /** The pid signalled, or null when nothing was alive. */
  pid: number | null;
  target: "watch" | "session" | null;
}

/**
 * Signals the process holding the project's claim, a watch or a session: one SIGINT to stop after the current
 * ticket, two with `now`. Returns without waiting; with nothing alive it says so.
 */
export async function stop(options: StopOptions): Promise<StopResult> {
  const log = options.log ?? console.log;
  const holder = claimHolder(options.cwd);
  const target = holder ? (holder.command === "watch" ? "watch" : "session") : null;
  const pid = holder?.pid;
  if (!target || pid === undefined) {
    log("Nothing is running in this project.");
    return { pid: null, target: null };
  }
  const times = options.now ? 2 : 1;
  for (let i = 0; i < times; i++) {
    // Signals sent back to back can coalesce into one, so give the target time to take each.
    if (i > 0) await new Promise((resolve) => setTimeout(resolve, 300));
    try {
      process.kill(pid, "SIGINT");
    } catch (error) {
      // The first signal already ended it, as it does a run that has not started a ticket.
      if (i === 0 || (error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  }
  log(
    options.now
      ? `Signalled the ${target} (pid ${pid}) twice: it stops at once.`
      : `Signalled the ${target} (pid ${pid}) once: it stops after the current ticket.`,
  );
  return { pid, target };
}
