import { askProviders, ChoiceError, resumeProvider, suggest, ticketsNeedingChoice, type Terminal } from "./choice.ts";
import { formatQuotas, readQuotas, withQuotaRecording, type QuotaReport } from "./quota.ts";
import { createSandbox, type AgentProvider, type SandboxProvider } from "@ai-hero/sandcastle";
import { antigravityRefusal, buildAgent, hasAttributionPreference, buildSandbox, readyCommands, withSignInLink, withRunTotals, withSessionId } from "./agents.ts";
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { loadConfig, type Config } from "./config.ts";
import { UnreadableCommitsError, withOwnCommitList } from "./adapters/commits.ts";
import { checkQuotaBeforeRun } from "./adapters/quota-check.ts";
import { runCheckAttempt, type CheckSandbox } from "./adapters/run-check.ts";
import { resolveRunFailure, withFailureSignals, type QuotaReader } from "./adapters/run-failure.ts";
import { readWatchTicketStates } from "./adapters/watch-history.ts";
import {
  buildCheckRecord,
  attemptPassed,
  type CheckAttempt,
  checkFailedPullRequestBody,
  failingCommands,
  type CheckRecord,
} from "./core/check.ts";
import { formatLocalDateTime, type LowLimit } from "./core/quota.ts";
import { decideWatchSkip } from "./core/watch.ts";
import { git, gitOk } from "./git.ts";
import { asPublisher, ghPublisher, type OpenPullRequest, type PullRequestOpener } from "./publisher.ts";
import { merge } from "./merge.ts";
import { appendRecord, latestTicketProvider, lastRoleSession, sumUsage, UNKNOWN_TOKENS, RECORD_SCHEMA_VERSION, type RecordedLowLimit, type StartedBy, type TicketPause, type Tokens, type RunFailure, type RunRecord, type RunOutcome, type RunStart, type TicketRecord } from "./records.ts";
import { writeFinding, type FindingSource } from "./home.ts";
import { runRetro, type Finding } from "./retro.ts";
import { buildAnswerPrompt, buildCheckFixUpPrompt, buildPrompt, hashRoleText, loadRoles, type AgentSettings, type ProviderName } from "./roles.ts";
import { StatusWriter, type WatchSection } from "./status.ts";
import { claimProject, refuseIfHeld } from "./adapters/project-claim.ts";
import type { ClaimHandle } from "./core/claim.ts";
import { tickets } from "./overview.ts";
import { findReadyTickets, normalizeId, openQuestionOnBranch, planPullRequestBody, resumeFor, statusOnBranch, ticketsOnBranch, type OpenQuestion, type Ticket } from "./tickets.ts";

export type Outcome =
  | "done"
  | "ready-for-human"
  | "check-failed"
  | "blocked"
  | "no-commits"
  | "failed"
  | "asked"
  | "paused";

/** Throws why a provider cannot run now, before any sandbox starts or run record is written. */
export function checkProvider(options: { providerRefusal?: (provider: ProviderName) => string | undefined }, provider: ProviderName): void {
  const why = options.providerRefusal ? options.providerRefusal(provider) : provider === "antigravity" ? antigravityRefusal() : undefined;
  if (why) throw new Error(why);
}

export interface RunOptions {
  /** The project's root directory. */
  cwd: string;
  /** Why a provider cannot run now, or undefined; replaces the real check of `agy` and the sign-in, for tests. */
  providerRefusal?: (provider: ProviderName) => string | undefined;
  dryRun: boolean;
  /** `--ignore-quota`: skip the quota check before starting runs, including limits just hit. */
  ignoreQuota?: boolean;
  /** Internal: caller already checked the first role's quota just before handing over; later roles still check. */
  firstRoleQuotaChecked?: boolean;
  /** `--provider`: a listed provider's name puts every ticket on it; `alternate` takes the suggestion. */
  provider?: string;
  /** The provider each ticket (by id) runs on, already chosen; tickets it leaves out take the primary. Resumed tickets ignore it. */
  providerFor?: Record<string, ProviderName>;
  /** Asks which provider each ticket runs on; without it, a session with two providers puts the tickets on the primary. */
  terminal?: Terminal;
  /** With two providers, no `provider`, no `providerFor` and no `terminal`, refuse (exit 2) instead of using the primary. */
  requireChoice?: boolean;
  /** Limits how many tickets this session takes; overrides the config's `maxTickets`. */
  maxTickets?: number;
  /** `isengard run <ticket>`: runs just this ticket (`<feature>/<NN>`) when it is ready, and refuses with its reason when not. */
  ticket?: string;
  /** Takes only this ticket (by id) from the ready tickets; used when answering resumes one ticket. */
  only?: string;
  /** Where tickets, specs and prompts are read and ticket branches are cut from; the project folder when absent. */
  checkout?: string;
  /** The ref ticket branches are cut from and blockers must be done on; the base branch when absent. */
  baseRef?: string;
  /** Set by a watch: the live status keeps this `watch` section, and a session with nothing to run writes nothing. */
  watch?: WatchSection;
  /** The claim the caller already holds for this session; without it, and without `watch`, the session takes its own. */
  claim?: ClaimHandle;
  /** What started the session, as its ticket records say; `run` when absent. */
  startedBy?: StartedBy;
  /** The clock the ticket records' start time is read from; for tests. */
  now?: () => Date;
  /** Reads a provider's quota before a run and when a limit failure has no reset time; for tests. */
  readQuota?: QuotaReader;
  /** Seconds without output before Sandcastle ends an agent; for tests. */
  idleTimeoutSeconds?: number;
  /** Seconds before a check command times out; 20 minutes when absent; for tests. */
  checkTimeoutSeconds?: number;
  /** A watch's daily cap: how many more tickets may start, and why the rest do not. */
  cap?: { remaining: number; reason: string };
  /** Checked between tickets: the session takes no further ticket once it returns true. */
  shouldStop?: () => boolean;
  /** Aborted to end the ticket at work as a failed one. */
  signal?: AbortSignal;
  /** How often the live status is refreshed when nothing changes; for tests. */
  statusRefreshMs?: number;
  log?: (line: string) => void;
  warn?: (line: string) => void;
  /** Overrides, for tests: the agent a role runs with, the sandbox and the publisher. */
  agent?: (role: string, settings: AgentSettings) => AgentProvider;
  /** The folder the role files are read from; for tests. */
  rolesDir?: string;
  sandbox?: SandboxProvider;
  publisher?: PullRequestOpener;
}

export interface RunResult {
  ready: Ticket[];
  results: {
    ticket: Ticket;
    outcome: Outcome;
    pullRequest?: string;
    question?: TicketRecord["question"];
    pause?: TicketPause;
    lowLimit?: RecordedLowLimit;
    failure?: RunFailure;
    /** The ticket's status on its branch, when its pipeline stopped without finishing or asking. */
    status?: string;
    error?: string;
  }[];
  skipped: { ticket: Ticket; reason: string }[];
  /** The setup issues the session found, each with the file it was written to. */
  setupIssues: { summary: string; file: string }[];
}

