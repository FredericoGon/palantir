import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { deleteRemoteBranch, dropBranch } from "./adapters/branches.ts";
import { loadConfig } from "./config.ts";
import { tickets } from "./overview.ts";
import { appendRecord, RECORD_SCHEMA_VERSION } from "./records.ts";
import { BASE_WORKTREE } from "./watch.ts";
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
 * whether or not a watch is running. On a `branch-kept` ticket it first moves the branch's commits to a
 * failed-branch ref and removes the branch and its worktrees, then deletes the branch from `origin` too when it was
 * pushed. The record is appended once the branches are gone; a failed remote delete throws before the record, with
 * the commits safe in the failed-branch ref. Every other state's branch is left alone.
 */
export function retry(options: RetryOptions): { ticket: string } {
  const log = options.log ?? console.log;
  const { cwd } = options;
  const id = normalizeId(options.ticket);
  const config = loadConfig(cwd);
  const base = join(cwd, BASE_WORKTREE);
  const feature = id.match(/^(.+)\/plan$/)?.[1];
  const known =
    (feature !== undefined && existsSync(join(cwd, ".scratch", feature, "spec.md"))) ||
    [cwd, ...(existsSync(base) ? [base] : [])].some((dir) => listTickets(dir, config).some((t) => t.id === id));
  if (!known) throw new Error(`No ticket ${id}. Use <feature>/<NN> or <feature>/plan, as in the records.`);
  const kept = tickets({ cwd }).features.flatMap((f) => f.tickets).find((t) => t.id === id && t.state === "branch-kept");
  let startedOver: string | undefined;
  if (kept) {
    const backup = dropBranch(cwd, kept.branch, config.baseBranch, new Date());
    const commits = kept.commitsAhead === null ? "its" : `its ${String(kept.commitsAhead)}`;
    startedOver = backup
      ? `Started ${id} over: ${commits} commits are kept in \`${backup}\`.`
      : `Started ${id} over: removed its branch, which held no commits.`;
    if (deleteRemoteBranch(cwd, kept.branch)) startedOver = `${startedOver.replace(/\.$/, "")}; removed the remote branch too.`;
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
