import { withQuotaRecording } from "./quota.ts";
import type { AgentProvider, Sandbox, SandboxProvider } from "@ai-hero/sandcastle";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { refusalCheck, buildAgent, buildSandbox, hasAttributionPreference, readyCommands, runModelFields, withSignInReady, withRunTotals, withSessionId } from "./agents.ts";
import { commitStatus, hasOnlyMergerQuestionCommits, isSandcastleWorktree, noPullRequestRefusal, notOnOriginRefusal, originNotAtHeadRefusal, restoreBranch, runAfterAnswer, unpushedCommitsRefusal, updateLocalBranch, worktreeRefusal, worktrees } from "./adapters/pull-request-branch.ts";
import { hasReviewReport } from "./core/review-report.ts";
import { withOwnCommitList } from "./adapters/commits.ts";
import { chooseModelBeforeRun, chooseRestartModel, restartSwitchLine } from "./adapters/quota-check.ts";
import { chooseMergerProvider, mergerSettings } from "./adapters/merger-provider.ts";
import { createReadySandbox, packageCacheWarningScope, type SessionPackageCache } from "./adapters/ready-sandbox.ts";
import { prepareSessionPackageCache } from "./adapters/package-cache-fill.ts";
import { checkDocker, checkDockerWithoutAgent, type DockerRunner } from "./adapters/docker-ready.ts";
import { checkAndPushGitUpdate, checkAndPushMergerUpdate, pushUncheckedMergerUpdate, type CheckedUpdate, type CheckFix, type MergerAttempt } from "./adapters/merge-check.ts";
import { createBaseChecker, type MergeLive } from "./adapters/base-check.ts";
import { waitForGitHubChecks } from "./adapters/github-checks.ts";
import type { CheckName } from "./core/github-checks.ts";
import { mergerCannotStartReason } from "./core/base-check.ts";
import { baseMovedAgainReason, combineMergeRecords, formatLookAgainComment, MERGE_CHECK_STOPPED } from "./core/merge-check.ts";
import { failingCommands, type CheckAttempt, type CheckRecord } from "./core/check.ts";
import { checkDockerGlossary, checkGlossary } from "./adapters/glossary.ts";
import { glossarySandboxPath, withGlossaryContext } from "./core/glossary.ts";
import { resolveRunFailure, withFailureSignals, type QuotaReader } from "./adapters/run-failure.ts";
import { loadFeatureConfig, type Feature } from "./adapters/feature-config.ts";
import { analysisEnvPreflight, resolveAnalysisEnv } from "./adapters/analysis-env.ts";
import { shortAnalyzedCommit } from "./adapters/analysis.ts";
import { analysisSummaryFromRecord, type AnalysisRecord } from "./core/analysis.ts";
import { logIfReadyToFinish } from "./adapters/feature-state.ts";
import type { Config } from "./config.ts";
import { formatModelSwitchLine } from "./core/quota.ts";
import { featureOfTicketId, wrongPullRequestBaseRefusal } from "./core/feature-branch.ts";
import { git, gitOk } from "./git.ts";
import { writeFinding } from "./home.ts";
import { ghPublisher, type OpenPullRequest, type Publisher } from "./publisher.ts";
import {
  appendRecord,
  openQuestionRecords,
  recordedFailureAtHead,
  RECORD_SCHEMA_VERSION,
  RECORDS_DIR,
  UNKNOWN_TOKENS,
  type RunFailure,
  type RunOutcome,
  type RunStart,
  type RunRecord,
  type StartedBy,
  type Tokens,
  type TicketOutcome,
  type MergeRecord,
} from "./records.ts";
import { runRetro } from "./retro.ts";
import { keepsBackLesson, retroExtra, warnOnRetroCommit } from "./core/project-lessons.ts";
import { warnOnUnkeyedCommits } from "./adapters/commit-subjects.ts";
import { ticketKey } from "./core/ticket-key.ts";
import { gitMergeMessage, mergeRoute, SUGGEST_CHECK_LINE, type MergeDecision } from "./core/merge-route.ts";
import { hasBaseMoved, mergeTreeOf, updateWithGit, type GitUpdate } from "./adapters/git-update.ts";
import { buildPrompt, hashRoleText, loadRoles, type AgentSettings, type ProviderName } from "./roles.ts";
import { ChoiceError, resumeProvider } from "./choice.ts";
import { checkProvider, matchingFirstRoleModel, ownInterrupts, toChosenModel, type ChosenModel } from "./session.ts";
import { underClaim } from "./adapters/project-claim.ts";
import { holdCodexForWork, releaseIfThrows, type CodexHoldHandle } from "./adapters/codex-hold.ts";
import type { ClaimHandle } from "./core/claim.ts";
import { StatusWriter, type MergeStep, type WatchSection } from "./status.ts";
import { listTickets, normalizeId, openQuestionOnBranch, planTicket, resumeFor, statusOnBranch, type OpenQuestion, type Ticket } from "./tickets.ts";

export interface MergeOptions {
  /** The project's root directory. */
  cwd: string;
  /** Why a provider cannot run now, or undefined; replaces the real check of `agy` and the sign-in, for tests. */
  providerRefusal?: (provider: ProviderName) => string | undefined;
  /** Runs `docker` for the Docker check before an agent starts; for tests. */
  dockerRunner?: DockerRunner | undefined;
  /** `<feature>/<NN>` */
  ticket: string;
  /** The pull request head the developer looked at; the merge is refused when the pull request is no longer there. */
  head?: string;
  /** The developer did the check a `ready-for-human` ticket leaves to them. */
  checked?: boolean;
  /** The developer accepts a recorded check or analysis failure on this head. */
  acceptFailure?: boolean;
  /** `--ignore-quota`: skip the quota check before starting the merger, including limits just hit. */
  ignoreQuota?: boolean;
  /** `--provider`: the listed provider a needed merger runs on, never replaced; a resumed merger keeps its own. */
  provider?: string;
  /** Internal: caller already chose the merger's model before handing over. */
  firstRoleModel?: ChosenModel;
  /** What started the merge, as its ticket record says; `merge` when absent. `answer`, `run` and `watch` resume a merger's Question. */
  startedBy?: StartedBy;
  /** Set by a watch handing a ticket over: its section stays in the live status, and the merge works under the watch's claim. */
  watch?: WatchSection;
  /** The claim the caller already holds for this merge; without it, and without `watch`, the merge takes its own. */
  claim?: ClaimHandle;
  /** The Codex hold the caller already took for this merge (an answer continuing it); the merge then takes none. */
  codexHold?: CodexHoldHandle | undefined;
  /** Ends the merge as a stopped one when aborted; a caller that has none gets Ctrl-C. */
  signal?: AbortSignal;
  /** Stops a resumed merge while it is still preparing its package cache. */
  stopBeforeTicketSignal?: AbortSignal | undefined;
  log?: (line: string) => void;
  warn?: (line: string) => void;
  publisher?: Publisher;
  statusRefreshMs?: number;
  /** Overrides, for tests: the agent the merger runs with, the sandbox and the folder of role files. */
  agent?: (role: string, settings: AgentSettings) => AgentProvider;
  sandbox?: SandboxProvider;
  rolesDir?: string;
  /** The clock used for run records and reset durations; for tests. */
  now?: () => Date;
  /** Waits between GitHub check lookups; for tests. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Reads a provider's quota when a limit failure has no reset time; for tests. */
  readQuota?: QuotaReader;
  /** Seconds without output before Sandcastle ends an agent; for tests. */
  idleTimeoutSeconds?: number;
}

export interface MergeResult {
  ticket: string;
  outcome: Extract<TicketOutcome, "merged" | "look-again" | "not-merged" | "asked">;
  pullRequest: string;
  /** The Question the merger asked, when the outcome is `asked`. */
  question?: { number: number; text: string; role: string };
  /** Why the pull request was not merged, when the outcome is `not-merged`. */
  reason?: string;
}

const MIN_GIT = [2, 38] as const;

function checkGitVersion(cwd: string): void {
  const match = git(cwd, "version").match(/(\d+)\.(\d+)/);
  if (!match) return;
  const [major, minor] = [Number(match[1]), Number(match[2])];
  if (major < MIN_GIT[0] || (major === MIN_GIT[0] && minor < MIN_GIT[1])) {
    throw new Error(`Git ${MIN_GIT.join(".")} or newer is needed to merge (this is ${match[0]}).`);
  }
}

