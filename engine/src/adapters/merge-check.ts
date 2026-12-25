import type { Sandbox, SandboxProvider } from "@ai-hero/sandcastle";
import { buildSandboxWithoutAgent } from "../agents.ts";
import type { Config } from "../config.ts";
import { attemptPassed, type CheckAttempt } from "../core/check.ts";
import {
  failedMergeCheckReason,
  MERGE_CHECK_STOPPED,
  mergeCheckRecord,
  mergeCheckStartReason,
  type MergeRecord,
} from "../core/merge-check.ts";
import { gitOk } from "../git.ts";
import { runProjectCheck, type CheckLive } from "./check-fixup.ts";
import { makeMergeCommit, pushMergeCommit, type GitUpdate } from "./git-update.ts";
import { restoreBranch } from "./pull-request-branch.ts";
import { createReadySandbox } from "./ready-sandbox.ts";

export interface MergeCheckParams {
  readonly cwd: string;
  readonly config: Pick<Config, "sandbox" | "setup" | "copyToWorktree">;
  /** The Git update to check; its branch is not checked out anywhere. */
  readonly update: GitUpdate;
  /** The project's check commands. */
  readonly commands: readonly string[];
  readonly ticketPath: string;
  /** Replaces the sandbox the project chose; for tests. */
  readonly sandbox?: SandboxProvider | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly live: CheckLive;
  readonly log: (line: string) => void;
  readonly warn: (line: string) => void;
}

/** How a checked Git update ended: pushed by its id, or not, with why. `record` is set once the check ran. */
export type CheckedUpdate =
  | { readonly pushed: true; readonly commit: string; readonly record: MergeRecord }
  | { readonly pushed: false; readonly reason: string; readonly record?: MergeRecord };

type CheckRun = { readonly attempt: CheckAttempt } | { readonly reason: string };

/** Creates the check's sandbox on the branch with the project's `setup`; Isengard keeps Ctrl-C. */
async function openSandbox(params: MergeCheckParams): Promise<Sandbox> {
  const sigintBefore = new Set(process.listeners("SIGINT"));
  const copy = params.config.copyToWorktree;
  try {
    return await createReadySandbox(
      {
        branch: params.update.branch,
        sandbox: params.sandbox ?? (await buildSandboxWithoutAgent(params.config.sandbox)),
        cwd: params.cwd,
        ...(copy.length > 0 ? { copyToWorktree: [...copy] } : {}),
      },
      params.config.setup,
    );
  } finally {
    // Sandcastle's own handler would exit the process at once.
    for (const listener of process.listeners("SIGINT")) {
      if (!sigintBefore.has(listener)) process.off("SIGINT", listener);
    }
  }
}

/** Throws away whatever the check left in the worktree, so that closing removes it, then closes the sandbox. */
async function closeDiscarding(sandbox: Sandbox, warn: (line: string) => void): Promise<void> {
  gitOk(sandbox.worktreePath, "reset", "--hard", "--quiet");
  gitOk(sandbox.worktreePath, "clean", "-ffdxq");
  try {
    await sandbox.close();
  } catch (error) {
    warn(`Warning: could not close the check's sandbox: ${(error as Error).message}`);
  }
}

/**
 * Sets the local branch to `commit` and runs the check on it in a sandbox. Whatever way it ends, the sandbox's
 * worktree is discarded and the local branch is back on the update's old head.
 */
async function checkOnBranch(params: MergeCheckParams, commit: string): Promise<CheckRun> {
  const { cwd, update, signal } = params;
  restoreBranch(cwd, update.branch, commit);
  let sandbox: Sandbox;
  try {
    sandbox = await openSandbox(params);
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

/**
 * Makes Git's merge commit, runs the project's check on it in a sandbox with no agent and, when it passes, pushes
 * that exact commit by its id, so nothing the check committed or changed is pushed. Otherwise nothing is pushed and
 * the local branch stays where it was.
 */
export async function checkAndPushGitUpdate(params: MergeCheckParams): Promise<CheckedUpdate> {
  const commit = makeMergeCommit(params.cwd, params.update);
  const ran = await checkOnBranch(params, commit);
  if (!("attempt" in ran)) return { pushed: false, reason: ran.reason };
  const record = mergeCheckRecord(ran.attempt);
  if (!attemptPassed(ran.attempt)) {
    return { pushed: false, reason: failedMergeCheckReason(ran.attempt), record };
  }
  if (params.signal?.aborted === true)
    return { pushed: false, reason: MERGE_CHECK_STOPPED, record };
  try {
    pushMergeCommit(params.cwd, params.update.branch, commit);
  } catch (error) {
    return { pushed: false, reason: (error as Error).message, record };
  }
  return { pushed: true, commit, record };
}
