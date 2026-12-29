import {
  buildCheckRecord,
  checkExecutionNote,
  commandResultWord,
  failingCommands,
  type CheckAttempt,
  type CheckRecord,
} from "./check.ts";
import { withMarker } from "./pull-request-marker.ts";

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
  /** True when the merge pushed an analyzed update to origin. */
  readonly pushed?: true;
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

/** Why a merge whose Analysis refused the merger's change was not merged. Never includes commands, output or reasons. */
export const MERGE_ANALYSIS_REFUSED =
  "Analysis refused the merger's change. Nothing was pushed; the findings are in `.isengard/runs.jsonl`.";

/** Why a merge stopped during Analysis was not merged. */
export const MERGE_ANALYSIS_STOPPED =
  "The merge was stopped during the analysis; nothing was pushed.";

/** Why a merge whose base moved a second time during the merge was not merged. */
export function baseMovedAgainReason(baseBranch: string): string {
  return `The base ${baseBranch} kept moving during the merge; merge again once it settles.`;
}

/** Combines merge check records across a start-over, keeping the latest check and whether the merger ran in either round. */
export function combineMergeRecords(
  prior: MergeRecord | undefined,
  next: MergeRecord | undefined,
): MergeRecord | undefined {
  if (next === undefined) return prior;
  if (prior === undefined) return next;
  return { ...next, agent: prior.agent || next.agent };
}

/** Note telling a reviewer that the pull request description's reviewer's report predates the merge update. */
export const STALE_REVIEW_REPORT_NOTE =
  "The reviewer's report in the pull request description is from before this update.";

export interface LookAgainCommentParams {
  readonly ticketId: string;
  readonly message: string;
  readonly laterCommits: readonly string[];
  readonly sandbox: string;
  readonly check?: CheckRecord | undefined;
  readonly analysis?: string | undefined;
  readonly plan?: boolean | undefined;
  readonly hasReviewReport?: boolean | undefined;
}

function mergeCheckLines(
  check: CheckRecord | undefined,
  plan: boolean,
  sandbox: string,
): readonly string[] {
  if (check === undefined) {
    return [
      plan
        ? "Isengard didn't check this update (a plan holds only ticket files)."
        : "This project has no `check`, so Isengard didn't check this update.",
    ];
  }
  const commands = check.attempts.at(-1)?.commands ?? [];
  return [
    "Check commands:",
    ...commands.map((result) => `- \`${result.command}\`: ${commandResultWord(result)}`),
    "",
    checkExecutionNote(sandbox, "for this update"),
  ];
}

/** Builds the pull request comment for a `look-again` merge. Never includes check command output. */
export function formatLookAgainComment(params: LookAgainCommentParams): string {
  const {
    ticketId,
    message,
    laterCommits,
    sandbox,
    check,
    analysis,
    plan = false,
    hasReviewReport = false,
  } = params;
  return withMarker(
    [
      message !== "" ? message : `The base was merged into the branch of ${ticketId}.`,
      ...(laterCommits.length > 0
        ? ["", "Other commits in this update:", ...laterCommits.map((line) => `- ${line}`)]
        : []),
      "",
      ...mergeCheckLines(check, plan, sandbox),
      ...(analysis !== undefined ? ["", analysis] : []),
      ...(hasReviewReport ? ["", STALE_REVIEW_REPORT_NOTE] : []),
      "",
      `This update holds code you haven't seen. Look again, then merge once more with \`isengard merge ${ticketId}\`.`,
    ].join("\n"),
  );
}