/** Why the pull request cannot be merged now, or undefined when it can; changes nothing. */
function refusal(
  cwd: string,
  ticket: Ticket,
  pr: OpenPullRequest | null,
  head: string | undefined,
  checked: boolean,
  resuming: Ticket["resume"],
): string | undefined {
  const { branch } = ticket;
  const remoteBranch = `origin/${branch}`;
  const noPr = noPullRequestRefusal(ticket, pr);
  if (noPr || !pr) return noPr;
  if (openQuestionRecords(cwd).has(ticket.id) || openQuestionOnBranch(cwd, remoteBranch, ticket)) {
    return `${ticket.id} has an open Question. Answer it with \`isengard answer ${ticket.id}\` first.`;
  }
  const rule4 = notOnOriginRefusal(cwd, ticket) ?? unpushedCommitsRefusal(cwd, ticket, resuming !== undefined, { command: "merge", role: "merger", mergerResume: resuming });
  if (rule4) return rule4;
  const rule5 = worktreeRefusal(cwd, ticket);
  if (rule5) return rule5;
  if (head !== undefined && (head.length < 7 || !pr.head.startsWith(head))) {
    return `The pull request's head is ${pr.head}, not ${head}: it changed since you looked. Look at it again, then merge.`;
  }
  const atHead = originNotAtHeadRefusal(cwd, ticket, pr);
  if (atHead) return atHead;
  const status = statusOnBranch(cwd, remoteBranch, ticket);
  if (ticket.plan) {
    if (status !== "planned") return `The spec of ${ticket.id} has status ${status || "missing"} on ${branch}, not planned.`;
  } else if (status === "ready-for-human") {
    if (!checked && !resuming) {
      return `${ticket.id} is ready-for-human: a check only a human can do remains. Do it, then merge with \`isengard merge ${ticket.id} --checked\`.`;
    }
  } else if (status !== "done") return `${ticket.id} has status ${status || "missing"} on ${branch}, not done.`;
  const failed = pr.checks.find((check) => check.state === "failed");
  if (failed) return `The check ${failed.name} on the pull request failed.`;
  return undefined;
}

/** Applies after the ordinary refusals, before a merge route starts work. */
function acceptRecordedFailure(options: MergeOptions, config: Config, ticket: Ticket, head: string, resuming: boolean): boolean {
  if (ticket.plan || resuming) return false;
  const failure = recordedFailureAtHead(options.cwd, ticket.id, head);
  if (failure === undefined) return false;
  if (failure === "check" && config.check !== undefined &&
      !gitOk(options.cwd, "merge-base", "--is-ancestor", `origin/${config.baseBranch}`, head)) return false;
  if (options.acceptFailure) return true;
  throw new Error(`${ticket.id} has a recorded ${failure} failure at this head. Run \`isengard fix ${ticket.id}\` or \`isengard merge ${ticket.id} --accept-failure\`.`);
}

/**
 * Tidies up after a merged pull request: the branch on `origin`, its clean Sandcastle worktree, the local base
 * (fast-forwarded when that is safe) and then the local ticket branch, once the local base holds the merge. Each step
 * that fails is a warning; the pull request stays merged.
 */
function cleanUp(cwd: string, branch: string, base: string, head: string, log: (line: string) => void, warn: (line: string) => void): void {
  const step = (what: string, action: () => void): boolean => {
    try {
      action();
      return true;
    } catch (error) {
      warn(`Warning: could not ${what}: ${(error as Error).message}`);
      return false;
    }
  };
  step(`delete ${branch} on origin`, () => git(cwd, "push", "--quiet", "origin", "--delete", branch));
  for (const tree of worktrees(cwd).filter((w) => w.branch === branch && isSandcastleWorktree(w.path))) {
    step(`remove the worktree ${tree.path}`, () => {
      if (git(tree.path, "status", "--porcelain") !== "") throw new Error("it has uncommitted changes, so it was kept");
      git(cwd, "worktree", "remove", tree.path);
    });
  }
  if (!step(`fetch ${base}`, () => git(cwd, "fetch", "--quiet", "origin", base))) return;
  const pull = `Local ${base} was not updated; pull it (\`git pull\`) to get the merge. Local branch ${branch} is kept until then.`;
  if (gitOk(cwd, "rev-parse", "--verify", "--quiet", `refs/heads/${base}`)) {
    const checkedOut = worktrees(cwd).find((w) => w.branch === base);
    const fastForwardable = gitOk(cwd, "merge-base", "--is-ancestor", `refs/heads/${base}`, `origin/${base}`);
    if (!fastForwardable) log(pull);
    else if (checkedOut) {
      if (git(checkedOut.path, "status", "--porcelain", "--untracked-files=no") !== "") log(pull);
      else step(`fast-forward ${base}`, () => git(checkedOut.path, "merge", "--ff-only", "--quiet", `origin/${base}`));
    } else step(`fast-forward ${base}`, () => git(cwd, "branch", "--force", base, `origin/${base}`));
  } else log(pull);
  if (!gitOk(cwd, "merge-base", "--is-ancestor", head, `refs/heads/${base}`)) return;
  if (gitOk(cwd, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`)) {
    step(`delete the local branch ${branch}`, () => git(cwd, "branch", "--delete", "--force", branch));
  }
}


/** Commits the ticket's status as `done` on its branch and pushes it. Returns the new head; a rejected push puts the local branch back on `tip`. */
function commitDone(cwd: string, ticket: Ticket, tip: string): string {
  const commit = commitStatus(cwd, ticket, "done", `Mark ${ticket.id} done: the developer did the remaining check`);
  try {
    git(cwd, "push", "--quiet", "origin", `${commit}:refs/heads/${ticket.branch}`);
  } catch (error) {
    restoreBranch(cwd, ticket.branch, tip);
    throw new Error(`Pushing ${ticket.branch} was rejected: ${(error as Error).message}`);
  }
  return commit;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * GitHub says so while it is still working out whether a pull request can be merged, or has not registered the push yet
 * ("Head branch was modified"). Retrying is safe: every attempt names the head it expects.
 */
const STILL_WORKING = /not mergeable|mergeable state|status is unknown|being computed|try again|(?:base|head) branch was modified|not yet/i;
const RETRY_FOR_MS = 30_000;

/** Merges the pull request, retrying while GitHub is still working out whether it can be merged. */
async function mergeAfterPush(publisher: Publisher, request: { cwd: string; number: number; head: string }, signal?: AbortSignal): Promise<void> {
  const until = Date.now() + RETRY_FOR_MS;
  for (;;) {
    try {
      return await publisher.mergePullRequest(request);
    } catch (error) {
      if (!STILL_WORKING.test((error as Error).message) || Date.now() >= until || signal?.aborted) throw error;
      await sleep(1000);
    }
  }
}

/** A merger's answered Question, for the merger to pick up from. */
interface MergerResume {
  question: number;
  agentSession?: string | undefined;
  /** The provider that asked, when its record says. */
  provider?: string;
  /** The model that asked, when its record says. */
  model?: string | undefined;
  /** The status the ticket has on `origin`'s copy of the branch, to put back. */
  originStatus: string;
  failedCommands: readonly string[] | undefined;
}

function mergerAnswerPrompt(ticket: Ticket, resume: MergerResume, baseInstruction: string, baseIncluded: boolean): string {
  const { failedCommands } = resume;
  const work = failedCommands
    ? [
      "The merge that failed the check is already committed on this branch. Continue fixing the check on top of it.",
      baseIncluded ? "The latest base commit is already included." : `The base moved since you asked. ${baseInstruction}`,
      "The commands that failed before you asked were:",
      ...failedCommands.map((command) => `- \`${command}\``),
    ]
    : [`Then redo the merge from the start: the merge you abandoned to ask is gone. ${baseInstruction}`];
  return [
    `A human answered Question ${String(resume.question)} in \`${ticket.path}\`, on branch \`${ticket.branch}\`. Read the answer under that Question in the ticket.`,
    ...work,
    `Answering set the ticket's status to its ready status; put its status line back to \`${resume.originStatus}\`, which is what it is on \`origin\`. If you still cannot go on, abort any in-progress merge with \`git merge --abort\` and ask a new Question.`,
  ].join("\n\n");
}

interface MergerRun {
  failure?: string;
  runFailure?: RunFailure | undefined;
  /** The Question the merger asked: it is committed on the local branch, and nothing is pushed. */
  asked?: OpenQuestion;
  /** The branch after the merger and its retro. */
  after?: string;
  agentSession?: string | undefined;
  model?: string | undefined;
}

function wrapMergerAgent(baseAgent: AgentProvider, clock: () => Date) {
  const stream = withSessionId(baseAgent);
  const signals = withFailureSignals(stream.agent);
  const totals = withRunTotals(withQuotaRecording(signals.agent, clock));
  return { ...totals, stream, signals };
}

