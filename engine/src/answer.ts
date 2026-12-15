import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import type { AgentProvider, SandboxProvider } from "@ai-hero/sandcastle";
import { basename, join } from "node:path";
import { loadConfig } from "./config.ts";
import { git, gitOk } from "./git.ts";
import { asPublisher, type PullRequestOpener } from "./publisher.ts";
import type { AgentSettings } from "./roles.ts";
import { preflight, run } from "./session.ts";
import { claimHolder, tryClaimProject } from "./adapters/project-claim.ts";
import type { ClaimHandle } from "./core/claim.ts";
import { appendRecord, openQuestionRecords, RECORD_SCHEMA_VERSION } from "./records.ts";
import { merge } from "./merge.ts";
import { plan } from "./plan.ts";
import { listTickets, normalizeId, parseOpenQuestion, planTicket, withAnswer, type Ticket } from "./tickets.ts";

export interface AnswerOptions {
  /** The project's root directory. */
  cwd: string;
  /** A ticket id as the records use it, `<feature>/<NN>`, or a feature name for the Question on its spec. */
  ticket: string;
  text: string;
  /** Record the answer only; start nothing. */
  noResume?: boolean;
  log?: (line: string) => void;
  warn?: (line: string) => void;
  /** Overrides, for tests: passed on to the resumed session. */
  agent?: (role: string, settings: AgentSettings) => AgentProvider;
  sandbox?: SandboxProvider;
  publisher?: PullRequestOpener;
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

/** Whether the session that resumes the ticket can start now; when not, what to tell the developer. */
function checkResumable(cwd: string, baseBranch: string, role: string, onSpec: boolean): { resume: boolean; hold?: string } {
  try {
    // The merger works on its own branch from `origin`'s base: the developer's checkout may be anywhere.
    if (role !== "merger") preflight(cwd, baseBranch);
    return { resume: true };
  } catch (error) {
    return {
      resume: false,
      hold: `The answer is recorded but nothing was started: ${(error as Error).message}${onSpec ? "" : " Then run `isengard run` to pick the ticket up."}`,
    };
  }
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
  const onSpec = !id.includes("/");
  let ticket: Ticket;
  if (onSpec) {
    if (!/^[^\\]+$/.test(id) || id === "." || id === "..") throw new Error(`"${id}" is not a feature name or a ticket id.`);
    if (!existsSync(join(cwd, ".scratch", id, "spec.md"))) throw new Error(`No ticket ${id} and no spec for a feature of that name.`);
    ticket = planTicket(config, id);
  } else {
    const found = listTickets(cwd, config).find((t) => t.id === id);
    if (!found) throw new Error(`No ticket ${id}. Use <feature>/<NN>, as in the records.`);
    ticket = found;
  }
  const subject = onSpec ? `The spec of ${id}` : `Ticket ${id}`;
  const questionId = ticket.id;
  if (!gitOk(cwd, "rev-parse", "--verify", "--quiet", `refs/heads/${ticket.branch}`)) {
    throw new Error(`${subject} has no branch ${ticket.branch} here, so nothing is waiting for an answer.`);
  }
  const asked = openQuestionRecords(cwd).get(questionId);
  if (!asked) throw new Error(`${subject} has no open Question.`);
  // The resume is settled before the answer is recorded: this process holds the project from here on, or it does not.
  let held: ClaimHandle | undefined;
  let heldByOther: string | undefined;
  if (!options.noResume) {
    const claimed = tryClaimProject(cwd, "answer", log);
    if (claimed.taken) held = claimed.handle;
    else if (onSpec) throw new Error(claimed.refusal);
    else {
      heldByOther =
        claimHolder(cwd)?.command === "watch"
          ? `A watch is running in this project; it will resume ${id} at its next check.`
          : "A session is running in this project, so nothing was started. The next `isengard run` will pick the ticket up.";
    }
  }
  try {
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
      throw new Error(`${subject} has no open Question on branch ${ticket.branch}; the records and the branch disagree.`);
    }
    const now = new Date();
    writeFileSync(file, withAnswer(current, open.number, text, now.toISOString().slice(0, 10), onSpec ? "ready-for-planner" : undefined));
    git(worktree, "add", "--", ticket.path);
    git(worktree, "commit", "--quiet", "-m", `Answer question ${open.number} on ${questionId}`);
    commit = git(worktree, "rev-parse", "HEAD");
    number = open.number;
    if (options.noResume) hold = undefined;
    else if (heldByOther) hold = heldByOther;
    else ({ resume, hold } = checkResumable(cwd, config.baseBranch, asked.role, onSpec));
    appendRecord(cwd, {
      schemaVersion: RECORD_SCHEMA_VERSION,
      kind: "answer",
      project: basename(cwd),
      ticket: questionId,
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
  if (resume && asked.role === "merger") {
    await merge({
      cwd,
      ticket: questionId,
      startedBy: "answer",
      claim: held,
      log,
      warn: options.warn,
      agent: options.agent,
      sandbox: options.sandbox,
      publisher: asPublisher(options.publisher),
    });
  } else if (resume && onSpec) {
    await plan({
      cwd,
      feature: id,
      resume: true,
      startedBy: "answer",
      claim: held,
      log,
      warn: options.warn,
      agent: options.agent,
      sandbox: options.sandbox,
      publisher: options.publisher,
    });
  } else if (resume) {
    await run({
      cwd,
      dryRun: false,
      only: id,
      startedBy: "answer",
      claim: held,
      log,
      warn: options.warn,
      agent: options.agent,
      sandbox: options.sandbox,
      publisher: options.publisher,
    });
  }
  return { ticket: questionId, question: number, branch: ticket.branch, commit, resumed: resume };
  } finally {
    held?.release();
  }
}
