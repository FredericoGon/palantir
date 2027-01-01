import {
  askProviders,
  assignFromCycle,
  ChoiceError,
  resumeProvider,
  suggestProviders,
  ticketsNeedingChoice,
  type ProviderSuggestion,
  type Terminal,
} from "./choice.ts";
import {
  warnAssignedFixerQuotas,
  type ExistingQuotaReadings,
  type WarnAssignedFixerQuotasParams,
} from "./adapters/assigned-fixer-advisory.ts";
import { withAntigravitySwitches } from "./adapters/antigravity-switches.ts";
import { withFixerAdvisories } from "./adapters/fixer-advisory.ts";
import { readChoiceQuotas, runStoppableChoice } from "./adapters/provider-choice.ts";
import { resolveProviderSuggestion } from "./adapters/provider-suggestion.ts";
import { formatQuotas, readProviderQuota, withQuotaRecording, type QuotaReport } from "./quota.ts";
import type { AgentProvider, Sandbox, SandboxProvider } from "@ai-hero/sandcastle";
import { refusalCheck, type RefusalOptions, buildAgent, hasAttributionPreference, buildSandbox, readyCommands, runModelFields, withSignInReady, withRunTotals, withSessionId } from "./agents.ts";
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import type { Config } from "./config.ts";
import { loadFeatureConfig, type FeatureConfig } from "./adapters/feature-config.ts";
import { runProjectAnalysis, shortAnalyzedCommit } from "./adapters/analysis.ts";
import { analysisEnvPreflight, resolveAnalysisEnv } from "./adapters/analysis-env.ts";
import { fetchBaseBranch, logIfReadyToFinish } from "./adapters/feature-state.ts";
import { UnreadableCommitsError, withOwnCommitList } from "./adapters/commits.ts";
import { countChangedLinesForCommits } from "./adapters/changed-lines.ts";
import { chooseModelBeforeRun, chooseRestartModel, readLimitHits, restartSwitchLine } from "./adapters/quota-check.ts";
import { checkFixUpPrompt, runProjectCheck } from "./adapters/check-fixup.ts";
import { prepareSessionPackageCache, type PackageCacheResult } from "./adapters/package-cache-fill.ts";
import { createReadySandbox, packageCacheWarningScope, RoleSandbox, type PackageCacheCopy } from "./adapters/ready-sandbox.ts";
import { checkDocker, type DockerRunner } from "./adapters/docker-ready.ts";
import { checkDockerGlossary, checkGlossary } from "./adapters/glossary.ts";
import { glossarySandboxPath } from "./core/glossary.ts";
import { resolveRunFailure, withFailureSignals, type FailureSignals, type QuotaReader } from "./adapters/run-failure.ts";
import { readWatchTicketStates } from "./adapters/watch-history.ts";
import { ticketReviewReports } from "./adapters/review-report-run.ts";
import {
  analysisRefusedPullRequestBody,
  buildAnalysisRecord,
  MAX_ANALYSIS_FIX_UPS,
  withAnalysisSummary,
  type AnalysisResult,
} from "./core/analysis.ts";
import {
  buildCheckRecord,
  failingCommands,
  type CheckAttempt,
  checkFailedPullRequestBody,
  withCheckResults,
  type CheckRecord,
} from "./core/check.ts";
import { classifyFailure } from "./core/failure.ts";
import { questionLine } from "./core/question-line.ts";
import {
  chooseModel,
  formatLocalDateTime,
  formatModelSwitchLine,
  type LowLimit,
  type ModelChoiceResult,
  type SwitchedFrom,
} from "./core/quota.ts";
import { decideWatchSkip, waitsForLimitReset, type WatchTicketState } from "./core/watch.ts";
import { dropBranch, removeBranchWorktrees } from "./adapters/branches.ts";
import { git, gitOk } from "./git.ts";
import { asPublisher, ghPublisher, type OpenPullRequest, type PullRequestOpener, type Visibility } from "./publisher.ts";
import { fix } from "./adapters/fix.ts";
import { merge } from "./merge.ts";
import { appendRecord, latestTicketProvider, lastRoleSession, UNKNOWN_TOKENS, RECORD_SCHEMA_VERSION, type RecordedLowLimit, type RecordedReviewReport, type RoleSession, type StartedBy, type TicketPause, type Tokens, type RunFailure, type RunRecord, type RunOutcome, type RunStart, type TicketRecord } from "./records.ts";
import { writeFinding, type FindingSource } from "./home.ts";
import { runRetro, type Finding } from "./retro.ts";
import { keepsBackLesson, retroExtra, warnOnRetroCommit } from "./core/project-lessons.ts";
import { warnOnUnkeyedCommits } from "./adapters/commit-subjects.ts";
import { buildAnalysisAnswerPrompt, buildAnalysisFixUpPrompt, buildAnswerPrompt, buildCheckFixUpPrompt, buildPrompt, hashRoleText, loadRoles, type AgentSettings, type ProviderName } from "./roles.ts";
import { StatusWriter, type WatchSection } from "./status.ts";
import { tryHoldCodexForWork, type CodexHoldHandle } from "./adapters/codex-hold.ts";
import { claimProject, refuseIfHeld } from "./adapters/project-claim.ts";
import type { ClaimHandle } from "./core/claim.ts";
import { settingsForTicket } from "./core/model.ts";
import { pullRequestTitle, ticketKeyFor } from "./core/ticket-key.ts";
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
export function checkProvider(options: RefusalOptions, config: Config, provider: ProviderName): void {
  const why = refusalCheck(options, config)(provider);
  if (why) throw new Error(why);
}

/**
 * Checks, before a session takes any ticket, a provider whose refusal stops the whole session. Codex is checked for each
 * ticket instead, with its hold, so that a named ticket is refused while a session skips only the tickets on Codex.
 */
function checkProviderUpFront(options: RefusalOptions, config: Config, provider: ProviderName): void {
  if (provider !== "codex") checkProvider(options, config, provider);
}

/** The model decided for a role before it starts, with switch details when Antigravity switched. */
export interface ChosenModel {
  readonly role: string;
  readonly provider: ProviderName;
  readonly model: string;
  readonly switchedFrom?: SwitchedFrom;
}

export interface RoleModels {
  readonly model: string;
  readonly secondModel?: string;
}

export function toChosenModel(
  role: string,
  provider: ProviderName,
  decision: Extract<ModelChoiceResult, { readonly ok: true }>,
): ChosenModel {
  return {
    role,
    provider,
    model: decision.model,
    ...(decision.switchedFrom !== undefined ? { switchedFrom: decision.switchedFrom } : {}),
  };
}

export function matchingFirstRoleModel(
  firstRoleModel: ChosenModel | undefined,
  role: string | undefined,
  provider: ProviderName,
): ChosenModel | undefined {
  return firstRoleModel !== undefined &&
    firstRoleModel.role === role &&
    firstRoleModel.provider === provider
    ? firstRoleModel
    : undefined;
}

export interface RunOptions {
  /** The project's root directory. */
  cwd: string;
  /** Why a provider cannot run now, or undefined; replaces the real check of `agy` and the sign-in, for tests. */
  providerRefusal?: (provider: ProviderName) => string | undefined;
  /** Runs `docker` for the Docker check before an agent starts; for tests. */
  dockerRunner?: DockerRunner;
  dryRun: boolean;
  /** `--ignore-quota`: skip the quota check before starting runs, including limits just hit. */
  ignoreQuota?: boolean;
  /** Internal: caller already chose the first role's model before handing over; later roles still check. */
  firstRoleModel?: ChosenModel;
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
  /** The Codex hold the caller already took for the one ticket it continues (an answer); the session then takes none. */
  codexHold?: CodexHoldHandle | undefined;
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
  /** Aborted on the first stop request, to cancel work before a ticket starts. */
  stopBeforeTicketSignal?: AbortSignal;
  /** How often the live status is refreshed when nothing changes; for tests. */
  statusRefreshMs?: number;
  log?: (line: string) => void;
  warn?: (line: string) => void;
  /** Overrides, for tests: the agent a role runs with, the sandbox and the publisher. */
  agent?: (role: string, settings: AgentSettings) => AgentProvider;
  /** The folder the role files are read from; for tests. */
  rolesDir?: string;
  sandbox?: SandboxProvider | undefined;
  publisher?: PullRequestOpener;
  /** Internal: the repository's visibility, read once per session before the first reviewer run; unknown counts as public. */
  visibility?: Visibility | undefined;
  /** Internal: the session's active fill and its shared unpack warning sink. */
  packageCache?: { copy: PackageCacheCopy; warn: (line: string) => void };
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

/** The feature of `<feature>/<NN>`, or undefined without a ticket. */
function featureOfTicket(ticket: string | undefined): string | undefined {
  return ticket === undefined ? undefined : normalizeId(ticket).replace(/\/[^/]*$/, "");
}

function preflightAnalysisEnv(options: RunOptions, warn: (line: string) => void) {
  return options.watch === undefined && options.claim === undefined
    ? analysisEnvPreflight(warn)
    : resolveAnalysisEnv;
}

export async function run(options: RunOptions): Promise<RunResult> {
  const log = options.log ?? console.log;
  const warn = options.warn ?? console.warn;
  const loaded = loadFeatureConfig(options.cwd, {
    rolesDir: options.rolesDir,
    named: featureOfTicket(options.ticket),
    branch: options.watch?.featureBranch,
    checkOrigin: options.watch === undefined,
    preflight: preflightAnalysisEnv(options, warn),
  });
  const { config } = loaded;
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
        return await runClaimed({ ...options, claim: held }, loaded, log, warn, checkout, baseRef);
      } finally {
        held.release();
      }
    }
  }
  return runClaimed(options, loaded, log, warn, checkout, baseRef);
}

