import type { Sandbox } from "@ai-hero/sandcastle";
import { brokenBaseReason, judgeBase, mergeCheckFixSection } from "../core/base-check.ts";
import { attemptPassed, buildCheckRecord, type CheckAttempt } from "../core/check.ts";
import {
  failedAfterMergerReason,
  MERGE_CHECK_STOPPED,
  mergeCheckRecord,
  mergeCheckStartReason,
  type MergeRecord,
} from "../core/merge-check.ts";
import { git } from "../git.ts";
import type { OpenQuestion } from "../tickets.ts";
import type { BaseChecker, MergeLive } from "./base-check.ts";
import { runProjectCheck } from "./check-fixup.ts";
import { closeDiscarding, openCheckSandbox, type CheckSandboxParams } from "./check-sandbox.ts";
import {
  hasBaseMoved,
  isPlainMerge,
  makeMergeCommit,
  pushMergeCommit,
  type GitUpdate,
} from "./git-update.ts";
import { restoreBranch } from "./pull-request-branch.ts";

/** What the merger did with a committed merge whose check failed: its branch head, or why it gave none. */
export type MergerAttempt =
  | { readonly after: string }
  | { readonly asked: OpenQuestion }
  | { readonly failure: string; /** Whether the merger started. */ readonly ran: boolean };

/** What a failed merge check needs: the base check, and a way to start the merger. */
export interface CheckFix {
  readonly baseBranch: string;
  /** Kept for the whole merge, so that each base commit is tested at most once. */
  readonly baseChecker: BaseChecker;
  /**
   * Checks what the merger needs and, when it can start, runs it once on the local branch set to `commit`, with
   * `section` added to its prompt. The local branch is put back by the caller afterwards.
   */
  readonly startMerger: (
    section: string,
    failed: CheckAttempt,
    commit: string,
  ) => Promise<MergerAttempt>;
}

export interface MergeCheckParams extends CheckSandboxParams {
  /** The branch and the two commits it started from. */
  readonly update: MergeHeads;
  /** The project's check commands. */
  readonly commands: readonly string[];
  readonly ticketPath: string;
  readonly fix: CheckFix;
  readonly signal?: AbortSignal | undefined;
  readonly live: MergeLive;
  readonly log: (line: string) => void;
  readonly warn: (line: string) => void;
}

type MergeHeads = Pick<GitUpdate, "branch" | "head" | "baseCommit">;

/**
 * How the update ended: pushed by its id, or not, with why. `record` is set when the check ran.
 * `lookAgain` says that the pushed commit holds more than Git's own merge, so the developer must look again.
 */
export type CheckedUpdate =
  | {
      readonly pushed: true;
      readonly commit: string;
      readonly record?: MergeRecord;
      readonly lookAgain: boolean;
    }
  | { readonly pushed: false; readonly baseMoved: true; readonly record: MergeRecord }
  | { readonly pushed: false; readonly reason: string; readonly record?: MergeRecord }
  | { readonly pushed: false; readonly asked: OpenQuestion; readonly record: MergeRecord };

type CheckRun = { readonly attempt: CheckAttempt } | { readonly reason: string };

/**
 * Sets the local branch to `commit` and runs the check on it in a sandbox. Whatever way it ends, the sandbox's
 * worktree is discarded and the local branch is back on the update's old head.
 */
async function checkOnBranch(params: MergeCheckParams, commit: string): Promise<CheckRun> {
  params.live.setMergeStep("checking");
  try {
    return await runBranchCheck(params, commit);
  } finally {
    params.live.setMergeStep(null);
  }
}

