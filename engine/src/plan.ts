import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { refusalCheck } from "./agents.ts";
import { refuseExposedAnalysisEnv } from "./adapters/analysis-env.ts";
import { withAntigravitySwitches } from "./adapters/antigravity-switches.ts";
import { chooseModelBeforeRun } from "./adapters/quota-check.ts";
import { holdCodexForWork } from "./adapters/codex-hold.ts";
import { checkDocker } from "./adapters/docker-ready.ts";
import { checkDockerGlossary, checkGlossary } from "./adapters/glossary.ts";
import { underClaim } from "./adapters/project-claim.ts";
import { readChoiceQuotas, runStoppableChoice } from "./adapters/provider-choice.ts";
import { resolveProviderSuggestion } from "./adapters/provider-suggestion.ts";
import { askProviders, ChoiceError, resumeProvider, type ProviderSuggestion, type Terminal } from "./choice.ts";
import type { Config } from "./config.ts";
import { issuesDir, specPath } from "./core/ticket-paths.ts";
import { loadFeatureConfig, type FeatureConfig } from "./adapters/feature-config.ts";
import { prepareSessionPackageCache } from "./adapters/package-cache-fill.ts";
import { packageCacheWarningScope } from "./adapters/ready-sandbox.ts";
import { gitOk } from "./git.ts";
import { formatQuotas, type QuotaReport } from "./quota.ts";
import { pausedTicketRecords, type RecordedLowLimit, type RunFailure, type TicketPause, type TicketRecord } from "./records.ts";
import type { ProviderName } from "./roles.ts";
import {
  checkProvider,
  matchingFirstRoleModel,
  openPullRequestOn,
  ownInterrupts,
  preflight,
  removeIfEmpty,
  roleModels,
  rolesFor,
  runTicket,
  startingRole,
  toChosenModel,
  type ChosenModel,
  type Outcome,
  type RunOptions,
  type RunResult,
} from "./session.ts";
import { StatusWriter } from "./status.ts";
import {
  branchExists,
  parseStatus,
  PLAN_PIPELINE,
  planTicket,
  resumeFor,
  resumeForPausedAnswer,
  type Ticket,
  type TicketPauseInfo,
} from "./tickets.ts";

export { PLAN_PIPELINE };

export interface PlanOptions extends Omit<RunOptions, "dryRun" | "maxTickets" | "ticket" | "only" | "cap" | "watch"> {
  /** The feature whose spec is split into tickets. */
  feature: string;
  /** Continue a plan whose Question on the spec was answered, from the role that asked; used by `isengard answer`. */
  resume?: boolean;
}

export interface PlanResult {
  feature: string;
  outcome: Outcome | "stopped";
  pullRequest?: string;
  question?: TicketRecord["question"];
  pause?: TicketPause;
  lowLimit?: RecordedLowLimit;
  failure?: RunFailure;
  status?: string;
  error?: string;
}

function planPreconditionRefusal(cwd: string, feature: string, ticketsDir: string): string | undefined {
  const spec = specPath(ticketsDir, feature);
  if (!/^[^/\\]+$/.test(feature) || feature === "." || feature === "..") return `"${feature}" is not a feature name. Usage: isengard plan <feature>`;
  if (!existsSync(join(cwd, spec))) return `${feature} has no spec at ${spec}.`;
  const status = parseStatus(readFileSync(join(cwd, spec), "utf8"));
  if (status !== "ready-for-planner") {
    return `The spec ${spec} has status ${status || "missing"}, not ready-for-planner. Set it when the spec is ready to be split.`;
  }
  const issues = issuesDir(ticketsDir, feature);
  if (existsSync(join(cwd, issues))) {
    return `${feature} already has tickets (${issues}/); planning does not add to them.`;
  }
  return undefined;
}

/**
 * Why a feature cannot be planned now, or undefined when it can: its spec must be `ready-for-planner`, and it must
 * have no `issues/` folder and no plan branch. Whether a session holds the project is the claim's business.
 */