/** Runs the merger and its retro in a Sandcastle sandbox on the ticket branch, and writes its run record. */
async function runMerger(params: {
  options: MergeOptions;
  config: Config;
  ticket: Ticket;
  baseBranch: string;
  baseCommit: string;
  before: string;
  originHead: string;
  session: string;
  /** The provider chosen for this merge's merger. */
  provider: ProviderName;
  /** The model chosen for this merger run, with any switch details. */
  chosenModel: ChosenModel;
  glossary?: string | undefined;
  resume?: MergerResume | undefined;
  /** The prompt section for fixing a check; the merge is already committed. */
  fixCheck?: string | undefined;
  failedCommands?: readonly string[] | undefined;
  /** The first merger run's session and model, when this is a check fix-up after a resolved conflict. */
  fixUp?: { agentSession: string | undefined; model?: string | undefined } | undefined;
  restart?: true | undefined;
  signal?: AbortSignal | undefined;
  packageCache?: SessionPackageCache | undefined;
  log: (line: string) => void;
  warn: (line: string) => void;
  record: (r: Omit<RunRecord, "schemaVersion" | "kind" | "session" | "project" | "ticket" | "ticketPath" | "branch">) => void;
}): Promise<MergerRun> {
  const { options, config, ticket, baseBranch, baseCommit, before, session, provider, chosenModel, glossary, resume, fixUp, signal, warn } = params;
  const { cwd } = options;
  const key = ticketKey(config.ticketKey, ticket.feature);
  const merger = loadRoles(options.rolesDir)["merger"]!;
  const roleHash = hashRoleText(merger.text);
  const resumed = resume ? resumeProvider(config.providers, resume) : undefined;
  const settings: AgentSettings = { ...mergerSettingsOn(config, provider), model: chosenModel.model };
  if (chosenModel.switchedFrom !== undefined) {
    params.log(formatModelSwitchLine("merger", chosenModel.model, chosenModel.switchedFrom));
  }
  const attribution = (() => {
    try {
      return hasAttributionPreference(git(cwd, "show", `origin/${baseBranch}:.claude/settings.json`));
    } catch {
      return false;
    }
  })();
  const baseAgent = options.agent ? options.agent("merger", settings) : buildAgent("merger", settings, attribution);
  const clock = () => options.now?.() ?? new Date();
  let wrapped = wrapMergerAgent(baseAgent, clock);
  const startedAt = clock().toISOString();
  const name = `merger-${ticket.feature}-${ticket.number}`;
  const idle = options.idleTimeoutSeconds !== undefined ? { idleTimeoutSeconds: options.idleTimeoutSeconds } : {};
  let commits: string[] = [];
  let runTokens: Tokens | undefined;
  let runOutcome: RunOutcome = "failed";
  let sessionId: string | undefined;
  let failure: string | undefined;
  let runFailure: RunFailure | undefined;
  let endedAt: Date | undefined;
  let runStarted = false;
  let sandbox: Sandbox | undefined;
  let retro: Awaited<ReturnType<typeof runRetro>> | undefined;
  let asked: OpenQuestion | undefined;
  let start: RunStart = "new";
  let startReason: string | undefined;
  try {
    const builtByIsengard = options.sandbox === undefined;
    const analysisNames = config.sandbox === "no-sandbox" && config.analysis !== undefined
      ? config.analysis.env ?? []
      : undefined;
    const created = await createReadySandbox(
      {
        branch: ticket.branch,
        baseBranch,
        sandbox:
          options.sandbox ??
          (await buildSandbox(
            config.sandbox,
            provider,
            glossary,
            undefined,
            params.packageCache?.copy,
            ...(analysisNames === undefined ? [] : [analysisNames] as const),
          )),
        cwd,
        keepInterrupts: true,
        ...(params.restart && signal ? { startupSignal: signal } : {}),
        ...(config.copyToWorktree.length ? { copyToWorktree: config.copyToWorktree } : {}),
      },
      readyCommands(provider, config.setup, builtByIsengard),
      params.packageCache?.warn,
    );
    sandbox = withSignInReady(withOwnCommitList(created, warn), provider, builtByIsengard);
    const ticketText = git(cwd, "show", `${ticket.branch}:${ticket.path}`);
    const baseInstruction = `Merge the commit \`${baseCommit}\` (the latest \`origin/${baseBranch}\`) into the branch. Use this commit, not the local \`${baseBranch}\`.`;
    const startSection = params.fixCheck ?? (resume ? undefined : `## The base commit to merge\n\n${baseInstruction}`);
    const watchBase = join(cwd, RECORDS_DIR, "base");
    const promptDir = options.watch !== undefined && existsSync(watchBase) ? watchBase : cwd;
    const glossaryInSandbox = glossarySandboxPath(config.sandbox, glossary);
    const prompt = [buildPrompt("merger", { projectDir: promptDir, ticketsDir: config.ticketsDir, ticket, baseBranch, ticketText, analysis: config.analysis !== undefined, ticketKey: key, glossary: glossaryInSandbox }, options.rolesDir), startSection].join("\n\n");
    try {
      let result;
      let resumedSession: string | undefined;
      if (resume || fixUp) {
        const answerPrompt = resume
          ? mergerAnswerPrompt(ticket, resume, baseInstruction, gitOk(cwd, "merge-base", "--is-ancestor", baseCommit, before))
          : undefined;
        const previousModel = resume?.model ?? fixUp?.model;
        const again = await runAfterAnswer({
          sandbox,
          agent: wrapped.agent,
          name,
          resumePrompt: withGlossaryContext(answerPrompt ?? startSection ?? "", glossaryInSandbox),
          freshPrompt: answerPrompt === undefined ? prompt : `${prompt}\n\n${answerPrompt}`,
          agentSession: params.restart ? undefined : (resume?.agentSession ?? fixUp?.agentSession),
          ...(fixUp ? { missingSessionReason: "no agent session was captured for the conflict resolution" } : {}),
          staleReason: params.restart ? "the previous attempt hit a limit" : resumed?.staleReason,
          signal,
          idle,
          modelChanged: provider === "antigravity" && previousModel !== undefined && previousModel !== chosenModel.model,
          previousModel,
          model: chosenModel.model,
          signals: () => wrapped.signals.signals(),
          resetAgent: () => {
            wrapped = wrapMergerAgent(baseAgent, clock);
            return wrapped.agent;
          },
          branchHead: () => git(cwd, "rev-parse", `refs/heads/${ticket.branch}`),
          now: clock,
          onStart: (freshReason) => {
            runStarted = true;
            start = freshReason ? "fresh" : "resumed";
            startReason = freshReason;
          },
        });
        ({ result, start, resumedSession } = again);
      } else {
        runStarted = true;
        result = await sandbox.run({ agent: wrapped.agent, prompt, name, ...(signal ? { signal } : {}), ...idle });
      }
      sessionId = [result.iterations.at(-1)?.sessionId, wrapped.stream.sessionId(), resumedSession].find(Boolean);
      commits = result.commits.map((c) => c.sha);
      runTokens = wrapped.tokens(result.iterations);
      runOutcome = commits.length > 0 ? "committed" : "no-commits";
      asked = openQuestionOnBranch(cwd, ticket.branch, ticket);
      if (asked) runOutcome = "asked";
    } catch (error) {
      endedAt = clock();
      runFailure = await resolveRunFailure({
        error,
        provider: wrapped.agent.name,
        model: settings.model,
        aborted: signal?.aborted === true,
        started: runStarted,
        endedAt,
        signals: wrapped.signals.signals(),
        ...(options.readQuota ? { readQuota: options.readQuota } : {}),
        skipQuota: provider === "antigravity" && (options.ignoreQuota === true || config.minQuotaPercent <= 0),
      });
      failure = signal?.aborted ? "The merge was stopped; nothing was pushed." : `The merger failed: ${(error as Error).message}`;
    }
    retro = await runRetro({
      enabled: config.retro,
      sandbox,
      agent: baseAgent,
      sessionId: sessionId || wrapped.stream.sessionId(),
      name,
      signal,
      skipReason:
        runFailure?.kind === "limit-reached"
          ? "limit reached"
          : failure
            ? "the run failed"
            : asked
              ? "the run asked a Question; the retro runs when the work ends"
              : undefined,
      promptExtra: retroExtra(config.projectLessons, undefined, glossary !== undefined),
    });
    warnOnRetroCommit(config.projectLessons, ticket.branch, retro.record.commits, warn);
  } catch (error) {
    endedAt ??= clock();
    runFailure ??= await resolveRunFailure({
      error,
      provider: wrapped.agent.name,
      model: settings.model,
      aborted: signal?.aborted === true,
      started: false,
      endedAt,
      ...(options.readQuota ? { readQuota: options.readQuota } : {}),
    });
    failure ??= `The merger could not start: ${(error as Error).message}`;
  } finally {
    try {
      await sandbox?.close();
    } catch (error) {
      if (!failure) {
        endedAt ??= clock();
        runFailure ??= await resolveRunFailure({
          error,
          provider: wrapped.agent.name,
          model: settings.model,
          aborted: signal?.aborted === true,
          started: true,
          endedAt,
        });
      }
      failure ??= `Could not close the sandbox: ${(error as Error).message}`;
    }
  }
  const after = gitOk(cwd, "rev-parse", "--verify", "--quiet", `refs/heads/${ticket.branch}`)
    ? git(cwd, "rev-parse", `refs/heads/${ticket.branch}`)
    : before;
  // Commits that came from the base are not the merger's own.
  commits = commits.filter((sha) => !gitOk(cwd, "merge-base", "--is-ancestor", sha, baseCommit));
  warnOnUnkeyedCommits(cwd, key, ticket.branch, [...commits, ...(retro?.record.commits ?? [])], warn);
  const source = { role: "merger", project: basename(cwd), ticket: ticket.id, session, startedAt };
  for (const finding of retro?.output?.findings ?? []) {
    if (keepsBackLesson(config.projectLessons, finding.kind, after !== before)) continue;
    try {
      writeFinding(finding.kind, finding, source);
    } catch (error) {
      warn(`Could not write the ${finding.kind} "${finding.summary}": ${(error as Error).message}`);
    }
  }
  const agentSession = sessionId || wrapped.stream.sessionId();
  const failedCommands = params.failedCommands ?? resume?.failedCommands;
  const questionBase = resume?.failedCommands ? baseCommit : undefined;
  if (asked && !hasOnlyMergerQuestionCommits(cwd, ticket.path, before, after, questionBase)) {
    failure ??= "The merger must commit its Question on top of its starting branch or its update from the latest base, changing only the ticket.";
  }
  params.record({
    role: "merger",
    roleHash,
    provider: wrapped.agent.name,
    ...runModelFields(settings, wrapped.model()),
    ...(chosenModel.switchedFrom !== undefined ? { switchedFrom: chosenModel.switchedFrom } : {}),
    startedAt,
    endedAt: (endedAt ?? clock()).toISOString(),
    outcome: failure ? "failed" : runOutcome,
    ...(runFailure ? { failure: runFailure } : {}),
    ...(asked && !failure ? {
      question: asked.number,
      mergeQuestion: { head: after, originHead: params.originHead, ...(failedCommands ? { failedCommands } : {}) },
    } : {}),
    start,
    ...(startReason ? { startReason } : {}),
    ...(agentSession ? { agentSession } : {}),
    ...(fixUp ? { checkFixUp: true } : {}),
    tokens: runTokens ?? wrapped.tokens() ?? { ...UNKNOWN_TOKENS },
    commits,
    retro: retro?.record ?? {
      outcome: "skipped",
      reason: "the run did not start",
      tokens: { ...UNKNOWN_TOKENS },
      commits: [],
      findings: [],
    },
  });
  if (failure) return { failure, runFailure };
  if (asked) return { asked };
  if (after === before && failedCommands === undefined) return { failure: "The merger committed nothing, so the branch is still behind the base." };
  return { after, agentSession, model: chosenModel.model };
}

