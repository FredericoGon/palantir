import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { assignFromCycle, resumeProvider, suggestProviders, ticketsNeedingChoice } from "./choice.ts";
import {
  combineFeatureEstimates,
  type EstimateRange,
  type FeatureEstimate,
  type TicketEstimate,
} from "./core/estimate.ts";
import { formatLocalDateTime } from "./core/quota.ts";
import {
  lastTicketRecords,
  latestTicketProvider,
  pausedTicketRecords,
  type LatestTicketSummary,
  type PausedTicketRecord,
} from "./records.ts";
import type { Config } from "./config.ts";
import { loadFeatureConfig, type Feature, type FeatureConfig } from "./adapters/feature-config.ts";
import { commitsBehind, isFeatureReadyToFinish } from "./adapters/feature-state.ts";
import { featureOverviewHeader, readyToFinishMessage } from "./core/feature-branch.ts";
import { issuesDir, specPath } from "./core/ticket-paths.ts";
import { hasHumanStatus, ticketsWaitingForYou, type WaitingTicket } from "./core/waiting-for-you.ts";
import { git } from "./git.ts";
import { watchSkip } from "./session.ts";
import { claimHolder } from "./adapters/project-claim.ts";
import {
  computeTicketEstimates,
  type ChangedLinesBatcher,
  type TicketEstimateSubject,
} from "./adapters/ticket-estimates.ts";
import { blockerStatus, branchExistsOffline, findReadyTickets, listTickets, parseOpenQuestion, parseStatus, PLAN_PIPELINE, planTicket, resumeFor, type Ticket, type TicketSize } from "./tickets.ts";
import { BASE_WORKTREE } from "./watch.ts";

export type { EstimateRange, FeatureEstimate, TicketEstimate, TicketSize };

export const TICKETS_SCHEMA_VERSION = 10;

export const TICKET_STATES = [
  "ready",
  "blocked",
  "waiting-for-answer",
  "answered",
  "paused",
  "check-failed",
  "awaiting-review",
  "branch-kept",
  "done",
  "not-for-agent",
  "skipped",
] as const;
export type TicketState = (typeof TICKET_STATES)[number];

export interface PausedEntry {
  role: string;
  limit: string | null;
  resetsAt: string | null;
}

/** How a ticket's latest fix ended; never carries the developer's note. */
export interface LastFix {
  outcome: "fixed" | "not-fixed";
  reason: string | null;
  failedRef: string | null;
}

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
  /** The provider a ready ticket is suggested to run on, or an answered or paused ticket continues on; null otherwise. */
  provider: string | null;
  /** Where a paused ticket continues from and what it waits for; null when not paused. */
  paused: PausedEntry | null;
  /** The ticket's draft pull request link when its state is `check-failed`; null otherwise. */
  pullRequest: string | null;
  /** Commits on a `branch-kept` ticket's branch beyond the base; null when git could not count them and for every other state. */
  commitsAhead: number | null;
  /** The ticket's latest fix when it is the last thing that happened to the ticket (a `fixed` one, or an unsuccessful one with its reason and failed-branch ref); null otherwise. */
  lastFix: LastFix | null;
  /** Parsed `Size` field when present and valid; null otherwise. */
  size: TicketSize | null;
  /** Pre-run estimate for eligible tickets with a provider and enough comparable history; null otherwise. */
  estimate: TicketEstimate | null;
  /** One entry per configured provider for eligible tickets, with null entries for insufficient history. */
  estimatesByProvider: Record<string, TicketEstimate | null> | null;
}

export const PLAN_STATES = ["ready", "waiting-for-answer", "answered", "paused", "awaiting-review", "planned"] as const;
export type PlanState = (typeof PLAN_STATES)[number];

export interface FeatureEntry {
  slug: string;
  specPath: string | null;
  /** The spec's `Status:` line, or null with no spec. */
  specStatus: string | null;
  /** Where the spec stands in planning, or null when it isn't waiting to be planned. */
  plan: PlanState | null;
  /** Where a paused plan continues from and what it waits for; null when not paused. */
  planPaused: PausedEntry | null;
  /** The branch Isengard uses for the feature's plan, whether or not it exists. */
  planBranch: string;
  /** Combined pre-run estimate across remaining agent tickets with estimates; null when none have estimates. */
  estimate: FeatureEstimate | null;
  tickets: TicketEntry[];
}

