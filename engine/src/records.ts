import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const RECORD_SCHEMA_VERSION = 4;
export const RECORDS_DIR = ".isengard";
export const RECORDS_FILE = "runs.jsonl";

export interface Tokens {
  input: number | null;
  output: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
}

export const UNKNOWN_TOKENS: Tokens = { input: null, output: null, cacheRead: null, cacheWrite: null };

/** How a ticket's pipeline ended: the ticket's own outcome. */
/** `ready-for-human`: the work is finished but a human check remains, so a draft pull request was opened. */
export type TicketOutcome = "done" | "ready-for-human" | "blocked" | "no-commits" | "failed" | "asked";

/** How one run ended: it committed, it ended without committing, it failed, or it asked a Question. Never a ticket outcome. */
export type RunOutcome = "committed" | "no-commits" | "failed" | "asked";

/** How a run started: `new` on a fresh branch, `resumed` in the asking run's agent session, `fresh` as that role again without it. */
export type RunStart = "new" | "resumed" | "fresh";

export type RetroOutcome = "done" | "skipped" | "failed";
export type FindingKind = "project-lesson" | "role-lesson" | "setup-issue";

/** What a run's retro did. Its commits and tokens are kept apart from the run's. */
export interface RetroRecord {
  outcome: RetroOutcome;
  /** Why the retro was skipped or failed. */
  reason?: string;
  tokens: Tokens;
  commits: string[];
  findings: { kind: FindingKind; summary: string }[];
}

/** One per run, appended as soon as the run ends. `outcome` is how the run itself ended, not the ticket. */
export interface RunRecord {
  schemaVersion: typeof RECORD_SCHEMA_VERSION;
  kind: "run";
  session: string;
  project: string;
  ticket: string;
  ticketPath: string;
  role: string;
  provider: string | null;
  model: string | null;
  startedAt: string;
  endedAt: string;
  outcome: RunOutcome;
  /** The number of the Question the run asked, when its outcome is `asked`. */
  question?: number;
  start: RunStart;
  /** Why the run started `fresh` instead of resuming. */
  startReason?: string;
  /** The agent session the run used, when the provider reported one. */
  agentSession?: string;
  tokens: Tokens;
  branch: string;
  commits: string[];
  retro: RetroRecord;
}

/** One per ticket per session, appended once the ticket's pipeline ends, after its run records. */
export interface TicketRecord {
  schemaVersion: typeof RECORD_SCHEMA_VERSION;
  kind: "ticket";
  session: string;
  project: string;
  ticket: string;
  ticketPath: string;
  branch: string;
  endedAt: string;
  outcome: TicketOutcome;
  pullRequest: string | null;
  /** The Question the pipeline stopped on, when the outcome is `asked`. */
  question?: { number: number; text: string; role: string };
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

const IGNORE_CONTENT = "*\n";

/** Creates the folder and its own ignore file, which hides everything in it from git. */
export function ensureRecordsDir(projectDir: string): string {
  const dir = join(projectDir, RECORDS_DIR);
  mkdirSync(dir, { recursive: true });
  const ignore = join(dir, ".gitignore");
  let current: string | undefined;
  try {
    current = readFileSync(ignore, "utf8");
  } catch {
    current = undefined;
  }
  if (current !== IGNORE_CONTENT) writeFileSync(ignore, IGNORE_CONTENT);
  return dir;
}

/** One per answer given to a Question. It closes that Question: a Question is open until an answer record names it. */
export interface AnswerRecord {
  schemaVersion: typeof RECORD_SCHEMA_VERSION;
  kind: "answer";
  project: string;
  ticket: string;
  /** The number of the Question answered. */
  question: number;
  text: string;
  answeredAt: string;
  /** Whether answering started a resume. */
  resumed: boolean;
}

/** Appends one record to the project's run log, creating the folder and its own ignore file first. */
export function appendRecord(projectDir: string, record: RunRecord | TicketRecord | AnswerRecord): void {
  appendFileSync(join(ensureRecordsDir(projectDir), RECORDS_FILE), `${JSON.stringify(record)}\n`);
}

/** Each ticket's outcome in its latest ticket record, by ticket id. Lines that can't be read are ignored. */
export function lastTicketOutcomes(projectDir: string): Map<string, string> {
  const outcomes = new Map<string, string>();
  let text: string;
  try {
    text = readFileSync(join(projectDir, RECORDS_DIR, RECORDS_FILE), "utf8");
  } catch {
    return outcomes;
  }
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const record = JSON.parse(line);
      if (record?.kind === "ticket" && typeof record.ticket === "string") outcomes.set(record.ticket, record.outcome);
    } catch {
      // A torn or foreign line says nothing about a ticket.
    }
  }
  return outcomes;
}

/**
 * The Question each ticket has open, by ticket id: an `asked` ticket record with no later `answer` record for the
 * same ticket and number. Lines that can't be read are ignored.
 */
export function openQuestionRecords(projectDir: string): Map<string, { number: number; text: string; role: string }> {
  const open = new Map<string, { number: number; text: string; role: string }>();
  let text: string;
  try {
    text = readFileSync(join(projectDir, RECORDS_DIR, RECORDS_FILE), "utf8");
  } catch {
    return open;
  }
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const record = JSON.parse(line);
      if (typeof record?.ticket !== "string") continue;
      if (record.kind === "ticket" && record.outcome === "asked" && record.question) {
        open.set(record.ticket, record.question);
      } else if (record.kind === "answer" && open.get(record.ticket)?.number === record.question) {
        open.delete(record.ticket);
      }
    } catch {
      // A torn or foreign line says nothing about a Question.
    }
  }
  return open;
}

/** The role and agent session of a ticket's latest run record that asked a Question. */
export function lastAskedRun(
  projectDir: string,
  ticketId: string,
): { role: string; question?: number; agentSession?: string } | undefined {
  let text: string;
  try {
    text = readFileSync(join(projectDir, RECORDS_DIR, RECORDS_FILE), "utf8");
  } catch {
    return undefined;
  }
  let found: { role: string; question?: number; agentSession?: string } | undefined;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      if (r?.kind === "run" && r.ticket === ticketId && r.outcome === "asked" && typeof r.role === "string") {
        found = { role: r.role, question: r.question, agentSession: r.agentSession };
      }
    } catch {
      // A torn or foreign line says nothing about a run.
    }
  }
  return found;
}
