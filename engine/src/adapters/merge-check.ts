import type { Sandbox } from "@ai-hero/sandcastle";
import { brokenBaseReason, judgeBase, mergeCheckFixSection } from "../core/base-check.ts";
import {
  attemptPassed,
  buildCheckRecord,
  type CheckAttempt,
  type CheckRecord,
} from "../core/check.ts";
import {
  failedAfterMergerReason,
  MERGE_CHECK_STOPPED,
  mergeCheckRecord,
  mergeCheckStartReason,
  type MergeRecord,
} from "../core/merge-check.ts";
import type { BaseChecker } from "./base-check.ts";
import { runProjectCheck, type CheckLive } from "./check-fixup.ts";
import { closeDiscarding, openCheckSandbox, type CheckSandboxParams } from "./check-sandbox.ts";
import { isPlainMerge, makeMergeCommit, pushMergeCommit, type GitUpdate } from "./git-update.ts";
import { restoreBranch } from "./pull-request-branch.ts";

/** What the merger did with a committed merge whose check failed: its branch head, or why it gave none. */
export type MergerAttempt =
  | { readonly after: string }
  | { readonly failure: string; /** Whether the merger started. */ readonly ran: boolean };

/** What a check that a clean merge broke needs: the base check, and a way to start the merger. */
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
  /** The Git update to check; its branch is not checked out anywhere. */
  readonly update: GitUpdate;
  /** The project's check commands. */
  readonly commands: readonly string[];
  readonly ticketPath: string;
  readonly fix: CheckFix;
  readonly signal?: AbortSignal | undefined;
  readonly live: CheckLive;
  readonly log: (line: string) => void;
  readonly warn: (line: string) => void;
}

/**
 * How a checked Git update ended: pushed by its id, or not, with why. `record` is set once the check ran.
 * `lookAgain` says that the pushed commit holds more than Git's own merge, so the developer must look again.
 */
export type CheckedUpdate =
  | {
      readonly pushed: true;
      readonly commit: string;
      readonly record: MergeRecord;
      readonly lookAgain: boolean;
    }
  | { readonly pushed: false; readonly reason: string; readonly record?: MergeRecord };

type CheckRun = { readonly attempt: CheckAttempt } | { readonly reason: string };

/**
 * Sets the local branch to `commit` and runs the check on it in a sandbox. Whatever way it ends, the sandbox's
 * worktree is discarded and the local branch is back on the update's old head.
 */
async function checkOnBranch(params: MergeCheckParams, commit: string): Promise<CheckRun> {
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

/** Pushes a checked commit by its id, unless the merge was stopped. */
function pushChecked(
  params: MergeCheckParams,
  commit: string,
  record: MergeRecord,
  lookAgain: boolean,
): CheckedUpdate {
  if (params.signal?.aborted === true)
    return { pushed: false, reason: MERGE_CHECK_STOPPED, record };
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
  baseCheck: CheckRecord,
): Promise<CheckedUpdate> {
  const { cwd, update, fix } = params;
  const check = buildCheckRecord([failed]);
  const section = mergeCheckFixSection(
    {
      branch: update.branch,
      baseBranch: fix.baseBranch,
      baseCommit: update.baseCommit,
      mergeCommit: commit,
    },
    failed,
  );
  const merger = await fix.startMerger(section, failed, commit);
  if ("failure" in merger) {
    restoreBranch(cwd, update.branch, update.head);
    return {
      pushed: false,
      reason: merger.failure,
      record: { check, baseCheck, agent: merger.ran },
    };
  }
  const again = await checkOnBranch(params, merger.after);
  if (!("attempt" in again))
    return { pushed: false, reason: again.reason, record: { check, baseCheck, agent: true } };
  const record = { check: buildCheckRecord([failed, again.attempt]), baseCheck, agent: true };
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
): Promise<CheckedUpdate> {
  const check = buildCheckRecord([failed]);
  const base = await params.fix.baseChecker.check(params.update.baseCommit);
  if (!("attempt" in base))
    return { pushed: false, reason: base.reason, record: { check, agent: false } };
  const baseCheck = buildCheckRecord([base.attempt]);
  const verdict = judgeBase(failed, base.attempt);
  if (verdict.broken) {
    const reason = brokenBaseReason(params.fix.baseBranch, verdict.commands);
    return { pushed: false, reason, record: { check, baseCheck, agent: false } };
  }
  return fixWithMerger(params, commit, failed, baseCheck);
}

/**
 * Makes Git's merge commit, runs the project's check on it in a sandbox with no agent and, when it passes, pushes
 * that exact commit by its id, so nothing the check committed or changed is pushed. When it fails, the base is checked
 * alone and the merger may fix it. Whatever is not pushed leaves the local branch where it was.
 */
export async function checkAndPushGitUpdate(params: MergeCheckParams): Promise<CheckedUpdate> {
  const commit = makeMergeCommit(params.cwd, params.update);
  const ran = await checkOnBranch(params, commit);
  if (!("attempt" in ran)) return { pushed: false, reason: ran.reason };
  if (attemptPassed(ran.attempt))
    return pushChecked(params, commit, mergeCheckRecord(ran.attempt), false);
  if (params.signal?.aborted === true)
    return { pushed: false, reason: MERGE_CHECK_STOPPED, record: mergeCheckRecord(ran.attempt) };
  return afterFailedCheck(params, commit, ran.attempt);
}
