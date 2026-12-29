import { checkExecutionNote, failingCommands, type CheckRecord } from "./check.ts";
import { withMarker } from "./pull-request-marker.ts";

export const FIX_RESULTS = ["changed", "no-change", "disagreed"] as const;
export type ReportResult = (typeof FIX_RESULTS)[number];

/** One label's entry in the fixer's report. */
export interface FixReportEntry {
  readonly result: ReportResult;
  readonly explanation: string;
}

/** The fixer's report: an entry per label (`N` for the developer's note). */
export type FixReport = Readonly<Record<string, FixReportEntry>>;

/** The label of the developer's note in the fixer's prompt and report. */
export const NOTE_LABEL = "N";

/** The label of the latest failing check output in the fixer's prompt and report. */
export const CHECK_LABEL = "K";

/** The sentence that stands in for an explanation that quoted the note. */
export const AS_ASKED = "Done as asked in the note.";

/** The shortest line of a note that counts as a quotation when it appears word for word. */
const QUOTED_LINE_LENGTH = 20;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function entryOf(value: unknown): FixReportEntry | undefined {
  if (!isObject(value)) return undefined;
  const { result, explanation } = value;
  if (typeof explanation !== "string" || explanation.trim() === "") return undefined;
  const known = FIX_RESULTS.find((r) => r === result);
  return known ? { result: known, explanation: explanation.trim() } : undefined;
}

/**
 * Reads the `<fix-report>` tag from the fixer's output: the entries that are valid, and why the rest could not be read
 * (no tag, or JSON that does not parse). An entry that is not valid is left out, so that it counts as missing.
 */
export function parseFixReport(stdout: string): { report: FixReport; problem?: string } {
  const raw = [...stdout.matchAll(/<fix-report>([\s\S]*?)<\/fix-report>/g)].at(-1)?.[1];
  if (raw === undefined)
    return { report: {}, problem: "no <fix-report> tag was found in the reply" };
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    return {
      report: {},
      problem: `the <fix-report> tag does not hold valid JSON (${(error as Error).message})`,
    };
  }
  if (!isObject(value))
    return { report: {}, problem: "the <fix-report> JSON must be an object keyed by label" };
  return { report: storedFixReport(value) };
}

export function storedFixReport(value: unknown): FixReport {
  if (!isObject(value)) return {};
  const report: Record<string, FixReportEntry> = {};
  for (const [label, entry] of Object.entries(value)) {
    const valid = entryOf(entry);
    if (valid) report[label] = valid;
  }
  return report;
}

/** The labels with no valid entry in the report, in the order given. */
export function missingLabels(report: FixReport, labels: readonly string[]): string[] {
  return labels.filter((label) => !(label in report));
}

/** The prompt that asks the fixer's session, once, for the entries its report lacks. */
export function reportRequest(missing: readonly string[], problem: string | undefined): string {
  const why = problem ?? `it has no valid entry for ${missing.join(", ")}`;
  return [
    `Your report is incomplete: ${why}.`,
    `Reply with the whole report again as JSON inside a <fix-report> tag: an object keyed by label, with an entry for each of ${missing.join(", ")}, each { "result": "changed" | "no-change" | "disagreed", "explanation": "…" }. Do not change any files.`,
  ].join(" ");
}

/** Whether a line of the note, of 20 characters or more, appears word for word in the text. */
export function quotesNote(note: string, text: string): boolean {
  return note
    .split("\n")
    .map((line) => line.trim())
    .some((line) => line.length >= QUOTED_LINE_LENGTH && text.includes(line));
}

const HEADINGS = new Map([
  [NOTE_LABEL, "From the developer's note"],
  [CHECK_LABEL, "From the failing check"],
]);

const RESULT_WORDS: Readonly<Record<ReportResult, string>> = {
  changed: "Changed.",
  "no-change": "No change needed.",
  disagreed: "Done, with a disagreement.",
};

/** How the project's check went in a fix: `none` when the project has no check, `not-run` when nothing was committed to check. */
export type FixCheck = "none" | "not-run" | "passed" | "fixed" | "failed";

const CHECK_LINES: Readonly<Record<FixCheck, string>> = {
  none: "The project has no check, so none was run.",
  "not-run": "No code changed, so the project's check was not run.",
  failed: "The project's check still fails after one fix-up.",
  passed: "The project's check passed.",
  fixed: "The project's check failed at first and passed after one fix-up.",
};

/**
 * The summary comment, built by Isengard from the fixer's report: an entry per label, the check's result and the
 * hidden marker. An explanation that quotes the note is replaced; the note's own text is never put in.
 */
export function buildSummary(params: {
  report: FixReport;
  labels: readonly string[];
  note: string | null;
  check: FixCheck;
  sandbox: string;
  /** The commands that failed, named in the check's line when the check still fails. */
  failing?: readonly string[];
  /** The URL of each comment by its label; a comment's entry links to it. */
  commentUrls?: ReadonlyMap<string, string>;
  analysis?: string | undefined;
}): string {
  const byLabel = new Map(Object.entries(params.report));
  const entries = params.labels.flatMap((label) => {
    const entry = byLabel.get(label);
    if (!entry) return [];
    const explanation =
      params.note !== null && quotesNote(params.note, entry.explanation)
        ? AS_ASKED
        : entry.explanation;
    return [
      entryHeading(label, params.commentUrls),
      `${RESULT_WORDS[entry.result]} ${explanation}`,
    ];
  });
  return withMarker(
    [
      "## Fix summary",
      ...entries,
      "### Check",
      checkLine(params.check, params.failing ?? []),
      ...(params.check === "none" || params.check === "not-run"
        ? []
        : [checkExecutionNote(params.sandbox, "for this fix")]),
      ...(params.analysis === undefined ? [] : [params.analysis]),
    ].join("\n\n"),
  );
}

function entryHeading(label: string, urls: ReadonlyMap<string, string> | undefined): string {
  const fixed = HEADINGS.get(label);
  if (fixed) return `### ${fixed}`;
  const url = urls?.get(label);
  return url ? `### [Comment ${label}](${url})` : `### Comment ${label}`;
}

function checkLine(check: FixCheck, failing: readonly string[]): string {
  const line = CHECK_LINES[check];
  return check === "failed" && failing.length > 0
    ? `${line} Failing: ${failing.map((c) => `\`${c}\``).join(", ")}.`
    : line;
}

/** The failing commands of the check's last attempt, in the order they ran. */
export function failingCommandNames(record: CheckRecord | undefined): string[] {
  const last = record?.attempts.at(-1);
  return last ? failingCommands(last).map((c) => c.command) : [];
}

/**
 * The output of the failing commands of a check record's last attempt, as the fixer's prompt shows it, or null when
 * the check did not fail.
 */
export function failingCheckText(record: CheckRecord): string | null {
  if (record.outcome !== "failed") return null;
  const last = record.attempts.at(-1);
  const failed = last ? failingCommands(last) : [];
  if (failed.length === 0) return null;
  return failed
    .map((c) => {
      const how = c.timedOut ? "timed out" : `exit code ${String(c.exitCode)}`;
      return [`### \`${c.command}\` (${how})`, "```", (c.output ?? "").trimEnd(), "```"].join("\n");
    })
    .join("\n\n");
}
