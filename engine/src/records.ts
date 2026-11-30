import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const RECORD_SCHEMA_VERSION = 1;
export const RECORDS_DIR = ".isengard";
export const RECORDS_FILE = "runs.jsonl";

export interface Tokens {
  input: number | null;
  output: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
}

export const UNKNOWN_TOKENS: Tokens = { input: null, output: null, cacheRead: null, cacheWrite: null };

export interface RunRecord {
  schemaVersion: typeof RECORD_SCHEMA_VERSION;
  project: string;
  ticket: string;
  ticketPath: string;
  role: string;
  provider: string | null;
  model: string | null;
  startedAt: string;
  endedAt: string;
  outcome: "done" | "blocked" | "no-commits" | "failed";
  tokens: Tokens;
  branch: string;
  commits: string[];
  pullRequest: string | null;
}

/** Sandcastle's per-iteration usage figures, added up; unknown when no iteration reported any. */
export function sumUsage(
  iterations: readonly {
    usage?: {
      inputTokens: number;
      outputTokens: number;
      cacheReadInputTokens: number;
      cacheCreationInputTokens: number;
    };
  }[],
): Tokens {
  const reported = iterations.flatMap((i) => (i.usage ? [i.usage] : []));
  if (reported.length === 0) return { ...UNKNOWN_TOKENS };
  const add = (pick: (u: (typeof reported)[number]) => number) => reported.reduce((n, u) => n + pick(u), 0);
  return {
    input: add((u) => u.inputTokens),
    output: add((u) => u.outputTokens),
    cacheRead: add((u) => u.cacheReadInputTokens),
    cacheWrite: add((u) => u.cacheCreationInputTokens),
  };
}

/** Appends one record to the project's run log, creating the folder and its own ignore file first. */
export function appendRecord(projectDir: string, record: RunRecord): void {
  const dir = join(projectDir, RECORDS_DIR);
  mkdirSync(dir, { recursive: true });
  const ignore = join(dir, ".gitignore");
  if (!existsSync(ignore)) writeFileSync(ignore, `/${RECORDS_FILE}\n/.gitignore\n`);
  appendFileSync(join(dir, RECORDS_FILE), `${JSON.stringify(record)}\n`);
}