async function runMergerWithRestart(params: Parameters<typeof runMerger>[0]): Promise<MergerRun> {
  const first = await runMerger(params);
  const { options, config, provider, chosenModel, signal, session, ticket, before } = params;
  const failure = first.runFailure;
  if (failure?.kind !== "limit-reached") return first;
  const settings = mergerSettingsOn(config, provider);
  const decision = await chooseRestartModel({
    cwd: options.cwd,
    provider,
    model: settings.model,
    secondModel: settings.secondModel,
    currentModel: chosenModel.model,
    failure,
    minQuotaPercent: config.minQuotaPercent,
    ignoreQuota: options.ignoreQuota,
    now: options.now?.() ?? new Date(),
    currentSession: session,
    readQuota: options.readQuota,
    signal,
  });
  if (!decision.ok) {
    return decision.low ? { ...first, failure: `${first.failure ?? failure.message} ${decision.low.reason}` } : first;
  }
  restoreBranch(options.cwd, ticket.branch, before);
  if (!decision.switchedFrom) params.log(restartSwitchLine("merger", decision.model, chosenModel.model, failure));
  return runMerger({ ...params, chosenModel: toChosenModel("merger", provider, decision), restart: true });
}

/** Whether the pull request description currently holds a reviewer's report; a lookup failure is only a warning. */
async function pullRequestHasReviewReport(
  publisher: Publisher,
  cwd: string,
  number: number,
  plan: boolean,
  warn: (line: string) => void,
): Promise<boolean> {
  if (plan) return false;
  try {
    return hasReviewReport(await publisher.readPullRequestBody({ cwd, number }));
  } catch (error) {
    warn(`Warning: could not read the pull request description: ${(error as Error).message}`);
    return false;
  }
}

/** The merge commit's message, commits after it, check result, analysis disposition and report note as the comment on the pull request. */
function lookAgainComment(params: {
  cwd: string;
  ticket: Ticket;
  before: string;
  baseCommit: string;
  after: string;
  sandbox: string;
  check?: CheckRecord | undefined;
  analysis?: AnalysisRecord | undefined;
  hasReviewReport: boolean;
}): string {
  const { cwd, ticket, before, baseCommit, after } = params;
  const range = [after, `^${before}`, `^${baseCommit}`];
  const mergeCommit = git(cwd, "rev-list", "--merges", "--max-count=1", ...range);
  const message = mergeCommit ? git(cwd, "log", "-1", "--format=%B", mergeCommit) : "";
  const laterCommits = git(cwd, "log", "--reverse", "--format=%H %h %s", ...range)
    .split("\n")
    .filter((line) => line !== "" && !(mergeCommit !== "" && line.startsWith(mergeCommit)))
    .map((line) => line.slice(line.indexOf(" ") + 1));
  return formatLookAgainComment({
    ticketId: ticket.id,
    message,
    laterCommits,
    sandbox: params.sandbox,
    check: params.check,
    analysis:
      params.analysis === undefined
        ? undefined
        : analysisSummaryFromRecord(params.analysis, shortAnalyzedCommit(cwd, params.analysis)),
    plan: ticket.plan === true,
    hasReviewReport: params.hasReviewReport,
  });
}

/** Why the pull request can't be merged when it goes into another branch than the feature branch. */
function pullRequestBaseRefusal(config: Config, pr: OpenPullRequest | null): string | undefined {
  if (config.featureBranch === undefined || !pr || pr.base === config.baseBranch) return undefined;
  return wrongPullRequestBaseRefusal(pr, pr.base, config.baseBranch);
}

function findMergeTicket(cwd: string, config: Config, id: string, underWatch: boolean): Ticket | undefined {
  const watchBase = join(cwd, RECORDS_DIR, "base");
  const dirs = underWatch && existsSync(watchBase) ? [watchBase, cwd] : [cwd];
  return dirs.flatMap((dir) => listTickets(dir, config)).find((t) => t.id === id);
}

/**
 * Merges the open pull request of a ticket whose branch already contains `origin/<base>`, with a merge commit and no
 * agent, only if its head is the commit expected. Refuses, starting nothing and writing no record, when the pull
 * request is not in a state to be merged. Anything after that is recorded as `merged`, `look-again` or `not-merged`.
 */
export async function merge(options: MergeOptions): Promise<MergeResult> {
  const log = options.log ?? console.log;
  const { cwd } = options;
  const id = normalizeId(options.ticket);
  const delegated = options.claim !== undefined || options.watch !== undefined;
  const { config, feature } = loadFeatureConfig(cwd, {
    rolesDir: options.rolesDir,
    named: featureOfTicketId(id),
    branch: options.watch?.featureBranch,
    preflight: delegated ? resolveAnalysisEnv : analysisEnvPreflight(options.warn),
  });
  const planFeature = id.match(/^(.+)\/plan$/)?.[1];
  const ticket = planFeature ? planTicket(config, planFeature) : findMergeTicket(cwd, config, id, options.watch !== undefined);
  if (!ticket) throw new Error(`No ticket ${id}. Use <feature>/<NN> or <feature>/plan, as in the records.`);
  refuseUnlistedProvider(options, config);
  return underClaim(cwd, "merge", log, delegated, () => mergeClaimed(options, config, ticket, feature));
}

/** Refuses a `--provider` that names no listed provider, before the claim and whether or not a merger is needed. */
function refuseUnlistedProvider(options: MergeOptions, config: Config): void {
  const named = options.provider;
  if (named === undefined || config.providers.some((p) => p === named)) return;
  throw new ChoiceError(`Unknown provider "${named}". Use one of: ${config.providers.join(", ")}.`);
}

function primaryOf(config: Config): ProviderName {
  return config.providers.at(0) ?? "claude-code";
}

/** The merger's settings on `provider`, never another provider's; throws when that provider has no model for it. */
function mergerSettingsOn(config: Config, provider: ProviderName): AgentSettings {
  const settings = mergerSettings(config, provider);
  if (settings === undefined) throw new Error(`${provider} has no model for the merger.`);
  return settings;
}