async function runBranchCheck(params: MergeCheckParams, commit: string): Promise<CheckRun> {
  const { cwd, update, signal } = params;
  restoreBranch(cwd, update.branch, commit);
  let sandbox: Sandbox;
  try {
    sandbox = await openCheckSandbox(params, update.branch);
  } catch (error) {
    restoreBranch(cwd, update.branch, update.head);
    const message = (error as Error).message;
    params.log(`The check's sandbox could not start: ${message}`);
    return {
      reason: signal?.aborted === true ? MERGE_CHECK_STOPPED : mergeCheckStartReason(message),
    };
  }
  try {
    if (signal?.aborted === true) return { reason: MERGE_CHECK_STOPPED };
    const attempt = await runProjectCheck({
      sandbox,
      commands: params.commands,
      ticketPath: params.ticketPath,
      live: params.live,
      log: params.log,
      ...(signal ? { signal } : {}),
    });
    return { attempt };
  } catch (error) {
    if (signal?.aborted === true) return { reason: MERGE_CHECK_STOPPED };
    throw error;
  } finally {
    await closeDiscarding(sandbox, params.warn);
    restoreBranch(cwd, update.branch, update.head);
  }
}

/** Pushes a checked commit by its id, unless the merge was stopped or (when about to merge) the base moved. */
function pushChecked(
  params: MergeCheckParams,
  commit: string,
  record: MergeRecord,
  lookAgain: boolean,
): CheckedUpdate {
  if (params.signal?.aborted === true)
    return { pushed: false, reason: MERGE_CHECK_STOPPED, record };
  if (!record.agent) params.live.setMergeStep("updating");
  try {
    return pushCheckedCommit(params, commit, record, lookAgain);
  } finally {
    if (!record.agent) params.live.setMergeStep(null);
  }
}

function pushCheckedCommit(
  params: MergeCheckParams,
  commit: string,
  record: MergeRecord,
  lookAgain: boolean,
): CheckedUpdate {
  if (!lookAgain) {
    try {
      if (hasBaseMoved(params.cwd, params.fix.baseBranch, params.update.baseCommit)) {
        return { pushed: false, baseMoved: true, record };
      }
    } catch (error) {
      return { pushed: false, reason: (error as Error).message, record };
    }
  }
  try {
    pushMergeCommit(params.cwd, params.update.branch, commit);
  } catch (error) {
    return { pushed: false, reason: (error as Error).message, record };
  }
  return { pushed: true, commit, record, lookAgain };
}

/** Runs the merger once on the committed merge, then the check again; pushes only when it passes. */
async function fixWithMerger(
  params: MergeCheckParams,
  commit: string,
  failed: CheckAttempt,
  prior: MergeRecord,
): Promise<CheckedUpdate> {
  const { cwd, update, fix } = params;
  const section = mergeCheckFixSection(
    {
      branch: update.branch,
      baseBranch: fix.baseBranch,
      baseCommit: update.baseCommit,
      mergeCommit: commit,
    },
    failed,
    prior.agent,
  );
  let merger: MergerAttempt | undefined;
  try {
    merger = await fix.startMerger(section, failed, commit);
  } finally {
    if (!merger || !("asked" in merger)) restoreBranch(cwd, update.branch, update.head);
  }
  if ("asked" in merger) {
    return { pushed: false, asked: merger.asked, record: { ...prior, agent: true } };
  }
  if ("failure" in merger) {
    return {
      pushed: false,
      reason: merger.failure,
      record: { ...prior, agent: prior.agent || merger.ran },
    };
  }
  const again = await checkOnBranch(params, merger.after);
  if (!("attempt" in again))
    return { pushed: false, reason: again.reason, record: { ...prior, agent: true } };
  const record = { ...prior, check: buildCheckRecord([failed, again.attempt]), agent: true };
  if (stopped(params)) return { pushed: false, reason: MERGE_CHECK_STOPPED, record };
  if (!attemptPassed(again.attempt))
    return { pushed: false, reason: failedAfterMergerReason(again.attempt), record };
  const plain = isPlainMerge(cwd, update.head, update.baseCommit, merger.after);
  return pushChecked(params, merger.after, record, !plain);
}

