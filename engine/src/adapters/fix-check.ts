import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AnalysisRecord } from "../core/analysis.ts";
import type { CheckRecord } from "../core/check.ts";
import { failingCheckText } from "../core/fix-report.ts";
import { RECORDS_DIR, RECORDS_FILE, storedAnalysis } from "../records.ts";

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Skip fixes whose results were never published. */
function ticketOfLine(line: string, ticketId: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(line);
    if (!isObject(parsed) || parsed.kind !== "ticket" || parsed.ticket !== ticketId)
      return undefined;
    if (parsed.outcome === "not-fixed") return undefined;
    if (parsed.outcome === "asked" && isObject(parsed.fix)) return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

interface AnalysisRefusal {
  readonly commit: string | undefined;
  readonly findings: string;
  readonly record: AnalysisRecord | undefined;
}

const isPushedMerge = (record: Record<string, unknown>): boolean =>
  isObject(record.merge) && record.merge.pushed === true;

function commandOutputs(commands: readonly unknown[]): string[] {
  return commands.flatMap((command) =>
    isObject(command) && typeof command.output === "string" ? [command.output.trimEnd()] : [],
  );
}

/** An unrecognized record leaves the last applicable Analysis as it was. */
function analysisRefusal(record: Record<string, unknown>): AnalysisRefusal | null | undefined {
  const analysis = record.analysis;
  if (!isObject(analysis) || !Array.isArray(analysis.attempts)) return undefined;
  const last: unknown = analysis.attempts.at(-1);
  if (!isObject(last) || !Array.isArray(last.commands)) return undefined;
  if (record.outcome === "not-merged") {
    return isPushedMerge(record) && last.outcome === "passed" ? null : undefined;
  }
  if (last.outcome === "passed" || last.outcome === "not-analyzed") return null;
  if (last.outcome !== "refused") return undefined;
  return {
    commit: typeof last.commit === "string" ? last.commit : undefined,
    findings: ["Analysis refused this change.", ...commandOutputs(last.commands)].join("\n\n"),
    record: storedAnalysis(analysis),
  };
}

/** The findings from the ticket's latest applicable Check and Analysis, if either failed. */
export function latestFailingCheck(
  projectDir: string,
  ticketId: string,
  includeAnalysis = true,
): string | null {
  return latestFixFailures(projectDir, ticketId, includeAnalysis).findings;
}

export function latestFixFailures(
  projectDir: string,
  ticketId: string,
  includeAnalysis: boolean,
): {
  findings: string | null;
  refusedCommit: string | undefined;
  refusedAnalysis: AnalysisRecord | undefined;
} {
  let text: string;
  try {
    text = readFileSync(join(projectDir, RECORDS_DIR, RECORDS_FILE), "utf8");
  } catch {
    return { findings: null, refusedCommit: undefined, refusedAnalysis: undefined };
  }
  let check: CheckRecord | undefined;
  let analysis: AnalysisRefusal | null = null;
  for (const line of text.split("\n")) {
    const record = ticketOfLine(line, ticketId);
    if (!record) continue;
    if (record.outcome !== "not-merged" && isObject(record.check)) {
      check = record.check as unknown as CheckRecord;
    }
    const refusal = includeAnalysis ? analysisRefusal(record) : undefined;
    if (refusal !== undefined) analysis = refusal;
  }
  const { commit: refusedCommit, record: refusedAnalysis } = analysis ?? {};
  return {
    findings:
      [check ? failingCheckText(check) : null, analysis?.findings].filter(Boolean).join("\n\n") ||
      null,
    refusedCommit,
    refusedAnalysis,
  };
}
