import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { resumeProvider, suggest, ticketsNeedingChoice } from "./choice.ts";
import { latestTicketProvider } from "./records.ts";
import { loadConfig, type Config } from "./config.ts";
import { git } from "./git.ts";
import { watchSkip } from "./session.ts";
import { claimHolder } from "./adapters/project-claim.ts";
import { findReadyTickets, listTickets, parseOpenQuestion, parseStatus, planTicket, resumeFor, type Ticket } from "./tickets.ts";
import { BASE_WORKTREE } from "./watch.ts";

export const TICKETS_SCHEMA_VERSION = 3;

export const TICKET_STATES = [
  "ready",
  "blocked",
  "waiting-for-answer",
  "answered",
  "awaiting-review",
  "done",
  "not-for-agent",
  "skipped",
] as const;
export type TicketState = (typeof TICKET_STATES)[number];

export interface TicketEntry {
  id: string;
  path: string;
  title: string;
  /** The branch Isengard uses for the ticket, whether or not it exists. */
  branch: string;
  status: string;
  blockedBy: string[];
  ready: boolean;
  state: TicketState;
  reason: string | null;
  /** The provider a ready ticket is suggested to run on, or an answered ticket resumes on; null otherwise. */
  provider: string | null;
}

export const PLAN_STATES = ["ready", "waiting-for-answer", "answered", "awaiting-review", "planned"] as const;
export type PlanState = (typeof PLAN_STATES)[number];

export interface FeatureEntry {
  slug: string;
  specPath: string | null;
  /** The spec's `Status:` line, or null with no spec. */
  specStatus: string | null;
  /** Where the spec stands in planning, or null when it isn't waiting to be planned. */
  plan: PlanState | null;
  /** The branch Isengard uses for the feature's plan, whether or not it exists. */
  planBranch: string;
  tickets: TicketEntry[];
}

export interface TicketsOverview {
  schemaVersion: number;
  base: string;
  source: "local" | "origin";
  /** The project's providers, the primary first. */
  providers: string[];
  features: FeatureEntry[];
}

