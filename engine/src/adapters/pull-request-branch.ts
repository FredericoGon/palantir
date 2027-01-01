import type { AgentProvider, createSandbox } from "@ai-hero/sandcastle";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { classifyFailure } from "../core/failure.ts";
import type { MergeQuestionStart } from "../core/merge-check.ts";
import { git, gitOk } from "../git.ts";
import type { OpenPullRequest } from "../publisher.ts";
import { lastAnswerRecord, type RunStart } from "../records.ts";
import type { Ticket } from "../tickets.ts";
import { UnreadableCommitsError } from "./commits.ts";
import type { FailureSignals } from "./run-failure.ts";

type Sandbox = Awaited<ReturnType<typeof createSandbox>>;

/** The worktrees of the repository, each with the branch it has checked out (when it has one). */
export function worktrees(cwd: string): { path: string; branch?: string | undefined }[] {
  const found: { path: string; branch?: string | undefined }[] = [];
  for (const block of git(cwd, "worktree", "list", "--porcelain").split("\n\n")) {
    const path = /^worktree (.+)$/m.exec(block)?.[1];
    if (!path) continue;
    found.push({ path, branch: /^branch refs\/heads\/(.+)$/m.exec(block)?.[1] });
  }
  return found;
}

export const isSandcastleWorktree = (path: string): boolean =>
  path.includes("/.sandcastle/worktrees/");

/** Rule 3, first part: the ticket's branch has an open pull request. */
export function noPullRequestRefusal(
  ticket: Ticket,
  pr: OpenPullRequest | null,
): string | undefined {
  return pr ? undefined : `${ticket.id} has no open pull request for branch ${ticket.branch}.`;
}

/** Rule 3, second part: the ticket's branch is on origin. */
export function notOnOriginRefusal(cwd: string, ticket: Ticket): string | undefined {
  return gitOk(cwd, "rev-parse", "--verify", "--quiet", `origin/${ticket.branch}`)
    ? undefined
    : `Branch ${ticket.branch} is not on origin.`;
}

/** Rule 3, third part: origin's branch is at the pull request's head. */
export function originNotAtHeadRefusal(
  cwd: string,
  ticket: Ticket,
  pr: OpenPullRequest,
): string | undefined {
  if (git(cwd, "rev-parse", `origin/${ticket.branch}`) === pr.head) return undefined;
  return `origin/${ticket.branch} is not at the pull request's head ${pr.head}; try again in a moment.`;
}

/**
 * Rule 4: the local branch has no commits origin lacks. When `resuming`, the role's own unpushed commits (its Question
 * and its answer) are allowed, if origin's branch is still part of the local one. `who` names the command and the asking role, for the messages.
 */
export function unpushedCommitsRefusal(
  cwd: string,
  ticket: Ticket,
  resuming: boolean,
  who: { command: string; role: string; mergerResume?: MergerQuestionAnswer | undefined },
): string | undefined {
  const { branch } = ticket;
  const remoteBranch = `origin/${branch}`;
  const hasLocal = gitOk(cwd, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`);
  if (!hasLocal || git(cwd, "rev-list", "--count", `${remoteBranch}..refs/heads/${branch}`) === "0")
    return undefined;
  const unpushed = `The local branch ${branch} has commits that origin's doesn't. Push them or delete the branch, then ${who.command} again.`;
  if (!resuming) return unpushed;
  if (!gitOk(cwd, "merge-base", "--is-ancestor", remoteBranch, `refs/heads/${branch}`)) {
    return `The local branch ${branch} and origin's have diverged since the ${who.role} asked. Delete the local branch, then ${who.command} again.`;
  }
  if (who.role === "merger" && !hasOnlyMergerQuestion(cwd, ticket, who.mergerResume))
    return unpushed;
  return undefined;
}

interface MergerQuestionAnswer {
  readonly question: number;
  readonly mergeQuestion?: MergeQuestionStart;
}