export function planRefusal(cwd: string, feature: string, branch: string, ticketsDir: string): string | undefined {
  const precondition = planPreconditionRefusal(cwd, feature, ticketsDir);
  if (precondition) return precondition;
  if (branchExists(cwd, branch)) {
    return `The plan branch ${branch} already exists, so ${feature} is planned or being planned. Delete it to plan again.`;
  }
  return undefined;
}

async function ensureNoOpenPlanPullRequest(options: PlanOptions, branch: string): Promise<void> {
  let pr;
  try {
    pr = await openPullRequestOn(options, branch);
  } catch (error) {
    throw new Error(`Could not check for an open pull request on ${branch}: ${(error as Error).message}`, {
      cause: error,
    });
  }
  if (pr !== null) {
    throw new Error(`The plan branch ${branch} already has an open pull request (${pr.url}), awaiting review.`);
  }
}

async function resolveExistingPlanBranch(options: PlanOptions, ticket: Ticket): Promise<Ticket> {
  const { cwd, feature } = options;
  if (gitOk(cwd, "rev-parse", "--verify", "--quiet", `refs/heads/${ticket.branch}`)) {
    const pauseRecord = pausedTicketRecords(cwd).get(ticket.id);
    if (pauseRecord && PLAN_PIPELINE.includes(pauseRecord.role)) {
      await ensureNoOpenPlanPullRequest(options, ticket.branch);
      const pause: TicketPauseInfo = {
        role: pauseRecord.role,
        provider: pauseRecord.provider,
        limit: pauseRecord.limit,
        resetsAt: pauseRecord.resetsAt,
        ...(pauseRecord.question !== undefined ? { question: pauseRecord.question } : {}),
      };
      const resume = resumeForPausedAnswer(cwd, cwd, ticket, pauseRecord);
      return { ...ticket, pause, ...(resume ? { resume } : {}) };
    }
    const resume = resumeFor(cwd, cwd, ticket);
    if (resume && PLAN_PIPELINE.includes(resume.role)) {
      await ensureNoOpenPlanPullRequest(options, ticket.branch);
      return { ...ticket, resume };
    }
  }
  throw new Error(`The plan branch ${ticket.branch} already exists, so ${feature} is planned or being planned. Delete it to plan again.`);
}

/**
 * Runs one planning session: the planner, then the reviewer, on the plan branch, and opens a pull request titled
 * `<feature>: tickets` (with the ticket key in front, when there is one) when they leave commits and no open Question. Refuses, starting nothing, when the feature
 * cannot be planned now.
 */
export async function plan(options: PlanOptions): Promise<PlanResult> {
  const log = options.log ?? console.log;
  const { cwd, feature } = options;
  if (!/^[^/\\]+$/.test(feature) || feature === "." || feature === "..") {
    throw new Error(`"${feature}" is not a feature name. Usage: isengard plan <feature>`);
  }
  const loaded = loadFeatureConfig(cwd, { rolesDir: options.rolesDir, pipeline: PLAN_PIPELINE, named: feature, checkOrigin: true });
  const { config } = loaded;
  if (
    options.provider !== undefined &&
    options.provider !== "alternate" &&
    !config.providers.some((p) => p === options.provider)
  ) {
    throw new ChoiceError(
      `Unknown provider "${options.provider}". Use one of: ${config.providers.join(", ")}, or alternate.`,
    );
  }
  refuseExposedAnalysisEnv(cwd, config);
  return underClaim(cwd, "plan", log, options.claim !== undefined, () => planClaimed(options, loaded));
}

interface PlanProviderChoice {
  readonly provider: ProviderName;
  readonly reason?: string;
}