/** The plan branch as a ref that exists: the local branch, else the remote one, else undefined. */
function planRef(checkout: string, branch: string): string | undefined {
  for (const ref of [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`]) {
    try {
      git(checkout, "rev-parse", "--verify", "--quiet", ref);
      return ref;
    } catch {
      continue;
    }
  }
  return undefined;
}

function planState(
  cwd: string,
  checkout: string,
  baseRef: string,
  config: Config,
  slug: string,
  specStatus: string | null,
): PlanState | null {
  if (specStatus === "planned") return "planned";
  const ticket = planTicket(config, slug);
  const ref = planRef(checkout, ticket.branch);
  if (ref) {
    let text: string;
    try {
      text = git(checkout, "show", `${ref}:${ticket.path}`);
    } catch {
      return null;
    }
    if (parseOpenQuestion(text)) return "waiting-for-answer";
    if (resumeFor(cwd, checkout, { ...ticket, branch: ref })) return "answered";
    let ahead = 0;
    try {
      ahead = Number(git(checkout, "rev-list", "--count", `${baseRef}..${ref}`));
    } catch {
      ahead = 0;
    }
    return ahead > 0 ? "awaiting-review" : null;
  }
  if (specStatus === "ready-for-planner" && !existsSync(join(checkout, ".scratch", slug, "issues"))) return "ready";
  return null;
}

/**
 * Every feature and ticket of the project with its readiness, worked out as the next session would: from
 * `.isengard/base/` and `origin/<base>` while a watch is alive (with the watch's skips), otherwise from the project
 * folder and the local base. Changes nothing and fetches nothing.
 */
export function tickets(options: { cwd: string }): TicketsOverview {
  const { cwd } = options;
  const config = loadConfig(cwd);
  const baseWorktree = join(cwd, BASE_WORKTREE);
  const watching = claimHolder(cwd)?.command === "watch" && existsSync(baseWorktree);
  const checkout = watching ? baseWorktree : cwd;
  const baseRef = watching ? `origin/${config.baseBranch}` : config.baseBranch;
  const found = findReadyTickets(cwd, config, {
    checkout,
    baseRef,
    skip: watching ? watchSkip(cwd, checkout, baseRef) : undefined,
  });

  const providers = config.providers;
  const suggestions = new Map<string, string>();
  const unresumed = ticketsNeedingChoice(found.ready);
  suggest(providers, latestTicketProvider(cwd), unresumed.length).forEach((p, i) => suggestions.set(unresumed[i]!.id, p));
  const entry = (t: Ticket, state: TicketState, reason: string | null, ready = false): TicketEntry => ({
    id: t.id,
    path: t.path,
    title: t.title,
    branch: t.branch,
    status: t.status,
    blockedBy: t.blockedBy.map((n) => `${t.feature}/${n}`),
    ready,
    state,
    reason,
    provider: t.resume ? resumeProvider(providers, t.resume).provider : ready ? suggestions.get(t.id) ?? null : null,
  });
  const entries = new Map<string, TicketEntry>();
  for (const t of found.ready) {
    entries.set(t.id, t.resume ? entry(t, "answered", null, true) : entry(t, "ready", null, true));
  }
  for (const s of found.blocked) entries.set(s.ticket.id, entry(s.ticket, "blocked", s.reason));
  for (const s of found.skipped) entries.set(s.ticket.id, entry(s.ticket, s.kind ?? "skipped", s.reason));

  const all = listTickets(checkout, config);
  const scratch = join(checkout, ".scratch");
  const slugs = existsSync(scratch)
    ? readdirSync(scratch).sort().filter((f) => existsSync(join(scratch, f, "issues")) || existsSync(join(scratch, f, "spec.md")))
    : [];
  return {
    schemaVersion: TICKETS_SCHEMA_VERSION,
    base: config.baseBranch,
    source: watching ? "origin" : "local",
    providers: [...providers],
    features: slugs.map((slug) => {
      const specFile = join(scratch, slug, "spec.md");
      const specStatus = existsSync(specFile) ? parseStatus(readFileSync(specFile, "utf8")) : null;
      return {
        slug,
        specPath: specStatus !== null ? `.scratch/${slug}/spec.md` : null,
        specStatus,
        plan: specStatus !== null ? planState(cwd, checkout, baseRef, config, slug, specStatus) : null,
        planBranch: planTicket(config, slug).branch,
        tickets: all
          .filter((t) => t.feature === slug)
          .map((t) => {
            const known = entries.get(t.id);
            if (known) return known;
            if (t.status === "done") return entry(t, "done", "done");
            if (t.status === "needs-info") return entry(t, "waiting-for-answer", "waiting for an answer");
            return entry(t, "not-for-agent", `status is ${t.status || "missing"}, not ready-for-agent`);
          }),
      };
    }),
  };
}

export function formatTickets(overview: TicketsOverview): string {
  const lines = [`Base ${overview.base} (${overview.source})`];
  const waiting = overview.features.filter((f) => f.plan !== null && f.plan !== "planned");
  if (waiting.length > 0) {
    lines.push("", "Specs waiting to be planned");
    for (const f of waiting) lines.push(`  ${f.slug}  ${f.plan}  (${f.specPath})`);
  }
  for (const feature of overview.features) {
    lines.push("", `${feature.slug}${feature.specPath ? ` (${feature.specPath})` : ""}`);
    if (feature.tickets.length === 0) lines.push("  no tickets");
    for (const t of feature.tickets) {
      lines.push(`  ${t.id}  ${t.state}  ${t.title}${t.reason && t.reason !== t.state ? ` - ${t.reason}` : ""}`);
    }
  }
  if (overview.features.length === 0) lines.push("", "No features in .scratch/.");
  return lines.join("\n");
}