/**
 * The provider the merger runs on when a merge starts it, checked before anything starts: the one that asked, when
 * resuming, saying that `--provider` was not used; else as `chooseProvider` has it.
 */
async function mergerProvider(options: MergeOptions, config: Config, resuming: Ticket["resume"], log: (line: string) => void): Promise<ProviderName> {
  const provider = resuming ? resumedProvider(options, config, resuming, log) : await chooseProvider(options, config, log);
  checkProvider(options, config, provider);
  mergerSettingsOn(config, provider);
  return provider;
}

function resumedProvider(options: MergeOptions, config: Config, resuming: NonNullable<Ticket["resume"]>, log: (line: string) => void): ProviderName {
  const { provider } = resumeProvider(config.providers, resuming);
  if (options.provider !== undefined) log(`Ignoring --provider ${options.provider}: continuing the merger on ${provider}.`);
  return provider;
}

/**
 * The provider a merger that doesn't resume a Question runs on: the primary, with one listed provider; the one
 * `--provider` names, never replaced, refused when it can't run (its quota is checked later, as the primary's is);
 * or else the first that can run. Logs which and why, except with one provider.
 */
async function chooseProvider(options: MergeOptions, config: Config, log: (line: string) => void): Promise<ProviderName> {
  if (config.providers.length < 2) return primaryOf(config);
  const named = config.providers.find((p) => p === options.provider);
  if (named !== undefined) {
    checkProvider(options, config, named);
    mergerSettingsOn(config, named);
    log(`The merger runs on ${named}, as --provider names.`);
    return named;
  }
  const choice = await chooseMergerProvider({
    cwd: options.cwd,
    config,
    now: options.now ? options.now() : new Date(),
    ignoreQuota: options.ignoreQuota,
    providerRefusal: refusalCheck(options, config),
    readQuota: options.readQuota,
    signal: options.signal,
  });
  log(choice.line);
  return choice.provider;
}

/** Chooses the merger's model, throwing the low-quota reason when no model can run. */
async function checkMergerQuota(options: MergeOptions, config: Config, provider: ProviderName): Promise<ChosenModel> {
  const settings = mergerSettingsOn(config, provider);
  const decision = await chooseModelBeforeRun({
    cwd: options.cwd,
    provider,
    model: settings.model,
    secondModel: settings.secondModel,
    minQuotaPercent: config.minQuotaPercent,
    signal: options.signal,
    ...(options.ignoreQuota ? { ignoreQuota: true } : {}),
    now: options.now ? options.now() : new Date(),
    ...(options.readQuota ? { readQuota: options.readQuota } : {}),
  });
  if (!decision.ok) throw new Error(decision.low.reason);
  return toChosenModel("merger", provider, decision);
}

/** The merge's route, decided from the fetched branches alone, with the Git update to make when Git updates the branch. */
function routeOf(cwd: string, config: Config, ticket: Ticket, resuming: boolean): MergeDecision & { gitUpdate?: GitUpdate } {
  const head = git(cwd, "rev-parse", `origin/${ticket.branch}`);
  const baseCommit = git(cwd, "rev-parse", `origin/${config.baseBranch}`);
  const behind = !gitOk(cwd, "merge-base", "--is-ancestor", baseCommit, head);
  const tree = behind && !resuming ? mergeTreeOf(cwd, head, baseCommit) : undefined;
  const decision = mergeRoute({ behind, resuming, conflict: tree === undefined, plan: ticket.plan === true, hasCheck: config.check !== undefined });
  if ((decision.route !== "git" && decision.route !== "check") || tree === undefined) return decision;
  const message = gitMergeMessage(config.baseBranch, ticket.branch, ticketKey(config.ticketKey, ticket.feature));
  return { ...decision, gitUpdate: { branch: ticket.branch, head, baseCommit, tree, message } };
}

/** Writes the merger's run record into the project's records. */
function runRecorder(cwd: string, session: string, ticket: Ticket): Parameters<typeof runMerger>[0]["record"] {
  return (r) => {
    appendRecord(cwd, {
      schemaVersion: RECORD_SCHEMA_VERSION,
      kind: "run",
      session,
      project: basename(cwd),
      ticket: ticket.id,
      ticketPath: ticket.path,
      branch: ticket.branch,
      ...r,
    });
  };
}

/** Comments on the pull request; a failure is only a warning, since the update is already pushed. */
async function commentOnPullRequest(publisher: Publisher, request: { cwd: string; number: number; body: string }, warn: (line: string) => void): Promise<void> {
  try {
    await publisher.commentOnPullRequest(request);
  } catch (error) {
    warn(`Warning: could not comment on the pull request: ${(error as Error).message}`);
  }
}

/** What a merger about to start has checked: the glossary, the Codex hold to release, its provider and its model. */
interface ReadyMerger {
  glossary: string | undefined;
  codexHold: CodexHoldHandle | undefined;
  provider: ProviderName;
  model: ChosenModel;
}

/** The provider chosen for this merge's merger: chosen once, when a merger first starts, and kept for the merge. */
interface ChosenMerger {
  mergerProvider: ProviderName | undefined;
}

/** What the merger needs to fix a failed check on a committed merge. */
interface LateMerger {
  options: MergeOptions;
  config: Config;
  ticket: Ticket;
  session: string;
  originHead: string;
  /** The fetched base commit that was merged. */
  baseCommit: string;
  /** Where this merge keeps the merger's provider once it is chosen. */
  chosen: ChosenMerger;
  fixUp?: { agentSession: string | undefined; model?: string | undefined };
  packageCache: SessionPackageCache | undefined;
  signal: AbortSignal | undefined;
  log: (line: string) => void;
  warn: (line: string) => void;
  onMergerStart: () => void;
  onMergerEnd: () => void;
}

/**
 * Checks what the merger needs, only now that it is about to start after a failed check: its provider, the glossary,
 * Docker with that provider, the Codex hold and the quota. Throws why it can't start; returns the hold to release.
 * The provider is the one already chosen in this merge, or else it is chosen now, logged with why, and kept.
 */
async function readyLateMerger(options: MergeOptions, config: Config, ticket: Ticket, chosen: ChosenMerger, log: (line: string) => void): Promise<ReadyMerger> {
  const provider = chosen.mergerProvider ?? (await chooseProvider(options, config, log));
  chosen.mergerProvider = provider;
  checkProvider(options, config, provider);
  const glossary = checkGlossary(options.cwd, config.glossary);
  await checkDocker(options, config, [provider]);
  await checkDockerGlossary(options, config, glossary);
  const codexHold = await holdCodexForWork({ cwd: options.cwd, ticket: ticket.id, provider, held: options.codexHold, now: options.now });
  return releaseIfThrows(codexHold, async () => {
    const model = await checkMergerQuota(options, config, provider);
    return { glossary, codexHold, provider, model };
  });
}

/** What the merger's run gives the check that follows: its branch head, or why there is none. */
function lateMergerAttempt(late: LateMerger, ran: MergerRun, commit: string): MergerAttempt {
  if (ran.failure !== undefined) return { failure: ran.failure, ran: true };
  if (late.signal?.aborted === true) return { failure: "The merge was stopped; nothing was pushed.", ran: true };
  if (ran.asked) return { asked: ran.asked };
  const after = ran.after ?? commit;
  if (!gitOk(late.options.cwd, "merge-base", "--is-ancestor", commit, after)) {
    return { failure: `The merger's result does not contain both the old branch head and ${late.config.baseBranch}'s commit ${late.baseCommit}.`, ran: true };
  }
  return { after };
}

/** Starts or continues the merger on the committed merge whose check failed. */
async function fixCheckWithMerger(late: LateMerger, section: string, failed: CheckAttempt, commit: string): Promise<MergerAttempt> {
  const { options, config, ticket } = late;
  const stopped = (): boolean => late.signal?.aborted === true;
  if (stopped()) return { failure: MERGE_CHECK_STOPPED, ran: false };
  let ready: Awaited<ReturnType<typeof readyLateMerger>>;
  try {
    ready = await readyLateMerger(options, config, ticket, late.chosen, late.log);
  } catch (error) {
    return { failure: mergerCannotStartReason(failed, (error as Error).message), ran: false };
  }
  try {
    if (stopped()) return { failure: MERGE_CHECK_STOPPED, ran: false };
    restoreBranch(options.cwd, ticket.branch, commit);
    late.onMergerStart();
    const ran = await runMergerWithRestart({
      options,
      config,
      ticket,
      baseBranch: config.baseBranch,
      baseCommit: late.baseCommit,
      before: commit,
      originHead: late.originHead,
      session: late.session,
      provider: ready.provider,
      chosenModel: ready.model,
      glossary: ready.glossary,
      fixCheck: section,
      failedCommands: failingCommands(failed).map(({ command }) => command),
      fixUp: late.fixUp,
      packageCache: late.packageCache,
      ...(late.signal ? { signal: late.signal } : {}),
      log: late.log,
      warn: late.warn,
      record: runRecorder(options.cwd, late.session, ticket),
    });
    return lateMergerAttempt(late, ran, commit);
  } finally {
    late.onMergerEnd();
    ready.codexHold?.release();
  }
}