async function suggestForPlan(
  options: PlanOptions,
  config: Config,
  existingReport?: QuotaReport,
  now: Date = options.now?.() ?? new Date(),
  signal?: AbortSignal,
): Promise<ProviderSuggestion> {
  const needsQuota =
    config.reserveProviders.length > 0 && !options.ignoreQuota && config.minQuotaPercent > 0;
  const report =
    existingReport ??
    (needsQuota
      ? await readChoiceQuotas(config.providers, now, options.readQuota, signal ?? options.signal)
      : undefined);
  return resolveProviderSuggestion({
    cwd: options.cwd,
    config,
    quotas: report?.quotas ?? [],
    now,
    rolesDir: options.rolesDir,
    ignoreQuota: options.ignoreQuota,
    providerRefusal: refusalCheck(options, config),
  });
}

async function suggestedPlanProvider(options: PlanOptions, config: Config): Promise<PlanProviderChoice> {
  const suggested = await suggestForPlan(options, config);
  if (suggested.noneAvailable) {
    throw new Error(suggested.reason ?? "No provider is available.");
  }
  const provider = suggested.providers.at(0) ?? config.providers.at(0) ?? "claude-code";
  return suggested.reason !== undefined ? { provider, reason: suggested.reason } : { provider };
}

async function askPlanProvider(
  options: PlanOptions,
  config: Config,
  ticket: Ticket,
  terminal: Terminal,
): Promise<PlanProviderChoice | undefined> {
  return runStoppableChoice(options, async (signal) => {
    const now = options.now?.() ?? new Date();
    const report = await readChoiceQuotas(config.providers, now, options.readQuota, signal);
    if (signal?.aborted) return undefined;
    const suggested = await suggestForPlan(options, config, report, now, signal);
    const quotas = withAntigravitySwitches(report.quotas, config, options.cwd, now, options.ignoreQuota);
    const primary = config.providers.at(0) ?? "claude-code";
    const initial = suggested.providers.at(0) ?? primary;
    const chosen = await askProviders(
      terminal,
      config.providers,
      [ticket],
      [initial],
      formatQuotas({ ...report, quotas }, suggested.reason),
      { reason: suggested.reason, subject: "plan" },
    );
    return { provider: chosen.at(0) ?? initial };
  });
}

async function planProvider(
  options: PlanOptions,
  config: Config,
  ticket: Ticket,
  log: (line: string) => void,
): Promise<PlanProviderChoice | undefined> {
  const resumeSource = ticket.pause ?? ticket.resume;
  if (resumeSource) {
    const { provider } = resumeProvider(config.providers, resumeSource);
    if (options.provider !== undefined) {
      log(`Ignoring --provider ${options.provider}: continuing the plan on ${provider}.`);
    }
    return { provider };
  }
  const primary = config.providers.at(0) ?? "claude-code";
  if (config.providers.length < 2) return { provider: primary };
  if (options.provider !== undefined && options.provider !== "alternate") {
    const listed = config.providers.find((p) => p === options.provider);
    if (listed !== undefined) return { provider: listed };
  }
  if (options.provider === "alternate" || !options.terminal) {
    return suggestedPlanProvider(options, config);
  }
  return askPlanProvider(options, config, ticket, options.terminal);
}

async function checkPlanQuota(
  options: PlanOptions,
  config: Config,
  ticket: Ticket,
  provider: ProviderName,
): Promise<ChosenModel | undefined> {
  const firstRole = startingRole(config, ticket);
  const handedOver = matchingFirstRoleModel(options.firstRoleModel, firstRole, provider);
  if (handedOver !== undefined) return handedOver;
  if (!firstRole) return undefined;
  const models = roleModels(config, provider, firstRole, options.rolesDir);
  if (!models) return undefined;
  const decision = await chooseModelBeforeRun({
    cwd: options.cwd,
    provider,
    model: models.model,
    secondModel: models.secondModel,
    minQuotaPercent: config.minQuotaPercent,
    signal: options.signal,
    ...(options.ignoreQuota ? { ignoreQuota: true } : {}),
    now: options.now ? options.now() : new Date(),
    ...(options.readQuota ? { readQuota: options.readQuota } : {}),
  });
  if (!decision.ok) throw new Error(decision.low.reason);
  return toChosenModel(firstRole, provider, decision);
}

