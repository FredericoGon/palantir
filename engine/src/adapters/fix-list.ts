import type { Config } from "../config.ts";
import { featureOfTicketId } from "../core/feature-branch.ts";
import { loadFeatureConfig } from "./feature-config.ts";
import type {
  ChosenComments,
  CommentKind,
  CommentToSend,
  ReviewComments,
  SkipReason,
} from "../core/fix-comments.ts";
import type { OpenPullRequest } from "../publisher.ts";
import type { ProviderName } from "../roles.ts";
import { checkProvider } from "../session.ts";
import type { Ticket } from "../tickets.ts";
import { latestFailingCheck } from "./fix-check.ts";
import {
  findFixableTicket,
  fixerSettings,
  nothingToFixRefusal,
  openQuestionRefusal,
} from "./fix-refusals.ts";
import {
  providerFor,
  pullRequestOf,
  readAndChoose,
  resumingOf,
  type FixOptions,
  type Resuming,
} from "./fix.ts";
import {
  noPullRequestRefusal,
  notOnOriginRefusal,
  originNotAtHeadRefusal,
  unpushedCommitsRefusal,
  worktreeRefusal,
} from "./pull-request-branch.ts";

export const FIX_LIST_SCHEMA_VERSION = 1;

/** What `isengard fix <ticket> --list --json` prints. */
export interface FixList {
  schemaVersion: number;
  ticket: string;
  pullRequest: { number: number; url: string };
  account: string;
  comments: CommentToSend[];
  skipped: {
    id: string;
    kind: CommentKind;
    path?: string;
    line?: number | null;
    author: string;
    body: string;
    url: string;
    reason: SkipReason;
  }[];
  checkFailing: boolean;
  /** `"nothing-to-fix"` when a note would lift the refusal, any other refusal's message, or null. */
  refusal: string | null;
}

export type ListOptions = Pick<
  FixOptions,
  "cwd" | "ticket" | "publisher" | "providerRefusal" | "sandbox"
>;

/** Refusal 3, which leaves no list to show: the pull request, and origin's branch at its head. */
function noListRefusal(
  cwd: string,
  ticket: Ticket,
  pr: OpenPullRequest | null,
): string | undefined {
  if (!pr) return noPullRequestRefusal(ticket, pr);
  return notOnOriginRefusal(cwd, ticket) ?? originNotAtHeadRefusal(cwd, ticket, pr);
}