interface MergeFlow {
  readonly options: MergeOptions;
  readonly config: Config;
  readonly ticket: Ticket;
  readonly pr: OpenPullRequest;
  readonly publisher: Publisher;
  readonly session: string;
  readonly base: string;
  readonly feature: Feature | undefined;
  readonly signal: AbortSignal | undefined;
  readonly status: StatusWriter;
  readonly live: MergeLive;
  baseChecker?: ReturnType<typeof createBaseChecker>;
  startedAt: number;
  cachePrepared: boolean;
  packageCache?: SessionPackageCache;
  readonly log: (line: string) => void;
  readonly warn: (line: string) => void;
  /** The provider chosen for the merger, when the merge started it or when a merger first started later. */
  mergerProvider: ProviderName | undefined;
  /** The model decided for the first round's merger run, when the merge started the merger up front. */
  mergerModel: ChosenModel | undefined;
  role: "merge" | "merger";
  originHead: string;
  restoreTo: string;
  draft: boolean;
  dockerWithoutAgentChecked: boolean;
  suggestedCheck: boolean;
  mergeRecord?: MergeRecord | undefined;
  analysis?: AnalysisRecord | undefined;
  outcome: MergeResult["outcome"];
  reason?: string | undefined;
  question?: MergeResult["question"] | undefined;
  mergedHead: string;
}

interface MergeRound {
  readonly decision: ReturnType<typeof routeOf>;
  readonly baseCommit: string;
  readonly resuming: Ticket["resume"];
  readonly glossary: string | undefined;
  readonly codexHold: CodexHoldHandle | undefined;
  readonly isRestart: boolean;
}

type MergeRoundResult = "done" | "base-moved" | "stopped";

/** Selects a fill once, when a route first needs a sandbox and has passed its readiness checks. */
async function prepareMergeCache(flow: MergeFlow): Promise<"ready" | "stopped"> {
  const { config, feature, options, signal, log, warn } = flow;
  if (!config.packageCache || flow.cachePrepared) return "ready";
  const started = Date.now();
  const cache = await prepareSessionPackageCache({ ...options, signal }, { config, feature }, log);
  if (cache.kind === "stopped") return "stopped";
  // A later round can fill after Git work that still counts towards the ticket's time.
  flow.startedAt += Date.now() - started;
  flow.cachePrepared = true;
  if (cache.kind === "ready") flow.packageCache = { copy: cache, warn: packageCacheWarningScope(warn) };
  return "ready";
}

function startMergeRound(flow: MergeFlow, round: MergeRound): void {
  if (!round.isRestart) {
    flow.status.startTicket(flow.ticket, [flow.role]);
    flow.status.setRole(flow.role, "working");
  }
  // The merger's Question and the answer are only on the local branch.
  if (!round.resuming) updateLocalBranch(flow.options.cwd, flow.ticket.branch);
}

function setMergeStep(status: StatusWriter, role: string, step: MergeStep | null): void {
  if (step !== "checking" && step !== "checking-base") status.setRole(role, "working");
  status.setMergeStep(step);
}

function mergeLive(status: StatusWriter, role: () => string): MergeLive {
  return {
    setCheck: (check) => {
      status.setCheck(check);
    },
    setAnalysis: (analysis) => {
      status.setAnalysis(analysis);
    },
    setMergeStep: (step) => {
      setMergeStep(status, role(), step);
    },
  };
}

function enterMerger(flow: MergeFlow): void {
  flow.role = "merger";
  flow.status.switchRole("merger", "working");
  flow.status.setMergeStep("resolving");
}

function checkParamsFor(flow: MergeFlow) {
  return {
    cwd: flow.options.cwd,
    config: flow.config,
    commands: flow.config.check ?? [],
    sandbox: flow.options.sandbox,
    packageCache: flow.packageCache,
    signal: flow.signal,
    live: flow.live,
    log: flow.log,
    warn: flow.warn,
  };
}

function checkFixFor(flow: MergeFlow, baseCommit: string, fixUp?: LateMerger["fixUp"]): CheckFix {
  const late: LateMerger = {
    options: flow.options,
    config: flow.config,
    ticket: flow.ticket,
    session: flow.session,
    originHead: flow.originHead,
    baseCommit,
    chosen: flow,
    ...(fixUp ? { fixUp } : {}),
    packageCache: flow.packageCache,
    signal: flow.signal,
    log: flow.log,
    warn: flow.warn,
    onMergerStart: () => {
      enterMerger(flow);
    },
    onMergerEnd: () => {
      flow.live.setMergeStep(null);
    },
  };
  return {
    baseBranch: flow.base,
    baseChecker: (flow.baseChecker ??= createBaseChecker(checkParamsFor(flow))),
    startMerger: (section, failed, commit) => fixCheckWithMerger(late, section, failed, commit),
  };
}

function notePushed(flow: MergeFlow, commit: string): void {
  flow.originHead = commit;
  flow.restoreTo = commit;
  gitOk(flow.options.cwd, "update-ref", `refs/remotes/origin/${flow.ticket.branch}`, commit);
}

async function prepareToMerge(
  flow: MergeFlow,
  tip: string,
  alreadyPushed: boolean,
): Promise<{ readonly head: string; readonly pushed: boolean } | undefined> {
  const { options, ticket, pr, publisher } = flow;
  const { cwd } = options;
  let head = tip;
  let pushed = alreadyPushed;
  const humanCheck =
    !ticket.plan &&
    options.checked === true &&
    statusOnBranch(cwd, flow.originHead, ticket) === "ready-for-human";
  if (humanCheck) {
    try {
      head = commitDone(cwd, ticket, tip);
      notePushed(flow, head);
      pushed = true;
    } catch (error) {
      flow.outcome = "not-merged";
      flow.reason = (error as Error).message;
      return undefined;
    }
  }
  // Also when the ticket was already done: an earlier merge may have stopped between marking it done and this.
  if (flow.draft) {
    try {
      await publisher.markPullRequestReady({ cwd, number: pr.number });
      flow.draft = false;
    } catch (error) {
      flow.outcome = "not-merged";
      flow.reason = `The pull request could not be taken out of draft; merge again to retry: ${(error as Error).message}`;
      return undefined;
    }
  }
  return { head, pushed };
}

function checkBaseAfterWait(flow: MergeFlow, baseCommit: string): "unchanged" | "base-moved" | "done" {
  if (flow.signal?.aborted) {
    flow.outcome = "not-merged";
    flow.reason = "The merge was stopped before the pull request was merged.";
    return "done";
  }
  try {
    return hasBaseMoved(flow.options.cwd, flow.base, baseCommit) ? "base-moved" : "unchanged";
  } catch (error) {
    flow.outcome = "not-merged";
    flow.reason = (error as Error).message;
    return "done";
  }
}

/** The checks to wait for before merging: the ones the pull request had, or, when GitHub lists none yet, an earlier commit's. */
async function checksToWaitFor(flow: MergeFlow, pushed: boolean): Promise<readonly CheckName[]> {
  const { options, pr, publisher } = flow;
  if (pr.checks.length > 0) {
    return pushed || pr.checks.some((check) => check.state === "pending") ? pr.checks : [];
  }
  return publisher.readEarlierChecks({ cwd: options.cwd, number: pr.number, head: pr.head });
}

/** Waits for the GitHub checks on the commit about to be merged. On `stop`, `flow` says why. */
async function waitForChecksOn(flow: MergeFlow, head: string, pushed: boolean): Promise<"waited" | "nothing-to-wait-for" | "stop"> {
  const { options, ticket, pr, publisher, signal, log } = flow;
  const stop = (reason: string): "stop" => {
    flow.outcome = "not-merged";
    flow.reason = reason;
    return "stop";
  };
  let checks: readonly CheckName[];
  try {
    checks = await checksToWaitFor(flow, pushed);
  } catch (error) {
    return stop(`Could not read the pull request's GitHub checks; merge again to retry: ${(error as Error).message}`);
  }
  if (checks.length === 0) return "nothing-to-wait-for";
  if (pushed) log("Waiting for GitHub checks on the pushed commit.");
  else if (pr.checks.length > 0) log("Waiting for GitHub checks that are still running.");
  else log("GitHub lists no checks on the latest commit yet. Waiting for them.");
  flow.live.setMergeStep("waiting-for-github");
  try {
    const reason = await waitForGitHubChecks({
      publisher,
      cwd: options.cwd,
      branch: ticket.branch,
      expected: { number: pr.number, head, checks },
      pushed,
      initiallyEmpty: pr.checks.length === 0,
      signal,
      now: options.now,
      sleep: options.sleep,
    });
    return reason === undefined ? "waited" : stop(reason);
  } finally {
    flow.live.setMergeStep(null);
  }
}

