import type { CheckCommandResult } from "./check.ts";

export const ANALYSIS_OUTPUT_TAIL_LIMIT = 12_000;

export interface AnalysisAttempt {
  readonly commit: string;
  readonly commands: readonly CheckCommandResult[];
}

export type AnalysisResult = AnalysisAttempt &
  (
    | { readonly outcome: "passed" | "refused" }
    | { readonly outcome: "not-analyzed"; readonly reason: string }
  );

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

/** Match literal values in one pass so replacements cannot expose overlaps or be redacted again. */
export function analysisRedactor(values: readonly string[]): (text: string) => string {
  // Sandcastle streams one line at a time, so mask each part of a multiline value as well.
  const parts = values.flatMap((value) => [value, ...value.split(/\r?\n/)]);
  const ordered = [...new Set(parts)].filter(Boolean).sort((a, b) => b.length - a.length);
  if (ordered.length === 0) return (text) => text;
  const pattern = new RegExp(
    ordered.map((value) => value.replace(/[.*+?^{}$()|[\]\\]/g, "\\$&")).join("|"),
    "g",
  );
  return (text) => text.replace(pattern, "***");
}
