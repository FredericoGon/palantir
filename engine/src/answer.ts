import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { loadConfig } from "./config.ts";
import { git, gitOk } from "./git.ts";
import { appendRecord, openQuestionRecords, RECORD_SCHEMA_VERSION } from "./records.ts";
import { listTickets, parseOpenQuestion, withAnswer } from "./tickets.ts";

export interface AnswerOptions {
  /** The project's root directory. */
  cwd: string;
  /** A ticket id as the records use it: `<feature>/<NN>`. */
  ticket: string;
  text: string;
  /** Record the answer only. Resuming is not built yet, so the answer is always recorded only. */
  noResume?: boolean;
  log?: (line: string) => void;
}

export interface AnswerResult {
  ticket: string;
  question: number;
  branch: string;
  /** The commit on the ticket branch that holds the answer. */
  commit: string;
  resumed: boolean;
}

/** `<feature>/<n>` with the number padded the way ticket ids are. */
function normalizeId(id: string): string {
  const match = id.trim().match(/^(.+)\/(\d+)$/);
  return match ? `${match[1]}/${match[2].padStart(2, "0")}` : id.trim();
}

/**
 * Records an answer under the ticket's open Question, on the ticket branch, in a temporary worktree so the
 * developer's checkout is never touched.
 */
export function answer(options: AnswerOptions): AnswerResult {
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
    const commit = git(worktree, "rev-parse", "HEAD");
    appendRecord(cwd, {
      schemaVersion: RECORD_SCHEMA_VERSION,
      kind: "answer",
      project: basename(cwd),
      ticket: id,
      question: open.number,
      text,
      answeredAt: now.toISOString(),
      resumed: false,
    });
    log(`Answered question ${open.number} on ${id}, committed on ${ticket.branch}.`);
    return { ticket: id, question: open.number, branch: ticket.branch, commit, resumed: false };
  } finally {
    if (!gitOk(cwd, "worktree", "remove", "--force", worktree)) rmSync(worktree, { recursive: true, force: true });
    gitOk(cwd, "worktree", "prune");
  }
}