export function preflight(cwd: string, baseBranch: string): void {
  const current = git(cwd, "branch", "--show-current");
  if (current !== baseBranch) {
    throw new Error(`Check out ${baseBranch} first (on ${current || "a detached HEAD"}). Ticket branches are cut from it.`);
  }
  if (git(cwd, "status", "--porcelain", "--untracked-files=no") !== "") {
    throw new Error(
      `Commit or stash your changes to tracked files first. Ticket branches are cut from ${baseBranch} as it is committed.`,
    );
  }
}

export async function run(options: RunOptions): Promise<RunResult> {
  const log = options.log ?? console.log;
  const warn = options.warn ?? console.warn;
  const config = loadConfig(options.cwd, options.rolesDir);
  const checkout = options.checkout ?? options.cwd;
  const baseRef = options.baseRef ?? config.baseBranch;
  if (options.provider !== undefined && options.provider !== "alternate" && !config.providers.some((p) => p === options.provider)) {
    throw new ChoiceError(`Unknown provider "${options.provider}". Use one of: ${config.providers.join(", ")}, or alternate.`);
  }
  if (options.watch === undefined && options.claim === undefined) {
    if (options.dryRun) refuseIfHeld(options.cwd);
    else {
      const held = claimProject(options.cwd, "run", log);
      try {
        return await runClaimed({ ...options, claim: held }, config, log, warn, checkout, baseRef);
      } finally {
        held.release();
      }
    }
  }
  return runClaimed(options, config, log, warn, checkout, baseRef);
}

async function runClaimed(
  options: RunOptions,
  config: Config,
  log: (line: string) => void,
  warn: (line: string) => void,
  checkout: string,
  baseRef: string,
): Promise<RunResult> {
  if (options.ticket !== undefined) {
    if (options.maxTickets !== undefined) throw new Error("--max-tickets means nothing with a ticket; it runs just that one.");
    const id = normalizeId(options.ticket);
    const entry = tickets({ cwd: options.cwd }).features.flatMap((f) => f.tickets).find((t) => t.id === id);
    if (!entry) throw new Error(`Unknown ticket ${options.ticket}. Usage: isengard run [<feature>/<NN>]; \`isengard tickets\` lists them.`);
    if (!entry.ready) throw new Error(`${entry.id} is not ready (${entry.state}): ${entry.reason ?? entry.state}`);
    options = { ...options, only: entry.id };
  }
  if (!options.dryRun) checkProvider(options, config.providers[0]!);
  if (!options.dryRun && options.checkout === undefined) preflight(options.cwd, config.baseBranch);
  const remoteBase = `origin/${config.baseBranch}`;
  let fetched = false;
  if (gitOk(options.cwd, "remote", "get-url", "origin")) {
    try {
      git(options.cwd, "fetch", "--quiet", "origin", config.baseBranch);
      fetched = true;
    } catch (error) {
      warn(`Warning: cannot fetch ${config.baseBranch} from origin (${(error as Error).message}); carrying on with what is known.`);
    }
  }
  const watching = options.watch
    ? watchSkip(options.cwd, checkout, baseRef, options.now ? options.now() : new Date())
    : undefined;
  const found = findReadyTickets(options.cwd, config, {
    checkout,
    baseRef,
    skip: (ticket) => {
      if (fetched && statusOnBranch(options.cwd, remoteBase, ticket) === "done") return `done on ${remoteBase}; pull first`;
      return watching?.(ticket);
    },
  });
  const { skipped, blocked, warnings } = found;
  const candidateReady = options.only === undefined ? found.ready : found.ready.filter((t) => t.id === options.only);
  const ready: Ticket[] = [];
  for (const ticket of candidateReady) {
    if (!options.dryRun && ticket.pause !== undefined) {
      try {
        const pr = await openPullRequestOn(options, ticket.branch);
        if (pr !== null) {
          skipped.push({
            ticket,
            kind: "awaiting-review",
            reason: `branch ${ticket.branch} has an open pull request (${pr.url}), awaiting review`,
          });
          continue;
        }
      } catch (error) {
        skipped.push({
          ticket,
          reason: `could not check for an open pull request on ${ticket.branch}: ${(error as Error).message}`,
        });
        continue;
      }
    }
    ready.push(ticket);
  }

  for (const message of warnings) warn(`Warning: ${message}`);
  for (const { ticket, reason } of skipped) log(`Skipping ${ticket.path}: ${reason}`);

  const limit = options.maxTickets ?? config.maxTickets ?? ready.length;
  let taken = ready.slice(0, limit);
  const skippedForLimit = ready
    .slice(limit)
    .map((ticket) => ({ ticket, reason: `maximum of ${limit} tickets per session reached` }));
  let capRemaining = options.cap?.remaining;
  if (options.cap && options.cap.remaining <= 0) {
    skippedForLimit.push(...taken.map((ticket) => ({ ticket, reason: options.cap!.reason })));
    taken = [];
  }
  // A watch's daily cap holds tickets back: say so, and list only the tickets it can still start as ready.
  const capped = new Set(options.cap ? skippedForLimit.filter((s) => s.reason === options.cap!.reason).map((s) => s.ticket) : []);
  for (const ticket of capped) log(`Skipping ${ticket.path}: ${options.cap!.reason}`);
  const shown = ready.filter((t) => !capped.has(t));
  if (shown.length === 0) log("No ready tickets.");
  else log(`Ready tickets:\n${shown.map((t) => `  ${t.path} -> ${t.branch}`).join("\n")}`);
  if (options.watch) {
    options.watch.skipped = [...skipped, ...skippedForLimit].map((s) => ({ ticket: s.ticket.id, reason: s.reason }));
  }
  const needing = ticketsNeedingChoice(taken);
  const suggestion = suggest(config.providers, latestTicketProvider(options.cwd), needing.length);
  if (options.dryRun && config.providers.length > 1 && needing.length > 0) {
    log(`Suggested providers:\n${needing.map((t, i) => `  ${t.path} -> ${suggestion[i]}`).join("\n")}`);
  }
  if (options.dryRun || (options.watch && taken.length === 0)) {
    return { ready, results: [], skipped: [...skipped, ...skippedForLimit], setupIssues: [] };
  }
  const chosen = await chooseWhileStoppable(options, config.providers, needing, suggestion);
  if (chosen === undefined) {
    log("Stopped before any ticket started.");
    return { ready, results: [], skipped: [...skipped, ...skippedForLimit], setupIssues: [] };
  }
  const providerOf = (ticket: Ticket): { provider: ProviderName; staleReason?: string } =>
    ticket.pause
      ? resumeProvider(config.providers, ticket.pause)
      : ticket.resume
        ? resumeProvider(config.providers, ticket.resume)
        : { provider: chosen.get(ticket.id) ?? config.providers[0]! };
  for (const provider of new Set(taken.map((t) => providerOf(t).provider))) checkProvider(options, provider);

  // Starting up blocks on git, which holds signals back. Let one sent meanwhile end the run before a ticket starts.
  await new Promise((resolve) => setImmediate(resolve));

  // A ticket whose Question the merger asked goes on as a merge, never as the project's pipeline.
  const mergerResumes = taken.filter((t) => t.resume?.role === "merger");
  taken = taken.filter((t) => t.resume?.role !== "merger");
  // One owner of Ctrl-C for the resumed merges and the pipelines after them: a stop holds back everything queued.
  const interrupts = ownInterrupts(options, log);
  options = interrupts.options;
  for (const ticket of mergerResumes) {
    if (options.shouldStop?.() || options.signal?.aborted) break;
    if (options.cap && capRemaining !== undefined && capRemaining <= 0) {
      const reason = options.cap.reason;
      log(`Skipping ${ticket.path}: ${reason}`);
      skippedForLimit.push({ ticket, reason });
      if (options.watch) options.watch.skipped.push({ ticket: ticket.id, reason });
      continue;
    }
    const mergerProvider = providerOf(ticket).provider;
    const lowReason = options.firstRoleQuotaChecked
      ? undefined
      : quotaSkipReasonForRole(options, config, mergerProvider, "merger");
    if (lowReason !== undefined) {
      if (options.ticket !== undefined) {
        interrupts.release();
        throw new Error(lowReason);
      }
      log(`Skipping ${ticket.path}: ${lowReason}`);
      skippedForLimit.push({ ticket, reason: lowReason });
      if (options.watch) options.watch.skipped.push({ ticket: ticket.id, reason: lowReason });
      continue;
    }
    if (capRemaining !== undefined) capRemaining--;
    if (options.watch) options.watch.startedToday++;
    try {
      await merge({
        cwd: options.cwd,
        ticket: ticket.id,
        startedBy: options.startedBy ?? "run",
        watch: options.watch,
        claim: options.claim,
        signal: options.signal,
        statusRefreshMs: options.statusRefreshMs,
        log,
        warn,
        agent: options.agent,
        providerRefusal: options.providerRefusal,
        ...(options.ignoreQuota ? { ignoreQuota: true } : {}),
        quotaChecked: true,
        ...(options.now ? { now: options.now } : {}),
        ...(options.readQuota ? { readQuota: options.readQuota } : {}),
        ...(options.idleTimeoutSeconds !== undefined ? { idleTimeoutSeconds: options.idleTimeoutSeconds } : {}),
        rolesDir: options.rolesDir,
        sandbox: options.sandbox,
        publisher: asPublisher(options.publisher),
      });
    } catch (error) {
      warn(`Resuming the merge of ${ticket.path} failed: ${(error as Error).message}`);
    }
  }
  if (mergerResumes.length > 0 && (taken.length === 0 || options.shouldStop?.() || options.signal?.aborted)) {
    interrupts.release();
    return { ready, results: [], skipped: [...skipped, ...skippedForLimit], setupIssues: [] };
  }

  const single = options.ticket !== undefined ? taken.at(0) : undefined;
  if (single !== undefined && !options.firstRoleQuotaChecked) {
    const lowReason = quotaSkipReason(options, config, single, providerOf(single).provider);
    if (lowReason) {
      interrupts.release();
      throw new Error(lowReason);
    }
  }

  const session = randomUUID();
  const results: RunResult["results"] = [];
  const skippedInLoop: { ticket: Ticket; reason: string }[] = [];
  const setupIssues: RunResult["setupIssues"] = [];
  const status = new StatusWriter(
    options.cwd,
    session,
    taken,
    [...skipped, ...blocked, ...skippedForLimit].sort((a, b) => a.ticket.path.localeCompare(b.ticket.path)),
    options.statusRefreshMs,
    options.watch,
  );
  try {
    for (const ticket of taken) {
      if (options.shouldStop?.()) break;
      if (options.cap && capRemaining !== undefined && capRemaining <= 0) {
        const reason = options.cap.reason;
        log(`Skipping ${ticket.path}: ${reason}`);
        skippedInLoop.push({ ticket, reason });
        if (options.watch) options.watch.skipped.push({ ticket: ticket.id, reason });
        status.skipTicket(ticket, reason);
        continue;
      }
      const provider = providerOf(ticket).provider;
      const lowReason =
        options.ticket === undefined && !options.firstRoleQuotaChecked
          ? quotaSkipReason(options, config, ticket, provider, session)
          : undefined;
      if (lowReason !== undefined) {
        log(`Skipping ${ticket.path}: ${lowReason}`);
        skippedInLoop.push({ ticket, reason: lowReason });
        if (options.watch) options.watch.skipped.push({ ticket: ticket.id, reason: lowReason });
        status.skipTicket(ticket, lowReason);
        continue;
      }
      log(`\n=== ${ticket.path} on ${ticket.branch}`);
      if (capRemaining !== undefined) capRemaining--;
      if (options.watch) options.watch.startedToday++;
      status.startTicket(ticket, rolesFor(config, ticket));
      let result: RunResult["results"][number];
      try {
        result = { ticket, ...(await runTicket(options, ticket, config, session, status, setupIssues, provider)) };
      } catch (error) {
        warn(`Ticket ${ticket.path} failed: ${(error as Error).message}`);
        removeIfEmpty(options.cwd, ticket.branch, baseRef);
        result = { ticket, outcome: "failed", error: (error as Error).message };
      }
      results.push(result);
      status.finishTicket(ticket, result.outcome, result.pullRequest ?? null);
    }
  } finally {
    interrupts.release();
    status.end();
  }
  const allSkipped = [...skipped, ...skippedForLimit, ...skippedInLoop];
  log(summary(results, allSkipped, setupIssues, config.check !== undefined));
  return { ready, results, skipped: allSkipped, setupIssues };
}

