import { buildCheckRecord, failingCommands, type CheckAttempt, type CheckRecord } from "./check.ts";

/** The local branch left by a merger's Question and the pull request head it was based on. */
export interface MergeQuestionStart {
  readonly head: string;
  readonly originHead: string;
  /** Present when the merger was working on a committed merge that failed the check. */
  readonly failedCommands?: readonly string[];
}

/**
 * What a merge's own check did, as the ticket record keeps it. It is not the record's `check`, which says how the
 * ticket's own check went before its pull request opened.
 */
export interface MergeRecord {
  /** The project's check on the updated branch, with the output of the commands that failed. */
  readonly check?: CheckRecord;
  /** The project's check on the base commit alone, after the check failed on the updated branch. */
  readonly baseCheck?: CheckRecord;
  /** Whether the merger ran. */
  readonly agent: boolean;
}

/** The ticket record's `merge` after the first check on the updated branch. */
export function mergeCheckRecord(attempt: CheckAttempt, agent: boolean): MergeRecord {
  return { check: buildCheckRecord([attempt]), agent };
}

/**
 * Why a merge whose check still failed after the merger was not merged: the failed commands and where their output
 * is, never the output.
 */
export function failedAfterMergerReason(attempt: CheckAttempt): string {
  const failed = failingCommands(attempt).map((result) => `\`${result.command}\``);
  return [
    `The project's check still failed after the merger: ${failed.join(", ")}.`,
    "Nothing was pushed; the output is in `.isengard/runs.jsonl`.",
  ].join(" ");
}

/** Why a merge was not merged when its check's sandbox or `setup` failed: the error's first line, never its output. */
export function mergeCheckStartReason(message: string): string {
  const first = message.split("\n", 1).at(0) ?? "";
  return `The check's sandbox could not start, so nothing was pushed: ${first}`;
}

/** Why a merge stopped during its check was not merged. */
export const MERGE_CHECK_STOPPED = "The merge was stopped during the check; nothing was pushed.";