async function runClaimed(
  options: RunOptions,
  loaded: FeatureConfig,
  log: (line: string) => void,
  warn: (line: string) => void,
  checkout: string,
  baseRef: string,
): Promise<RunResult> {
  const { config, feature } = loaded;
  if (options.ticket !== undefined) {
    if (options.maxTickets !== undefined) throw new Error("--max-tickets means nothing with a ticket; it runs just that one.");
    const id = normalizeId(options.ticket);
    const entry = tickets({ cwd: options.cwd, includeEstimates: false }).features.flatMap((f) => f.tickets).find((t) => t.id === id);
    if (!entry) throw new Error(`Unknown ticket ${options.ticket}. Usage: isengard run [<feature>/<NN>]; \`isengard tickets\` lists them.`);
    if (!entry.ready) throw new Error(`${entry.id} is not ready (${entry.state}): ${entry.reason ?? entry.state}`);
    options = { ...options, only: entry.id };
  }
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
    if (feature !== undefined && options.watch === undefined) fetchBaseBranch(options.cwd, feature.into, warn);
  }
  const watching = options.watch
    ? await watchSkipWithQuota(options, config, checkout, baseRef)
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
  if (ready.length === 0) logIfReadyToFinish(options.cwd, feature, config.ticketsDir, log);
  if (options.watch) {
    options.watch.skipped = [...skipped, ...skippedForLimit].map((s) => ({ ticket: s.ticket.id, reason: s.reason }));
  }
  const needing = ticketsNeedingChoice(taken);
  if (options.dryRun) {
    await logDryRunSuggestion(options, config, taken, needing, log);
    return { ready, results: [], skipped: [...skipped, ...skippedForLimit], setupIssues: [] };
  }
  if (options.watch && taken.length === 0) {
    return { ready, results: [], skipped: [...skipped, ...skippedForLimit], setupIssues: [] };
  }
  const choice = await chooseWhileStoppable(options, config, needing, log);
  if (choice === undefined) {
    log("Stopped before any ticket started.");
    return { ready, results: [], skipped: [...skipped, ...skippedForLimit], setupIssues: [] };
  }
  const { chosen } = choice;
  const providerOf = (ticket: Ticket): { provider: ProviderName; staleReason?: string } =>
    ticket.pause
      ? resumeProvider(config.providers, ticket.pause)
      : ticket.resume
        ? resumeProvider(config.providers, ticket.resume)
        : { provider: chosen.get(ticket.id) ?? config.providers[0]! };
  const providers = [...new Set(taken.map((t) => providerOf(t).provider))];
  for (const provider of providers) checkProviderUpFront(options, config, provider);
  const glossary = checkGlossary(options.cwd, config.glossary, providers.length > 0);
  await checkDocker(options, config, providers);
  await checkDockerGlossary(options, config, glossary);

  // Starting up blocks on git, which holds signals back. Let one sent meanwhile end the run before a ticket starts.
  await new Promise((resolve) => setImmediate(resolve));

  // A ticket whose Question the merger or the fixer asked goes on as a merge or a fix, never as the project's pipeline.
  const mergerResumes = taken.filter(isPullRequestResume);
  taken = taken.filter((t) => !isPullRequestResume(t));
  // One owner of Ctrl-C for the resumed merges and the pipelines after them: a stop holds back everything queued.
  const interrupts = ownInterrupts(options, log);
  options = interrupts.options;
  if (
    await warnAssignedOrRelease(
      {
        config,
        providers: [...new Set(needing.map((t) => providerOf(t).provider))],
        existing: choice.readings,
        ignoreQuota: options.ignoreQuota,
        watch: options.watch !== undefined || options.startedBy === "watch",
        warnedInPicker: choice.warnedInPicker,
        now: options.now,
        readQuota: options.readQuota,
        shouldStop: options.shouldStop,
        signal: options.signal,
        stopBeforeTicketSignal: options.stopBeforeTicketSignal,
        log,
      },
      interrupts.release,
    )
  ) {
    interrupts.release();
    log("Stopped before any ticket started.");
    return { ready, results: [], skipped: [...skipped, ...skippedForLimit], setupIssues: [] };
  }
  for (const ticket of mergerResumes) {
    if (options.shouldStop?.() || options.signal?.aborted) break;
    if (options.cap && capRemaining !== undefined && capRemaining <= 0) {
      const reason = options.cap.reason;
      log(`Skipping ${ticket.path}: ${reason}`);
      skippedForLimit.push({ ticket, reason });
      if (options.watch) options.watch.skipped.push({ ticket: ticket.id, reason });
      continue;
    }
    const acquired = await takeResumeHold(options, config, ticket, providerOf(ticket).provider);
    if (!acquired.ok) {
      const { reason } = acquired;
      if (options.ticket !== undefined) {
        interrupts.release();
        throw new Error(reason);
      }
      log(`Skipping ${ticket.path}: ${reason}`);
      skippedForLimit.push({ ticket, reason });
      if (options.watch) options.watch.skipped.push({ ticket: ticket.id, reason });
      continue;
    }
    if (capRemaining !== undefined) capRemaining--;
    try {
      const publisher = asPublisher(options.publisher);
      const resumeOptions = {
        cwd: options.cwd,
        ticket: ticket.id,
        startedBy: options.startedBy ?? "run",
        ...(options.watch ? { watch: options.watch } : {}),
        ...(options.claim ? { claim: options.claim } : {}),
        codexHold: options.codexHold ?? acquired.hold,
        ...(options.signal ? { signal: options.signal } : {}),
        ...(options.statusRefreshMs === undefined ? {} : { statusRefreshMs: options.statusRefreshMs }),
        log,
        warn,
        ...(options.agent ? { agent: options.agent } : {}),
        ...(options.providerRefusal ? { providerRefusal: options.providerRefusal } : {}),
        ...(options.dockerRunner ? { dockerRunner: options.dockerRunner } : {}),
        ...(options.ignoreQuota ? { ignoreQuota: true } : {}),
        ...(acquired.firstRoleModel !== undefined ? { firstRoleModel: acquired.firstRoleModel } : {}),
        ...(options.now ? { now: options.now } : {}),
        ...(options.readQuota ? { readQuota: options.readQuota } : {}),
        ...(options.idleTimeoutSeconds !== undefined ? { idleTimeoutSeconds: options.idleTimeoutSeconds } : {}),
        ...(options.rolesDir === undefined ? {} : { rolesDir: options.rolesDir }),
        ...(options.sandbox ? { sandbox: options.sandbox } : {}),
        ...(publisher ? { publisher } : {}),
      };
      if (ticket.resume?.role === "fixer") {
        await fix({ ...resumeOptions, stopBeforeTicketSignal: options.stopBeforeTicketSignal });
      } else {
        if (options.watch) options.watch.startedToday++;
        await merge({ ...resumeOptions, stopBeforeTicketSignal: options.stopBeforeTicketSignal });
      }
    } catch (error) {
      warn(`Resuming the ${ticket.resume?.role === "fixer" ? "fix" : "merge"} of ${ticket.path} failed: ${(error as Error).message}`);
    } finally {
      acquired.hold?.release();
    }
  }
  if (mergerResumes.length > 0 && (taken.length === 0 || options.shouldStop?.() || options.signal?.aborted)) {
    interrupts.release();
    return { ready, results: [], skipped: [...skipped, ...skippedForLimit], setupIssues: [] };
  }

  options = { ...options, visibility: await sessionVisibility(options, config.pipeline, taken) };
  const single = options.ticket !== undefined ? taken.at(0) : undefined;
  let singlePrepared: PreparedNamedTicket | undefined;
  if (single !== undefined) {
    try {
      singlePrepared = await prepareNamedTicket(options, config, single, providerOf(single).provider);
    } catch (error) {
      interrupts.release();
      throw error;
    }
  }

  const session = randomUUID();
  const results: RunResult["results"] = [];
  const skippedInLoop: { ticket: Ticket; reason: string }[] = [];
  const setupIssues: RunResult["setupIssues"] = [];
  const warnAboutUnpack = packageCacheWarningScope(warn);
  let status: StatusWriter | undefined;
  let cache: PackageCacheResult | undefined;
  try {
    status = new StatusWriter(
      options.cwd,
      session,
      taken,
      [...skipped, ...blocked, ...skippedForLimit].sort((a, b) => a.ticket.path.localeCompare(b.ticket.path)),
      options.statusRefreshMs,
      options.watch,
    );
    for (const ticket of taken) {
      if (stoppingBeforeTicket(options)) break;
      if (options.cap && capRemaining !== undefined && capRemaining <= 0) {
        const reason = options.cap.reason;
        log(`Skipping ${ticket.path}: ${reason}`);
        skippedInLoop.push({ ticket, reason });
        if (options.watch) options.watch.skipped.push({ ticket: ticket.id, reason });
        status.skipTicket(ticket, reason);
        continue;
      }
      const provider = providerOf(ticket).provider;
      const acquired = await takeTicketHold(options, config, ticket, provider, session, ticket === single ? singlePrepared : undefined);
      if (!acquired.ok) {
        log(`Skipping ${ticket.path}: ${acquired.reason}`);
        skippedInLoop.push({ ticket, reason: acquired.reason });
        if (options.watch) options.watch.skipped.push({ ticket: ticket.id, reason: acquired.reason });
        status.skipTicket(ticket, acquired.reason);
        continue;
      }
      try {
        if (stoppingBeforeTicket(options)) break;
        cache ??= await prepareSessionPackageCache(options, loaded, log);
        if (cache.kind === "stopped" || stoppingBeforeTicket(options)) break;
        const ticketOptions: RunOptions = {
          ...options,
          ...(cache.kind === "ready" ? { packageCache: { copy: cache, warn: warnAboutUnpack } } : {}),
          ...(acquired.firstRoleModel !== undefined ? { firstRoleModel: acquired.firstRoleModel } : {}),
        };
        if (capRemaining !== undefined) capRemaining--;
        if (options.watch) options.watch.startedToday++;
        const result = await executeTicket({ options: ticketOptions, ticket, config, session, status, setupIssues, provider, baseRef, log, warn });
        results.push(result);
        status.finishTicket(ticket, result.outcome, result.pullRequest ?? null);
      } finally {
        acquired.hold?.release();
      }
    }
  } finally {
    singlePrepared?.hold?.release();
    interrupts.release();
    status?.end();
  }
  const allSkipped = [...skipped, ...skippedForLimit, ...skippedInLoop];
  log(summary(results, allSkipped, setupIssues, config.check !== undefined));
  return { ready, results, skipped: allSkipped, setupIssues };
}

function stoppingBeforeTicket(options: RunOptions): boolean {
  return options.shouldStop?.() === true || options.signal?.aborted === true || options.stopBeforeTicketSignal?.aborted === true;
}

