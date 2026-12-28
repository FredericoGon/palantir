import type { AnalysisOutcome } from "./analysis.ts";
import type { CheckOutcome } from "./check.ts";

export type ReviewVerdict = "ready" | "look-first";

export interface ReviewRequirement {
  readonly criterion: number;
  readonly text: string;
  readonly checked: boolean;
  readonly how: string;
  readonly waitsForCheck?: true;
}

export interface ReviewReport {
  readonly verdict: ReviewVerdict;
  readonly reason?: string;
  readonly requirements: readonly ReviewRequirement[];
  readonly triedOn: string;
  readonly fixed: readonly string[];
  readonly privateDetails: "none" | "settled";
}

type PartialReviewReport = Partial<ReviewReport> & Pick<ReviewReport, "requirements">;

interface ReviewReportGaps {
  readonly criteria: readonly number[];
  readonly fields: readonly string[];
}

export const NO_REVIEW_REPORT =
  "**The reviewer gave no report.** Nothing below says what was checked.";

const REVIEW_REPORT_LINE = /^\*Written by the reviewer at `[0-9a-f]{4,64}`\.\*\r?$/m;

/** Whether a pull request description holds a rendered reviewer's report. */
export function hasReviewReport(body: string): boolean {
  return REVIEW_REPORT_LINE.test(body);
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function nonBlank(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text === "" ? undefined : text;
}

function requirementOf(value: unknown): ReviewRequirement[] {
  if (!isObject(value)) return [];
  const { criterion, checked } = value;
  if (typeof criterion !== "number" || !Number.isSafeInteger(criterion) || criterion < 1) return [];
  if (typeof checked !== "boolean") return [];
  const text = nonBlank(value.text);
  const how = nonBlank(value.how);
  if (text === undefined || how === undefined) return [];
  return [
    {
      criterion,
      text,
      checked,
      how,
      ...(!checked && value.waitsForCheck === true ? { waitsForCheck: true } : {}),
    },
  ];
}

/** The last valid entry for a criterion takes precedence. */
export function mergeReviewRequirements(
  first: readonly ReviewRequirement[],
  second: readonly ReviewRequirement[],
): ReviewRequirement[] {
  const entries = new Map<number, ReviewRequirement>();
  for (const entry of [...first, ...second]) entries.set(entry.criterion, entry);
  return [...entries.values()].sort((a, b) => a.criterion - b.criterion);
}

/** Reads the last tag, retaining valid fields and entries even when the report is incomplete. */
export function parseReviewReport(stdout: string): {
  report: PartialReviewReport;
  problem?: string;
} {
  const raw = [...stdout.matchAll(/<review-report>([\s\S]*?)<\/review-report>/g)].at(-1)?.[1];
  if (raw === undefined)
    return {
      report: { requirements: [] },
      problem: "no <review-report> tag was found in the reply",
    };
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return {
      report: { requirements: [] },
      problem: "the <review-report> tag does not hold valid JSON",
    };
  }
  if (!isObject(value))
    return { report: { requirements: [] }, problem: "the <review-report> JSON must be an object" };
  return { report: readReviewReport(value) };
}

/** Reads the fields shared by a reviewer's reply and its stored report. */
export function readReviewReport(value: Record<string, unknown>): PartialReviewReport {
  const { verdict, requirements, fixed, privateDetails } = value;
  const reason = nonBlank(value.reason);
  const triedOn = nonBlank(value.triedOn);
  return {
    requirements: Array.isArray(requirements)
      ? mergeReviewRequirements([], requirements.flatMap(requirementOf))
      : [],
    ...(verdict === "ready" || verdict === "look-first" ? { verdict } : {}),
    ...(reason === undefined ? {} : { reason }),
    ...(triedOn === undefined ? {} : { triedOn }),
    ...(Array.isArray(fixed) && fixed.every((entry: unknown) => typeof entry === "string")
      ? { fixed: fixed.map((entry) => entry.trim()).filter((entry) => entry !== "") }
      : {}),
    ...(privateDetails === "none" || privateDetails === "settled" ? { privateDetails } : {}),
  };
}

export function countChecklist(ticket: string): number {
  return [...ticket.matchAll(/^[ \t]*-[ \t]+\[[ xX]\](?=[ \t]|$)/gm)].length;
}

export function missingReviewReport(
  report: PartialReviewReport,
  checklistCount: number,
): ReviewReportGaps {
  const covered = new Set(report.requirements.map((entry) => entry.criterion));
  const criteria = Array.from({ length: checklistCount }, (_, index) => index + 1).filter(
    (criterion) => !covered.has(criterion),
  );
  const fields: string[] = [];
  if (checklistCount === 0 && covered.size === 0) fields.push("at least one requirement");
  if (report.verdict === undefined) fields.push("verdict");
  if (report.verdict === "look-first" && report.reason === undefined)
    fields.push("reason for look-first");
  if (report.triedOn === undefined) fields.push("triedOn");
  if (report.privateDetails === undefined) fields.push("privateDetails");
  if (report.fixed === undefined) fields.push("fixed");
  return { criteria, fields };
}