async function finishMerge(
  flow: MergeFlow,
  tip: string,
  alreadyPushed: boolean,
  baseCommit: string,
): Promise<"done" | "base-moved"> {
  const prepared = await prepareToMerge(flow, tip, alreadyPushed);
  if (!prepared) return "done";
  const { head, pushed } = prepared;
  const { options, pr, publisher, signal } = flow;
  const { cwd } = options;
  const wait = await waitForChecksOn(flow, head, pushed);
  if (wait === "stop") return "done";
  if (wait === "waited") {
    const afterWait = checkBaseAfterWait(flow, baseCommit);
    if (afterWait !== "unchanged") return afterWait;
  }
  if (signal?.aborted) {
    flow.outcome = "not-merged";
    flow.reason = "The merge was stopped before the pull request was merged.";
    return "done";
  }
  try {
    const request = { cwd, number: pr.number, head };
    if (pushed) await mergeAfterPush(publisher, request, signal);
    else await publisher.mergePullRequest(request);
    flow.outcome = "merged";
    flow.mergedHead = head;
  } catch (error) {
    flow.outcome = "not-merged";
    flow.reason = `GitHub refused to merge the pull request: ${(error as Error).message}`;
  }
  return "done";
}

function clearMergePushed(flow: MergeFlow): void {
  const record = flow.mergeRecord;
  if (record?.pushed !== true) return;
  flow.mergeRecord = {
    ...(record.check ? { check: record.check } : {}),
    ...(record.baseCheck ? { baseCheck: record.baseCheck } : {}),
    agent: record.agent,
  };
}

async function applyCheckedUpdate(
  flow: MergeFlow,
  checked: CheckedUpdate,
  baseCommit: string,
): Promise<"done" | "base-moved"> {
  flow.mergeRecord = combineMergeRecords(flow.mergeRecord, checked.record);
  if ("asked" in checked) {
    flow.question = { number: checked.asked.number, text: checked.asked.text, role: "merger" };
    flow.outcome = "asked";
    return "done";
  }
  if ("baseMoved" in checked) {
    flow.analysis = undefined;
    flow.status.setAnalysis(null);
    return "base-moved";
  }
  if ("analysis" in checked && checked.analysis !== undefined) flow.analysis = checked.analysis;
  if (!checked.pushed) {
    clearMergePushed(flow);
    flow.outcome = "not-merged";
    flow.reason = checked.reason;
    return "done";
  }
  const beforePush = flow.originHead;
  notePushed(flow, checked.commit);
  if (flow.analysis !== undefined) {
    flow.mergeRecord = { agent: flow.role === "merger", ...flow.mergeRecord, pushed: true };
  }
  if (!checked.lookAgain) return finishMerge(flow, checked.commit, true, baseCommit);
  flow.outcome = "look-again";
  const hasReport = await pullRequestHasReviewReport(
    flow.publisher,
    flow.options.cwd,
    flow.pr.number,
    flow.ticket.plan === true,
    flow.warn,
  );
  const body = lookAgainComment({
    cwd: flow.options.cwd,
    ticket: flow.ticket,
    before: beforePush,
    baseCommit,
    after: checked.commit,
    sandbox: flow.options.sandbox?.name ?? flow.config.sandbox,
    check: checked.record?.check,
    analysis: checked.analysis,
    hasReviewReport: hasReport,
  });
  await commentOnPullRequest(flow.publisher, { cwd: flow.options.cwd, number: flow.pr.number, body }, flow.warn);
  return "done";
}

async function prepareMergerRound(
  flow: MergeFlow,
  round: MergeRound,
): Promise<ReadyMerger | undefined> {
  if (!round.isRestart) {
    const provider = flow.mergerProvider ?? primaryOf(flow.config);
    const model = flow.mergerModel ?? {
      role: "merger",
      provider,
      model: mergerSettingsOn(flow.config, provider).model,
    };
    return { glossary: round.glossary, codexHold: round.codexHold, provider, model };
  }
  if (round.decision.suggestCheck && !flow.suggestedCheck) {
    flow.log(SUGGEST_CHECK_LINE);
    flow.suggestedCheck = true;
  }
  try {
    return await readyLateMerger(flow.options, flow.config, flow.ticket, flow, flow.log);
  } catch (error) {
    flow.outcome = "not-merged";
    flow.reason = (error as Error).message;
    return undefined;
  }
}

function validateMergerResult(
  flow: MergeFlow,
  params: { ran: MergerRun; before: string; baseCommit: string; originStatus: string; resuming: boolean },
): { after?: string | undefined; failure?: string | undefined } {
  const { cwd } = flow.options;
  const { ran, before, baseCommit, originStatus, resuming } = params;
  if (ran.failure) return { failure: ran.failure };
  if (flow.signal?.aborted) return { failure: "The merge was stopped; nothing was pushed." };
  let after = ran.after;
  if (!after) return {};
  if (!gitOk(cwd, "merge-base", "--is-ancestor", before, after) || !gitOk(cwd, "merge-base", "--is-ancestor", baseCommit, after)) {
    return { failure: `The merger's result does not contain both the old branch head and ${flow.base}'s commit ${baseCommit}.` };
  }
  if (resuming && statusOnBranch(cwd, after, flow.ticket) !== originStatus) {
    // The answer made the ticket ready again; the pushed branch must say what `origin`'s says.
    try {
      after = commitStatus(
        cwd,
        flow.ticket,
        originStatus,
        `Restore the status of ${flow.ticket.id} to ${originStatus} after the merger's Question`,
      );
    } catch (error) {
      return { failure: (error as Error).message };
    }
  }
  return { after };
}

async function runMergerRoute(flow: MergeFlow, round: MergeRound): Promise<MergeRoundResult> {
  const ready = await prepareMergerRound(flow, round);
  if (!ready) return "done";
  const { options, config, ticket, base, session, signal, log, warn } = flow;
  const { cwd } = options;
  const { decision, baseCommit, resuming } = round;
  let before: string;
  let originStatus: string;
  let ran: MergerRun;
  try {
    if ((await prepareMergeCache(flow)) === "stopped") return "stopped";
    startMergeRound(flow, round);
    before = git(cwd, "rev-parse", `refs/heads/${ticket.branch}`);
    originStatus = statusOnBranch(cwd, flow.originHead, ticket) ?? "";
    enterMerger(flow);
    ran = await runMergerWithRestart({
      options,
      config,
      ticket,
      baseBranch: base,
      baseCommit,
      before,
      originHead: flow.originHead,
      session,
      provider: ready.provider,
      chosenModel: ready.model,
      glossary: ready.glossary,
      resume: resuming ? { ...resuming, originStatus, failedCommands: resuming.mergeQuestion?.failedCommands } : undefined,
      signal,
      packageCache: flow.packageCache,
      log,
      warn,
      record: runRecorder(cwd, session, ticket),
    });
  } finally {
    flow.live.setMergeStep(null);
    ready.codexHold?.release();
  }
  if (flow.mergeRecord !== undefined) flow.mergeRecord = { ...flow.mergeRecord, agent: true };
  if (ran.asked) {
    // Kept on the local branch for the answer; nothing is pushed and the pull request is untouched.
    flow.question = { number: ran.asked.number, text: ran.asked.text, role: "merger" };
    flow.outcome = "asked";
    return "done";
  }
  const { after, failure } = validateMergerResult(flow, { ran, before, baseCommit, originStatus, resuming: resuming !== undefined });
  if (failure || !after) {
    restoreBranch(cwd, ticket.branch, before);
    flow.outcome = "not-merged";
    flow.reason = failure;
    return "done";
  }
  const update = { branch: ticket.branch, head: before, baseCommit };
  const checked = decision.checkResolution
    ? await checkAndPushMergerUpdate(
        {
          ...checkParamsFor(flow),
          update,
          originHead: flow.originHead,
          ticketPath: ticket.path,
          fix: checkFixFor(flow, baseCommit, { agentSession: ran.agentSession, model: ran.model }),
        },
        after,
        resuming !== undefined,
      )
    : await pushUncheckedMergerUpdate({
        ...checkParamsFor(flow),
        baseBranch: base,
        ticketPath: ticket.path,
        plan: ticket.plan === true,
        update,
        commit: after,
        resuming: resuming !== undefined,
      });
  return applyCheckedUpdate(flow, checked, baseCommit);
}