/** Older Questions have no recorded head and can only have ticket edits past origin. */
function hasOnlyMergerQuestion(
  cwd: string,
  ticket: Ticket,
  resume?: MergerQuestionAnswer,
): boolean {
  const remoteHead = git(cwd, "rev-parse", `origin/${ticket.branch}`);
  const local = `refs/heads/${ticket.branch}`;
  if (!resume?.mergeQuestion) return hasOnlyTicketCommits(cwd, ticket.path, remoteHead, local);
  const question = resume.mergeQuestion;
  if (question.originHead !== remoteHead) return false;
  const answer = lastAnswerRecord(cwd, ticket.id, resume.question)?.commit;
  const parents = git(cwd, "show", "-s", "--format=%P", local);
  return answer === git(cwd, "rev-parse", local) && parents === question.head;
}

/** Whether the commits from head to tip form a linear chain of changes to the ticket file alone. */
function hasOnlyTicketCommits(cwd: string, path: string, head: string, tip: string): boolean {
  const history = git(cwd, "rev-list", "--parents", "--first-parent", `${head}..${tip}`);
  if (!history || !gitOk(cwd, "merge-base", "--is-ancestor", head, tip)) return false;
  return history.split("\n").every((line) => {
    const fields = line.split(" ");
    const commit = fields.at(0);
    const parent = fields.at(1);
    return (
      fields.length === 2 &&
      commit !== undefined &&
      parent !== undefined &&
      git(cwd, "diff", "--name-only", "-z", parent, commit) === `${path}\0`
    );
  });
}

/** A resumed check may need one more merge of the base before the merger can ask again. */
export function hasOnlyMergerQuestionCommits(
  cwd: string,
  path: string,
  before: string,
  after: string,
  latestBase?: string,
): boolean {
  if (latestBase === undefined) return hasOnlyTicketCommits(cwd, path, before, after);
  const merges = git(cwd, "rev-list", "--merges", "--first-parent", `${before}..${after}`);
  if (!merges) return hasOnlyTicketCommits(cwd, path, before, after);
  if (merges.includes("\n")) return false;
  return (
    git(cwd, "show", "-s", "--format=%P", merges) === `${before} ${latestBase}` &&
    hasOnlyTicketCommits(cwd, path, merges, after)
  );
}

/** Rule 5: the branch isn't checked out in a worktree that isn't Sandcastle's, or in a Sandcastle worktree with uncommitted changes. */
export function worktreeRefusal(cwd: string, ticket: Ticket): string | undefined {
  const { branch } = ticket;
  for (const tree of worktrees(cwd).filter((w) => w.branch === branch)) {
    if (!isSandcastleWorktree(tree.path))
      return `Branch ${branch} is checked out in ${tree.path}. Check out another branch there first.`;
    if (git(tree.path, "status", "--porcelain") !== "")
      return `Branch ${branch} is checked out in the Sandcastle worktree ${tree.path}, which has uncommitted changes.`;
  }
  return undefined;
}

/** Brings the local branch to `origin`'s, creating it when missing, without touching the developer's checkout. */
export function updateLocalBranch(cwd: string, branch: string): void {
  const remoteBranch = `origin/${branch}`;
  const checkedOut = worktrees(cwd).find((w) => w.branch === branch);
  if (checkedOut) git(checkedOut.path, "reset", "--hard", "--quiet", remoteBranch);
  else git(cwd, "branch", "--force", branch, remoteBranch);
}

/**
 * Commits the ticket's status line on its local branch from a temporary worktree, as `isengard answer` does, and
 * returns the new head. Nothing is pushed.
 */
export function commitStatus(cwd: string, ticket: Ticket, status: string, message: string): string {
  for (const tree of worktrees(cwd).filter(
    (w) => w.branch === ticket.branch && isSandcastleWorktree(w.path),
  )) {
    gitOk(cwd, "worktree", "remove", "--force", tree.path);
  }
  gitOk(cwd, "worktree", "prune");
  const worktree = mkdtempSync(join(tmpdir(), `isengard-status-${basename(cwd)}-`));
  try {
    try {
      git(cwd, "worktree", "add", "--quiet", worktree, ticket.branch);
    } catch (error) {
      throw new Error(
        `Cannot open branch ${ticket.branch} in a temporary worktree: ${(error as Error).message}`,
        { cause: error },
      );
    }
    writeStatus(worktree, ticket, status);
    git(worktree, "--literal-pathspecs", "add", "--", ticket.path);
    git(worktree, "commit", "--quiet", "-m", message);
    return git(worktree, "rev-parse", "HEAD");
  } finally {
    if (!gitOk(cwd, "worktree", "remove", "--force", worktree))
      rmSync(worktree, { recursive: true, force: true });
    gitOk(cwd, "worktree", "prune");
  }
}