async function warnAssignedOrRelease(
  params: WarnAssignedFixerQuotasParams,
  release: () => void,
): Promise<boolean> {
  try {
    return await warnAssignedFixerQuotas(params);
  } catch (error) {
    release();
    throw error;
  }
}

function buildTicketSandbox(
  config: Pick<Config, "sandbox" | "analysis">,
  provider: ProviderName,
  glossary: string | undefined,
  cache: PackageCacheCopy | undefined,
): Promise<SandboxProvider> {
  const { sandbox: name, analysis } = config;
  if (name === "no-sandbox" && analysis !== undefined) {
    return buildSandbox(name, provider, glossary, undefined, cache, analysis.env ?? []);
  }
  return cache === undefined
    ? buildSandbox(name, provider, glossary)
    : buildSandbox(name, provider, glossary, undefined, cache);
}

type TicketHoldAttempt =
  | { readonly taken: true; readonly handle: CodexHoldHandle | undefined }
  | { readonly taken: false; readonly refusal: string };

async function tryHoldForTicket(options: RunOptions, config: Config, ticket: Ticket, provider: ProviderName): Promise<TicketHoldAttempt> {
  if (provider !== "codex") return { taken: true, handle: undefined };
  const refusal = refusalCheck(options, config)(provider);
  if (refusal) return { taken: false, refusal };
  if (options.codexHold !== undefined) return { taken: true, handle: undefined };
  const { cwd, now } = options;
  return tryHoldCodexForWork({ kind: "work", project: cwd, ticket: ticket.id }, now ? { now } : undefined);
}

interface PreparedNamedTicket {
  readonly hold: CodexHoldHandle | undefined;
  readonly firstRoleModel: ChosenModel | undefined;
}

async function prepareNamedTicket(
  options: RunOptions,
  config: Config,
  ticket: Ticket,
  provider: ProviderName,
): Promise<PreparedNamedTicket> {
  const held = await tryHoldForTicket(options, config, ticket, provider);
  if (!held.taken) throw new Error(held.refusal);
  try {
    const handedOver = matchingFirstRoleModel(
      options.firstRoleModel,
      startingRole(config, ticket),
      provider,
    );
    if (handedOver !== undefined) {
      return { hold: held.handle, firstRoleModel: handedOver };
    }
    const decision = await chooseFirstRoleModel(options, config, ticket, provider);
    if (!decision.ok) throw new Error(decision.reason);
    return { hold: held.handle, firstRoleModel: decision.chosen };
  } catch (error) {
    held.handle?.release();
    throw error;
  }
}

type AcquireTicketOutcome =
  | { readonly ok: true; readonly hold: CodexHoldHandle | undefined; readonly firstRoleModel?: ChosenModel }
  | { readonly ok: false; readonly reason: string };

/** Holds Codex for a merge or a fix resumed after its Question, then chooses its model: neither counts as a start. */
async function takeResumeHold(
  options: RunOptions,
  config: Config,
  ticket: Ticket,
  provider: ProviderName,
): Promise<AcquireTicketOutcome> {
  const held = await tryHoldForTicket(options, config, ticket, provider);
  if (!held.taken) return { ok: false, reason: held.refusal };
  let ready = false;
  try {
    const role = ticket.resume?.role ?? "merger";
    const models = roleModels(config, provider, role, options.rolesDir);
    if (!models) {
      ready = true;
      return { ok: true, hold: held.handle };
    }
    const decision = await chooseModelBeforeRun({
      cwd: options.cwd,
      provider,
      model: models.model,
      secondModel: models.secondModel,
      minQuotaPercent: config.minQuotaPercent,
      ...(options.ignoreQuota ? { ignoreQuota: true } : {}),
      now: options.now ? options.now() : new Date(),
      signal: options.signal,
      ...(options.readQuota ? { readQuota: options.readQuota } : {}),
    });
    if (!decision.ok) return { ok: false, reason: decision.low.reason };
    ready = true;
    return acquiredTicket(held.handle, toChosenModel(role, provider, decision));
  } finally {
    if (!ready) held.handle?.release();
  }
}

function acquiredTicket(
  hold: CodexHoldHandle | undefined,
  firstRoleModel: ChosenModel | undefined,
): AcquireTicketOutcome {
  return {
    ok: true,
    hold,
    ...(firstRoleModel !== undefined ? { firstRoleModel } : {}),
  };
}

async function takeTicketHold(
  options: RunOptions,
  config: Config,
  ticket: Ticket,
  provider: ProviderName,
  session: string,
  prepared: PreparedNamedTicket | undefined,
): Promise<AcquireTicketOutcome> {
  let hold = prepared?.hold;
  if (hold === undefined) {
    const held = await tryHoldForTicket(options, config, ticket, provider);
    if (!held.taken) return { ok: false, reason: held.refusal };
    hold = held.handle;
  }
  const handedOver = matchingFirstRoleModel(
    options.firstRoleModel,
    startingRole(config, ticket),
    provider,
  );
  if (handedOver !== undefined) return acquiredTicket(hold, handedOver);
  if (options.ticket !== undefined) return acquiredTicket(hold, prepared?.firstRoleModel);
  try {
    const decision = await chooseFirstRoleModel(options, config, ticket, provider, session);
    if (!decision.ok) {
      hold?.release();
      return { ok: false, reason: decision.reason };
    }
    return acquiredTicket(hold, decision.chosen);
  } catch (error) {
    hold?.release();
    throw error;
  }
}

interface RunLoopTicketInput {
  readonly options: RunOptions;
  readonly ticket: Ticket;
  readonly config: Config;
  readonly session: string;
  readonly status: StatusWriter;
  readonly setupIssues: RunResult["setupIssues"];
  readonly provider: ProviderName;
  readonly baseRef: string;
  readonly log: (line: string) => void;
  readonly warn: (line: string) => void;
}

