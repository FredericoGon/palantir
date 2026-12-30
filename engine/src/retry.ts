import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { deleteRemoteBranch, dropBranch, localBranchExists, newestFailedRef } from "./adapters/branches.ts";
import { loadFeatureConfig } from "./adapters/feature-config.ts";
import { featureOfTicketId } from "./core/feature-branch.ts";
import { specPath } from "./core/ticket-paths.ts";
import { tickets, type TicketEntry } from "./overview.ts";
import { realProcesses } from "./adapters/claim-files.ts";
import { appendRecord, lastTicketRecords, RECORD_SCHEMA_VERSION } from "./records.ts";
import { BASE_WORKTREE } from "./watch.ts";
import { readStatus } from "./status.ts";
import { listTickets, normalizeId } from "./tickets.ts";

export interface RetryOptions {
  /** The project's root directory. */
  cwd: string;
  /** A ticket id as the records use it: `<feature>/<NN>`. */
  ticket: string;
  log?: (line: string) => void;
}

/**
 * Appends a `retry` record, which lifts the watch's skip of a ticket whose last attempt needed a human. Works
 * whether or not a watch is running. For a kept branch or a crashed analysis answer it first moves the branch's
 * commits to a failed-branch ref and removes the branch and its worktrees, then deletes the branch from `origin` too when it was
 * pushed. The record is appended once the branches are gone; a failed remote delete throws before the record, with
 * the commits safe in the failed-branch ref. Every other state's branch is left alone.
 */
export function retry(options: RetryOptions): { ticket: string } {
  const log = options.log ?? console.log;
  const { cwd } = options;
  const id = normalizeId(options.ticket);
  const { config } = loadFeatureConfig(cwd, { named: featureOfTicketId(id), fromWatch: true });
  const base = join(cwd, BASE_WORKTREE);
  const dirs = [cwd, ...(existsSync(base) ? [base] : [])];
  const feature = id.match(/^(.+)\/plan$/)?.[1];
  const known =
    (feature !== undefined && dirs.some((dir) => existsSync(join(dir, specPath(config.ticketsDir, feature))))) ||
    dirs.some((dir) => listTickets(dir, config).some((t) => t.id === id));
  if (!known) throw new Error(`No ticket ${id}. Use <feature>/<NN> or <feature>/plan, as in the records.`);
  const overview = tickets({ cwd, includeEstimates: false });
  const kept = keptBranchForRetry(cwd, id, overview);
  let startedOver: string | undefined;
  if (kept) {
    refuseWhileWorkedOn(cwd, id);
    const baseRef = overview.source === "origin" ? `origin/${config.baseBranch}` : config.baseBranch;
    startedOver = startOver(cwd, id, kept, baseRef);
  }
  appendRecord(cwd, {
    schemaVersion: RECORD_SCHEMA_VERSION,
    kind: "retry",
    project: basename(cwd),
    ticket: id,
    when: new Date().toISOString(),
  });
  if (startedOver) log(startedOver);
  else log(`Recorded a retry of ${id}. The next watch check, or the next \`isengard run\`, may start it.`);
  return { ticket: id };
}

function keptBranchForRetry(cwd: string, id: string, overview: ReturnType<typeof tickets>): TicketEntry | undefined {
  const entry = overview.features.flatMap((f) => f.tickets).find((t) => t.id === id);
  if (entry?.state === "branch-kept") return entry;
  if (entry?.state !== "answered") return undefined;
  const last = lastTicketRecords(cwd).get(id);
  return last?.outcome === "failed" && last.analysisQuestion !== undefined ? entry : undefined;
}

/** Throws when a live session or watch is working on the ticket; an ended or stale status never blocks. */
function refuseWhileWorkedOn(cwd: string, id: string): void {
  const status = readStatus(cwd);
  if (status?.state !== "running" || status.current?.ticket !== id) return;
  if (realProcesses.inspect(status.pid).state !== "alive") return;
  throw new Error(`${id} is being worked on by a running session; stop it first or wait.`);
}

/** Moves a kept branch's commits to a failed-branch ref, removes the branch and its remote copy, and says what was done. */
function startOver(
  cwd: string,
  id: string,
  kept: { branch: string; commitsAhead: number | null },
  baseBranch: string,
): string {
  const hadLocal = localBranchExists(cwd, kept.branch);
  const backup = dropBranch(cwd, kept.branch, baseBranch, new Date());
  const n = kept.commitsAhead;
  const commits = n === null ? "its commits are" : n === 1 ? "its 1 commit is" : `its ${String(n)} commits are`;
  const earlier = hadLocal ? undefined : newestFailedRef(cwd, kept.branch);
  let message: string;
  if (backup) message = `Started ${id} over: ${commits} kept in \`${backup}\`.`;
  else if (hadLocal) message = `Started ${id} over: removed its branch, which held no commits.`;
  else if (earlier) message = `Started ${id} over: its commits are kept in \`${earlier}\`.`;
  else message = `Started ${id} over: it had no local branch.`;
  if (deleteRemoteBranch(cwd, kept.branch)) message = `${message.replace(/\.$/, "")}; removed the remote branch too.`;
  return message;
}