/** Changes the status without committing the rest of the index in an active worktree. */
export function commitStatusInWorktree(
  worktree: string,
  ticket: Ticket,
  status: string,
  message: string,
): string {
  if (git(worktree, "--literal-pathspecs", "status", "--porcelain", "--", ticket.path) !== "") {
    throw new Error(
      `The ticket ${ticket.path} has uncommitted changes; its status could not be restored.`,
    );
  }
  writeStatus(worktree, ticket, status);
  git(
    worktree,
    "--literal-pathspecs",
    "commit",
    "--quiet",
    "--only",
    "-m",
    message,
    "--",
    ticket.path,
  );
  return git(worktree, "rev-parse", "HEAD");
}

function writeStatus(worktree: string, ticket: Ticket, status: string): void {
  const file = join(worktree, ticket.path);
  writeFileSync(
    file,
    readFileSync(file, "utf8").replace(
      /^(\*{0,2}Status(?::\*{0,2}|\*{1,2}:)[ \t]*)(.*)$/im,
      (_all, prefix: string) => `${prefix}${status}`,
    ),
  );
}

/** Removes every worktree that has the branch checked out, then puts the branch back on `commit`. */
export function restoreBranch(cwd: string, branch: string, commit: string): void {
  for (const tree of worktrees(cwd).filter(
    (w) => w.branch === branch && isSandcastleWorktree(w.path),
  )) {
    gitOk(cwd, "worktree", "remove", "--force", tree.path);
  }
  gitOk(cwd, "worktree", "prune");
  git(cwd, "branch", "--force", branch, commit);
}

type SandboxRun = Awaited<ReturnType<Sandbox["run"]>>;

function isSandcastleResumePrecheckError(message: string): boolean {
  return (
    /^resumeSession ".*" not found\b/.test(message) ||
    message.endsWith(" does not support resumeSession")
  );
}

function headChangedSince(
  branchHead: (() => string) | undefined,
  before: string | undefined,
): boolean {
  if (branchHead === undefined || before === undefined) return false;
  try {
    return branchHead() !== before;
  } catch {
    return true;
  }
}

interface ResumeFallbackInput {
  readonly error: unknown;
  readonly provider: string;
  readonly model: string | undefined;
  readonly previousModel: string | undefined;
  readonly modelChanged: boolean;
  readonly aborted: boolean;
  readonly endedAt: Date;
  readonly signals: FailureSignals | undefined;
  readonly committed: boolean;
}

function classifyResumeFailure(input: ResumeFallbackInput, errorMessage: string) {
  const isErr = input.error instanceof Error;
  const { signals } = input;
  return classifyFailure({
    provider: input.provider,
    model: input.model ?? null,
    errorMessage,
    ...(isErr && input.error.name ? { errorName: input.error.name } : {}),
    aborted: input.aborted,
    started: true,
    endedAt: input.endedAt,
    ...(signals?.streamError !== undefined ? { streamError: signals.streamError } : {}),
    ...(signals !== undefined && signals.agentOutputs.length > 0
      ? { agentOutputs: signals.agentOutputs }
      : {}),
    ...(signals?.lastRateLimitEvent !== undefined
      ? { lastRateLimitEvent: signals.lastRateLimitEvent }
      : {}),
  });
}

function modelChangeFallbackReason(
  input: ResumeFallbackInput,
  classifiedMessage: string,
): string | undefined {
  if (!input.modelChanged || input.provider !== "antigravity") return undefined;
  const detail = input.signals?.streamError ?? classifiedMessage;
  return input.previousModel !== undefined && input.model !== undefined
    ? `could not resume ${input.previousModel} session with ${input.model}: ${detail}`
    : `could not resume session after model change: ${detail}`;
}