async function executeTicket(input: RunLoopTicketInput): Promise<RunResult["results"][number]> {
  input.log(`\n=== ${input.ticket.path} on ${input.ticket.branch}`);
  input.status.startTicket(input.ticket, rolesFor(input.config, input.ticket));
  try {
    return {
      ticket: input.ticket,
      ...(await runTicket(
        input.options,
        input.ticket,
        input.config,
        input.session,
        input.status,
        input.setupIssues,
        input.provider,
      )),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    input.warn(`Ticket ${input.ticket.path} failed: ${message}`);
    removeIfEmpty(input.options.cwd, input.ticket.branch, input.baseRef);
    return { ticket: input.ticket, outcome: "failed", error: message };
  }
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

type StepModelDecision =
  | { readonly ok: true; readonly chosen: ChosenModel }
  | { readonly ok: false; readonly lowLimit: RecordedLowLimit };

async function chooseStepModel(params: {
  readonly options: RunOptions;
  readonly config: Config;
  readonly provider: ProviderName;
  readonly role: string;
  readonly settings: AgentSettings;
  readonly isFirstRoleStep: boolean;
  readonly session: string;
  readonly now: Date;
}): Promise<StepModelDecision> {
  if (params.isFirstRoleStep) {
    const handedOver = matchingFirstRoleModel(
      params.options.firstRoleModel,
      params.role,
      params.provider,
    );
    if (handedOver !== undefined) return { ok: true, chosen: handedOver };
  }
  const decision = await chooseModelBeforeRun({
    cwd: params.options.cwd,
    provider: params.provider,
    model: params.settings.model,
    secondModel: params.settings.secondModel,
    minQuotaPercent: params.config.minQuotaPercent,
    ...(params.options.ignoreQuota ? { ignoreQuota: true } : {}),
    now: params.now,
    currentSession: params.session,
    signal: params.options.signal,
    ...(params.options.readQuota ? { readQuota: params.options.readQuota } : {}),
  });
  return decision.ok
    ? { ok: true, chosen: toChosenModel(params.role, params.provider, decision) }
    : { ok: false, lowLimit: toRecordedLowLimit(decision.low) };
}

function isFirstRoleRun(ticket: Ticket, runCount: number): boolean {
  return runCount === 1 && ticket.resume === undefined && ticket.pause === undefined;
}

function pauseForLimitFailure(
  ticket: Ticket,
  step: PipelineStep,
  provider: ProviderName,
  runCount: number,
  runFailure: RunFailure,
  analysisFixUpsUsed: number | undefined,
): TicketPause | undefined {
  if (runFailure.kind !== "limit-reached") return undefined;
  if (isFirstRoleRun(ticket, runCount)) return undefined;
  const question = runCount === 1 && step.fixUp === undefined
    ? (ticket.resume?.question ?? ticket.pause?.question)
    : undefined;
  return { ...pauseAt(step, provider, analysisFixUpsUsed), ...(question !== undefined ? { question } : {}) };
}

/** Where a ticket pauses at a step: a fix-up pause continues with the check. */
function pauseAt(step: PipelineStep, provider: ProviderName, analysisFixUpsUsed: number | undefined): TicketPause {
  if (step.analysisFixUp) return { role: step.role, provider, analysisFixUpsUsed: analysisFixUpsUsed ?? 0 };
  return { role: step.role, provider, ...(step.fixUp !== undefined ? { checkFixUp: true as const } : {}) };
}

function continuedFixUpRole(pause: Ticket["pause"]): string | undefined {
  if (pause?.checkFixUp || pause?.analysisFixUpsUsed !== undefined) return pause.role;
  return undefined;
}

function initialSteps(roles: readonly string[], ticket: Ticket): PipelineStep[] {
  const resume = ticket.resume;
  if (resume?.analysisQuestion !== undefined) return [{ role: resume.role, analysisFixUp: true }, CHECK_STEP];
  if (continuedFixUpRole(ticket.pause) !== undefined) return [CHECK_STEP];
  return [...roles.map((role) => ({ role })), CHECK_STEP];
}

/** The agent session and model a continued fix-up resumes: the last role's latest run on the ticket. */
function sessionsForContinuedFixUp(cwd: string, ticket: Ticket, provider: ProviderName): Map<string, RoleSession> {
  const sessions = new Map<string, RoleSession>();
  const role = continuedFixUpRole(ticket.pause);
  const found = role === undefined ? undefined : lastRoleSession(cwd, ticket.id, role, provider);
  if (role !== undefined && found !== undefined) sessions.set(role, found);
  return sessions;
}

function rethrowUnless(keep: boolean, error: unknown): void {
  if (!keep) throw error;
}

interface TicketRoleRestart {
  readonly model: ChosenModel;
  readonly cutoffModel: string;
  readonly failure: RunFailure;
  readonly keptCommits: number;
}

function firstLimitReset(first: string | undefined, second: string | undefined): string | undefined {
  if (!first) return second;
  if (!second) return first;
  return Date.parse(first) <= Date.parse(second) ? first : second;
}

function failureAfterBothLimits(
  previous: TicketRoleRestart,
  model: string,
  failure: RunFailure,
): RunFailure {
  const resetsAt = firstLimitReset(previous.failure.resetsAt, failure.resetsAt);
  const message = [
    `${previous.cutoffModel}: ${formatPausedDetail(undefined, previous.failure)}`,
    `${model}: ${formatPausedDetail(undefined, failure)}`,
  ].join("; ");
  const firstToReset = resetsAt === previous.failure.resetsAt ? previous.failure : failure;
  return { ...firstToReset, message };
}

async function ticketRoleRestart(params: {
  readonly options: RunOptions;
  readonly config: Config;
  readonly chosen: ChosenModel;
  readonly settings: AgentSettings;
  readonly failure: RunFailure | undefined;
  readonly previous: TicketRoleRestart | undefined;
  readonly session: string;
  readonly clock: () => Date;
  readonly keptCommits: number;
}): Promise<{
  readonly retry?: TicketRoleRestart;
  readonly failure?: RunFailure;
  readonly lowLimit?: RecordedLowLimit;
}> {
  const { options, config, chosen, settings, failure, previous } = params;
  if (failure?.kind !== "limit-reached") return {};
  if (previous) {
    const both = failureAfterBothLimits(previous, chosen.model, failure);
    (options.log ?? console.log)(`Both models reached a limit. ${both.message}.`);
    return { failure: both };
  }
  const decided = await chooseRestartModel({
    cwd: options.cwd,
    provider: chosen.provider,
    model: settings.model,
    secondModel: settings.secondModel,
    currentModel: chosen.model,
    failure,
    minQuotaPercent: config.minQuotaPercent,
    ignoreQuota: options.ignoreQuota,
    now: params.clock(),
    currentSession: params.session,
    readQuota: options.readQuota,
    signal: options.signal,
  });
  if (decided.ok) {
    if (!decided.switchedFrom) {
      (options.log ?? console.log)(restartSwitchLine(chosen.role, decided.model, chosen.model, failure));
    }
    return { retry: {
      model: toChosenModel(chosen.role, chosen.provider, decided),
      cutoffModel: chosen.model,
      failure,
      keptCommits: params.keptCommits,
    } };
  }
  if (!decided.low) return {};
  const resetsAt = firstLimitReset(failure.resetsAt, decided.low.resetsAt ?? undefined);
  const reason = [`${chosen.model}: ${formatPausedDetail(undefined, failure)}`, decided.low.reason].join("; ");
  const lowLimit = toRecordedLowLimit({
    ...decided.low,
    resetsAt: resetsAt ?? null,
    reason,
  });
  return { lowLimit, failure: { ...failure, message: reason, ...(resetsAt ? { resetsAt } : {}) } };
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

/**
 * Reads, on the host, whether the project's repository is public, for the reviewer's prompt. Only a session that runs
 * tickets with a reviewer in its pipeline asks; a test's publisher that only opens pull requests is never asked.
 */
async function sessionVisibility(options: RunOptions, pipeline: string[], taken: Ticket[]): Promise<Visibility | undefined> {
  if (taken.length === 0 || !pipeline.includes("reviewer")) return undefined;
  const publisher = options.publisher === undefined ? ghPublisher : asPublisher(options.publisher);
  return publisher?.readVisibility({ cwd: options.cwd });
}

export function roleModels(
  config: Config,
  provider: ProviderName,
  role: string,
  rolesDir?: string,
  small?: boolean,
): RoleModels | undefined {
  const providerRoles = new Map(Object.entries(config.providerAgents)).get(provider);
  const settings =
    (providerRoles ? new Map(Object.entries(providerRoles)).get(role) : undefined) ??
    new Map(Object.entries(config.agents)).get(role) ??
    new Map(Object.entries(loadRoles(rolesDir))).get(role)?.defaults;
  if (!settings) return undefined;
  const resolved = settingsForTicket(settings, small);
  return {
    model: resolved.model,
    ...(resolved.secondModel !== undefined ? { secondModel: resolved.secondModel } : {}),
  };
}

export function modelForRole(
  config: Config,
  provider: ProviderName,
  role: string,
  rolesDir?: string,
  small?: boolean,
): string | null {
  return roleModels(config, provider, role, rolesDir, small)?.model ?? null;
}

type FirstRoleDecision =
  | { readonly ok: true; readonly chosen?: ChosenModel }
  | { readonly ok: false; readonly reason: string };

async function chooseFirstRoleModel(
  options: RunOptions,
  config: Config,
  ticket: Ticket,
  provider: ProviderName,
  currentSession?: string,
): Promise<FirstRoleDecision> {
  const firstRole = startingRole(config, ticket);
  if (!firstRole) return { ok: true };
  const models = roleModels(config, provider, firstRole, options.rolesDir, ticket.small);
  if (!models) return { ok: true };
  const decision = await chooseModelBeforeRun({
    cwd: options.cwd,
    provider,
    model: models.model,
    secondModel: models.secondModel,
    minQuotaPercent: config.minQuotaPercent,
    ...(options.ignoreQuota ? { ignoreQuota: true } : {}),
    now: options.now ? options.now() : new Date(),
    ...(currentSession !== undefined ? { currentSession } : {}),
    signal: options.signal,
    ...(options.readQuota ? { readQuota: options.readQuota } : {}),
  });
  return decision.ok
    ? { ok: true, chosen: toChosenModel(firstRole, provider, decision) }
    : { ok: false, reason: decision.low.reason };
}

interface SessionSuggestion {
  readonly suggestion: ProviderSuggestion;
  readonly readings?: ExistingQuotaReadings | undefined;
}

interface ChoiceResolution {
  readonly chosen: Map<string, ProviderName>;
  readonly warnedInPicker: boolean;
  readonly readings?: ExistingQuotaReadings | undefined;
}

async function suggestForSessionWithReadings(
  options: RunOptions,
  config: Config,
  existingReport?: QuotaReport,
): Promise<SessionSuggestion> {
  const lastUsed = latestTicketProvider(options.cwd);
  if (config.reserveProviders.length === 0) {
    return { suggestion: suggestProviders({ providers: config.providers, reserveProviders: [], lastUsed }) };
  }
  const now = options.now?.() ?? new Date();
  const needsQuota = !options.ignoreQuota && config.minQuotaPercent > 0;
  const report = existingReport ?? (needsQuota ? await choiceQuotas(options, config.providers, now) : undefined);
  const suggestion = resolveProviderSuggestion({
    cwd: options.cwd,
    config,
    quotas: report?.quotas ?? [],
    now,
    lastUsed,
    rolesDir: options.rolesDir,
    ignoreQuota: options.ignoreQuota,
    providerRefusal: refusalCheck(options, config),
  });
  return {
    suggestion,
    ...(report !== undefined ? { readings: { quotas: report.quotas, now } } : {}),
  };
}

async function suggestForSession(
  options: RunOptions,
  config: Config,
  existingReport?: QuotaReport,
): Promise<ProviderSuggestion> {
  return (await suggestForSessionWithReadings(options, config, existingReport)).suggestion;
}

function dryRunProviderFor(
  options: RunOptions,
  config: Config,
  ticket: Ticket,
  suggestedByTicket: ReadonlyMap<string, ProviderName>,
): ProviderName {
  if (ticket.pause) return resumeProvider(config.providers, ticket.pause).provider;
  if (ticket.resume) return resumeProvider(config.providers, ticket.resume).provider;
  const primary = config.providers.at(0) ?? "claude-code";
  if (config.providers.length < 2) return primary;
  if (options.providerFor) return new Map(Object.entries(options.providerFor)).get(ticket.id) ?? primary;
  if (options.provider !== undefined && options.provider !== "alternate") {
    return config.providers.find((p) => p === options.provider) ?? primary;
  }
  return suggestedByTicket.get(ticket.id) ?? primary;
}

function dryRunSwitchLine(
  config: Config,
  ticket: Ticket,
  context: {
    readonly rolesDir: string | undefined;
    readonly now: Date;
    readonly quota: Awaited<ReturnType<typeof readProviderQuota>> | undefined;
    readonly hitLimits: ReturnType<typeof readLimitHits>;
  },
): string | undefined {
  const role = isPullRequestResume(ticket) ? ticket.resume?.role : startingRole(config, ticket);
  if (role === undefined) return undefined;
  const models = roleModels(config, "antigravity", role, context.rolesDir, ticket.small);
  if (!models) return undefined;
  const decision = chooseModel({
    provider: "antigravity",
    model: models.model,
    secondModel: models.secondModel,
    minQuotaPercent: config.minQuotaPercent,
    now: context.now,
    quota: context.quota,
    hitLimits: context.hitLimits,
  });
  return decision.ok && decision.switchedFrom !== undefined
    ? `${ticket.path}: ${formatModelSwitchLine(role, decision.model, decision.switchedFrom)}`
    : undefined;
}

function readDryRunAntigravityQuota(
  options: RunOptions,
  now: Date,
  existing: ExistingQuotaReadings | undefined,
) {
  const fromExisting = existing?.quotas.find((q) => q.provider === "antigravity");
  if (fromExisting !== undefined) return Promise.resolve(fromExisting);
  const reader = options.readQuota ?? readProviderQuota;
  return Promise.resolve(reader("antigravity", now, options.signal));
}

async function logDryRunModelSwitches(
  options: RunOptions,
  config: Config,
  tickets: readonly Ticket[],
  existing: ExistingQuotaReadings | undefined,
  log: (line: string) => void,
): Promise<void> {
  if (tickets.length === 0 || options.ignoreQuota || config.minQuotaPercent <= 0) return;
  const now = existing?.now ?? (options.now ? options.now() : new Date());
  const quota = await readDryRunAntigravityQuota(options, now, existing);
  const context = { rolesDir: options.rolesDir, now, quota, hitLimits: readLimitHits(options.cwd) };
  for (const ticket of tickets) {
    const line = dryRunSwitchLine(config, ticket, context);
    if (line !== undefined) log(line);
  }
}

async function logDryRunSuggestion(
  options: RunOptions,
  config: Config,
  taken: readonly Ticket[],
  needing: readonly Ticket[],
  log: (line: string) => void,
): Promise<void> {
  const suggestedByTicket = new Map<string, ProviderName>();
  let readings: ExistingQuotaReadings | undefined;
  if (config.providers.length >= 2 && needing.length > 0) {
    const resolved = await suggestForSessionWithReadings(options, config);
    readings = resolved.readings;
    const assigned = assignFromCycle(resolved.suggestion.providers, needing.length);
    needing.forEach((t, i) => {
      const provider = assigned.at(i);
      if (provider !== undefined) suggestedByTicket.set(t.id, provider);
    });
    log(`Suggested providers:\n${needing.map((t, i) => `  ${t.path} -> ${assigned.at(i) ?? ""}`).join("\n")}`);
    if (resolved.suggestion.reason !== undefined) log(resolved.suggestion.reason);
  }
  const antigravityTickets = taken.filter(
    (t) => dryRunProviderFor(options, config, t, suggestedByTicket) === "antigravity",
  );
  await logDryRunModelSwitches(options, config, antigravityTickets, readings, log);
}

/** `chooseProviders`, ended by Ctrl-C or `isengard stop` while it asks: undefined then, and nothing has started. */
function chooseWhileStoppable(
  options: RunOptions,
  config: Config,
  needing: Ticket[],
  log: (line: string) => void,
): Promise<ChoiceResolution | undefined> {
  return runStoppableChoice(options, (signal) =>
    chooseProviders(signal === undefined ? options : { ...options, signal }, config, needing, log),
  );
}

async function chooseAlternate(
  options: RunOptions,
  config: Config,
  needing: readonly Ticket[],
  log: (line: string) => void,
): Promise<{ readonly providers: ProviderName[]; readonly readings?: ExistingQuotaReadings | undefined } | undefined> {
  if (needing.length === 0) return { providers: [] };
  const { suggestion: suggested, readings } = await suggestForSessionWithReadings(options, config);
  if (options.signal?.aborted) return undefined;
  const assigned = assignFromCycle(suggested.providers, needing.length);
  log(`Providers:\n${needing.map((t, i) => `  ${t.path} -> ${assigned.at(i) ?? ""}`).join("\n")}`);
  if (suggested.reason !== undefined) log(suggested.reason);
  return { providers: assigned, readings };
}

async function chooseInteractively(
  options: RunOptions,
  config: Config,
  needing: readonly Ticket[],
  terminal: Terminal,
): Promise<ProviderName[] | undefined> {
  const now = options.now?.() ?? new Date();
  const report = await choiceQuotas(options, config.providers, now);
  if (options.signal?.aborted) return undefined;
  const suggested = await suggestForSession(options, config, report);
  const assigned = assignFromCycle(suggested.providers, needing.length);
  const advised = withFixerAdvisories(report.quotas, config, now, options.ignoreQuota);
  const quotas = withAntigravitySwitches(advised, config, options.cwd, now, options.ignoreQuota);
  const display = formatQuotas({ ...report, quotas }, suggested.reason, { showFixerAdvisories: true });
  return askProviders(terminal, config.providers, needing, assigned, display, suggested.reason);
}

/** Which provider each ticket needing a choice runs on: from `--provider`, the caller's choice, or the question. */
async function chooseProviders(
  options: RunOptions,
  config: Config,
  needing: Ticket[],
  log: (line: string) => void,
): Promise<ChoiceResolution | undefined> {
  const { providers } = config;
  const primary = providers[0]!;
  const pick = (
    names: readonly ProviderName[] | undefined,
    warnedInPicker = false,
    readings?: ExistingQuotaReadings,
  ): ChoiceResolution | undefined =>
    names === undefined
      ? undefined
      : { chosen: new Map(needing.map((t, i) => [t.id, names[i]!] as const)), warnedInPicker, readings };
  if (providers.length < 2) return pick(needing.map(() => primary));
  if (options.providerFor) {
    const unlisted = Object.values(options.providerFor).find((p) => !providers.includes(p));
    if (unlisted) throw new ChoiceError(`Unknown provider "${unlisted}". Use one of: ${providers.join(", ")}.`);
    return pick(needing.map((t) => options.providerFor![t.id] ?? primary));
  }
  if (options.provider === "alternate") {
    const alt = await chooseAlternate(options, config, needing, log);
    return alt === undefined ? undefined : pick(alt.providers, false, alt.readings);
  }
  if (options.provider) return pick(needing.map(() => options.provider as ProviderName));
  if (needing.length === 0) return { chosen: new Map(), warnedInPicker: false };
  if (options.terminal) return pick(await chooseInteractively(options, config, needing, options.terminal), true);
  if (options.requireChoice) {
    throw new ChoiceError(
      `The project lists ${providers.join(" and ")}, and there is no terminal to ask which each ticket runs on. Pass --provider <name> or --provider alternate.`,
    );
  }
  return pick(needing.map(() => primary));
}

function choiceQuotas(options: RunOptions, providers: readonly ProviderName[], now: Date): Promise<QuotaReport> {
  return readChoiceQuotas(providers, now, options.readQuota, options.signal);
}

/**
 * A session started from the command line owns Ctrl-C as a watch does: the first SIGINT stops after the current
 * ticket (`atOnce`: ends the work at once, for a session of one unit), the second ends the ticket at work as a
 * failed one. A caller that brings its own signal or `shouldStop` keeps control.
 */
export function ownInterrupts(options: RunOptions, log: (line: string) => void, atOnce = false): { options: RunOptions; release: () => void } {
  if (options.signal !== undefined || options.shouldStop !== undefined) return { options, release: () => {} };
  const abort = new AbortController();
  const stopBeforeTicket = new AbortController();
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
      stopBeforeTicket.abort();
      log("Stopping after the current ticket. Press Ctrl-C again to stop at once.");
    } else stopNow();
  };
  process.on("SIGINT", onSigint);
  return {
    options: { ...options, signal: abort.signal, stopBeforeTicketSignal: stopBeforeTicket.signal, shouldStop: () => stopping },
    release: () => void process.off("SIGINT", onSigint),
  };
}

/** Whether a ticket's answered Question goes on as a merge or a fix of its pull request. */
const isPullRequestResume = (ticket: Ticket): boolean => ticket.resume?.role === "merger" || ticket.resume?.role === "fixer";

/** The provider the watch runs a ticket on next: a paused ticket's own while it is listed, otherwise the primary. */
function nextWatchProvider(config: Config, state: WatchTicketState): ProviderName {
  return resumeProvider(config.providers, state.pauseProvider === undefined ? undefined : { provider: state.pauseProvider }).provider;
}

/** `watchSkip`, after one reading of Antigravity's quota when a ticket waiting for a limit's reset might run on its other model. */
async function watchSkipWithQuota(
  options: RunOptions,
  config: Config,
  checkout: string,
  baseRef: string,
): Promise<(ticket: Ticket) => string | undefined> {
  const now = options.now ? options.now() : new Date();
  const waitsOnAntigravity = (state: WatchTicketState) =>
    waitsForLimitReset(state) && nextWatchProvider(config, state) === "antigravity";
  // A watch never continues a plan, so a paused one is no reason to read the quota.
  const waiting = [...readWatchTicketStates(options.cwd)].some(([id, state]) => !id.endsWith("/plan") && waitsOnAntigravity(state));
  if (config.minQuotaPercent <= 0 || !waiting) {
    return watchSkip(options.cwd, checkout, baseRef, now);
  }
  const quota = await (options.readQuota ?? readProviderQuota)("antigravity", now, options.signal);
  const hitLimits = readLimitHits(options.cwd);
  return watchSkip(options.cwd, checkout, baseRef, now, (ticket, state) => {
    if (!waitsOnAntigravity(state)) return false;
    const role = config.pipeline.find((r) => r === state.pauseRole) ?? config.pipeline.at(0);
    const models = role === undefined ? undefined : roleModels(config, "antigravity", role, options.rolesDir, ticket.small);
    // A role without a second model has no other model to go on with: it waits for the reset, as on any provider.
    if (models?.secondModel === undefined) return false;
    return chooseModel({
      provider: "antigravity",
      model: models.model,
      secondModel: models.secondModel,
      minQuotaPercent: config.minQuotaPercent,
      now,
      quota,
      hitLimits,
    }).ok;
  });
}

/** The watch's skip: leaves alone tickets waiting for a human, or for a reset time unless `canRunNow` says they can go on. */
export function watchSkip(
  projectDir: string,
  checkout: string,
  baseRef: string,
  now: Date = new Date(),
  canRunNow: (ticket: Ticket, state: WatchTicketState) => boolean = () => false,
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
      canRunNow: canRunNow(ticket, state),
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
    results.flatMap((r) => (r.question ? [`${r.ticket.path}: ${questionLine(r.question.text)}`] : [])),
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

function backupNote(backup: string | undefined): string {
  return backup ? ` Its commits are kept in ${backup}.` : "";
}

/** A failed run that committed nothing must not leave a branch that looks awaiting review. */
export function removeIfEmpty(cwd: string, branch: string, baseBranch: string): void {
  if (!gitOk(cwd, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`)) return;
  if (git(cwd, "rev-list", "--count", `${baseBranch}..${branch}`) === "0") gitOk(cwd, "branch", "-D", branch);
}

/** One run of a role, or the check itself; a fix-up carries the prompt that asks the role to make the check pass. */
interface PipelineStep {
  readonly role: string;
  readonly fixUp?: string;
  readonly analysisFixUp?: true;
  readonly check?: true;
}

const CHECK_STEP: PipelineStep = { role: "", check: true };

const readyForPullRequest = (status: string | undefined): status is "done" | "ready-for-human" =>
  status === "done" || status === "ready-for-human";

function analysisFixUpSteps(role: string | undefined, used: number, prompt: string): PipelineStep[] {
  if (role === undefined || used >= MAX_ANALYSIS_FIX_UPS) return [];
  return [{ role, fixUp: prompt, analysisFixUp: true }, CHECK_STEP];
}

function checkFailureSteps(params: {
  attempts: readonly CheckAttempt[];
  role: string | undefined;
  ticket: Ticket;
  analysisFixUpsUsed: number | undefined;
  log: (line: string) => void;
}): PipelineStep[] {
  const { attempts, role, ticket, analysisFixUpsUsed, log } = params;
  const latest = attempts.at(-1);
  if (latest === undefined || role === undefined) return [];
  if (analysisFixUpsUsed !== undefined) {
    return analysisFixUpSteps(role, analysisFixUpsUsed, buildCheckFixUpPrompt(ticket, failingCommands(latest)));
  }
  const prompt = checkFixUpPrompt(attempts, ticket);
  if (prompt === undefined) return [];
  log(`Check failed for ${ticket.path}; running ${role} once more to fix it.`);
  return [{ role, fixUp: prompt }, CHECK_STEP];
}

function fixUpRecord(step: PipelineStep): Pick<RunRecord, "checkFixUp" | "analysisFixUp"> {
  if (step.analysisFixUp) return { analysisFixUp: true };
  return step.fixUp !== undefined ? { checkFixUp: true } : {};
}

function questionAnalysisProgress(
  step: PipelineStep,
  status: string | undefined,
  used: number | undefined,
): Pick<NonNullable<TicketRecord["question"]>, "analysisFixUpsUsed" | "publicationStatus"> {
  return step.analysisFixUp && readyForPullRequest(status)
    ? { analysisFixUpsUsed: used ?? 0, publicationStatus: status }
    : {};
}

interface FollowUp {
  readonly prompt: string;
  readonly freshSuffix: string;
  readonly session: string | undefined;
  /** The model that created `session`, when known. */
  readonly sessionModel: string | undefined;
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
    readonly lastSessions: ReadonlyMap<string, RoleSession>;
    readonly glossary: string | undefined;
  },
): FollowUp | undefined {
  if (step.fixUp !== undefined) {
    const previous = context.lastSessions.get(step.role);
    return {
      prompt: step.fixUp,
      freshSuffix: step.fixUp,
      session: previous?.sessionId,
      sessionModel: previous?.model,
      unresumable: undefined,
      missing: "no agent session was captured for the role",
    };
  }
  const { resume, provider } = context;
  if (resume === undefined) return undefined;
  const answerPrompt = step.analysisFixUp ? buildAnalysisAnswerPrompt : buildAnswerPrompt;
  const stale =
    resume.provider !== undefined && resume.provider !== provider
      ? (resumeProvider(context.providers, resume).staleReason ?? `the provider that asked (${resume.provider}) is not ${provider}`)
      : undefined;
  return {
    prompt: answerPrompt(ticket, resume.question, context.glossary),
    freshSuffix: answerPrompt(ticket, resume.question),
    session: resume.agentSession,
    sessionModel: resume.model,
    unresumable: stale,
    missing: "no agent session was captured for the run that asked",
  };
}

function wrapRoleAgent(baseAgent: AgentProvider, clock: () => Date) {
  const stream = withSessionId(baseAgent);
  const signals = withFailureSignals(stream.agent);
  const totals = withRunTotals(withQuotaRecording(signals.agent, clock));
  return { ...totals, stream, signals };
}

interface RoleAttemptState {
  runStarted: boolean;
  start: RunStart;
  startReason?: string;
  wrapped: ReturnType<typeof wrapRoleAgent>;
}

function headChangedSince(branchHead: () => string, before: string): boolean {
  try {
    return branchHead() !== before;
  } catch {
    return true;
  }
}

function isAntigravityModelChange(
  provider: ProviderName,
  sessionModel: string | undefined,
  model: string,
): sessionModel is string {
  return provider === "antigravity" && sessionModel !== undefined && sessionModel !== model;
}

function classifyResumeError(params: {
  readonly error: unknown;
  readonly provider: ProviderName;
  readonly model: string;
  readonly aborted: boolean;
  readonly endedAt: Date;
  readonly signals: FailureSignals;
}) {
  const isErr = params.error instanceof Error;
  const errorMessage = isErr ? params.error.message : String(params.error);
  return classifyFailure({
    provider: params.provider,
    model: params.model,
    errorMessage,
    ...(isErr && params.error.name ? { errorName: params.error.name } : {}),
    aborted: params.aborted,
    started: true,
    endedAt: params.endedAt,
    ...(params.signals.streamError !== undefined ? { streamError: params.signals.streamError } : {}),
    ...(params.signals.agentOutputs.length > 0 ? { agentOutputs: params.signals.agentOutputs } : {}),
    ...(params.signals.lastRateLimitEvent !== undefined
      ? { lastRateLimitEvent: params.signals.lastRateLimitEvent }
      : {}),
  });
}

function isSandcastleResumePrecheckError(message: string): boolean {
  return (
    /^resumeSession ".*" not found\b/.test(message) ||
    message.endsWith(" does not support resumeSession")
  );
}

function resumeFallbackReason(params: {
  readonly error: unknown;
  readonly provider: ProviderName;
  readonly model: string;
  readonly sessionModel: string | undefined;
  readonly aborted: boolean;
  readonly endedAt: Date;
  readonly signals: FailureSignals;
  readonly committed: boolean;
}): string | undefined {
  if (params.aborted || params.committed || params.error instanceof UnreadableCommitsError) {
    return undefined;
  }
  const classified = classifyResumeError(params);
  if (classified.kind !== "other") return undefined;
  const message = params.error instanceof Error ? params.error.message : String(params.error);
  if (isSandcastleResumePrecheckError(message)) return message;
  if (!isAntigravityModelChange(params.provider, params.sessionModel, params.model)) return undefined;
  const detail = params.signals.streamError ?? classified.message;
  return `could not resume ${params.sessionModel} session with ${params.model}: ${detail}`;
}

function preResumeUnresumable(followUp: FollowUp, agent: AgentProvider): string | undefined {
  if (followUp.unresumable !== undefined) return followUp.unresumable;
  if (!agent.sessionStorage) return `${agent.name} cannot resume a session`;
  if (!followUp.session) return followUp.missing;
  return undefined;
}

interface RunRoleStepParams {
  readonly sandbox: Sandbox;
  readonly baseAgent: AgentProvider;
  readonly provider: ProviderName;
  readonly model: string;
  readonly name: string;
  readonly followUp: FollowUp | undefined;
  readonly restarted: boolean;
  readonly runControls: { readonly idleTimeoutSeconds?: number; readonly signal?: AbortSignal };
  readonly branchHead: () => string;
  readonly aborted: () => boolean;
  readonly clock: () => Date;
  readonly buildNewPrompt: () => string;
  readonly buildFreshPrompt: () => string;
}

async function runFollowUpStep(
  params: RunRoleStepParams & { readonly followUp: FollowUp },
  state: RoleAttemptState,
): Promise<Awaited<ReturnType<Sandbox["run"]>>> {
  let unresumable = params.restarted
    ? "the previous attempt hit a limit"
    : preResumeUnresumable(params.followUp, state.wrapped.agent);
  if (unresumable === undefined && params.followUp.session) {
    const headBefore = params.branchHead();
    try {
      state.runStarted = true;
      const result = await params.sandbox.run({
        agent: state.wrapped.agent,
        prompt: params.followUp.prompt,
        name: params.name,
        resumeSession: params.followUp.session,
        ...params.runControls,
      });
      state.start = "resumed";
      return result;
    } catch (error) {
      unresumable = resumeFallbackReason({
        error,
        provider: params.provider,
        model: params.model,
        sessionModel: params.followUp.sessionModel,
        aborted: params.aborted(),
        endedAt: params.clock(),
        signals: state.wrapped.signals.signals(),
        committed: headChangedSince(params.branchHead, headBefore),
      });
      if (unresumable === undefined) throw error;
      state.wrapped = wrapRoleAgent(params.baseAgent, params.clock);
    }
  }
  state.start = "fresh";
  if (unresumable !== undefined) state.startReason = unresumable;
  state.runStarted = true;
  return params.sandbox.run({
    agent: state.wrapped.agent,
    prompt: `${params.buildFreshPrompt()}\n\n${params.followUp.freshSuffix}`,
    name: params.name,
    ...params.runControls,
  });
}

function runRoleStep(
  params: RunRoleStepParams,
  state: RoleAttemptState,
): Promise<Awaited<ReturnType<Sandbox["run"]>>> {
  if (params.followUp !== undefined) {
    return runFollowUpStep({ ...params, followUp: params.followUp }, state);
  }
  state.runStarted = true;
  return params.sandbox.run({
    agent: state.wrapped.agent,
    prompt: params.buildNewPrompt(),
    name: params.name,
    ...params.runControls,
  });
}

function ticketPullRequestIntro(ticketPath: string, humanCheck: boolean): string {
  return [
    `Implements \`${ticketPath}\`.`,
    "",
    humanCheck
      ? "The agent finished the work but left a check only a human can do: see the ticket's unticked acceptance criteria and its `## Comments`. Do that check, then mark the ticket done on this branch before merging."
      : "The agent marked the ticket done. Review the code and the ticket's ticked acceptance criteria.",
  ].join("\n");
}

function analyzeTicketCommit(params: {
  readonly options: RunOptions;
  readonly config: Config & { readonly analysis: NonNullable<Config["analysis"]> };
  readonly commit: string;
  readonly ticket: Ticket;
  readonly live: StatusWriter;
  readonly log: (line: string) => void;
  readonly warn: (line: string) => void;
}): Promise<AnalysisResult> {
  const { options, config, commit, ticket, live, log, warn } = params;
  return runProjectAnalysis({
    cwd: options.cwd,
    config,
    commit,
    branch: ticket.branch,
    baseBranch: config.baseBranch,
    ticketPath: ticket.path,
    live,
    log,
    warn,
    sandbox: options.sandbox,
    packageCache: options.packageCache,
    ...(options.checkTimeoutSeconds !== undefined
      ? { timeoutMs: options.checkTimeoutSeconds * 1000 }
      : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  });
}

function changedLinesField(
  cwd: string,
  ticket: Ticket,
  startedBy: StartedBy,
  commits: readonly string[],
  ticketsDir: string,
): Pick<TicketRecord, "changedLines"> {
  if (ticket.plan || (startedBy !== "run" && startedBy !== "watch" && startedBy !== "answer")) return {};
  if (commits.length === 0) return {};
  const count = countChangedLinesForCommits(cwd, commits, ticketsDir);
  return count === null ? {} : { changedLines: count };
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
  const settingsFor = (role: string) => settingsForTicket(config.providerAgents[provider]?.[role] ?? config.agents[role]!, ticket.small);
  const agentFor = (role: string, settings: AgentSettings) =>
    options.agent ? options.agent(role, settings) : buildAgent(role, settings, projectHasAttribution());
  const project = basename(cwd);
  const resume = ticket.resume;
  const pause = ticket.pause;
  const size = ticket.size;
  const clock = () => options.now?.() ?? new Date();
  const startedAt = clock().toISOString();
  const blob = ticketBlob(checkout, baseBranch, ticket);
  let runCount = 0;
  let lastCommits = 0;
  let anyCommits = resume !== undefined || pause !== undefined;
  const pipelineCommits: string[] = [];
  const projectLessons: { finding: Finding; source: FindingSource }[] = [];
  const warn = options.warn ?? console.warn;
  const key = ticketKeyFor(config.ticketKey, ticket.feature, warn);
  const glossary = checkGlossary(cwd, config.glossary);
  const glossaryInSandbox = glossarySandboxPath(config.sandbox, glossary);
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
  let review: TicketRecord["review"];
  let question: TicketRecord["question"];
  let failedAnalysisQuestion: TicketRecord["analysisQuestion"];
  let ticketFailure: RunFailure | undefined;
  let pausedAt: TicketPause | undefined;
  let pausedLowLimit: RecordedLowLimit | undefined;
  let pausedFailure: RunFailure | undefined;
  let failureEndedAt: Date | undefined;
  let branchStatus: string | undefined = resume?.analysisQuestion?.publicationStatus;
  let checkRecord: CheckRecord | undefined;
  let analysisRecord = config.analysis === undefined ? undefined : ticket.analysis;
  let analysisFixUpsUsed = pause?.analysisFixUpsUsed ?? resume?.analysisQuestion?.analysisFixUpsUsed;
  let lastAnalyzedHead: string | undefined;
  const checkAttempts: CheckAttempt[] = [];
  const lastRole = roles.at(-1);
  const branchHead = () => git(cwd, "rev-parse", `refs/heads/${ticket.branch}`);
  const unchangedSinceAnalysis = () =>
    lastAnalyzedHead !== undefined && checkRecord?.outcome !== "failed" && branchHead() === lastAnalyzedHead;
  const nextAnalysisFixUp = (): PipelineStep[] => {
    const attempt = analysisRecord?.attempts.at(-1);
    if (attempt?.outcome !== "refused") return [];
    analysisFixUpsUsed ??= 0;
    return analysisFixUpSteps(lastRole, analysisFixUpsUsed, buildAnalysisFixUpPrompt(ticket, attempt));
  };
  const analysisSteps = async (): Promise<PipelineStep[]> => {
    if (config.analysis === undefined) return [];
    const commit = branchHead();
    if (commit !== lastAnalyzedHead) {
      const attempt = await analyzeTicketCommit({
        options, config: { ...config, analysis: config.analysis }, commit, ticket, live, log, warn,
      });
      const record = buildAnalysisRecord([...(analysisRecord?.attempts ?? []), attempt]);
      analysisRecord = analysisFixUpsUsed === 0 && record.outcome === "fixed"
        ? { ...record, outcome: "passed" }
        : record;
      lastAnalyzedHead = commit;
    }
    return nextAnalysisFixUp();
  };
  const reviews = ticketReviewReports(cwd, ticket, pipeline);
  const lastSessions = sessionsForContinuedFixUp(cwd, ticket, provider);
  const runControls = {
    ...(options.idleTimeoutSeconds === undefined ? {} : { idleTimeoutSeconds: options.idleTimeoutSeconds }),
    ...(options.signal ? { signal: options.signal } : {}),
  };
  try {
    const builtByIsengard = options.sandbox === undefined;
    const openSandbox = async (from: string, startupSignal?: AbortSignal): Promise<Sandbox> => {
      const created = await createReadySandbox({
        branch: ticket.branch,
        baseBranch: from,
        sandbox: options.sandbox ?? (await buildTicketSandbox(config, provider, glossary, options.packageCache?.copy)),
        cwd,
        keepInterrupts: options.signal !== undefined,
        ...(startupSignal ? { startupSignal } : {}),
        ...(config.copyToWorktree.length ? { copyToWorktree: config.copyToWorktree } : {}),
      }, readyCommands(provider, config.setup, builtByIsengard), options.packageCache?.warn);
      return withSignInReady(
        withOwnCommitList(created, warn, (shas) => pipelineCommits.push(...shas)),
        provider,
        builtByIsengard,
      );
    };
    const active = new RoleSandbox(await openSandbox(baseBranch));
    const reopenForRestart = (first: boolean) => active.replace(
      () => openSandbox(first ? baseBranch : ticket.branch, options.signal),
      () => {
        options.signal?.throwIfAborted();
        if (first) {
          const backup = dropBranch(cwd, ticket.branch, baseBranch, clock());
          if (backup) log(`The cut-off run's commits are kept in ${backup}.`);
          anyCommits = false;
          lastCommits = 0;
          pipelineCommits.length = 0;
        } else {
          removeBranchWorktrees(cwd, ticket.branch);
        }
      },
      warn,
    );
    try {
      const checkStep = async (): Promise<PipelineStep[]> => {
        if (pausedAt || question || !anyCommits || ticket.plan) return [];
        branchStatus = statusOnBranch(cwd, ticket.branch, ticket);
        if (!readyForPullRequest(branchStatus)) return [];
        if (unchangedSinceAnalysis()) return nextAnalysisFixUp();
        if (!config.check) return analysisSteps();
        const attempt = await runProjectCheck({
          sandbox: active.current,
          commands: config.check,
          ticketPath: ticket.path,
          live,
          log,
          ...(options.checkTimeoutSeconds !== undefined ? { checkTimeoutSeconds: options.checkTimeoutSeconds } : {}),
          ...(options.signal ? { signal: options.signal } : {}),
        });
        checkAttempts.push(attempt);
        checkRecord = buildCheckRecord(checkAttempts);
        if (checkRecord.outcome === "failed") {
          return checkFailureSteps({ attempts: checkAttempts, role: lastRole, ticket, analysisFixUpsUsed, log });
        }
        return analysisSteps();
      };
      const steps = initialSteps(roles, ticket);
      let retry: TicketRoleRestart | undefined;
      for (const [index, step] of steps.entries()) {
        if (step.check) {
          steps.push(...(await checkStep()));
          continue;
        }
        const role = step.role;
        const restarting = retry;
        retry = undefined;
        if (!restarting && runCount > 0 && lastCommits === 0 && step.fixUp === undefined) continue;
        const stepModel = restarting ? { ok: true as const, chosen: restarting.model } : await chooseStepModel({
          options,
          config,
          provider,
          role,
          settings: settingsFor(role),
          isFirstRoleStep: runCount === 0 && step.fixUp === undefined,
          session,
          now: clock(),
        });
        if (!stepModel.ok) {
          pausedAt = pauseAt(step, provider, analysisFixUpsUsed);
          pausedLowLimit = stepModel.lowLimit;
          break;
        }
        const chosen = stepModel.chosen;
        const roleSettings: AgentSettings = { ...settingsFor(role), model: chosen.model };
        if (chosen.switchedFrom) log(formatModelSwitchLine(role, chosen.model, chosen.switchedFrom));
        runCount += restarting ? 0 : 1;
        if (!restarting && step.analysisFixUp && step.fixUp !== undefined) analysisFixUpsUsed = (analysisFixUpsUsed ?? 0) + 1;
        const baseAgent = agentFor(role, roleSettings);
        const sandbox = active.current;
        const commitsBefore = pipelineCommits.length;
        const attempt: RoleAttemptState = { runStarted: false, start: "new", wrapped: wrapRoleAgent(baseAgent, clock) };
        const startedAt = clock().toISOString();
        live.setRole(role, "working");
        let commits: string[] = [];
        let runTokens: Tokens | undefined;
        let runOutcome: RunOutcome = "failed";
        let sessionId: string | undefined;
        let asked: OpenQuestion | undefined;
        let runFailure: RunFailure | undefined;
        let cutoffError: unknown;
        let runEndedAt: Date | undefined;
        let report: RecordedReviewReport | null = null;
        try {
          const name = `${role}-${ticket.feature}-${ticket.number}`;
          const followUp = followUpFor(step, ticket, { resume: runCount === 1 ? resume : undefined, provider, providers: config.providers, lastSessions, glossary: glossaryInSandbox });
          const promptContext = { projectDir: checkout, ticketsDir: config.ticketsDir, ticket, baseBranch, check: config.check, analysis: config.analysis !== undefined, ticketKey: key, glossary: glossaryInSandbox, visibility: options.visibility };
          const result = await runRoleStep(
            {
              sandbox,
              baseAgent,
              provider,
              model: chosen.model,
              name,
              followUp,
              restarted: restarting !== undefined,
              runControls,
              branchHead,
              aborted: () => options.signal?.aborted === true,
              clock,
              buildNewPrompt: () => buildPrompt(role, promptContext, options.rolesDir),
              buildFreshPrompt: () => buildPrompt(role, { ...promptContext, ticketText: git(cwd, "show", `${ticket.branch}:${ticket.path}`) }, options.rolesDir),
            },
            attempt,
          );
          sessionId = [
            result.iterations.at(-1)?.sessionId,
            attempt.wrapped.stream.sessionId(),
            attempt.start === "resumed" ? followUp?.session : undefined,
          ].find(Boolean);
          if (sessionId) lastSessions.set(role, { sessionId, model: chosen.model });
          else lastSessions.delete(role);
          commits = result.commits.map((c) => c.sha);
          runTokens = attempt.wrapped.tokens(result.iterations) ?? { ...UNKNOWN_TOKENS };
          asked = openQuestionOnBranch(cwd, ticket.branch, ticket);
          ({ report, tokens: runTokens } = await reviews.capture(
            { role, stdout: result.stdout, asked: asked !== undefined, commits, tokens: runTokens },
            { agent: baseAgent, sandbox, sessionId: lastSessions.get(role)?.sessionId, signal: options.signal, idleTimeoutSeconds: options.idleTimeoutSeconds, clock },
          ));
          options.signal?.throwIfAborted();
          runOutcome = commits.length > 0 ? "committed" : "no-commits";
          if (asked) runOutcome = "asked";
        } catch (error) {
          // The branch may hold commits, so it is treated as if it does: it must not be removed.
          anyCommits ||= commits.length > 0 || error instanceof UnreadableCommitsError;
          runEndedAt = clock();
          runFailure = await resolveRunFailure({
            error,
            provider: attempt.wrapped.agent.name,
            model: chosen.model,
            aborted: options.signal?.aborted === true,
            started: attempt.runStarted,
            endedAt: runEndedAt,
            signals: attempt.wrapped.signals.signals(),
            ...(options.readQuota ? { readQuota: options.readQuota } : {}),
            skipQuota: provider === "antigravity" && (options.ignoreQuota === true || config.minQuotaPercent <= 0),
          });
          pausedAt = pauseForLimitFailure(ticket, step, provider, runCount, runFailure, analysisFixUpsUsed);
          pausedFailure = pausedAt ? runFailure : undefined;
          ticketFailure = runFailure.kind === "limit-reached" ? undefined : runFailure;
          failedAnalysisQuestion = runCount === 1 ? resume?.analysisQuestion : undefined;
          cutoffError = error;
          rethrowUnless(runFailure.kind === "limit-reached", error);
        } finally {
          const { record: retro, output } = await runRetro({
            enabled: config.retro,
            sandbox,
            agent: baseAgent,
            sessionId: sessionId || attempt.wrapped.stream.sessionId(),
            name: `${role}-${ticket.feature}-${ticket.number}`,
            signal: options.signal,
            skipReason:
              runFailure?.kind === "limit-reached"
                ? "limit reached"
                : asked
                  ? "the run asked a Question; the retro runs when the work ends"
                  : undefined,
            promptExtra: retroExtra(config.projectLessons, undefined, glossary !== undefined),
          });
          warnOnRetroCommit(config.projectLessons, ticket.branch, retro.commits, warn);
          warnOnUnkeyedCommits(cwd, key, ticket.branch, [...commits, ...retro.commits], warn);
          pipelineCommits.push(...commits, ...retro.commits);
          const source = { role, project, ticket: ticket.id, session, startedAt };
          for (const finding of output?.findings ?? []) {
            // A project lesson the retro committed is reviewed in the pull request. One it only reported
            // (such as when the ticket limits which files may change) would be lost, so it goes to the inbox.
            // With "projectLessons": "inbox", every project lesson goes to the inbox.
            if (keepsBackLesson(config.projectLessons, finding.kind, retro.commits.length > 0)) {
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
          const agentSession = sessionId || attempt.wrapped.stream.sessionId();
          record({
            role,
            roleHash: roleHash(role),
            provider: attempt.wrapped.agent.name,
            ...runModelFields(roleSettings, attempt.wrapped.model()),
            ...(chosen.switchedFrom ? { switchedFrom: chosen.switchedFrom } : {}),
            startedAt,
            endedAt: (runEndedAt ?? clock()).toISOString(),
            outcome: runOutcome,
            ...(runFailure ? { failure: runFailure } : {}),
            ...(asked ? { question: asked.number } : {}),
            start: attempt.start,
            ...(attempt.startReason ? { startReason: attempt.startReason } : {}),
            ...fixUpRecord(step),
            ...(agentSession ? { agentSession } : {}),
            tokens: runTokens ?? attempt.wrapped.tokens() ?? { ...UNKNOWN_TOKENS },
            commits,
            retro,
            ...reviews.recordFields(role, report),
          });
        }
        const firstRole = isFirstRoleRun(ticket, runCount);
        const restart = await ticketRoleRestart({
          options, config, chosen, settings: settingsFor(role), failure: runFailure,
          previous: restarting, session, clock,
          keptCommits: firstRole ? 0 : pipelineCommits.length - commitsBefore,
        });
        retry = restart.retry;
        if (retry) {
          ticketFailure = undefined;
          pausedAt = undefined;
          pausedFailure = undefined;
          await reopenForRestart(firstRole);
          steps.splice(index + 1, 0, step);
          continue;
        }
        pausedFailure = pausedAt ? (restart.failure ?? pausedFailure) : undefined;
        pausedLowLimit = restart.lowLimit ?? pausedLowLimit;
        if (!pausedAt && runFailure?.kind === "limit-reached") ticketFailure = runFailure;
        rethrowUnless(pausedAt !== undefined || runFailure?.kind !== "limit-reached", cutoffError);
        if (pausedAt) break;
        lastCommits = commits.length + (restarting?.keptCommits ?? 0);
        if (commits.length > 0) anyCommits = true;
        if (asked) {
          anyCommits = true;
          question = { number: asked.number, text: asked.text, role, ...questionAnalysisProgress(step, branchStatus, analysisFixUpsUsed) };
          break;
        }
      }
    } finally {
      await active.close();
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
        title: pullRequestTitle(ticket, key),
        body: planPullRequestBody(ticket.path, ticketsOnBranch(cwd, ticket.branch, ticket.feature, config.ticketsDir)),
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
      return { outcome, ...(status === undefined ? {} : { status }) };
    }
    const checkSandbox = options.sandbox?.name ?? config.sandbox;
    if (checkRecord?.outcome === "failed") {
      const description = reviews.describe(checkFailedPullRequestBody(ticket.path, checkRecord, checkSandbox), status, checkRecord);
      pullRequest = await (options.publisher ?? ghPublisher).openPullRequest({
        cwd,
        branch: ticket.branch,
        base: config.baseBranch,
        title: pullRequestTitle(ticket, key),
        body: description.body,
        draft: true,
      });
      review = description.review;
      log(`Draft pull request opened (check failed): ${pullRequest}`);
      outcome = "check-failed";
      return { outcome, pullRequest };
    }
    if (analysisRecord?.outcome === "refused") {
      const description = reviews.describe(
        analysisRefusedPullRequestBody(ticket.path, analysisRecord, checkRecord, checkSandbox),
        status,
        checkRecord,
        analysisRecord,
      );
      pullRequest = await (options.publisher ?? ghPublisher).openPullRequest({
        cwd,
        branch: ticket.branch,
        base: config.baseBranch,
        title: pullRequestTitle(ticket, key),
        body: description.body,
        draft: true,
      });
      review = description.review;
      log(`Draft pull request opened (analysis refused): ${pullRequest}`);
      outcome = "check-failed";
      return { outcome, pullRequest };
    }
    const shortCommit = analysisRecord ? shortAnalyzedCommit(cwd, analysisRecord) : undefined;
    const description = reviews.describe(
      withAnalysisSummary(
        withCheckResults(ticketPullRequestIntro(ticket.path, humanCheck), checkRecord, checkSandbox),
        analysisRecord,
        shortCommit,
      ),
      status,
      checkRecord,
      analysisRecord,
    );
    pullRequest = await (options.publisher ?? ghPublisher).openPullRequest({
      cwd,
      branch: ticket.branch,
      base: config.baseBranch,
      title: pullRequestTitle(ticket, key),
      body: description.body,
      ...(humanCheck ? { draft: true } : {}),
    });
    review = description.review;
    log(`${humanCheck ? "Draft pull request" : "Pull request"} opened: ${pullRequest}`);
    outcome = humanCheck ? "ready-for-human" : "done";
    return { outcome, pullRequest };
  } catch (error) {
    if (!ticketFailure) {
      failureEndedAt = clock();
      const firstRole = roles.at(0) ?? pipeline.at(0) ?? "";
      const firstChosen = matchingFirstRoleModel(options.firstRoleModel, firstRole, provider);
      ticketFailure = await resolveRunFailure({
        error,
        provider: runCount === 0 ? provider : null,
        model: runCount === 0 ? (firstChosen?.model ?? settingsFor(firstRole).model) : null,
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
    if (runCount === 0 && outcome === "failed") {
      const now = (failureEndedAt ?? clock()).toISOString();
      const firstRole = roles.at(0) ?? pipeline.at(0) ?? "";
      const firstChosen = matchingFirstRoleModel(options.firstRoleModel, firstRole, provider);
      const firstSettings: AgentSettings = {
        ...settingsFor(firstRole),
        model: firstChosen?.model ?? settingsFor(firstRole).model,
      };
      record({
        role: firstRole,
        roleHash: roleHash(firstRole),
        provider: agentFor(firstRole, firstSettings).name,
        model: firstSettings.model,
        ...(firstChosen?.switchedFrom ? { switchedFrom: firstChosen.switchedFrom } : {}),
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
    const startedBy: StartedBy = options.startedBy ?? "run";
    appendRecord(cwd, {
      schemaVersion: RECORD_SCHEMA_VERSION,
      kind: "ticket",
      session,
      project,
      ticket: ticket.id,
      ticketPath: ticket.path,
      branch: ticket.branch,
      startedAt,
      ...(size === undefined ? {} : { size }),
      ...changedLinesField(cwd, ticket, startedBy, pipelineCommits, config.ticketsDir),
      ticketBlob: blob,
      startedBy,
      endedAt: clock().toISOString(),
      outcome,
      ...(outcome === "done" || outcome === "check-failed" ? { commit: branchHead() } : {}),
      ...(outcome === "failed" && ticketFailure ? { failure: ticketFailure } : {}),
      ...(outcome === "paused" && pausedFailure ? { failure: pausedFailure } : {}),
      ...(outcome === "paused" && pausedLowLimit ? { lowLimit: pausedLowLimit } : {}),
      ...(outcome === "paused" && pausedAt ? { pause: pausedAt } : {}),
      ...(checkRecord ? { check: checkRecord } : {}),
      ...(analysisRecord ? { analysis: analysisRecord } : {}),
      pullRequest: pullRequest ?? null,
      ...(review ? { review } : {}),
      ...(question ? { question } : {}),
      ...(outcome === "failed" && failedAnalysisQuestion ? { analysisQuestion: failedAnalysisQuestion } : {}),
    });
  }
}