async function runMergeRound(flow: MergeFlow, round: MergeRound): Promise<MergeRoundResult> {
  const { cwd } = flow.options;
  const { decision, baseCommit, isRestart } = round;
  if (decision.route === "merger") return runMergerRoute(flow, round);
  if (decision.route === "check") {
    if (isRestart && !flow.dockerWithoutAgentChecked) {
      await checkDockerWithoutAgent(flow.options, flow.config);
      flow.dockerWithoutAgentChecked = true;
    }
    if ((await prepareMergeCache(flow)) === "stopped") return "stopped";
  }
  startMergeRound(flow, round);
  if (decision.route === "up-to-date") return finishMerge(flow, flow.originHead, false, baseCommit);
  if (decision.gitUpdate && decision.route === "check") {
    const checked = await checkAndPushGitUpdate({
      ...checkParamsFor(flow),
      update: decision.gitUpdate,
      ticketPath: flow.ticket.path,
      fix: checkFixFor(flow, baseCommit),
    });
    return applyCheckedUpdate(flow, checked, baseCommit);
  }
  if (!decision.gitUpdate) throw new Error(`The ${decision.route} route requires a Git update.`);
  flow.live.setMergeStep("updating");
  let pushed: string;
  try {
    pushed = updateWithGit(cwd, decision.gitUpdate);
  } finally {
    flow.live.setMergeStep(null);
  }
  notePushed(flow, pushed);
  return finishMerge(flow, pushed, true, baseCommit);
}

async function mergeClaimed(options: MergeOptions, config: Config, ticket: Ticket, feature: Feature | undefined): Promise<MergeResult> {
  const log = options.log ?? console.log;
  const warn = options.warn ?? console.warn;
  const { cwd } = options;
  const publisher = options.publisher ?? ghPublisher;
  checkGitVersion(cwd);

  const base = config.baseBranch;
  try {
    git(cwd, "fetch", "--quiet", "origin", base);
  } catch (error) {
    throw new Error(`Cannot fetch ${base} from origin: ${(error as Error).message}`);
  }
  gitOk(cwd, "fetch", "--quiet", "origin", `+refs/heads/${ticket.branch}:refs/remotes/origin/${ticket.branch}`);
  let pr: OpenPullRequest | null;
  try {
    pr = await publisher.findOpenPullRequest({ cwd, branch: ticket.branch });
  } catch (error) {
    throw new Error(`Cannot look up the pull request of ${ticket.branch}: ${(error as Error).message}`);
  }
  const asker = resumeFor(cwd, cwd, ticket);
  const resuming = asker?.role === "merger" ? asker : undefined;
  const why =
    pullRequestBaseRefusal(config, pr) ??
    refusal(cwd, ticket, pr, options.head, options.checked === true, resuming);
  if (why || !pr) throw new Error(why);
  const acceptedFailure = acceptRecordedFailure(options, config, ticket, pr.head, resuming !== undefined);

  const startedAt = Date.now();
  const session = randomUUID();
  const ticketBlob = (() => {
    try {
      return git(cwd, "rev-parse", `origin/${base}:${ticket.path}`);
    } catch {
      return null;
    }
  })();
  const initialDecision = routeOf(cwd, config, ticket, resuming !== undefined);
  const { route, suggestCheck } = initialDecision;
  const needsAgent = route === "merger";
  const provider = needsAgent ? await mergerProvider(options, config, resuming, log) : undefined;
  const glossary = checkGlossary(cwd, config.glossary, needsAgent);
  await checkDocker(options, config, provider ? [provider] : []);
  if (route === "check") await checkDockerWithoutAgent(options, config);
  await checkDockerGlossary(options, config, glossary);
  // Only the merger runs an agent: Codex is held from before its quota check until it and its retro are done.
  const codexHold = provider
    ? await holdCodexForWork({ cwd, ticket: ticket.id, provider, held: options.codexHold, now: options.now })
    : undefined;
  const { interrupts, status, mergerModel } = await releaseIfThrows(codexHold, async () => {
    const decided = provider
      ? (matchingFirstRoleModel(options.firstRoleModel, "merger", provider) ??
        (await checkMergerQuota(options, config, provider)))
      : undefined;
    return {
      mergerModel: decided,
      interrupts: ownInterrupts({ cwd, dryRun: false, ...(options.signal ? { signal: options.signal } : {}) }, log, true),
      status: new StatusWriter(cwd, session, [ticket], [], options.statusRefreshMs, options.watch),
    };
  });
  if (suggestCheck) log(SUGGEST_CHECK_LINE);
  const role = needsAgent ? "merger" : "merge";
  const signal = interrupts.options.signal;
  const live = mergeLive(status, () => flow.role);
  const flow: MergeFlow = {
    options,
    config,
    ticket,
    pr,
    publisher,
    session,
    startedAt,
    cachePrepared: false,
    base,
    feature,
    signal,
    status,
    live,
    log,
    warn,
    mergerProvider: provider,
    mergerModel,
    role,
    originHead: pr.head,
    restoreTo: resuming ? git(cwd, "rev-parse", `refs/heads/${ticket.branch}`) : pr.head,
    draft: pr.draft,
    dockerWithoutAgentChecked: route === "check",
    suggestedCheck: suggestCheck,
    outcome: "not-merged",
    mergedHead: pr.head,
  };
  try {
    log(`\n=== Merging ${ticket.path} (${pr.url})`);
    try {
      for (let round = 0; ; round++) {
        const isRestart = round > 0;
        const decision = isRestart ? routeOf(cwd, config, ticket, false) : initialDecision;
        const baseCommit = git(cwd, "rev-parse", `origin/${base}`);
        const step = await runMergeRound(flow, {
          decision,
          baseCommit,
          resuming: isRestart ? undefined : resuming,
          glossary: isRestart ? undefined : glossary,
          codexHold: isRestart ? undefined : codexHold,
          isRestart,
        });
        if (step === "stopped") {
          const reason = "The merge was stopped while preparing the package cache.";
          log(reason);
          return { ticket: ticket.id, outcome: "not-merged", pullRequest: pr.url, reason };
        }
        if (step === "done") break;
        if (isRestart) {
          flow.outcome = "not-merged";
          flow.reason = baseMovedAgainReason(base);
          break;
        }
        if (signal?.aborted) {
          flow.outcome = "not-merged";
          flow.reason = "The merge was stopped before starting over.";
          break;
        }
        log(`The base ${base} moved during the merge; starting over from origin/${ticket.branch}.`);
      }
    } catch (error) {
      if (flow.outcome !== "asked") restoreBranch(cwd, ticket.branch, flow.restoreTo);
      flow.outcome = "not-merged";
      flow.reason = (error as Error).message;
    }
    status.setRole(flow.role, flow.outcome === "not-merged" ? "failed" : "done");
    appendRecord(cwd, {
      schemaVersion: RECORD_SCHEMA_VERSION,
      kind: "ticket",
      session,
      project: basename(cwd),
      ticket: ticket.id,
      ticketPath: ticket.path,
      branch: ticket.branch,
      startedAt: new Date(flow.startedAt).toISOString(),
      ticketBlob,
      startedBy: options.startedBy ?? "merge",
      endedAt: new Date().toISOString(),
      outcome: flow.outcome,
      pullRequest: pr.url,
      ...(acceptedFailure ? { acceptedFailure: true } : {}),
      ...(flow.question ? { question: flow.question } : {}),
      ...(flow.reason ? { reason: flow.reason } : {}),
      ...(flow.mergeRecord ? { merge: flow.mergeRecord } : {}),
      ...(flow.analysis ? { analysis: flow.analysis } : {}),
    });
    if (flow.outcome === "merged") {
      // Only once the merge is on record: nothing that goes wrong here may make it look refused.
      try {
        cleanUp(cwd, ticket.branch, base, flow.mergedHead, log, warn);
      } catch (error) {
        warn(`Warning: could not finish cleaning up after the merge: ${(error as Error).message}`);
      }
    }
    status.finishTicket(ticket, flow.outcome, pr.url);
  } finally {
    codexHold?.release();
    interrupts.release();
    status.end();
  }
  log(
    flow.outcome === "merged"
      ? `Merged ${pr.url}.`
      : flow.outcome === "asked"
        ? `The merger asked Question ${flow.question?.number}; nothing was pushed and the pull request is untouched. Answer it with \`isengard answer ${ticket.id}\`.`
        : flow.outcome === "look-again"
        ? `Pushed an update that holds code you haven't seen; look at ${pr.url}, then merge again.`
        : `Not merged: ${flow.reason}`,
  );
  if (flow.outcome === "merged") logIfReadyToFinish(cwd, feature, config.ticketsDir, log);
  return {
    ticket: ticket.id,
    outcome: flow.outcome,
    pullRequest: pr.url,
    ...(flow.question ? { question: flow.question } : {}),
    ...(flow.reason ? { reason: flow.reason } : {}),
  };
}
