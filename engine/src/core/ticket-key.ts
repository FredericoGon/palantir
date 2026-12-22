/** The parts of a ticket a pull request title is built from. */
export interface TitledTicket {
  feature: string;
  title: string;
  /** Whether the ticket is a feature's plan, whose title already names the feature (`<feature>: tickets`). */
  plan?: boolean;
}

/** Why a `ticketKey` pattern cannot be used, or undefined when it can: it must compile and must not match empty text. */
export function ticketKeyProblem(pattern: string): string | undefined {
  let expression: RegExp;
  try {
    expression = new RegExp(pattern, "i");
  } catch (error) {
    return `is not a valid regular expression (${(error as Error).message})`;
  }
  return expression.test("")
    ? "matches empty text, so it would find a key in every feature name"
    : undefined;
}

/** The ticket key: the first match of the pattern in the feature's folder name, ignoring case, in capitals; undefined without a pattern or a match. */
export function ticketKey(pattern: string | undefined, feature: string): string | undefined {
  if (pattern === undefined) return undefined;
  return new RegExp(pattern, "i").exec(feature)?.[0].toUpperCase();
}

/** The ticket key for a ticket, with one warning when the pattern is set but does not match the feature name. */
export function ticketKeyFor(
  pattern: string | undefined,
  feature: string,
  warn: (line: string) => void,
): string | undefined {
  const key = ticketKey(pattern, feature);
  if (pattern !== undefined && key === undefined) {
    warn(
      `ticketKey pattern "${pattern}" does not match feature "${feature}"; pull request titles start with the feature name instead.`,
    );
  }
  return key;
}

/** A pull request's title: `<key>: <ticket title>` with a key, `<feature>: <ticket title>` without; a plan keeps its title and gains the key in front. */
export function pullRequestTitle(ticket: TitledTicket, key: string | undefined): string {
  if (ticket.plan === true) return key === undefined ? ticket.title : `${key}: ${ticket.title}`;
  return `${key ?? ticket.feature}: ${ticket.title}`;
}