export function startingRole(config: Config, ticket: Ticket): string | undefined {
  if (ticket.pause && config.pipeline.includes(ticket.pause.role)) return ticket.pause.role;
  if (ticket.resume && config.pipeline.includes(ticket.resume.role)) return ticket.resume.role;
  return config.pipeline.at(0);
}

export function rolesFor(config: Config, ticket: Ticket): string[] {
  const first = startingRole(config, ticket);
  return first ? config.pipeline.slice(config.pipeline.indexOf(first)) : config.pipeline;
}

function toRecordedLowLimit(low: LowLimit): RecordedLowLimit {
  return {
    limit: low.limit,
    remaining: low.remaining,
    remainingPercent: low.remainingPercent,
    minQuotaPercent: low.minQuotaPercent,
    ...(low.resetsAt !== null ? { resetsAt: low.resetsAt } : {}),
    reason: low.reason,
  };
}

function formatPausedDetail(lowLimit: RecordedLowLimit | undefined, failure: RunFailure | undefined): string {
  if (lowLimit) return lowLimit.reason;
  const limitPart = failure?.limit ? ` (${failure.limit})` : "";
  const resetPart = failure?.resetsAt ? `resets ${formatLocalDateTime(failure.resetsAt)}` : "reset time unknown";
  return `limit reached${limitPart}, ${resetPart}`;
}

