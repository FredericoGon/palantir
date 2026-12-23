/**
 * Title and text of a feature's final pull request, built without Git or I/O. The ticket list sits between
 * two hidden comment markers so running `isengard finish` again can replace only the list.
 */
import { pullRequestTitle } from "./ticket-key.ts";

export const TICKET_LIST_START = "<!-- isengard:tickets:start -->";
export const TICKET_LIST_END = "<!-- isengard:tickets:end -->";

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
  const eol = body.includes("\r\n") ? "\r\n" : "\n";
  const list = formatTicketList(tickets, eol);
  const firstStart = body.indexOf(TICKET_LIST_START);
  const end =
    firstStart === -1 ? -1 : body.indexOf(TICKET_LIST_END, firstStart + TICKET_LIST_START.length);
  if (firstStart !== -1 && end !== -1) {
    const start = body.lastIndexOf(TICKET_LIST_START, end);
    return `${body.slice(0, start)}${list}${body.slice(end + TICKET_LIST_END.length)}`;
  }
  if (body.trim() === "") return list;
  const separator = body.endsWith(`${eol}${eol}`) ? "" : body.endsWith(eol) ? eol : `${eol}${eol}`;
  return `${body}${separator}${list}`;
}

/** The body of a new final pull request: spec path, marked ticket list, what was checked, and how to merge. */
export function finalPullRequestBody(
  specPath: string,
  tickets: readonly FinalPullRequestTicket[],
): string {
  return [
    `Spec: \`${specPath}\``,
    "",
    "## Tickets",
    "",
    formatTicketList(tickets),
    "",
    "## Checks",
    "",
    "Each ticket was reviewed and checked on its own on the feature branch. Isengard did not check the feature as a whole; rely on CI and a review of the combined diff.",
    "",
    "## Merging",
    "",
    'Merge with a squash or a merge commit. Do not use "Rebase and merge".',
  ].join("\n");
}
