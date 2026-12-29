import { withCheckResults, type CheckCommandResult, type CheckRecord } from "./check.ts";

export const ANALYSIS_OUTPUT_TAIL_LIMIT = 12_000;
export const MAX_ANALYSIS_FIX_UPS = 2;

export interface AnalysisAttempt {
  readonly commit: string;
  readonly commands: readonly CheckCommandResult[];
}

export type AnalysisResult = AnalysisAttempt &
  (
    | { readonly outcome: "passed" | "refused" }
    | { readonly outcome: "not-analyzed"; readonly reason: string }
  );

export type AnalysisOutcome = "passed" | "fixed" | "refused" | "not-analyzed";

/** Analysis summary recorded on a ticket record whenever Analysis ran. */
export interface AnalysisRecord {
  readonly outcome: AnalysisOutcome;
  readonly attempts: readonly AnalysisResult[];
}

export type PublicAnalysisDisposition = AnalysisOutcome | "skipped";

export interface PublicAnalysisSummary {
  readonly outcome: PublicAnalysisDisposition;
  /** Commit SHA analyzed for this disposition; shortened to a short SHA for a pass. */
  readonly commit?: string | undefined;
}

/** Derives the ticket record's Analysis outcome from the attempts that ran. */
export function analysisOutcomeFromAttempts(attempts: readonly AnalysisResult[]): AnalysisOutcome {
  const last = attempts.at(-1);
  if (last === undefined) return "not-analyzed";
  if (last.outcome !== "passed") return last.outcome;
  const earlierFailed = attempts.slice(0, -1).some((attempt) => attempt.outcome !== "passed");
  return earlierFailed ? "fixed" : "passed";
}

/** Builds an `AnalysisRecord` from the attempts that ran. */
export function buildAnalysisRecord(attempts: readonly AnalysisResult[]): AnalysisRecord {
  return {
    outcome: analysisOutcomeFromAttempts(attempts),
    attempts,
  };
}

function shortAnalysisCommit(commit: string | undefined): string | undefined {
  if (commit === undefined || !/^[0-9a-f]{4,64}$/i.test(commit)) return undefined;
  return commit.length >= 40 ? commit.slice(0, 7) : commit;
}

/** Public one-line summary for an analyzed revision. Never discloses commands, output or reasons. */
export function analysisSummaryLine(summary: PublicAnalysisSummary): string {
  const short = shortAnalysisCommit(summary.commit);
  const onCommit = short === undefined ? "" : ` on commit \`${short}\``;
  switch (summary.outcome) {
    case "passed":
      return `Analysis passed${onCommit}.`;
    case "fixed":
      return `Analysis passed${onCommit} after a fix-up.`;
    case "refused":
      return "Analysis refused this change. See the local ticket record in `.isengard/runs.jsonl` for the findings.";
    case "not-analyzed":
      return "Analysis was not completed.";
    case "skipped":
      return "Analysis was skipped.";
  }
}

/** Public summary line for a recorded Analysis result. */
export function analysisSummaryFromRecord(record: AnalysisRecord, shortCommit?: string): string {
  return analysisSummaryLine({
    outcome: record.outcome,
    commit: shortCommit ?? record.attempts.at(-1)?.commit,
  });
}

/** Appends the public Analysis summary to a pull request body when Analysis ran. */
export function withAnalysisSummary(
  body: string,
  record: AnalysisRecord | undefined,
  shortCommit?: string,
): string {
  return record ? [body, "", analysisSummaryFromRecord(record, shortCommit)].join("\n") : body;
}

/** Builds the draft pull request body when Analysis refuses the change. Never includes commands, output or reasons. */
export function analysisRefusedPullRequestBody(
  ticketPath: string,
  analysis: AnalysisRecord,
  check: CheckRecord | undefined,
  sandbox: string,
): string {
  const intro = [
    `Implements \`${ticketPath}\`.`,
    "",
    "This pull request was opened as a draft.",
  ].join("\n");
  return withAnalysisSummary(withCheckResults(intro, check, sandbox), analysis);
}

export function incompleteAnalysisReason(
  result: CheckCommandResult,
  unreachableExitCode: number | undefined,
): string | undefined {
  if (result.timedOut) return "The Analysis command timed out.";
  if (result.exitCode === unreachableExitCode) return "The analyzer could not be reached.";
  if (result.exitCode === 126) return "The Analysis command could not be executed (exit 126).";
  if (result.exitCode === 127) return "The Analysis command was not found (exit 127).";
  return undefined;
}

/** Match literal values in one pass, preferring the longest match at each position. */
export function analysisRedactor(values: readonly string[]): (text: string) => string {
  // Sandcastle splits the stream at newlines and drops each line's trailing carriage return.
  const parts = values.flatMap((value) => [value, ...value.split(/\r?\n|\r$/)]);
  const ordered = [...new Set(parts)].filter(Boolean).sort((a, b) => b.length - a.length);
  if (ordered.length === 0) return (text) => text;
  const pattern = new RegExp(
    ordered.map((value) => value.replace(/[.*+?^{}$()|[\]\\]/g, "\\$&")).join("|"),
    "g",
  );
  return (text) => text.replace(pattern, "***");
}