/** Why the provider can't run now (a missing program or sign-in), as the fix would say it, or null. */
function cannotRun(options: ListOptions, config: Config, provider: ProviderName): string | null {
  try {
    checkProvider(options, config, provider);
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}

/** The refusal a fix without a note would meet, in the order of the spec's rules 2, 4, 5, 6 and 7 (all but the quota). */
function refusalOf(
  options: ListOptions,
  config: Config,
  ticket: Ticket,
  commentCount: number,
  resume: Resuming | undefined,
): string | null {
  const { cwd } = options;
  const early =
    (resume ? undefined : openQuestionRefusal(cwd, ticket)) ??
    unpushedCommitsRefusal(cwd, ticket, resume !== undefined, { command: "fix", role: "fixer" }) ??
    worktreeRefusal(cwd, ticket);
  if (early) return early;
  if (!resume && nothingToFixRefusal(cwd, ticket, null, commentCount)) return "nothing-to-fix";
  const { provider } = providerFor(cwd, config, ticket, resume);
  const settings = fixerSettings(config, provider);
  return typeof settings === "string" ? settings : cannotRun(options, config, provider);
}

/** The comments already handled in an open thread, as skipped ones: they are sent to no one. */
function handledSkips(read: ReviewComments, chosen: ChosenComments) {
  return chosen.handledThreads.flatMap((thread) =>
    thread.comments.map((c) => ({
      id: c.id,
      kind: "thread" as const,
      path: thread.path,
      line: thread.line,
      author: read.account,
      body: c.body,
      url: c.url,
      reason: "handled" as const,
    })),
  );
}

/** The comments a fix that carries on after its Question has saved, without the record's own fields. */
const savedComments = (resume: Resuming, account: string): CommentToSend[] =>
  resume.saved.comments.map(({ id, kind, path, line, outdated, body, url }) => ({
    id,
    kind,
    path,
    line,
    outdated,
    author: account,
    body,
    url,
  }));

/**
 * What a fix would send, skip and be refused for, spending nothing: no claim, session, record, quota check or local
 * branch. It fetches origin, which moves only remote-tracking refs. After an
 * answered Question of the fixer, the comments are the saved ones the fix carries on with; newer ones are in neither
 * list, as they wait for the fix after it. Throws when there is no list to show: no such ticket, a plan, a kept branch, no open pull request, or comments that can't be read.
 */
export async function listFix(options: ListOptions): Promise<FixList> {
  const { cwd } = options;
  const { config } = loadFeatureConfig(cwd, { named: featureOfTicketId(options.ticket) });
  const ticket = findFixableTicket(cwd, config, options.ticket);
  const pr = await pullRequestOf(options, ticket, config.baseBranch);
  const none = noListRefusal(cwd, ticket, pr);
  if (none || !pr) throw new Error(none);
  const { read, chosen } = await readAndChoose(options, ticket, pr);
  const resume = resumingOf(cwd, ticket);
  const comments = resume ? savedComments(resume, read.account) : [...chosen.send];
  return {
    schemaVersion: FIX_LIST_SCHEMA_VERSION,
    ticket: ticket.id,
    pullRequest: { number: pr.number, url: pr.url },
    account: read.account,
    comments,
    skipped: [...chosen.skipped, ...handledSkips(read, chosen)].map(({ path, line, ...rest }) => ({
      ...rest,
      ...(path !== null ? { path, line } : {}),
    })),
    checkFailing: latestFailingCheck(cwd, ticket.id, config.analysis !== undefined) !== null,
    refusal: refusalOf(options, config, ticket, comments.length, resume),
  };
}

const placeOf = (c: { path?: string | null; line?: number | null }): string =>
  c.path ? ` ${c.path}${c.line ? `:${String(c.line)}` : ""}` : "";

const excerpt = (body: string): string => {
  const line = body.trim().split("\n")[0] ?? "";
  return line.length > 80 ? `${line.slice(0, 77)}...` : line;
};

/** A line without control or text-direction characters: the comments are other people's text, shown in a terminal. */
const printable = (line: string): string => line.replace(/[\p{Cc}\p{Bidi_Control}]/gu, " ");

/** The same facts as the JSON, for a person. */
export function formatFixList(list: FixList): string {
  const lines = [`${list.ticket}: ${list.pullRequest.url} (signed in as ${list.account})`, ""];
  lines.push(list.comments.length ? "Would send:" : "Would send no comments.");
  list.comments.forEach((c, i) => {
    const outdated = c.outdated ? ", outdated" : "";
    lines.push(
      `  C${String(i + 1)}  ${c.kind}${placeOf(c)} by ${c.author}${outdated}: ${excerpt(c.body)}`,
    );
  });
  if (list.skipped.length) lines.push("", "Skipped:");
  for (const s of list.skipped) {
    lines.push(`  ${s.kind}${placeOf(s)} by ${s.author} (${s.reason}): ${excerpt(s.body)}`);
  }
  lines.push(
    "",
    list.checkFailing
      ? "The latest failing check output would be sent."
      : "No failing check output would be sent.",
  );
  if (list.refusal === "nothing-to-fix") {
    lines.push("A fix would be refused: there is nothing to fix. Give a note to ask for a change.");
  } else if (list.refusal) {
    lines.push(`A fix would be refused: ${list.refusal}`);
  }
  return lines.map(printable).join("\n");
}
