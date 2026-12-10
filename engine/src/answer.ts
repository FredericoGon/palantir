import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import type { AgentProvider, SandboxProvider } from "@ai-hero/sandcastle";
import { basename, join } from "node:path";
import { loadConfig } from "./config.ts";
import { git, gitOk } from "./git.ts";
import type { Publisher } from "./publisher.ts";
import type { AgentSettings } from "./roles.ts";
import { preflight, run } from "./session.ts";
import { runningSession } from "./status.ts";
import { appendRecord, openQuestionRecords, RECORD_SCHEMA_VERSION } from "./records.ts";
import { listTickets, parseOpenQuestion, withAnswer } from "./tickets.ts";

export interface AnswerOptions {
  /** The project's root directory. */
  cwd: string;
  /** A ticket id as the records use it: `<feature>/<NN>`. */
  ticket: string;
  text: string;
  /** Record the answer only; start nothing. */
  noResume?: boolean;
  log?: (line: string) => void;
  warn?: (line: string) => void;
  /** Overrides, for tests: passed on to the resumed session. */
  agent?: (role: string, settings: AgentSettings) => AgentProvider;
  sandbox?: SandboxProvider;
  publisher?: Publisher;
}

export interface AnswerResult {
  ticket: string;
  question: number;
  branch: string;
  /** The commit on the ticket branch that holds the answer. */
  commit: string;
  /** Whether a session was started to resume the ticket. */
  resumed: boolean;
}

/** `<feature>/<n>` with the number padded the way ticket ids are. */
function normalizeId(id: string): string {
  const match = id.trim().match(/^(.+)\/(\d+)$/);
  return match ? `${match[1]}/${match[2].padStart(2, "0")}` : id.trim();
}

/**
 * Records an answer under the ticket's open Question, on the ticket branch, in a temporary worktree so the
 * developer's checkout is never touched. Then resumes the ticket in a session of its own, unless told not to,
 * a session is already running, or the session's preconditions fail (the answer stays recorded).
 */
export async function answer(options: AnswerOptions): Promise<AnswerResult> {
  const log = options.log ?? console.log;
  const { cwd } = options;
  const id = normalizeId(options.ticket);
  const text = options.text.trim();
  if (text === "") throw new Error("The answer is empty. Give the answer as text, with --file, or on standard input.");

  const config = loadConfig(cwd);
  const ticket = listTickets(cwd, config).find((t) => t.id === id);
  if (!ticket) throw new Error(`No ticket ${id}. Use <feature>/<NN>, as in the records.`);
  if (!gitOk(cwd, "rev-parse", "--verify", "--quiet", `refs/heads/${ticket.branch}`)) {
    throw new Error(`Ticket ${id} has no branch ${ticket.branch} here, so nothing is waiting for an answer.`);
  }
  const asked = openQuestionRecords(cwd).get(id);
  if (!asked) throw new Error(`Ticket ${id} has no open Question.`);

  let commit: string;
  let number: number;
  let resume = false;
  let hold: string | undefined;
  const worktree = mkdtempSync(join(tmpdir(), `isengard-answer-${basename(cwd)}-`));
  try {
    try {
      git(cwd, "worktree", "add", "--quiet", worktree, ticket.branch);
    } catch (error) {
      throw new Error(
        `Cannot open branch ${ticket.branch} in a temporary worktree (is it checked out somewhere else?): ${(error as Error).message}`,
      );
    }
    const file = join(worktree, ticket.path);
    const current = readFileSync(file, "utf8");
    const open = parseOpenQuestion(current);
    if (!open || open.number !== asked.number) {
      throw new Error(`Ticket ${id} has no open Question on branch ${ticket.branch}; the records and the branch disagree.`);
    }
    const now = new Date();
    writeFileSync(file, withAnswer(current, open.number, text, now.toISOString().slice(0, 10)));
    git(worktree, "add", "--", ticket.path);
    git(worktree, "commit", "--quiet", "-m", `Answer question ${open.number} on ${id}`);
    commit = git(worktree, "rev-parse", "HEAD");
    number = open.number;
    if (options.noResume) hold = undefined;
    else if (runningSession(cwd)?.watch) {
      hold = `A watch is running in this project; it will resume ${id} at its next check.`;
    } else if (runningSession(cwd)) hold = "A session is running in this project, so nothing was started. The next `isengard run` will pick the ticket up.";
    else {
      try {
        preflight(cwd, config.baseBranch);
        resume = true;
      } catch (error) {
        hold = `The answer is recorded but nothing was started: ${(error as Error).message} Then run \`isengard run\` to pick the ticket up.`;
      }
    }
    appendRecord(cwd, {
      schemaVersion: RECORD_SCHEMA_VERSION,
      kind: "answer",
      project: basename(cwd),
      ticket: id,
      question: open.number,
      text,
      answeredAt: now.toISOString(),
      resumed: resume,
    });
    log(`Answered question ${open.number} on ${id}, committed on ${ticket.branch}.`);
    if (hold) log(hold);
    else if (resume) log(`Resuming ${id}.`);
  } finally {
    if (!gitOk(cwd, "worktree", "remove", "--force", worktree)) rmSync(worktree, { recursive: true, force: true });
    gitOk(cwd, "worktree", "prune");
  }
  if (resume) {
    await run({
      cwd,
      dryRun: false,
      only: id,
      log,
      warn: options.warn,
      agent: options.agent,
      sandbox: options.sandbox,
      publisher: options.publisher,
    });
  }
  return { ticket: id, question: number, branch: ticket.branch, commit, resumed: resume };
}