export function reviewReportRequest(
  missing: ReviewReportGaps,
  problem: string | undefined,
): string {
  const gaps = [...missing.fields];
  if (missing.criteria.length > 0) gaps.unshift(`criteria ${missing.criteria.join(", ")}`);
  const why = [problem, gaps.length > 0 ? `missing ${gaps.join("; ")}` : undefined]
    .filter((part) => part !== undefined)
    .join("; ");
  const explanation = why === "" ? "" : `: ${why}`;
  return `Your report is incomplete${explanation}. Reply with the whole report again as JSON inside a <review-report> tag. Do not change any files.`;
}

interface ReviewContext {
  readonly checkOutcome?: CheckOutcome | undefined;
  readonly analysisOutcome?: AnalysisOutcome | undefined;
  readonly ticketStatus?: string;
}

type ReviewFirstLine =
  | { readonly verdict: "ready"; readonly line: string; readonly reason?: never }
  | { readonly verdict: "look-first"; readonly line: string; readonly reason?: string };

function oneLine(text: string): string {
  let line = "";
  for (const character of text.replace(/\s+/g, " ").trim()) {
    if (line.length + character.length > 300) break;
    line += character;
  }
  return line.trimEnd();
}

function markdownText(text: string): string {
  const line = oneLine(text);
  if (!/[@#<>&[\]`\\*_~|:]|www\.|\b(?:gh-\d+|[\da-f]{7,40})\b/i.test(line)) return line;
  // A longer delimiter keeps backticks in a field from ending its code span.
  const longest = Math.max(0, ...(line.match(/`+/g) ?? []).map((run) => run.length));
  const delimiter = "`".repeat(longest + 1);
  // Isengard looks for its marker in raw Markdown, so break the comment across code spans.
  const contents = line.replaceAll("<!-- ", `<!-- ${delimiter} ${delimiter} `);
  return `${delimiter} ${contents} ${delimiter}`;
}

function lookFirst(reason: string | undefined): ReviewFirstLine {
  if (reason === undefined) return { verdict: "look-first", line: "**Look at this first**" };
  return {
    verdict: "look-first",
    line: `**Look at this first:** ${markdownText(reason)}`,
    reason,
  };
}

function settledByCheck(entry: ReviewRequirement, outcome: CheckOutcome | undefined): boolean {
  return (
    !entry.checked && entry.waitsForCheck === true && (outcome === "passed" || outcome === "fixed")
  );
}

/** The Markdown first line and its verdict and plain-text reason for records. */
export function reviewFirstLine(
  report: Pick<ReviewReport, "verdict" | "reason" | "requirements">,
  context: ReviewContext = {},
): ReviewFirstLine {
  if (context.checkOutcome === "failed") return lookFirst("the project's check failed");
  if (context.analysisOutcome === "refused") {
    return lookFirst("the project's analysis refused this change");
  }
  const reason = nonBlank(oneLine(report.reason ?? ""));
  if (context.ticketStatus === "ready-for-human")
    return lookFirst(reason ?? "a check is left for you");
  const unchecked = report.requirements.filter(
    (entry) => !entry.checked && !settledByCheck(entry, context.checkOutcome),
  ).length;
  if (unchecked === 1) return lookFirst(reason ?? "1 unchecked criterion");
  if (unchecked > 1) return lookFirst(reason ?? `${String(unchecked)} unchecked criteria`);
  if (report.verdict === "look-first") return lookFirst(reason);
  return { verdict: "ready", line: "**Ready for you**" };
}

interface LaterCommit {
  readonly shortHash: string;
  readonly subject: string;
}

export function renderReviewReport(params: {
  readonly report: ReviewReport;
  readonly commit: string;
  readonly context?: ReviewContext;
  readonly laterCommits?: readonly LaterCommit[];
}) {
  const { report, commit, context, laterCommits = [] } = params;
  const { line, ...review } = reviewFirstLine(report, context);
  const requirements = report.requirements.map((entry) => {
    const settled = settledByCheck(entry, context?.checkOutcome);
    const icon = entry.checked || settled ? "✅" : "⚠️";
    const note = settled ? " (Isengard's check passed)" : "";
    return `- ${icon} ${markdownText(entry.text)}: *${markdownText(entry.how)}*${note}`;
  });
  const fixed = report.fixed.map(markdownText).join(", ");
  const privateDetails =
    report.privateDetails === "settled" ? "settled with the developer" : "none found";
  const lines = [
    line,
    "",
    "**Requirements**",
    ...requirements,
    "",
    `**Tried on:** ${markdownText(report.triedOn)}`,
    `**Fixed by the reviewer:** ${fixed === "" ? "nothing" : fixed}`,
    `**Private details:** ${privateDetails}`,
    "",
    `*Written by the reviewer at \`${commit}\`.*`,
  ];
  if (laterCommits.length > 0) {
    const later = laterCommits.map(
      ({ shortHash, subject }) => `\`${shortHash}\` ${markdownText(subject)}`,
    );
    lines.push(`Commits after the review: ${later.join(", ")}.`);
  }
  return { markdown: lines.join("\n"), review };
}