function laterRoleLowLimit(params: {
  options: RunOptions;
  config: Config;
  provider: ProviderName;
  model: string | null;
  runCount: number;
  session: string;
  now: Date;
}): RecordedLowLimit | undefined {
  if (params.runCount === 0) return undefined;
  const quotaCheck = checkQuotaBeforeRun({
    cwd: params.options.cwd,
    provider: params.provider,
    model: params.model,
    minQuotaPercent: params.config.minQuotaPercent,
    ...(params.options.ignoreQuota ? { ignoreQuota: true } : {}),
    now: params.now,
    currentSession: params.session,
    ...(params.options.readQuota ? { readQuota: params.options.readQuota } : {}),
  });
  return quotaCheck.ok ? undefined : toRecordedLowLimit(quotaCheck.low);
}

function pauseForLimitFailure(
  ticket: Ticket,
  step: PipelineStep,
  provider: ProviderName,
  runCount: number,
  runFailure: RunFailure,
): TicketPause | undefined {
  if (runFailure.kind !== "limit-reached") return undefined;
  if (runCount === 1 && ticket.resume === undefined && ticket.pause === undefined) return undefined;
  const question = runCount === 1 ? (ticket.resume?.question ?? ticket.pause?.question) : undefined;
  return { ...pauseAt(step, provider), ...(question !== undefined ? { question } : {}) };
}

/** Where a ticket pauses at a step: a fix-up pause continues with the check. */
function pauseAt(step: PipelineStep, provider: ProviderName): TicketPause {
  return { role: step.role, provider, ...(step.fixUp !== undefined ? { checkFixUp: true as const } : {}) };
}

/** A ticket paused at the fix-up continues with the check, not a role. */
function initialSteps(roles: readonly string[], ticket: Ticket): PipelineStep[] {
  return ticket.pause?.checkFixUp ? [CHECK_STEP] : [...roles.map((role) => ({ role })), CHECK_STEP];
}

/** The agent session a continued fix-up resumes: the last role's latest run on the ticket. */
function sessionsForContinuedFixUp(cwd: string, ticket: Ticket, provider: ProviderName): Map<string, string> {
  const sessions = new Map<string, string>();
  const role = ticket.pause?.checkFixUp ? ticket.pause.role : undefined;
  const found = role === undefined ? undefined : lastRoleSession(cwd, ticket.id, role, provider);
  if (role !== undefined && found !== undefined) sessions.set(role, found);
  return sessions;
}

function rethrowUnless(keep: boolean, error: unknown): void {
  if (!keep) throw error;
}

export async function openPullRequestOn(
  options: { cwd: string; publisher?: PullRequestOpener },
  branch: string,
): Promise<OpenPullRequest | null> {
  if (options.publisher === undefined) {
    return ghPublisher.findOpenPullRequest({ cwd: options.cwd, branch });
  }
  const full = asPublisher(options.publisher);
  return full ? full.findOpenPullRequest({ cwd: options.cwd, branch }) : null;
}

export function modelForRole(
  config: Config,
  provider: ProviderName,
  role: string,
  rolesDir?: string,
): string | null {
  const providerRoles = new Map(Object.entries(config.providerAgents)).get(provider);
  const settings =
    (providerRoles ? new Map(Object.entries(providerRoles)).get(role) : undefined) ??
    new Map(Object.entries(config.agents)).get(role) ??
    new Map(Object.entries(loadRoles(rolesDir))).get(role)?.defaults;
  return settings ? settings.model : null;
}

function quotaSkipReasonForRole(
  options: RunOptions,
  config: Config,
  provider: ProviderName,
  role: string,
  currentSession?: string,
): string | undefined {
  const result = checkQuotaBeforeRun({
    cwd: options.cwd,
    provider,
    model: modelForRole(config, provider, role, options.rolesDir),
    minQuotaPercent: config.minQuotaPercent,
    ...(options.ignoreQuota ? { ignoreQuota: true } : {}),
    now: options.now ? options.now() : new Date(),
    ...(currentSession !== undefined ? { currentSession } : {}),
    ...(options.readQuota ? { readQuota: options.readQuota } : {}),
  });
  return result.ok ? undefined : result.low.reason;
}

function quotaSkipReason(
  options: RunOptions,
  config: Config,
  ticket: Ticket,
  provider: ProviderName,
  currentSession?: string,
): string | undefined {
  const firstRole = startingRole(config, ticket);
  if (!firstRole) return undefined;
  return quotaSkipReasonForRole(options, config, provider, firstRole, currentSession);
}

/** `chooseProviders`, ended by Ctrl-C or `isengard stop` while it asks: undefined then, and nothing has started. */
async function chooseWhileStoppable(
  options: RunOptions,
  providers: readonly ProviderName[],
  needing: Ticket[],
  suggestion: ProviderName[],
): Promise<Map<string, ProviderName> | undefined> {
  if (!options.terminal || options.signal !== undefined || options.shouldStop !== undefined) {
    return chooseProviders(options, providers, needing, suggestion);
  }
  let onSigint: (() => void) | undefined;
  const stopped = new Promise<undefined>((resolve) => {
    onSigint = () => {
      resolve(undefined);
    };
    process.on("SIGINT", onSigint);
  });
  try {
    return await Promise.race([chooseProviders(options, providers, needing, suggestion), stopped]);
  } finally {
    if (onSigint) process.off("SIGINT", onSigint);
    options.terminal.close?.();
  }
}

/** Which provider each ticket needing a choice runs on: from `--provider`, the caller's choice, or the question. */
async function chooseProviders(
  options: RunOptions,
  providers: readonly ProviderName[],
  needing: Ticket[],
  suggestion: ProviderName[],
): Promise<Map<string, ProviderName>> {
  const primary = providers[0]!;
  const pick = (names: ProviderName[]) => new Map(needing.map((t, i) => [t.id, names[i]!] as const));
  if (providers.length < 2) return pick(needing.map(() => primary));
  if (options.providerFor) {
    const unlisted = Object.values(options.providerFor).find((p) => !providers.includes(p));
    if (unlisted) throw new ChoiceError(`Unknown provider "${unlisted}". Use one of: ${providers.join(", ")}.`);
    return pick(needing.map((t) => options.providerFor![t.id] ?? primary));
  }
  if (options.provider === "alternate") return pick(suggestion);
  if (options.provider) return pick(needing.map(() => options.provider as ProviderName));
  if (needing.length === 0) return new Map();
  if (options.terminal) {
    const now = options.now?.() ?? new Date();
    const reader = options.readQuota;
    const report: QuotaReport = reader
      ? {
          schemaVersion: 1,
          quotas: providers.map(
            (p) => reader(p, now) ?? { provider: p, limits: [], unknown: "no quota reading" },
          ),
        }
      : readQuotas(providers, now);
    const quotas = formatQuotas(report);
    return pick(await askProviders(options.terminal, providers, needing, suggestion, quotas));
  }
  if (options.requireChoice) {
    throw new ChoiceError(
      `The project lists ${providers.join(" and ")}, and there is no terminal to ask which each ticket runs on. Pass --provider <name> or --provider alternate.`,
    );
  }
  return pick(needing.map(() => primary));
}

/**
 * A session started from the command line owns Ctrl-C as a watch does: the first SIGINT stops after the current
 * ticket (`atOnce`: ends the work at once, for a session of one unit), the second ends the ticket at work as a
 * failed one. A caller that brings its own signal or `shouldStop` keeps control.
 */
