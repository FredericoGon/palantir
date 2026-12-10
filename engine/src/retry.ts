import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { loadConfig } from "./config.ts";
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
 * Appends a `retry` record, which lifts the watch's skip of a ticket whose last attempt needed a human. Changes
 * nothing else, and works whether or not a watch is running.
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
  appendRecord(cwd, {
    schemaVersion: RECORD_SCHEMA_VERSION,
    kind: "retry",
    project: basename(cwd),
    ticket: id,
    when: new Date().toISOString(),
  });
  log(`Recorded a retry of ${id}. The next watch check, or the next \`isengard run\`, may start it.`);
  return { ticket: id };
}