function resumeFallbackReason(input: ResumeFallbackInput): string | undefined {
  if (input.aborted || input.committed || input.error instanceof UnreadableCommitsError) {
    return undefined;
  }
  const errorMessage = input.error instanceof Error ? input.error.message : String(input.error);
  const classified = classifyResumeFailure(input, errorMessage);
  if (classified.kind !== "other") return undefined;
  if (isSandcastleResumePrecheckError(errorMessage)) return errorMessage;
  return modelChangeFallbackReason(input, classified.message);
}

export interface RunAfterAnswerParams {
  sandbox: Sandbox;
  agent: AgentProvider;
  name: string;
  /** What to tell a resumed session. */
  resumePrompt: string;
  /** What to tell a fresh session. */
  freshPrompt: string;
  /** The previous agent session, when one was captured. */
  agentSession: string | undefined;
  missingSessionReason?: string;
  /** Why the provider that asked cannot be resumed, when it is no longer listed. */
  staleReason: string | undefined;
  signal: AbortSignal | undefined;
  idle: { idleTimeoutSeconds?: number };
  /** Called just before an agent is started; with the reason when the session is a fresh one, so that a run that fails can record it. */
  onStart: (freshReason?: string) => void;
  /** True when Antigravity is continuing a session with a different model than the one that created it. */
  modelChanged?: boolean | undefined;
  /** The previous session's model, for recording why the resume fell back. */
  previousModel?: string | undefined;
  /** The chosen model for this run, for failure classification and fallback reason text. */
  model?: string | undefined;
  /** Reads failure signals captured from the resume attempt's stream wrappers. */
  signals?: (() => FailureSignals) | undefined;
  /** Resets stream wrappers and returns a fresh wrapped agent before retrying in a fresh session. */
  resetAgent?: (() => AgentProvider) | undefined;
  /** Reads the current branch head so a resume failure after committing does not start fresh. */
  branchHead?: (() => string) | undefined;
  /** Clock used when classifying a resume failure. */
  now?: (() => Date) | undefined;
}

function preResumeUnresumable(params: RunAfterAnswerParams): string | undefined {
  if (params.staleReason) return params.staleReason;
  if (!params.agent.sessionStorage) return `${params.agent.name} cannot resume a session`;
  if (!params.agentSession) {
    return params.missingSessionReason ?? "no agent session was captured for the run that asked";
  }
  return undefined;
}

/**
 * Continues a role in the previous run's agent session when that can be resumed,
 * otherwise in a fresh session with `freshPrompt` and the reason as `startReason`.
 */
export async function runAfterAnswer(
  params: RunAfterAnswerParams,
): Promise<{ result: SandboxRun; start: RunStart; resumedSession?: string | undefined }> {
  const { sandbox, name, idle } = params;
  const extra = { ...(params.signal ? { signal: params.signal } : {}), ...idle };
  let activeAgent = params.agent;
  let unresumable = preResumeUnresumable(params);
  if (!unresumable) {
    const headBefore = params.branchHead?.();
    try {
      params.onStart();
      const result = await sandbox.run({
        agent: activeAgent,
        prompt: params.resumePrompt,
        name,
        ...(params.agentSession ? { resumeSession: params.agentSession } : {}),
        ...extra,
      });
      return { result, start: "resumed", resumedSession: params.agentSession };
    } catch (error) {
      unresumable = resumeFallbackReason({
        error,
        provider: activeAgent.name,
        model: params.model,
        previousModel: params.previousModel,
        modelChanged: params.modelChanged === true,
        aborted: params.signal?.aborted === true,
        endedAt: params.now?.() ?? new Date(),
        signals: params.signals?.(),
        committed: headChangedSince(params.branchHead, headBefore),
      });
      if (unresumable === undefined) throw error;
      activeAgent = params.resetAgent ? params.resetAgent() : activeAgent;
    }
  }
  params.onStart(unresumable);
  const result = await sandbox.run({
    agent: activeAgent,
    prompt: params.freshPrompt,
    name,
    ...extra,
  });
  return { result, start: "fresh" };
}
