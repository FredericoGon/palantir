import { loadConfig } from "./config.ts";
import { findReadyTickets, type Ticket } from "./tickets.ts";

export interface RunOptions {
  /** The project's root directory. */
  cwd: string;
  dryRun: boolean;
  log?: (line: string) => void;
  warn?: (line: string) => void;
}

export interface RunResult {
  ready: Ticket[];
}

export async function run(options: RunOptions): Promise<RunResult> {
  const log = options.log ?? console.log;
  const warn = options.warn ?? console.warn;
  const config = loadConfig(options.cwd);
  const { ready, skipped, warnings } = findReadyTickets(options.cwd, config);

  for (const message of warnings) warn(`Warning: ${message}`);
  for (const { ticket, reason } of skipped) log(`Skipping ${ticket.path}: ${reason}`);

  if (ready.length === 0) log("No ready tickets.");
  else log(`Ready tickets:\n${ready.map((t) => `  ${t.path} -> ${t.branch}`).join("\n")}`);

  if (!options.dryRun) {
    throw new Error("Only --dry-run is supported so far");
  }
  return { ready };
}