/**
 * After the check failed on the update: checks the base alone, ends when the base fails one of the same commands,
 * and otherwise lets the merger fix it.
 */
async function afterFailedCheck(
  params: MergeCheckParams,
  commit: string,
  failed: CheckAttempt,
  first: MergeRecord,
  resuming: boolean,
): Promise<CheckedUpdate> {
  const base = await params.fix.baseChecker.check(params.update.baseCommit);
  if (!("attempt" in base)) return { pushed: false, reason: base.reason, record: first };
  const record = { ...first, baseCheck: buildCheckRecord([base.attempt]) };
  if (stopped(params)) return { pushed: false, reason: MERGE_CHECK_STOPPED, record };
  const verdict = judgeBase(failed, base.attempt);
  if (verdict.broken) {
    const reason = brokenBaseReason(params.fix.baseBranch, verdict.commands, first.agent);
    return { pushed: false, reason, record };
  }
  if (resuming) return { pushed: false, reason: failedAfterMergerReason(failed), record };
  return fixWithMerger(params, commit, failed, record);
}

const stopped = (params: { readonly signal?: AbortSignal | undefined }): boolean =>
  params.signal?.aborted === true;

/**
 * Makes Git's merge commit, runs the project's check on it in a sandbox with no agent and, when it passes, pushes
 * that exact commit by its id, so nothing the check committed or changed is pushed. When it fails, the base is checked
 * alone and the merger may fix it. Whatever is not pushed leaves the local branch where it was.
 */
export function checkAndPushGitUpdate(
  params: MergeCheckParams & { readonly update: GitUpdate },
): Promise<CheckedUpdate> {
  let commit: string;
  params.live.setMergeStep("updating");
  try {
    commit = makeMergeCommit(params.cwd, params.update);
  } catch (error) {
    params.live.setMergeStep(null);
    throw error;
  }
  return checkAndPushUpdate(params, commit, "git");
}

/** Checks a committed resolution, allowing one check fix-up before it can be pushed. */
export function checkAndPushMergerUpdate(
  params: MergeCheckParams,
  commit: string,
  resuming: boolean,
): Promise<CheckedUpdate> {
  return checkAndPushUpdate(params, commit, resuming ? "resume" : "resolution");
}

async function checkAndPushUpdate(
  params: MergeCheckParams,
  commit: string,
  start: "git" | "resolution" | "resume",
): Promise<CheckedUpdate> {
  const agent = start !== "git";
  const ran = await checkOnBranch(params, commit);
  if (!("attempt" in ran)) {
    const recorded = agent ? { record: { agent: true } } : {};
    return { pushed: false, reason: ran.reason, ...recorded };
  }
  const record = mergeCheckRecord(ran.attempt, agent);
  if (stopped(params)) return { pushed: false, reason: MERGE_CHECK_STOPPED, record };
  if (attemptPassed(ran.attempt)) {
    const { head, baseCommit } = params.update;
    const lookAgain =
      start === "resume" || (agent && !isPlainMerge(params.cwd, head, baseCommit, commit));
    return pushChecked(params, commit, record, lookAgain);
  }
  return afterFailedCheck(params, commit, ran.attempt, record, start === "resume");
}

/** Pushes a merger result that does not need a check, restoring the branch on a rejected push. */
export function pushUncheckedMergerUpdate(
  cwd: string,
  update: MergeHeads,
  commit: string,
  resuming: boolean,
): CheckedUpdate {
  const { branch, head, baseCommit } = update;
  const lookAgain = resuming || !isPlainMerge(cwd, head, baseCommit, commit);
  try {
    git(cwd, "push", "--quiet", "origin", `${commit}:refs/heads/${branch}`);
  } catch (error) {
    restoreBranch(cwd, branch, head);
    return { pushed: false, reason: `Pushing ${branch} was rejected: ${(error as Error).message}` };
  }
  return { pushed: true, commit, lookAgain };
}
