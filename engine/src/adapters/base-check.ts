import { randomUUID } from "node:crypto";
import type { Sandbox } from "@ai-hero/sandcastle";
import { baseCheckStartReason } from "../core/base-check.ts";
import type { CheckAttempt } from "../core/check.ts";
import { MERGE_CHECK_STOPPED } from "../core/merge-check.ts";
import { git, gitOk } from "../git.ts";
import type { MergeStep } from "../status.ts";
import { runProjectCheck, type CheckLive } from "./check-fixup.ts";
import { closeDiscarding, openCheckSandbox, type CheckSandboxParams } from "./check-sandbox.ts";

/** What a merge's check reports about itself while it runs. */
export interface MergeLive extends CheckLive {
  setMergeStep(step: MergeStep | null): void;
}

export interface BaseCheckParams extends CheckSandboxParams {
  /** The project's check commands: all of them run on the base, since one may need what an earlier one built. */
  readonly commands: readonly string[];
  readonly signal?: AbortSignal | undefined;
  readonly live: MergeLive;
  readonly log: (line: string) => void;
  readonly warn: (line: string) => void;
}

/** How the check of a base commit alone ended: it ran, or it could not, with why. */
export type BaseCheckRun = { readonly attempt: CheckAttempt } | { readonly reason: string };

/** Checks base commits alone; one merge keeps one, so that each base commit is tested at most once. */
export interface BaseChecker {
  check(baseCommit: string): Promise<BaseCheckRun>;
}

/** Deletes the temporary branch; a failure is only a warning. */
function deleteBranch(cwd: string, branch: string, warn: (line: string) => void): void {
  if (!gitOk(cwd, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`)) return;
  if (!gitOk(cwd, "branch", "--delete", "--force", branch)) {
    warn(`Warning: could not delete the temporary branch ${branch}.`);
  }
}

/** Whether the merge was stopped; a call, so that it is read again after each wait. */
const stopped = (signal: AbortSignal | undefined): boolean => signal?.aborted === true;

/** Runs the check in a sandbox on `branch`, which is not checked out anywhere. */
async function checkInSandbox(
  params: BaseCheckParams,
  branch: string,
  label: string,
): Promise<BaseCheckRun> {
  const { signal } = params;
  let sandbox: Sandbox;
  try {
    sandbox = await openCheckSandbox(params, branch);
  } catch (error) {
    const message = (error as Error).message;
    params.log(`The sandbox for the check of the base could not start: ${message}`);
    return {
      reason: signal?.aborted === true ? MERGE_CHECK_STOPPED : baseCheckStartReason(message),
    };
  }
  try {
    if (signal?.aborted === true) return { reason: MERGE_CHECK_STOPPED };
    const attempt = await runProjectCheck({
      sandbox,
      commands: params.commands,
      ticketPath: label,
      live: params.live,
      log: params.log,
      ...(signal ? { signal } : {}),
    });
    // Commands killed by a stop fail, which must not read as a broken base.
    return stopped(signal) ? { reason: MERGE_CHECK_STOPPED } : { attempt };
  } catch (error) {
    if (signal?.aborted === true) return { reason: MERGE_CHECK_STOPPED };
    throw error;
  } finally {
    await closeDiscarding(sandbox, params.warn);
  }
}

/**
 * Runs the whole check on `baseCommit` alone, in a sandbox with the project's `setup`, on a temporary local branch
 * made at that commit. The branch is deleted afterwards, whatever happens.
 */
async function checkBaseCommit(params: BaseCheckParams, baseCommit: string): Promise<BaseCheckRun> {
  const branch = `isengard/base-check-${randomUUID().slice(0, 8)}`;
  params.live.setMergeStep("checking-base");
  try {
    git(params.cwd, "branch", "--no-track", branch, baseCommit);
    return await checkInSandbox(params, branch, `the base commit ${baseCommit.slice(0, 12)}`);
  } finally {
    deleteBranch(params.cwd, branch, params.warn);
    params.live.setMergeStep(null);
  }
}

/** A base checker for one merge: a base commit that ran once gives the same result again, without running. */
export function createBaseChecker(params: BaseCheckParams): BaseChecker {
  const ran = new Map<string, BaseCheckRun>();
  return {
    async check(baseCommit) {
      const known = ran.get(baseCommit);
      if (known !== undefined) return known;
      const result = await checkBaseCommit(params, baseCommit);
      if ("attempt" in result) ran.set(baseCommit, result);
      return result;
    },
  };
}