export interface FeatureBranchOverview {
  /** The feature's folder name in the tickets folder. */
  feature: string;
  /** The project's base branch, where the final pull request goes. */
  into: string;
  /** Commits on `origin/<into>` not yet on the feature branch, or null when it can't be worked out. */
  behind: number | null;
  /** True when every ticket of the feature on `origin/<feature branch>` is `done` or `wontfix`, with at least one `done`. */
  readyToFinish: boolean;
}

export interface TicketsOverview {
  schemaVersion: number;
  base: string;
  source: "local" | "origin";
  /** The project's providers, the primary first. */
  providers: string[];
  /** Set when the project configures `featureBranch`; null otherwise. */
  featureBranch: FeatureBranchOverview | null;
  waitingForYou: WaitingTicket[];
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

interface PlanInfoParams {
  cwd: string;
  checkout: string;
  baseRef: string;
  config: Config;
  slug: string;
  specStatus: string | null;
  paused: Map<string, PausedTicketRecord>;
}

function planInfo(params: PlanInfoParams): { plan: PlanState | null; planPaused: PausedEntry | null } {
  const { cwd, checkout, baseRef, config, slug, specStatus, paused } = params;
  if (specStatus === "planned") return { plan: "planned", planPaused: null };
  const ticket = planTicket(config, slug);
  const ref = planRef(checkout, ticket.branch);
  if (ref) {
    let text: string;
    try {
      text = git(checkout, "show", `${ref}:${ticket.path}`);
    } catch {
      return { plan: null, planPaused: null };
    }
    if (parseOpenQuestion(text)) return { plan: "waiting-for-answer", planPaused: null };
    const pauseRecord = paused.get(ticket.id);
    if (pauseRecord && PLAN_PIPELINE.includes(pauseRecord.role)) {
      return {
        plan: "paused",
        planPaused: { role: pauseRecord.role, limit: pauseRecord.limit, resetsAt: pauseRecord.resetsAt },
      };
    }
    if (resumeFor(cwd, checkout, { ...ticket, branch: ref })) return { plan: "answered", planPaused: null };
    let ahead = 0;
    try {
      ahead = Number(git(checkout, "rev-list", "--count", `${baseRef}..${ref}`));
    } catch {
      ahead = 0;
    }
    return { plan: ahead > 0 ? "awaiting-review" : null, planPaused: null };
  }
  if (specStatus === "ready-for-planner" && !existsSync(join(checkout, issuesDir(config.ticketsDir, slug)))) {
    return { plan: "ready", planPaused: null };
  }
  return { plan: null, planPaused: null };
}

/** The ticket's latest fix, successful or not, when no other record came after it. */
function lastFixOf(record: LatestTicketSummary | undefined): LastFix | null {
  return record?.lastFix ? { ...record.lastFix } : null;
}

function fallbackTicketEntry(
  t: Ticket,
  build: (ticket: Ticket, state: TicketState, reason: string | null) => TicketEntry,
): TicketEntry {
  if (t.status === "done") return build(t, "done", "done");
  if (t.status === "needs-info") return build(t, "waiting-for-answer", "waiting for an answer");
  return build(t, "not-for-agent", `status is ${t.status || "missing"}, not ready-for-agent`);
}

function buildFeatureEntry(params: {
  cwd: string;
  checkout: string;
  baseRef: string;
  config: Config;
  slug: string;
  paused: Map<string, PausedTicketRecord>;
  all: Ticket[];
  entries: Map<string, TicketEntry>;
  entry: (t: Ticket, state: TicketState, reason: string | null) => TicketEntry;
}): FeatureEntry {
  const { cwd, checkout, baseRef, config, slug, paused, all, entries, entry } = params;
  const path = specPath(config.ticketsDir, slug);
  const specFile = join(checkout, path);
  const specStatus = existsSync(specFile) ? parseStatus(readFileSync(specFile, "utf8")) : null;
  const planDetails =
    specStatus !== null
      ? planInfo({ cwd, checkout, baseRef, config, slug, specStatus, paused })
      : { plan: null, planPaused: null };
  return {
    slug,
    specPath: specStatus !== null ? path : null,
    specStatus,
    plan: planDetails.plan,
    planPaused: planDetails.planPaused,
    planBranch: planTicket(config, slug).branch,
    estimate: null,
    tickets: all
      .filter((t) => t.feature === slug)
      .map((t) => entries.get(t.id) ?? fallbackTicketEntry(t, entry)),
  };
}

/** Whether a folder of the tickets folder is a feature the overview lists: it has tickets or a spec, and is the folder's feature when there is one. */
function isListedFeature(config: Config, checkout: string, folder: string): boolean {
  if (config.feature !== undefined && folder !== config.feature) return false;
  return existsSync(join(checkout, issuesDir(config.ticketsDir, folder))) || existsSync(join(checkout, specPath(config.ticketsDir, folder)));
}

/**
 * The watch's skip, minus tickets that keep their own state while their branch exists: paused tickets (held until
 * their reset) and `check-failed` tickets (held with their draft pull request until a human acts).
 */
function overviewWatchSkip(
  skip: (ticket: Ticket) => string | undefined,
  cwd: string,
  config: Config,
  paused: Map<string, PausedTicketRecord>,
  latestRecords: Map<string, LatestTicketSummary>,
): (ticket: Ticket) => string | undefined {
  return (ticket) => {
    const record = paused.get(ticket.id);
    const stillPaused = record !== undefined && config.pipeline.includes(record.role) && branchExistsOffline(cwd, ticket.branch);
    if (stillPaused) return undefined;
    const checkFailed = latestRecords.get(ticket.id)?.outcome === "check-failed" && branchExistsOffline(cwd, ticket.branch);
    if (checkFailed) return undefined;
    const outcome = latestRecords.get(ticket.id)?.outcome;
    const kept = (outcome === "failed" || outcome === "blocked") && branchExistsOffline(cwd, ticket.branch);
    return kept ? undefined : skip(ticket);
  };
}

function featureBranchOverview(
  cwd: string,
  feature: Feature | undefined,
  watching: boolean,
  ticketsDir: string,
): FeatureBranchOverview | null {
  if (feature === undefined) return null;
  const branchRef = watching ? `refs/remotes/origin/${feature.branch}` : `refs/heads/${feature.branch}`;
  return {
    feature: feature.name,
    into: feature.into,
    behind: commitsBehind(cwd, branchRef, `refs/remotes/origin/${feature.into}`),
    readyToFinish: isFeatureReadyToFinish(cwd, feature, ticketsDir),
  };
}

function suggestedTicketProviders(config: Config, cwd: string, ready: readonly Ticket[]): Map<string, string> {
  const unresumed = ticketsNeedingChoice(ready);
  const cycle = suggestProviders({
    providers: config.providers,
    reserveProviders: config.reserveProviders,
    lastUsed: latestTicketProvider(cwd),
  }).providers;
  const assigned = assignFromCycle(cycle, unresumed.length);
  const map = new Map<string, string>();
  for (const [index, ticket] of unresumed.entries()) {
    const provider = assigned.at(index);
    if (provider !== undefined) map.set(ticket.id, provider);
  }
  return map;
}

export interface TicketsOptions {
  cwd: string;
  /** When false, skip reading estimate history and Git changed-lines backfill (used by terminal listing). Defaults to true. */
  includeEstimates?: boolean;
  /** Override for batch Git changed-lines measurement, for tests. */
  measureChangedLines?: ChangedLinesBatcher;
}

function ticketSizeOf(t: Ticket): TicketSize | null {
  return t.size ? { label: t.size.label, estimatedLines: t.size.estimatedLines } : null;
}

function withEstimates(
  options: TicketsOptions,
  config: Config,
  all: readonly Ticket[],
  features: readonly FeatureEntry[],
): FeatureEntry[] {
  if (options.includeEstimates === false) return [...features];
  const smallById = new Map(all.map((t) => [t.id, t.small === true] as const));
  const subjects: TicketEstimateSubject[] = features.flatMap((f) =>
    f.tickets.map((t) => ({
      id: t.id,
      state: t.state,
      size: t.size,
      small: smallById.get(t.id) ?? false,
    })),
  );
  const estimates = computeTicketEstimates({
    cwd: options.cwd,
    config,
    tickets: subjects,
    ...(options.measureChangedLines === undefined
      ? {}
      : { measureChangedLines: options.measureChangedLines }),
  });
  return features.map((f) => {
    const updatedTickets = f.tickets.map((t): TicketEntry => {
      const byProvider = estimates.get(t.id);
      return {
        ...t,
        estimate: t.provider === null ? null : (byProvider?.get(t.provider) ?? null),
        estimatesByProvider: byProvider === undefined ? null : Object.fromEntries(byProvider),
      };
    });
    return { ...f, estimate: combineFeatureEstimates(updatedTickets), tickets: updatedTickets };
  });
}

/**
 * Every feature and ticket of the project with its readiness, worked out as the next session would: from
 * `.isengard/base/` and `origin/<base>` while a watch is alive (with the watch's skips), otherwise from the project
 * folder and the local base. Changes nothing and fetches nothing.
 */
export function tickets(
  options: TicketsOptions,
  { config, feature }: FeatureConfig = loadFeatureConfig(options.cwd, { fromWatch: true }),
): TicketsOverview {
  const { cwd } = options;
  const baseWorktree = join(cwd, BASE_WORKTREE);
  const watching = claimHolder(cwd)?.command === "watch" && existsSync(baseWorktree);
  const checkout = watching ? baseWorktree : cwd;
  const baseRef = watching ? `origin/${config.baseBranch}` : config.baseBranch;
  const paused = pausedTicketRecords(cwd);
  const latestRecords = lastTicketRecords(cwd);
  const found = findReadyTickets(cwd, config, {
    checkout,
    baseRef,
    ...(watching ? { skip: overviewWatchSkip(watchSkip(cwd, checkout, baseRef), cwd, config, paused, latestRecords) } : {}),
    offline: true,
  });

  const providers = config.providers;
  const suggestions = suggestedTicketProviders(config, cwd, found.ready);
  const entry = (t: Ticket, state: TicketState, reason: string | null, ready = false, commitsAhead: number | null = null): TicketEntry => ({
    id: t.id,
    path: t.path,
    title: t.title,
    branch: t.branch,
    status: t.status,
    blockedBy: t.blockedBy,
    ready,
    state,
    reason,
    provider: t.pause
      ? resumeProvider(providers, t.pause).provider
      : t.resume
        ? resumeProvider(providers, t.resume).provider
        : ready
          ? suggestions.get(t.id) ?? null
          : null,
    paused: t.pause ? { role: t.pause.role, limit: t.pause.limit, resetsAt: t.pause.resetsAt } : null,
    pullRequest: state === "check-failed" ? (latestRecords.get(t.id)?.pullRequest ?? null) : null,
    commitsAhead: state === "branch-kept" ? commitsAhead : null,
    lastFix: lastFixOf(latestRecords.get(t.id)),
    size: ticketSizeOf(t),
    estimate: null,
    estimatesByProvider: null,
  });
  const entries = new Map<string, TicketEntry>();
  for (const t of found.ready) {
    if (t.pause) entries.set(t.id, entry(t, "paused", null, true));
    else if (t.resume) entries.set(t.id, entry(t, "answered", null, true));
    else entries.set(t.id, entry(t, "ready", null, true));
  }
  for (const s of found.blocked) entries.set(s.ticket.id, entry(s.ticket, "blocked", s.reason));
  for (const s of found.skipped) entries.set(s.ticket.id, entry(s.ticket, s.kind ?? "skipped", s.reason, false, s.commitsAhead ?? null));

  const all = listTickets(checkout, config);
  const root = join(checkout, config.ticketsDir);
  const slugs = existsSync(root)
    ? readdirSync(root).sort().filter((f) => isListedFeature(config, checkout, f))
    : [];
  const rawFeatures = slugs.map((slug) =>
    buildFeatureEntry({ cwd, checkout, baseRef, config, slug, paused, all, entries, entry }),
  );
  const features = withEstimates(options, config, all, rawFeatures);
  const listed = features.flatMap((f) => f.tickets);
  const humanIds = new Set(listed.filter(hasHumanStatus).map((t) => t.id));
  const blockersDone = new Set(all
    .filter((t) => humanIds.has(t.id) && t.blockedBy.every(
      (id) => blockerStatus(checkout, baseRef, config.ticketsDir, all, t.feature, id) === "done",
    ))
    .map((t) => t.id));
  return {
    schemaVersion: TICKETS_SCHEMA_VERSION,
    base: config.baseBranch,
    source: watching ? "origin" : "local",
    providers: [...providers],
    featureBranch: featureBranchOverview(cwd, feature, watching, config.ticketsDir),
    waitingForYou: ticketsWaitingForYou(listed, blockersDone),
    features,
  };
}

function formatPaused(p: PausedEntry): string {
  const parts = [`at ${p.role}`];
  if (p.limit) parts.push(p.limit);
  parts.push(p.resetsAt ? `resets ${formatLocalDateTime(p.resetsAt)}` : "reset time unknown");
  return parts.join(", ");
}

function formatPlanLine(f: FeatureEntry): string {
  const detail = f.planPaused ? ` - ${formatPaused(f.planPaused)}` : "";
  return `  ${f.slug}  ${f.plan ?? ""}  (${f.specPath ?? ""})${detail}`;
}

function formatTicketDetail(t: TicketEntry): string | null {
  if (t.paused) return formatPaused(t.paused);
  if (t.reason && t.reason !== t.state) {
    return t.pullRequest && !t.reason.includes(t.pullRequest) ? `${t.reason} (${t.pullRequest})` : t.reason;
  }
  return t.pullRequest;
}

function formatHeader(overview: TicketsOverview): string {
  if (overview.featureBranch === null) return `Base ${overview.base} (${overview.source})`;
  return featureOverviewHeader(
    overview.base,
    overview.source,
    overview.featureBranch.into,
    overview.featureBranch.behind,
  );
}

function formatWaitingForYou(overview: TicketsOverview): string[] {
  if (overview.waitingForYou.length === 0) return [];
  const tickets = new Map(overview.features.flatMap((f) => f.tickets.map((t) => [t.id, t] as const)));
  const lines = ["", "Waiting for you"];
  for (const { id, holdsUp } of overview.waitingForYou) {
    const ticket = tickets.get(id);
    if (ticket === undefined) continue;
    const impact = holdsUp.length ? `${String(holdsUp.length)} (${holdsUp.join(", ")})` : "none";
    const state = ticket.state === "not-for-agent" ? ticket.status : ticket.state;
    lines.push(`  ${id}  holds up ${impact}  ${ticket.title} - ${state}`);
  }
  return lines;
}

export function formatTickets(overview: TicketsOverview, ticketsDir: string): string {
  const lines = [formatHeader(overview), ...formatWaitingForYou(overview)];
  const waiting = overview.features.filter((f) => f.plan !== null && f.plan !== "planned");
  if (waiting.length > 0) {
    lines.push("", "Specs waiting to be planned");
    for (const f of waiting) lines.push(formatPlanLine(f));
  }
  for (const feature of overview.features) {
    lines.push("", `${feature.slug}${feature.specPath ? ` (${feature.specPath})` : ""}`);
    if (feature.tickets.length === 0) lines.push("  no tickets");
    for (const t of feature.tickets) {
      const detail = formatTicketDetail(t);
      lines.push(`  ${t.id}  ${t.state}  ${t.title}${detail ? ` - ${detail}` : ""}`);
    }
  }
  if (overview.features.length === 0) lines.push("", `No features in ${ticketsDir}/.`);
  if (overview.featureBranch?.readyToFinish) {
    lines.push("", readyToFinishMessage(overview.base, overview.featureBranch.into));
  }
  return lines.join("\n");
}
