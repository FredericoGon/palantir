import { readFileSync } from "node:fs";
import type { Config } from "../config.ts";
import { resumeProvider } from "../choice.ts";
import type { OpenPullRequest } from "../publisher.ts";
import { lastTicketRecords, latestTicketProvider, openQuestionRecords } from "../records.ts";
import type { AgentSettings, ProviderName } from "../roles.ts";
import {
  branchExistsOffline,
  listTickets,
  normalizeId,
  openQuestionOnBranch,
  type Ticket,
} from "../tickets.ts";
import { checkQuotaBeforeRun } from "./quota-check.ts";
import {
  noPullRequestRefusal,
  notOnOriginRefusal,
  originNotAtHeadRefusal,
  unpushedCommitsRefusal,
  worktreeRefusal,
} from "./pull-request-branch.ts";
import type { QuotaReader } from "./run-failure.ts";

/** The note as given: an empty or whitespace-only note counts as none. */
export function normalizeNote(note: string | undefined): string | null {
  return note === undefined || note.trim() === "" ? null : note;
}

/**
 * The developer's note from `--note` or `--note-file`. Both together are refused; the file is read here, before
 * anything else happens, and is never deleted.
 */
export function readNote(given: {
  note?: string | undefined;
  noteFile?: string | undefined;
}): string | null {
  if (given.note !== undefined && given.noteFile !== undefined) {
    throw new Error("Give the note with --note or with --note-file, not both.");
  }
  if (given.noteFile === undefined) return normalizeNote(given.note);
  let text: string;
  try {
    text = readFileSync(given.noteFile, "utf8");
  } catch (error) {
    throw new Error(`Cannot read the note file ${given.noteFile}: ${(error as Error).message}`, {
      cause: error,
    });
  }
  return normalizeNote(text);
}

/** Refusal 1: the ticket exists, is not a plan and has no kept branch. Returns the ticket. */
export function findFixableTicket(
  cwd: string,
  config: Config,
  ticketId: string,
  checkout?: string,
): Ticket {
  const id = normalizeId(ticketId);
  if (/^.+\/plan$/.test(id)) throw new Error("Plans can't be fixed yet.");
  const dirs = checkout !== undefined && checkout !== cwd ? [checkout, cwd] : [cwd];
  const ticket = dirs.flatMap((dir) => listTickets(dir, config)).find((t) => t.id === id);
  if (!ticket) throw new Error(`No ticket ${id}. Use <feature>/<NN>, as in the records.`);
  const last = lastTicketRecords(cwd).get(ticket.id)?.outcome;
  if ((last === "failed" || last === "blocked") && branchExistsOffline(cwd, ticket.branch)) {
    throw new Error(
      `${ticket.id} has a kept branch and no pull request to fix. Run \`isengard retry ${ticket.id}\` to start over.`,
    );
  }
  return ticket;
}

/** Refusal 2: the ticket has an open Question. */
export function openQuestionRefusal(cwd: string, ticket: Ticket): string | undefined {
  const open =
    openQuestionRecords(cwd).has(ticket.id) ||
    openQuestionOnBranch(cwd, `origin/${ticket.branch}`, ticket);
  return open
    ? `${ticket.id} has an open Question. Answer it with \`isengard answer ${ticket.id}\` first.`
    : undefined;
}

/**
 * Refusals 3 to 5, in order: the pull request and origin's branch, the local branch's own commits, and where the branch
 * is checked out. When `resuming` after the fixer's Question, its own unpushed commits are allowed.
 */
export function branchRefusal(
  cwd: string,
  ticket: Ticket,
  pr: OpenPullRequest | null,
  resuming = false,
): string | undefined {
  if (!pr) return noPullRequestRefusal(ticket, pr);
  return (
    notOnOriginRefusal(cwd, ticket) ??
    originNotAtHeadRefusal(cwd, ticket, pr) ??
    unpushedCommitsRefusal(cwd, ticket, resuming, { command: "fix", role: "fixer" }) ??
    worktreeRefusal(cwd, ticket)
  );
}

/** Refusal 6: there is nothing to fix without a note, an unhandled comment of the account, or a `check-failed` ticket. */
export function nothingToFixRefusal(
  cwd: string,
  ticket: Ticket,
  note: string | null,
  commentCount: number,
): string | undefined {
  if (note !== null || commentCount > 0) return undefined;
  if (lastTicketRecords(cwd).get(ticket.id)?.outcome === "check-failed") return undefined;
  return `There is nothing to fix in ${ticket.id}: it has no unhandled comment of yours on the pull request. Give the change you want with --note "<text>" or --note-file <path>.`;
}

/** The provider a fix runs on: the ticket's own, or the primary with the usual reason when that one is no longer listed. */
export function fixProvider(
  cwd: string,
  config: Config,
  ticket: Ticket,
): { provider: ProviderName; staleReason?: string } {
  const recorded = latestTicketProvider(cwd, ticket.id);
  return resumeProvider(
    config.providers,
    recorded === undefined ? undefined : { provider: recorded },
  );
}

/**
 * The fixer's settings for a provider, or the refusal that names the setting to add. Without a `providers` key the
 * settings can come from the role file and name another provider; its agent can't run in this one's sandbox.
 */
export function fixerSettings(config: Config, provider: ProviderName): AgentSettings | string {
  const forProvider = new Map(Object.entries(config.providerAgents)).get(provider);
  const settings = forProvider ? new Map(Object.entries(forProvider)).get("fixer") : undefined;
  if (settings?.provider === provider) return settings;
  return `The fixer has no model for ${provider}, this ticket's provider. Add a "fixer" setting with a "model" to that provider's \`agents\` (or, without a \`providers\` list, with a "provider" and a "model" to the top-level \`agents\`) in .isengard/config.json.`;
}

/** Refusal 7, the quota part: why the provider's quota is too low for the fixer's model, unless `ignoreQuota`. */
export async function quotaRefusal(params: {
  cwd: string;
  config: Config;
  provider: ProviderName;
  model: string;
  ignoreQuota: boolean;
  now: Date;
  readQuota?: QuotaReader | undefined;
  signal?: AbortSignal | undefined;
}): Promise<string | undefined> {
  const result = await checkQuotaBeforeRun({
    cwd: params.cwd,
    provider: params.provider,
    model: params.model,
    signal: params.signal,
    minQuotaPercent: params.config.minQuotaPercent,
    ...(params.ignoreQuota ? { ignoreQuota: true } : {}),
    now: params.now,
    ...(params.readQuota ? { readQuota: params.readQuota } : {}),
  });
  return result.ok ? undefined : result.low.reason;
}