export function ownInterrupts(options: RunOptions, log: (line: string) => void, atOnce = false): { options: RunOptions; release: () => void } {
  if (options.signal !== undefined || options.shouldStop !== undefined) return { options, release: () => {} };
  const abort = new AbortController();
  let stopping = false;
  const stopNow = () => {
    if (!abort.signal.aborted) {
      log("Stopping at once.");
      abort.abort(new Error("The session was stopped at once."));
    }
  };
  const onSigint = () => {
    if (atOnce) stopNow();
    else if (!stopping) {
      stopping = true;
      log("Stopping after the current ticket. Press Ctrl-C again to stop at once.");
    } else stopNow();
  };
  process.on("SIGINT", onSigint);
  return {
    options: { ...options, signal: abort.signal, shouldStop: () => stopping },
    release: () => void process.off("SIGINT", onSigint),
  };
}

/** The watch's skip: leaves alone tickets waiting for a reset time or a human. */
export function watchSkip(
  projectDir: string,
  checkout: string,
  baseRef: string,
  now: Date = new Date(),
): (ticket: Ticket) => string | undefined {
  const states = readWatchTicketStates(projectDir);
  return (ticket) => {
    const state = states.get(ticket.id);
    if (!state || state.retried) return undefined;
    const isMergerResume =
      state.outcome === "not-merged" && resumeFor(projectDir, checkout, ticket)?.role === "merger";
    const needsBlob =
      state.outcome === "failed" ||
      state.outcome === "no-commits" ||
      state.outcome === "blocked" ||
      state.outcome === "check-failed" ||
      isMergerResume;
    return decideWatchSkip({
      ticketId: ticket.id,
      state,
      currentBlob: needsBlob ? ticketBlob(checkout, baseRef, ticket) : null,
      isMergerResume,
      now,
    });
  };
}

/** The ticket file's blob id on `ref`, or null when it is not there. */
function ticketBlob(checkout: string, ref: string, ticket: Ticket): string | null {
  try {
    return git(checkout, "rev-parse", `${ref}:${ticket.path}`);
  } catch {
    return null;
  }
}

function firstLine(text: string): string {
  return text.split("\n").find((line) => line.trim() !== "")?.trim() ?? "";
}

function summary(
  results: RunResult["results"],
  skipped: RunResult["skipped"],
  setupIssues: RunResult["setupIssues"],
  hasCheck = false,
): string {
  const lines = ["\n=== Summary"];
  const section = (title: string, items: string[]) => {
    lines.push(`${title}:`);
    lines.push(...(items.length ? items.map((i) => `  ${i}`) : ["  none"]));
  };
  const withPr = (outcome: Outcome) =>
    results.filter((r) => r.outcome === outcome).map((r) => `${r.ticket.path}: ${r.pullRequest}`);
  section("Pull requests opened", withPr("done"));
  section("Draft pull requests opened (a human check remains)", withPr("ready-for-human"));
  const checkFailed = withPr("check-failed");
  if (hasCheck || checkFailed.length > 0) {
    section("Draft pull requests opened (check failed)", checkFailed);
  }
  section(
    "Questions asked",
    results.flatMap((r) => (r.question ? [`${r.ticket.path}: ${firstLine(r.question.text)}`] : [])),
  );
  section(
    "Paused",
    results
      .filter((r) => r.outcome === "paused")
      .map(
        (r) =>
          `${r.ticket.path}: at ${r.pause?.role ?? "unknown"}, ${formatPausedDetail(r.lowLimit, r.failure)} (branch ${r.ticket.branch})`,
      ),
  );
  section(
    "Skipped",
    [
      ...skipped.map((s) => `${s.ticket.path}: ${s.reason}`),
      ...results.filter((r) => r.outcome === "no-commits").map((r) => `${r.ticket.path}: no commits, branch removed`),
    ],
  );
  section(
    "Stopped without finishing or asking (no pull request, branch kept)",
    results.filter((r) => r.outcome === "blocked").map((r) => `${r.ticket.path}: status ${r.status ?? "unknown"}, branch ${r.ticket.branch}`),
  );
  section(
    "Failed",
    results.filter((r) => r.outcome === "failed").map((r) => `${r.ticket.path}: ${r.error}`),
  );
  section(
    "Setup issues",
    setupIssues.map((i) => `${i.summary}: ${i.file}`),
  );
  return lines.join("\n");
}

/** Removes any git worktree checked out on `branch` (discarding uncommitted edits) while keeping the branch itself. */
function removeBranchWorktrees(cwd: string, branch: string): void {
  let listing = "";
  try { listing = git(cwd, "worktree", "list", "--porcelain"); } catch {}
  for (const block of listing.split("\n\n")) {
    const path = block.match(/^worktree (.+)$/m)?.[1];
    if (path && block.split("\n").includes(`branch refs/heads/${branch}`)) {
      gitOk(cwd, "worktree", "remove", "--force", path);
    }
  }
  gitOk(cwd, "worktree", "prune");
}

/** Where a removed ticket branch's commits are kept: a local ref that is never pushed or fetched. */
export function failedBranchRef(branch: string, at: Date): string {
  return `refs/isengard/failed/${branch}/${at.toISOString().replace(/\.\d+Z$/, "Z").replaceAll(":", "")}`;
}

/**
 * Copies the branch's commits beyond `baseBranch` to a failed-branch ref, and returns that ref, or undefined when
 * the branch holds none. A run's own list of commits can't tell: one that crashed after committing never reports
 * them, so git is asked.
 */
function backUpCommits(cwd: string, branch: string, baseBranch: string, at: Date): string | undefined {
  let ahead: string;
  try {
    ahead = git(cwd, "rev-list", "--count", `${baseBranch}..refs/heads/${branch}`);
  } catch {
    return undefined;
  }
  if (ahead === "0") return undefined;
  const ref = failedBranchRef(branch, at);
  return gitOk(cwd, "update-ref", ref, `refs/heads/${branch}`) ? ref : undefined;
}

/**
 * Deletes a ticket branch so the ticket starts over, with the Sandcastle worktree still using it. Sandcastle keeps a
 * worktree that has uncommitted changes (a run stopped at once mid-edit), and git won't delete a branch a worktree
 * uses, so without this the branch stays and the ticket looks awaiting review for good. Uncommitted work in it is
 * discarded, as it is when a run ends with no commits. Commits on the branch are first copied to a failed-branch
 * ref (ADR 0015), whose name is returned.
 */
function dropBranch(cwd: string, branch: string, baseBranch: string, at: Date): string | undefined {
  if (!gitOk(cwd, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`)) return undefined;
  const backup = backUpCommits(cwd, branch, baseBranch, at);
  removeBranchWorktrees(cwd, branch);
  gitOk(cwd, "branch", "-D", branch);
  return backup;
}

function backupNote(backup: string | undefined): string {
  return backup ? ` Its commits are kept in ${backup}.` : "";
}

/** A failed run that committed nothing must not leave a branch that looks awaiting review. */
export function removeIfEmpty(cwd: string, branch: string, baseBranch: string): void {
  if (!gitOk(cwd, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`)) return;
  if (git(cwd, "rev-list", "--count", `${baseBranch}..${branch}`) === "0") gitOk(cwd, "branch", "-D", branch);
}