async function resolvePlanTicket(options: PlanOptions, config: Config): Promise<Ticket> {
  const { cwd, feature } = options;
  const ticket = planTicket(config, feature);
  if (options.resume) {
    const resume = resumeFor(cwd, cwd, ticket);
    if (!resume) throw new Error(`The plan branch ${ticket.branch} has no answered Question to continue from.`);
    return { ...ticket, resume };
  }
  const refusal = planPreconditionRefusal(cwd, feature, config.ticketsDir);
  if (refusal) throw new Error(refusal);
  if (branchExists(cwd, ticket.branch)) return resolveExistingPlanBranch(options, ticket);
  return ticket;
}

async function planClaimed(options: PlanOptions, loaded: FeatureConfig): Promise<PlanResult> {
  const { config } = loaded;
  const log = options.log ?? console.log;
  const ticket = await resolvePlanTicket(options, config);
  if (options.checkout === undefined) preflight(options.cwd, config.baseBranch);
  const choice = await planProvider(options, config, ticket, log);
  if (choice === undefined) {
    log("Stopped before the plan started.");
    return { feature: options.feature, outcome: "stopped" };
  }
  checkProvider(options, config, choice.provider);
  // Codex is held from before the quota check until the planner, the reviewer and their retros are done.
  const hold = await holdCodexForWork({
    cwd: options.cwd,
    ticket: ticket.id,
    provider: choice.provider,
    held: options.codexHold,
    now: options.now,
  });
  try {
    return await planHeld(options, loaded, ticket, choice);
  } finally {
    hold?.release();
  }
}

async function planHeld(options: PlanOptions, loaded: FeatureConfig, ticket: Ticket, choice: PlanProviderChoice): Promise<PlanResult> {
  const { config } = loaded;
  const log = options.log ?? console.log;
  const warn = options.warn ?? console.warn;
  const { cwd, feature } = options;
  const firstRoleModel = await checkPlanQuota(options, config, ticket, choice.provider);
  const glossary = checkGlossary(cwd, config.glossary);
  await checkDocker(options, config, [choice.provider]);
  await checkDockerGlossary(options, config, glossary);

  const interrupts = ownInterrupts({ ...options, dryRun: false }, log, true);
  const session = randomUUID();
  const status = new StatusWriter(cwd, session, [ticket], [], options.statusRefreshMs);
  const setupIssues: RunResult["setupIssues"] = [];
  let result: PlanResult & { outcome: Outcome };
  try {
    const cache = await prepareSessionPackageCache(interrupts.options, loaded, log);
    if (cache.kind === "stopped") return { feature, outcome: "stopped" };
    const runOptions: RunOptions = {
      ...interrupts.options,
      startedBy: options.startedBy ?? "plan",
      ...(firstRoleModel !== undefined ? { firstRoleModel } : {}),
      ...(cache.kind === "ready" ? { packageCache: { copy: cache, warn: packageCacheWarningScope(warn) } } : {}),
    };
    if (config.providers.length >= 2) {
      log(
        choice.reason !== undefined
          ? `Planning on ${choice.provider}. ${choice.reason}`
          : `Planning on ${choice.provider}.`,
      );
    }
    log(`\n=== Planning ${feature} on ${ticket.branch}`);
    status.startTicket(ticket, rolesFor(config, ticket));
    try {
      result = { feature, ...(await runTicket(runOptions, ticket, config, session, status, setupIssues, choice.provider)) };
    } catch (error) {
      warn(`Planning ${feature} failed: ${(error as Error).message}`);
      removeIfEmpty(cwd, ticket.branch, config.baseBranch);
      result = { feature, outcome: "failed", error: (error as Error).message };
    }
    status.finishTicket(ticket, result.outcome, result.pullRequest ?? null);
  } finally {
    interrupts.release();
    status.end();
  }
  for (const issue of setupIssues) log(`Setup issue: ${issue.summary}: ${issue.file}`);
  return result;
}
