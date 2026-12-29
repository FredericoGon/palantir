/**
 * Title and text of a feature's final pull request, built without Git or I/O. The ticket list sits between
 * two hidden comment markers, as does the Analysis summary when configured.
 */
import { analysisSummaryLine, type PublicAnalysisSummary } from "./analysis.ts";
import { pullRequestTitle } from "./ticket-key.ts";

export const TICKET_LIST_START = "<!-- isengard:tickets:start -->";
export const TICKET_LIST_END = "<!-- isengard:tickets:end -->";
const ANALYSIS_START = "<!-- isengard:analysis:start -->";
const ANALYSIS_END = "<!-- isengard:analysis:end -->";
const LEGACY_CHECKS =
  "Isengard did not check the feature as a whole; rely on CI and a review of the combined diff.";

export interface FinalPullRequestTicket {
  readonly id: string;
  readonly title: string;
  readonly status: string;
}

/** The spec's H1 heading without a leading `Spec:`, or undefined when the spec is missing or has no title. */
export function parseSpecTitle(specText: string | undefined): string | undefined {
  if (specText === undefined) return undefined;
  const heading = /^#[ \t]+(.+)$/m.exec(specText)?.at(1)?.trim();
  if (heading === undefined || heading === "") return undefined;
  const title = heading.replace(/^spec:\s*/i, "").trim();
  return title === "" ? undefined : title;
}

/**
 * The title of a new final pull request: `<key>: <title>` with a ticket key, `<feature>: <title>` without.
 * Without a title in the spec, the feature's name takes its place.
 */
export function finalPullRequestTitle(
  feature: string,
  specText: string | undefined,
  key: string | undefined,
): string {
  const title = parseSpecTitle(specText);
  if (title === undefined) return pullRequestTitle({ feature, title: feature, plan: true }, key);
  return pullRequestTitle({ feature, title }, key);
}

/** The feature's ticket list between the two hidden markers, with `wontfix` tickets marked as left out. */
export function formatTicketList(tickets: readonly FinalPullRequestTicket[], eol = "\n"): string {
  const lines = tickets.map((t) => {
    const suffix = t.status === "wontfix" ? " (wontfix, left out)" : "";
    return `- \`${t.id}\`: ${t.title}${suffix}`;
  });
  return [TICKET_LIST_START, ...lines, TICKET_LIST_END].join(eol);
}

/**
 * Replaces the ticket list between the two hidden markers while keeping everything before and after verbatim.
 * When either marker is missing (or the end marker only appears before the start), adds the marked list at the end.
 */
export function replaceTicketList(
  body: string,
  tickets: readonly FinalPullRequestTicket[],
): string {
  const eol = lineEnding(body);
  const list = formatTicketList(tickets, eol);
  return (
    replaceMarkedSection(body, TICKET_LIST_START, TICKET_LIST_END, list) ??
    appendSection(body, list, eol)
  );
}

function lineEnding(body: string): string {
  return body.includes("\r\n") ? "\r\n" : "\n";
}

function replaceMarkedSection(
  body: string,
  startMarker: string,
  endMarker: string,
  section: string,
): string | undefined {
  const firstStart = body.indexOf(startMarker);
  if (firstStart === -1) return undefined;
  const end = body.indexOf(endMarker, firstStart + startMarker.length);
  if (end === -1) return undefined;
  const start = body.lastIndexOf(startMarker, end);
  return `${body.slice(0, start)}${section}${body.slice(end + endMarker.length)}`;
}

function appendSection(body: string, section: string, eol: string): string {
  if (body.trim() === "") return section;
  const separator = body.endsWith(`${eol}${eol}`) ? "" : body.endsWith(eol) ? eol : `${eol}${eol}`;
  return `${body}${separator}${section}`;
}

/** Replaces the Analysis section or the legacy sentence, using only the public disposition. */
export function replaceAnalysisSection(body: string, analysis?: PublicAnalysisSummary): string {
  if (analysis === undefined) return body;
  const eol = lineEnding(body);
  const section = [
    ANALYSIS_START,
    analysisSummaryLine(analysis),
    "Review the combined diff.",
    ANALYSIS_END,
  ].join(eol);
  const marked = replaceMarkedSection(body, ANALYSIS_START, ANALYSIS_END, section);
  if (marked !== undefined) return marked;
  const legacy = body.indexOf(LEGACY_CHECKS);
  if (legacy === -1) return appendSection(body, section, eol);
  const before = body.slice(0, legacy);
  const after = body.slice(legacy + LEGACY_CHECKS.length);
  const separator = before === "" || before.endsWith("\n") ? "" : eol + eol;
  return before + separator + section + after;
}

/** The body of a new final pull request: spec path, marked ticket list, what was checked, and how to merge. */
export function finalPullRequestBody(
  specPath: string,
  tickets: readonly FinalPullRequestTicket[],
  analysis?: PublicAnalysisSummary,
): string {
  const body = [
    `Spec: \`${specPath}\``,
    "",
    "## Tickets",
    "",
    formatTicketList(tickets),
    "",
    "## Checks",
    "",
    `Each ticket was reviewed and checked on its own on the feature branch. ${LEGACY_CHECKS}`,
    "",
    "## Merging",
    "",
    'Merge with a squash or a merge commit. Do not use "Rebase and merge".',
  ].join("\n");
  return replaceAnalysisSection(body, analysis);
}