async function runProjectCheck(params: {
  readonly sandbox: CheckSandbox;
  readonly commands: readonly string[];
  readonly ticketPath: string;
  readonly live: StatusWriter;
  readonly log: (line: string) => void;
  readonly checkTimeoutSeconds?: number;
  readonly signal?: AbortSignal;
}): Promise<CheckAttempt> {
  params.live.setCheck({ state: "running" });
  params.log(`Running check for ${params.ticketPath}...`);
  const attempt = await runCheckAttempt({
    sandbox: params.sandbox,
    commands: params.commands,
    ...(params.checkTimeoutSeconds !== undefined
      ? { timeoutMs: params.checkTimeoutSeconds * 1000 }
      : {}),
    ...(params.signal ? { signal: params.signal } : {}),
  });
  const failed = failingCommands(attempt).map((command) => command.command);
  if (failed.length === 0) {
    params.live.setCheck({ state: "passed" });
    params.log(`Check passed for ${params.ticketPath}.`);
  } else {
    params.live.setCheck({ state: "failed", failedCommands: failed });
    params.log(`Check failed for ${params.ticketPath}: ${failed.join(", ")}`);
  }
  return attempt;
}

/** One run of a role, or the check itself; a fix-up carries the prompt that asks the role to make the check pass. */
interface PipelineStep {
  readonly role: string;
  readonly fixUp?: string;
  readonly check?: true;
}

const CHECK_STEP: PipelineStep = { role: "", check: true };

const readyForPullRequest = (status: string | undefined): boolean => status === "done" || status === "ready-for-human";

/** The one fix-up by the pipeline's last role, then a second check, after a first check that failed; none otherwise. */
function fixUpSteps(attempt: CheckAttempt, attempts: number, roles: readonly string[], ticket: Ticket): PipelineStep[] {
  const lastRole = roles.at(-1);
  if (attemptPassed(attempt) || attempts > 1 || lastRole === undefined) return [];
  return [{ role: lastRole, fixUp: buildCheckFixUpPrompt(ticket, failingCommands(attempt)) }, CHECK_STEP];
}

const sessionOf = (sessions: ReadonlyMap<string, string>, role: string): string | undefined => {
  const session = sessions.get(role);
  return session === "" ? undefined : session;
};

interface FollowUp {
  readonly prompt: string;
  readonly session: string | undefined;
  /** Why the follow-up cannot resume, known before trying. */
  readonly unresumable: string | undefined;
  /** The reason to record when no session id was captured. */
  readonly missing: string;
}

/** What a run says to resume its agent session: the check fix-up, or the answer to a Question. */
function followUpFor(
  step: PipelineStep,
  ticket: Ticket,
  context: {
    readonly resume: Ticket["resume"];
    readonly provider: ProviderName;
    readonly providers: readonly ProviderName[];
    readonly lastSessions: ReadonlyMap<string, string>;
  },
): FollowUp | undefined {
  if (step.fixUp !== undefined) {
    return { prompt: step.fixUp, session: sessionOf(context.lastSessions, step.role), unresumable: undefined, missing: "no agent session was captured for the role" };
  }
  const { resume, provider } = context;
  if (resume === undefined) return undefined;
  const stale =
    resume.provider !== undefined && resume.provider !== provider
      ? (resumeProvider(context.providers, resume).staleReason ?? `the provider that asked (${resume.provider}) is not ${provider}`)
      : undefined;
  return { prompt: buildAnswerPrompt(ticket, resume.question), session: resume.agentSession, unresumable: stale, missing: "no agent session was captured for the run that asked" };
}

export async function runTicket(
  options: RunOptions,
  ticket: Ticket,
  config: Config,
  session: string,
  live: StatusWriter,
  setupIssues: RunResult["setupIssues"],
  provider: ProviderName = config.providers[0]!,
): Promise<{
  outcome: Outcome;
  pullRequest?: string;
  question?: TicketRecord["question"];
  pause?: TicketPause;
  lowLimit?: RecordedLowLimit;
  failure?: RunFailure;
  status?: string;
}> {
  const log = options.log ?? console.log;
  const cwd = options.cwd;
  const { pipeline } = config;
  const baseBranch = options.baseRef ?? config.baseBranch;
  const checkout = options.checkout ?? cwd;
  const roleFiles = loadRoles(options.rolesDir);
  const roleHash = (role: string) => hashRoleText(roleFiles[role]!.text);
  const projectHasAttribution = () => {
    try {
      return hasAttributionPreference(git(checkout, "show", `${baseBranch}:.claude/settings.json`));
    } catch {
      return false;
    }
  };
  const settingsFor = (role: string) => config.providerAgents[provider]?.[role] ?? config.agents[role]!;
  const agentFor = (role: string) =>
    options.agent ? options.agent(role, settingsFor(role)) : buildAgent(role, settingsFor(role), projectHasAttribution());
  const project = basename(cwd);
  const resume = ticket.resume;
  const pause = ticket.pause;
  const clock = () => options.now?.() ?? new Date();
  const startedAt = clock().toISOString();
  const blob = ticketBlob(checkout, baseBranch, ticket);
  let runCount = 0;
  let lastCommits = 0;
  let anyCommits = resume !== undefined || pause !== undefined;
  const projectLessons: { finding: Finding; source: FindingSource }[] = [];
  const warn = options.warn ?? console.warn;
  const record = (r: Omit<RunRecord, "schemaVersion" | "kind" | "session" | "project" | "ticket" | "ticketPath" | "branch">) =>
    appendRecord(cwd, {
      schemaVersion: RECORD_SCHEMA_VERSION,
      kind: "run",
      session,
      project,
      ticket: ticket.id,
      ticketPath: ticket.path,
      branch: ticket.branch,
      ...r,
    });
  const roles = rolesFor(config, ticket);
  let outcome: Outcome = "failed";
  let pullRequest: string | undefined;
  let question: TicketRecord["question"];
  let ticketFailure: RunFailure | undefined;
  let pausedAt: TicketPause | undefined;
  let pausedLowLimit: RecordedLowLimit | undefined;
  let pausedFailure: RunFailure | undefined;
  let failureEndedAt: Date | undefined;
  let branchStatus: string | undefined;
  let checkRecord: CheckRecord | undefined;
  const checkAttempts: CheckAttempt[] = [];
  const lastSessions = sessionsForContinuedFixUp(cwd, ticket, provider);
  const idle = options.idleTimeoutSeconds !== undefined ? { idleTimeoutSeconds: options.idleTimeoutSeconds } : {};
  try {
    const sigintBefore = new Set(process.listeners("SIGINT"));
    const builtByIsengard = options.sandbox === undefined;
    const created = await createSandbox({
      branch: ticket.branch,
      baseBranch,
      sandbox: options.sandbox ?? (await buildSandbox(config.sandbox, provider)),
      cwd,
      hooks: readyCommands(provider, config.setup, builtByIsengard).length
        ? { sandbox: { onSandboxReady: readyCommands(provider, config.setup, builtByIsengard) } }
        : undefined,
      copyToWorktree: config.copyToWorktree.length ? config.copyToWorktree : undefined,
    });
    const sandbox = withSignInLink(withOwnCommitList(created, warn), provider, builtByIsengard);
    // A watch owns Ctrl-C (the first stops after the ticket, the second aborts it), but Sandcastle's own handler
    // exits the process at once; the sandbox is closed below as the abort unwinds.
    if (options.signal) {
      for (const listener of process.listeners("SIGINT")) {
        if (!sigintBefore.has(listener)) process.off("SIGINT", listener);
      }
    }
    try {
      const checkStep = async (): Promise<PipelineStep[]> => {
        if (pausedAt || question || !anyCommits || ticket.plan) return [];
        branchStatus = statusOnBranch(cwd, ticket.branch, ticket);
        if (!config.check || !readyForPullRequest(branchStatus)) return [];
        const attempt = await runProjectCheck({
          sandbox,
          commands: config.check,
          ticketPath: ticket.path,
          live,
          log,
          ...(options.checkTimeoutSeconds !== undefined ? { checkTimeoutSeconds: options.checkTimeoutSeconds } : {}),
          ...(options.signal ? { signal: options.signal } : {}),
        });
        checkAttempts.push(attempt);
        checkRecord = buildCheckRecord(checkAttempts);
        const fixUp = fixUpSteps(attempt, checkAttempts.length, roles, ticket);
        if (fixUp.length > 0) log(`Check failed for ${ticket.path}; running ${roles.at(-1) ?? ""} once more to fix it.`);
        return fixUp;
      };
      const steps = initialSteps(roles, ticket);
      for (const step of steps) {
        if (step.check) {
          steps.push(...(await checkStep()));
          continue;
        }
        const role = step.role;
        if (runCount > 0 && lastCommits === 0 && step.fixUp === undefined) continue;
        const lowLimit = laterRoleLowLimit({
          options,
          config,
          provider,
          model: settingsFor(role).model,
          runCount: step.fixUp === undefined ? runCount : Math.max(runCount, 1),
          session,
          now: clock(),
        });
        if (lowLimit) {
          pausedAt = pauseAt(step, provider);
          pausedLowLimit = lowLimit;
          break;
        }
        runCount++;
        const baseAgent = agentFor(role);
        const stream = withSessionId(baseAgent);
        const signals = withFailureSignals(stream.agent);
        const { agent, tokens } = withRunTotals(withQuotaRecording(signals.agent, clock));
        const startedAt = clock().toISOString();
        live.setRole(role, "working");
        let commits: string[] = [];
        let runTokens: Tokens = { ...UNKNOWN_TOKENS };
        let runOutcome: RunOutcome = "failed";
        let sessionId: string | undefined;
        let asked: OpenQuestion | undefined;
        let start: RunStart = "new";
        let startReason: string | undefined;
        let runStarted = false;
        let runFailure: RunFailure | undefined;
        let runEndedAt: Date | undefined;
        try {
          const name = `${role}-${ticket.feature}-${ticket.number}`;
          const followUp = followUpFor(step, ticket, { resume: runCount === 1 ? resume : undefined, provider, providers: config.providers, lastSessions });
          let result;
          if (followUp) {
            let unresumable = followUp.unresumable;
            if (!unresumable && !agent.sessionStorage) unresumable = `${agent.name} cannot resume a session`;
            else if (!unresumable && !followUp.session) unresumable = followUp.missing;
            if (!unresumable) {
              try {
                runStarted = true;
                result = await sandbox.run({ agent, prompt: followUp.prompt, name, resumeSession: followUp.session, signal: options.signal, ...idle });
                start = "resumed";
              } catch (error) {
                if (!/resumeSession/.test((error as Error).message)) throw error;
                unresumable = (error as Error).message;
              }
            }
            if (!result) {
              start = "fresh";
              startReason = unresumable;
              const ticketText = git(cwd, "show", `${ticket.branch}:${ticket.path}`);
              runStarted = true;
              result = await sandbox.run({
                agent,
                prompt: `${buildPrompt(role, { projectDir: checkout, ticket, baseBranch, ticketText, check: config.check }, options.rolesDir)}\n\n${followUp.prompt}`,
                name,
                signal: options.signal,
                ...idle,
              });
            }
          } else {
            const prompt = buildPrompt(role, { projectDir: checkout, ticket, baseBranch, check: config.check }, options.rolesDir);
            runStarted = true;
            result = await sandbox.run({
              agent,
              prompt,
              name,
              signal: options.signal,
              ...idle,
            });
          }
          sessionId = result.iterations.at(-1)?.sessionId;
          lastSessions.set(role, [sessionId, stream.sessionId()].find(Boolean) ?? "");
          commits = result.commits.map((c) => c.sha);
          runTokens = tokens() ?? sumUsage(result.iterations);
          runOutcome = commits.length > 0 ? "committed" : "no-commits";
          asked = openQuestionOnBranch(cwd, ticket.branch, ticket);
          if (asked) runOutcome = "asked";
        } catch (error) {
          // The branch may hold commits, so it is treated as if it does: it must not be removed.
          anyCommits ||= error instanceof UnreadableCommitsError;
          runEndedAt = clock();
          runFailure = resolveRunFailure({
            error,
            provider: agent.name,
            model: settingsFor(role).model,
            aborted: options.signal?.aborted === true,
            started: runStarted,
            endedAt: runEndedAt,
            signals: signals.signals(),
            ...(options.readQuota ? { readQuota: options.readQuota } : {}),
          });
          pausedAt = pauseForLimitFailure(ticket, step, provider, runCount, runFailure);
          pausedFailure = pausedAt ? runFailure : undefined;
          ticketFailure = pausedAt ? undefined : runFailure;
          rethrowUnless(pausedAt !== undefined, error);
        } finally {
          const { record: retro, output } = await runRetro({
            enabled: config.retro,
            sandbox,
            agent: baseAgent,
            sessionId: sessionId || stream.sessionId(),
            name: `${role}-${ticket.feature}-${ticket.number}`,
            signal: options.signal,
            skipReason:
              runFailure?.kind === "limit-reached"
                ? "limit reached"
                : asked
                  ? "the run asked a Question; the retro runs when the work ends"
                  : undefined,
          });
          const source = { role, project, ticket: ticket.id, session, startedAt };
          for (const finding of output?.findings ?? []) {
            // A project lesson the retro committed is reviewed in the pull request. One it only reported
            // (such as when the ticket limits which files may change) would be lost, so it goes to the inbox.
            if (finding.kind === "project-lesson" && retro.commits.length > 0) {
              projectLessons.push({ finding, source });
              continue;
            }
            try {
              const file = writeFinding(finding.kind, finding, source);
              if (finding.kind === "setup-issue") setupIssues.push({ summary: finding.summary, file });
            } catch (error) {
              warn(`Could not write the ${finding.kind} "${finding.summary}": ${(error as Error).message}`);
            }
          }
          live.setRole(role, runOutcome === "failed" ? "failed" : "done");
          record({
            role,
            roleHash: roleHash(role),
            provider: agent.name,
            model: settingsFor(role).model,
            startedAt,
            endedAt: (runEndedAt ?? clock()).toISOString(),
            outcome: runOutcome,
            ...(runFailure ? { failure: runFailure } : {}),
            ...(asked ? { question: asked.number } : {}),
            start,
            ...(startReason ? { startReason } : {}),
            ...(step.fixUp !== undefined ? { checkFixUp: true as const } : {}),
            ...(sessionId || stream.sessionId() ? { agentSession: sessionId || stream.sessionId() } : {}),
            tokens: runTokens,
            commits,
            retro,
          });
        }
        if (pausedAt) break;
        lastCommits = commits.length;
        if (commits.length > 0) anyCommits = true;
        if (asked) {
          anyCommits = true;
          question = { number: asked.number, text: asked.text, role };
          break;
        }
      }
    } finally {
      await sandbox.close();
    }

    if (pausedAt) {
      removeBranchWorktrees(cwd, ticket.branch);
      const detail = formatPausedDetail(pausedLowLimit, pausedFailure);
      log(`${ticket.path} paused at ${pausedAt.role}: ${detail}; nothing pushed, branch ${ticket.branch} kept.`);
      outcome = "paused";
      return {
        outcome,
        pause: pausedAt,
        ...(pausedLowLimit ? { lowLimit: pausedLowLimit } : {}),
        ...(pausedFailure ? { failure: pausedFailure } : {}),
      };
    }

    if (question) {
      log(`${ticket.path} asked Question ${question.number}; nothing pushed, branch ${ticket.branch} kept.`);
      outcome = "asked";
      return { outcome, question };
    }

    if (!anyCommits) {
      const backup = dropBranch(cwd, ticket.branch, baseBranch, clock());
      log(`No commits for ${ticket.path}; branch removed so it can be tried again.${backupNote(backup)}`);
      outcome = "no-commits";
      return { outcome };
    }

    if (ticket.plan) {
      pullRequest = await (options.publisher ?? ghPublisher).openPullRequest({
        cwd,
        branch: ticket.branch,
        base: config.baseBranch,
        title: ticket.title,
        body: planPullRequestBody(ticket.feature, ticketsOnBranch(cwd, ticket.branch, ticket.feature)),
      });
      log(`Pull request opened: ${pullRequest}`);
      outcome = "done";
      return { outcome, pullRequest };
    }

    const status = branchStatus ?? statusOnBranch(cwd, ticket.branch, ticket);
    const humanCheck = status === "ready-for-human";
    if (status !== "done" && !humanCheck) {
      log(`${ticket.path} ended with status ${status ?? "unknown"}, not done; no pull request opened, branch ${ticket.branch} kept.`);
      outcome = "blocked";
      return { outcome, status };
    }
    if (checkRecord?.outcome === "failed") {
      const lastAttempt = checkRecord.attempts.at(-1);
      const failed = lastAttempt ? failingCommands(lastAttempt).map((c) => c.command) : [];
      pullRequest = await (options.publisher ?? ghPublisher).openPullRequest({
        cwd,
        branch: ticket.branch,
        base: config.baseBranch,
        title: `${ticket.feature}: ${ticket.title}`,
        body: checkFailedPullRequestBody(ticket.path, failed),
        draft: true,
      });
      log(`Draft pull request opened (check failed): ${pullRequest}`);
      outcome = "check-failed";
      return { outcome, pullRequest };
    }
    pullRequest = await (options.publisher ?? ghPublisher).openPullRequest({
      cwd,
      branch: ticket.branch,
      base: config.baseBranch,
      title: `${ticket.feature}: ${ticket.title}`,
      body: [
        `Implements \`${ticket.path}\`.`,
        "",
        humanCheck
          ? "The agent finished the work but left a check only a human can do: see the ticket's unticked acceptance criteria and its `## Comments`. Do that check, then mark the ticket done on this branch before merging."
          : "The agent marked the ticket done. Review the code and the ticket's ticked acceptance criteria.",
      ].join("\n"),
      ...(humanCheck ? { draft: true } : {}),
    });
    log(`${humanCheck ? "Draft pull request" : "Pull request"} opened: ${pullRequest}`);
    outcome = humanCheck ? "ready-for-human" : "done";
    return { outcome, pullRequest };
  } catch (error) {
    if (!ticketFailure) {
      failureEndedAt = clock();
      const firstRole = roles.at(0) ?? pipeline.at(0) ?? "";
      ticketFailure = resolveRunFailure({
        error,
        provider: runCount === 0 ? provider : null,
        model: runCount === 0 ? settingsFor(firstRole).model : null,
        aborted: options.signal?.aborted === true,
        started: runCount > 0,
        endedAt: failureEndedAt,
        ...(options.readQuota ? { readQuota: options.readQuota } : {}),
      });
    }
    throw error;
  } finally {
    if (!anyCommits) {
      for (const { finding, source } of projectLessons) {
        try {
          writeFinding("project-lesson", finding, source);
        } catch (error) {
          warn(`Could not write the project lesson "${finding.summary}": ${(error as Error).message}`);
        }
      }
    }
    if (outcome === "failed" && !anyCommits) {
      const backup = dropBranch(cwd, ticket.branch, baseBranch, clock());
      if (backup) log(`${ticket.path} failed; branch ${ticket.branch} removed so it can start over.${backupNote(backup)}`);
    }
    if (runCount === 0) {
      const now = (failureEndedAt ?? clock()).toISOString();
      const firstRole = roles.at(0) ?? pipeline.at(0) ?? "";
      record({
        role: firstRole,
        roleHash: roleHash(firstRole),
        provider: agentFor(firstRole).name,
        model: settingsFor(firstRole).model,
        startedAt: now,
        endedAt: now,
        outcome: "failed",
        ...(ticketFailure ? { failure: ticketFailure } : {}),
        start: "new",
        tokens: { ...UNKNOWN_TOKENS },
        commits: [],
        retro: {
          outcome: "skipped",
          reason: "the run did not start",
          tokens: { ...UNKNOWN_TOKENS },
          commits: [],
          findings: [],
        },
      });
    }
    appendRecord(cwd, {
      schemaVersion: RECORD_SCHEMA_VERSION,
      kind: "ticket",
      session,
      project,
      ticket: ticket.id,
      ticketPath: ticket.path,
      branch: ticket.branch,
      startedAt,
      ticketBlob: blob,
      startedBy: options.startedBy ?? "run",
      endedAt: clock().toISOString(),
      outcome,
      ...(outcome === "failed" && ticketFailure ? { failure: ticketFailure } : {}),
      ...(outcome === "paused" && pausedFailure ? { failure: pausedFailure } : {}),
      ...(outcome === "paused" && pausedLowLimit ? { lowLimit: pausedLowLimit } : {}),
      ...(outcome === "paused" && pausedAt ? { pause: pausedAt } : {}),
      ...(checkRecord ? { check: checkRecord } : {}),
      pullRequest: pullRequest ?? null,
      ...(question ? { question } : {}),
    });
  }
}
