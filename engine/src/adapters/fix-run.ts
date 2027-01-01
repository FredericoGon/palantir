import type { AgentProvider, Sandbox, SandboxProvider } from "@ai-hero/sandcastle";
import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import {
  buildAgent,
  buildSandbox,
  hasAttributionPreference,
  readyCommands,
  runModelFields,
  withRunTotals,
  withSessionId,
  withSignInReady,
} from "../agents.ts";
import type { Config } from "../config.ts";
import {
  buildAnalysisRecord,
  MAX_ANALYSIS_FIX_UPS,
  type AnalysisRecord,
  type AnalysisResult,
} from "../core/analysis.ts";
import {
  attemptPassed,
  buildCheckRecord,
  failingCommands,
  type CheckAttempt,
} from "../core/check.ts";
import {
  CHECK_LABEL,
  type FixCheck,
  type FixReport,
  missingLabels,
  parseFixReport,
  reportRequest,
} from "../core/fix-report.ts";
import type { HandledThread, LabelledComment } from "../core/fix-comments.ts";
import { git, gitOk } from "../git.ts";
import { writeFinding } from "../home.ts";
import { withQuotaRecording } from "../quota.ts";
import {
  appendRecord,
  RECORD_SCHEMA_VERSION,
  RECORDS_DIR,
  UNKNOWN_TOKENS,
  type CheckRecord,
  type RetroRecord,
  type RunFailure,
  type RunOutcome,
  type RunRecord,
  type RunStart,
  type Tokens,
} from "../records.ts";
import { runRetro } from "../retro.ts";
import { keepsBackLesson, retroExtra, warnOnRetroCommit } from "../core/project-lessons.ts";
import { formatModelSwitchLine, type ModelChoiceResult, type SwitchedFrom } from "../core/quota.ts";
import { glossarySandboxPath, withGlossaryContext } from "../core/glossary.ts";
import { ticketKey } from "../core/ticket-key.ts";
import {
  buildAnalysisAnswerPrompt,
  buildAnalysisFixUpPrompt,
  buildCheckFixUpPrompt,
  buildPrompt,
  hashRoleText,
  loadRoles,
  type AgentSettings,
  type ProviderName,
} from "../roles.ts";
import type { LiveCheckStatus, WatchSection } from "../status.ts";
import {
  openQuestionOnBranch,
  statusOnBranch,
  type OpenQuestion,
  type Ticket,
} from "../tickets.ts";
import { runProjectAnalysis, type AnalysisLive } from "./analysis.ts";
import { runCheckWithFixUp, runProjectCheck, type FixUpRun } from "./check-fixup.ts";
import type { AskedFix } from "./fix-handled.ts";
import { backUpCommits } from "./branches.ts";
import { notFromBase, warnOnUnkeyedCommits } from "./commit-subjects.ts";
import { withOwnCommitList } from "./commits.ts";
import { commitStatusInWorktree, restoreBranch, runAfterAnswer } from "./pull-request-branch.ts";
import { chooseModelBeforeRun, chooseRestartModel, restartSwitchLine } from "./quota-check.ts";
import { createReadySandbox, RoleSandbox, type PackageCacheCopy } from "./ready-sandbox.ts";
import { resolveRunFailure, withFailureSignals, type QuotaReader } from "./run-failure.ts";

export interface DecidedModel {
  readonly model: string;
  readonly switchedFrom?: SwitchedFrom | undefined;
}

/** What the run needs from the command that starts it: the options a test may replace, and where to say things. */
export interface FixRunOptions {
  cwd: string;
  ignoreQuota?: boolean | undefined;
  watch?: WatchSection | undefined;
  rolesDir?: string | undefined;
  agent?: ((role: string, settings: AgentSettings) => AgentProvider) | undefined;
  sandbox?: SandboxProvider | undefined;
  now?: (() => Date) | undefined;
  readQuota?: QuotaReader | undefined;
  idleTimeoutSeconds?: number | undefined;
  checkTimeoutSeconds?: number | undefined;
}

/** The fixer's answered Question, for the run to carry on from. */
export interface FixResume {
  question: { number: number; text: string };
  /** What the developer answered. */
  answer: string;
  /** The agent session of the run that asked, when one was captured. */
  agentSession: string | undefined;
  /** The model of the run that asked, when recorded. */
  model?: string | undefined;
  analysisProgress?: AskedFix["analysisProgress"];
}

export interface FixRunParams {
  options: FixRunOptions;
  config: Config;
  ticket: Ticket;
  provider: ProviderName;
  settings: AgentSettings;
  chosenModel: DecidedModel;
  /** Why the ticket's provider was replaced by the primary, when it was. */
  staleReason: string | undefined;
  baseBranch: string;
  baseCommit: string;
  /** The ticket branch's commit the fix starts from. */
  before: string;
  /** The status on origin before the fix asked, when answering its Question. */
  restoreStatus?: string;
  session: string;
  note: string | null;
  /** The latest failing check output, labelled `K`, when the ticket's last check failed. */
  failingCheck: string | null;
  /** Whether the ticket is `check-failed`: its check runs even when the fixer commits nothing. */
  checkFailed: boolean;
  /** The commit of the latest applicable Analysis refusal, when one stands. */
  refusedCommit: string | undefined;
  /** The labels the report has to cover. */
  labels: readonly string[];
  /** The developer's comments to act on, labelled `C1`, `C2`, … */
  comments: readonly LabelledComment[];
  /** Open threads whose comments by the account were all handled before. */
  handledThreads: readonly HandledThread[];
  /** Whether the latest fix of any of these comments ended `check-failed`. */
  earlierCheckFailed: boolean;
  /** Resolved host path of the shared glossary, when configured. */
  glossary?: string | undefined;
  /** Set when the fix carries on after its own Question. */
  resume?: FixResume | undefined;
  packageCache?: { copy: PackageCacheCopy; warn: (line: string) => void };
  signal: AbortSignal | undefined;
  live: AnalysisLive & { setCheck(check: LiveCheckStatus): void };
  log: (line: string) => void;
  warn: (line: string) => void;
}

export interface FixerRun {
  /** Why the fix failed, when it did: nothing is pushed then. */
  failure?: string;
  /** The Question the fixer asked: it is committed on the local branch, and nothing is pushed. */
  asked?: OpenQuestion;
  report: FixReport | null;
  check: FixCheck;
  checkRecord?: CheckRecord;
  analysis?: AnalysisRecord;
  analysisFixUpsUsed?: number;
  /** The branch after the fixer, its retro and the check's fix-up. */
  after: string;
}

/** One agent run in the sandbox, as far as the fix needs to know it. */
interface AgentRun {
  startedAt: string;
  endedAt: string;
  stdout: string;
  sessionId: string | undefined;
  model: string;
  switchedFrom?: SwitchedFrom | undefined;
  resolvedModel: string | undefined;
  commits: string[];
  tokens: Tokens;
  outcome: RunOutcome;
  failure?: string;
  runFailure?: RunFailure;
  asked?: OpenQuestion;
  start: RunStart;
  startReason?: string;
}

const NO_RETRO: RetroRecord = {
  outcome: "skipped",
  reason: "the run did not start",
  tokens: { ...UNKNOWN_TOKENS },
  commits: [],
  findings: [],
};

const ANALYSIS_FIX_UP_NO_RETRO = "the analysis fix-up has no retro of its own";

const RETRO_EXTRA =
  "This was a fix after a review, so it also shows what the earlier roles missed. For each comment and the note you acted on, ask why the implementer or the reviewer did not get it right the first time, and what guidance would have let them. When the answer would hold for other tickets, report it as a finding: a role-lesson whose summary names the role it is for, or a project-lesson. When it holds only for this ticket, report nothing. Do not quote the developer's note in a lesson: lessons you commit are pushed with the branch and reach GitHub. Describe what you learned in your own words.";

const MAX_DIFF = 100_000;

/** The branch's diff against the base, cut to a size a prompt can hold. */
function branchDiff(cwd: string, baseCommit: string, before: string): string {
  try {
    const diff = git(cwd, "diff", `${baseCommit}...${before}`);
    return diff.length > MAX_DIFF
      ? `${diff.slice(0, MAX_DIFF)}\n… (the diff goes on; read the rest with git)`
      : diff;
  } catch {
    try {
      return `(the diff is too large to include; this is its summary)\n${git(cwd, "diff", "--stat", `${baseCommit}...${before}`)}`;
    } catch (error) {
      return `(the diff could not be read: ${(error as Error).message})`;
    }
  }
}

/** A diff in a code block whose fence is longer than any run of backticks in it, so that it can't end early. */
function diffBlock(diff: string): string {
  const longest = Math.max(2, ...[...diff.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = "`".repeat(longest + 1);
  return `${fence}diff\n${diff}\n${fence}`;
}

const where = (c: { path: string | null; line: number | null }): string =>
  c.path === null ? "" : `\`${c.path}${c.line === null ? "" : `:${String(c.line)}`}\``;

function commentSection(c: LabelledComment): string {
  const head = [`### \`${c.label}\` (${c.kind})`, where(c)].filter((l) => l !== "").join(" ");
  const excerpt = c.diffHunk === "" ? [] : [diffBlock(c.diffHunk)];
  const outdated = c.outdated ? ["(The thread is outdated: the line has changed since.)"] : [];
  return [head, ...outdated, ...excerpt, c.body].join("\n");
}

function handledSection(t: HandledThread): string {
  const lines = t.comments.map((c) => `- ${c.body.replaceAll("\n", "\n  ")}`);
  return [`### ${where(t)}`, ...lines].join("\n");
}

/** The comments, the threads already handled and what an earlier fix of these comments left. */
function commentSections(params: FixRunParams): string[] {
  const sections: string[] = [];
  if (params.comments.length > 0) {
    sections.push("## The developer's comments", ...params.comments.map(commentSection));
  }
  if (params.earlierCheckFailed) {
    sections.push(
      "## An earlier fix of these comments\n\nAn earlier fix of these comments ended with the project's check failing. What it committed, if anything, is already on the branch.",
    );
  }
  if (params.handledThreads.length > 0) {
    sections.push(
      "## Threads already handled, leave alone",
      "These threads are still open but you dealt with them before. Do not act on them again, and give them no label.",
      ...params.handledThreads.map(handledSection),
    );
  }
  return sections;
}

const keyOf = (params: FixRunParams): string | undefined =>
  ticketKey(params.config.ticketKey, params.ticket.feature);

/** Warns once about the fixer's own new commits that miss the ticket key's prefix. */
function warnOnFixerCommits(params: FixRunParams, shas: readonly string[]): void {
  const { options, ticket, baseCommit, warn } = params;
  const own = notFromBase(options.cwd, shas, baseCommit);
  warnOnUnkeyedCommits(options.cwd, keyOf(params), ticket.branch, own, warn);
}

/** The fixer's prompt: the ticket, the spec, the diff, the comments, and the note under its own heading. */
function fixerPrompt(params: FixRunParams): string {
  const { options, ticket, baseBranch, baseCommit, before, config, note, failingCheck } = params;
  const watchBase = join(options.cwd, RECORDS_DIR, "base");
  const projectDir = options.watch !== undefined && existsSync(watchBase) ? watchBase : options.cwd;
  const base = buildPrompt(
    "fixer",
    {
      projectDir,
      ticketsDir: config.ticketsDir,
      ticket,
      baseBranch,
      ticketText: git(options.cwd, "show", `${before}:${ticket.path}`),
      check: config.check,
      analysis: config.analysis !== undefined,
      ticketKey: keyOf(params),
      glossary: glossarySandboxPath(config.sandbox, params.glossary),
    },
    options.rolesDir,
  );
  const diff = diffBlock(branchDiff(options.cwd, baseCommit, before));
  const sections = [base, `## The branch's diff against \`origin/${baseBranch}\``, diff];
  sections.push(...commentSections(params));
  if (note !== null) sections.push("## The developer's note (`N`)", note);
  if (failingCheck !== null) {
    sections.push(`## The latest failing check output (\`${CHECK_LABEL}\`)`, failingCheck);
  }
  return sections.join("\n\n");
}

/** What the fixer is told after its Question was answered: carry on, and leave the ticket's status and the note alone. */
function answerPrompt(params: FixRunParams, resume: FixResume): string {
  const { ticket } = params;
  return [
    `A human answered Question ${String(resume.question.number)} in \`${ticket.path}\`, on branch \`${ticket.branch}\`. Read the answer under that Question in the ticket.`,
    "Then carry on with the fix, with the same comments and note as before: what you committed before asking is on the branch.",
    "Answering set the ticket's status to its ready status. Do not change the ticket's status: Isengard puts it back when the fix ends. Never quote the developer's note, in a commit, a Question or the report. If you still cannot go on, ask a new Question.",
  ].join("\n\n");
}

/** The Question and its answer, for a fresh session that never saw them. */
function questionAndAnswer(resume: FixResume): string {
  return [
    "## The Question you asked and its answer",
    `Question ${String(resume.question.number)}:\n\n${resume.question.text}`,
    `Answer:\n\n${resume.answer}`,
  ].join("\n\n");
}

function attribution(cwd: string, baseBranch: string): boolean {
  try {
    return hasAttributionPreference(git(cwd, "show", `origin/${baseBranch}:.claude/settings.json`));
  } catch {
    return false;
  }
}

async function openSandbox(params: FixRunParams, startupSignal?: AbortSignal): Promise<Sandbox> {
  const { options, config, ticket, provider, baseBranch, warn, packageCache } = params;
  const builtByIsengard = options.sandbox === undefined;
  const analysisNames =
    config.sandbox === "no-sandbox" && config.analysis !== undefined
      ? (config.analysis.env ?? [])
      : undefined;
  const created = await createReadySandbox(
    {
      branch: ticket.branch,
      baseBranch,
      sandbox:
        options.sandbox ??
        (packageCache === undefined && analysisNames === undefined
          ? await buildSandbox(config.sandbox, provider, params.glossary)
          : await buildSandbox(
              config.sandbox,
              provider,
              params.glossary,
              undefined,
              packageCache?.copy,
              ...(analysisNames === undefined ? [] : ([analysisNames] as const)),
            )),
      cwd: options.cwd,
      keepInterrupts: true,
      ...(startupSignal ? { startupSignal } : {}),
      ...(config.copyToWorktree.length ? { copyToWorktree: config.copyToWorktree } : {}),
    },
    readyCommands(provider, config.setup, builtByIsengard),
    packageCache?.warn,
  );
  return withSignInReady(withOwnCommitList(created, warn), provider, builtByIsengard);
}

function buildFixerAgent(params: FixRunParams, model: string): AgentProvider {
  const settings: AgentSettings = { ...params.settings, model };
  return params.options.agent
    ? params.options.agent("fixer", settings)
    : buildAgent("fixer", settings, attribution(params.options.cwd, params.baseBranch));
}

function logFixerSwitch(params: FixRunParams, decided: DecidedModel): void {
  if (decided.switchedFrom !== undefined) {
    params.log(formatModelSwitchLine("fixer", decided.model, decided.switchedFrom));
  }
}

function wrapFixerAgent(baseAgent: AgentProvider, clock: () => Date) {
  const stream = withSessionId(baseAgent);
  const signals = withFailureSignals(stream.agent);
  const totals = withRunTotals(withQuotaRecording(signals.agent, clock));
  return { ...totals, stream, signals };
}

function chooseFixerStepModel(params: FixRunParams): Promise<ModelChoiceResult> {
  const { options, config, provider, settings, signal } = params;
  return chooseModelBeforeRun({
    cwd: options.cwd,
    provider,
    model: settings.model,
    secondModel: settings.secondModel,
    minQuotaPercent: config.minQuotaPercent,
    ...(options.ignoreQuota ? { ignoreQuota: true } : {}),
    now: options.now ? options.now() : new Date(),
    currentSession: params.session,
    signal,
    ...(options.readQuota ? { readQuota: options.readQuota } : {}),
  });
}

function decidedOf(decision: Extract<ModelChoiceResult, { readonly ok: true }>): DecidedModel {
  return {
    model: decision.model,
    ...(decision.switchedFrom !== undefined ? { switchedFrom: decision.switchedFrom } : {}),
  };
}

interface ExecuteRun {
  prompt: string;
  name: string;
  stepModel: DecidedModel;
  resumeSession?: string;
  /** Continue an existing session (after an answer or for a fix-up): resume it, or start fresh with `freshPrompt`. */
  continueSession?: {
    freshPrompt: string;
    agentSession: string | undefined;
    previousModel?: string | undefined;
    staleReason?: string | undefined;
    missingSessionReason?: string;
  };
}

async function restartFixer(
  params: FixRunParams,
  active: RoleSandbox,
  attempt: {
    readonly before: string;
    readonly input: ExecuteRun;
    readonly run: AgentRun;
    readonly keepCommits: boolean;
  },
): Promise<ExecuteRun | undefined> {
  const { options, config, provider, settings, signal, session, ticket } = params;
  const { before, input, run, keepCommits } = attempt;
  const failure = run.runFailure;
  if (failure?.kind !== "limit-reached") return undefined;
  const decision = await chooseRestartModel({
    cwd: options.cwd,
    provider,
    model: settings.model,
    secondModel: settings.secondModel,
    currentModel: run.model,
    failure,
    minQuotaPercent: config.minQuotaPercent,
    ignoreQuota: options.ignoreQuota,
    now: options.now?.() ?? new Date(),
    currentSession: session,
    readQuota: options.readQuota,
    signal,
  });
  if (!decision.ok) return undefined;
  await active.replace(
    () => openSandbox(params, signal),
    () => {
      signal?.throwIfAborted();
      if (keepCommits) {
        const backup = backUpCommits(
          options.cwd,
          ticket.branch,
          before,
          options.now?.() ?? new Date(),
        );
        if (backup) params.log(`The cut-off fixer's commits were kept in ${backup}.`);
      }
      restoreBranch(options.cwd, ticket.branch, before);
    },
    params.warn,
  );
  if (!decision.switchedFrom)
    params.log(restartSwitchLine("fixer", decision.model, run.model, failure));
  const continuation = input.continueSession;
  return {
    name: input.name,
    prompt: input.prompt,
    stepModel: decidedOf(decision),
    ...(continuation && {
      continueSession: {
        freshPrompt: keepCommits
          ? continuation.freshPrompt
          : `${fixerPrompt(params)}\n\n${continuation.freshPrompt}`,
        agentSession: undefined,
        staleReason: "the previous attempt hit a limit",
      },
    }),
  };
}

/** One agent run: fresh, or resuming `resumeSession`. It never throws; a failure is in the result. */
async function executeAgent(
  params: FixRunParams,
  baseAgent: AgentProvider,
  sandbox: Sandbox,
  run: ExecuteRun,
): Promise<AgentRun> {
  const { options, ticket } = params;
  const clock = () => options.now?.() ?? new Date();
  let wrapped = wrapFixerAgent(baseAgent, clock);
  const startedAt = clock().toISOString();
  const idle =
    options.idleTimeoutSeconds !== undefined
      ? { idleTimeoutSeconds: options.idleTimeoutSeconds }
      : {};
  const begun: { start: RunStart; reason?: string | undefined } = { start: "new" };
  try {
    const sent = await send({
      params,
      sandbox,
      agent: wrapped.agent,
      run,
      idle,
      begun,
      signals: () => wrapped.signals.signals(),
      resetAgent: () => {
        wrapped = wrapFixerAgent(baseAgent, clock);
        return wrapped.agent;
      },
      clock,
    });
    const { result } = sent;
    begun.start = sent.start;
    const commits = result.commits.map((c) => c.sha);
    const asked = openQuestionOnBranch(options.cwd, ticket.branch, ticket);
    return {
      startedAt,
      endedAt: clock().toISOString(),
      stdout: result.stdout,
      sessionId: [
        result.iterations.at(-1)?.sessionId,
        wrapped.stream.sessionId(),
        sent.resumedSession,
      ].find(Boolean),
      model: run.stepModel.model,
      ...(run.stepModel.switchedFrom !== undefined
        ? { switchedFrom: run.stepModel.switchedFrom }
        : {}),
      commits,
      tokens: wrapped.tokens(result.iterations) ?? { ...UNKNOWN_TOKENS },
      resolvedModel: wrapped.model(),
      outcome: asked ? "asked" : commits.length > 0 ? "committed" : "no-commits",
      ...(asked ? { asked } : {}),
      start: begun.start,
      ...(begun.reason ? { startReason: begun.reason } : {}),
    };
  } catch (error) {
    return failedRun(params, {
      error,
      agent: wrapped.agent,
      stepModel: run.stepModel,
      startedAt,
      stream: wrapped.stream,
      signals: wrapped.signals,
      tokens: wrapped.tokens(),
      resolvedModel: wrapped.model(),
      begun,
    });
  }
}

interface SendInput {
  params: FixRunParams;
  sandbox: Sandbox;
  agent: AgentProvider;
  run: ExecuteRun;
  idle: { idleTimeoutSeconds?: number };
  begun: { start: RunStart; reason?: string | undefined };
  signals: () => ReturnType<ReturnType<typeof withFailureSignals>["signals"]>;
  resetAgent: () => AgentProvider;
  clock: () => Date;
}

/** Sends the prompt to the agent: continuing a session through the shared resume, otherwise as one plain run. */
async function send(input: SendInput): ReturnType<typeof runAfterAnswer> {
  const { params, sandbox, agent, run, idle, begun } = input;
  const { signal } = params;
  const cont = run.continueSession;
  if (!cont) {
    const result = await sandbox.run({
      agent,
      prompt: run.prompt,
      name: run.name,
      ...(run.resumeSession ? { resumeSession: run.resumeSession } : {}),
      ...(signal ? { signal } : {}),
      ...idle,
    });
    return { result, start: "new" };
  }
  const previousModel = cont.previousModel;
  return runAfterAnswer({
    sandbox,
    agent,
    name: run.name,
    resumePrompt: run.prompt,
    freshPrompt: cont.freshPrompt,
    agentSession: cont.agentSession,
    ...(cont.missingSessionReason !== undefined
      ? { missingSessionReason: cont.missingSessionReason }
      : {}),
    staleReason: cont.staleReason,
    signal,
    idle,
    modelChanged:
      params.provider === "antigravity" &&
      previousModel !== undefined &&
      previousModel !== run.stepModel.model,
    previousModel,
    model: run.stepModel.model,
    signals: input.signals,
    resetAgent: input.resetAgent,
    branchHead: () => branchHead(params),
    now: input.clock,
    onStart: (freshReason) => {
      begun.start = freshReason ? "fresh" : "resumed";
      begun.reason = freshReason;
    },
  });
}

/** The result of a run that threw: why it failed, in the words a record and a reason use. */
async function failedRun(
  params: FixRunParams,
  failed: {
    error: unknown;
    agent: AgentProvider;
    stepModel: DecidedModel;
    startedAt: string;
    stream: { sessionId: () => string | undefined };
    signals: { signals: () => ReturnType<ReturnType<typeof withFailureSignals>["signals"]> };
    tokens: Tokens | undefined;
    resolvedModel: string | undefined;
    begun: { start: RunStart; reason?: string | undefined };
  },
): Promise<AgentRun> {
  const { options, signal } = params;
  const endedAt = options.now?.() ?? new Date();
  const runFailure = await resolveRunFailure({
    error: failed.error,
    provider: failed.agent.name,
    model: failed.stepModel.model,
    aborted: signal?.aborted === true,
    started: true,
    endedAt,
    signals: failed.signals.signals(),
    ...(options.readQuota ? { readQuota: options.readQuota } : {}),
    skipQuota:
      params.provider === "antigravity" &&
      (options.ignoreQuota === true || params.config.minQuotaPercent <= 0),
  });
  return {
    startedAt: failed.startedAt,
    endedAt: endedAt.toISOString(),
    stdout: "",
    sessionId: failed.stream.sessionId(),
    model: failed.stepModel.model,
    ...(failed.stepModel.switchedFrom !== undefined
      ? { switchedFrom: failed.stepModel.switchedFrom }
      : {}),
    commits: [],
    tokens: failed.tokens ?? { ...UNKNOWN_TOKENS },
    resolvedModel: failed.resolvedModel,
    outcome: "failed",
    start: failed.begun.start,
    ...(failed.begun.reason ? { startReason: failed.begun.reason } : {}),
    runFailure,
    failure: signal?.aborted
      ? "The fix was stopped; nothing was pushed."
      : `The fixer failed: ${(failed.error as Error).message}`,
  };
}

function writeRunRecord(
  params: FixRunParams,
  run: AgentRun,
  retro: RetroRecord,
  fixUp?: "check" | "analysis",
): void {
  const { options, ticket, settings, provider, session, staleReason } = params;
  const startReason = runStartReason(run, fixUp === undefined ? staleReason : undefined);
  const record: RunRecord = {
    schemaVersion: RECORD_SCHEMA_VERSION,
    kind: "run",
    session,
    project: basename(options.cwd),
    ticket: ticket.id,
    ticketPath: ticket.path,
    branch: ticket.branch,
    role: "fixer",
    roleHash: hashRoleText(
      new Map(Object.entries(loadRoles(options.rolesDir))).get("fixer")?.text ?? "",
    ),
    provider,
    ...runModelFields({ ...settings, model: run.model }, run.resolvedModel),
    ...(run.switchedFrom !== undefined ? { switchedFrom: run.switchedFrom } : {}),
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    outcome: run.failure ? "failed" : run.outcome,
    ...(run.runFailure ? { failure: run.runFailure } : {}),
    ...(run.asked ? { question: run.asked.number } : {}),
    start: run.start,
    ...(startReason ? { startReason } : {}),
    ...(fixUp === "check" ? { checkFixUp: true } : {}),
    ...(fixUp === "analysis" ? { analysisFixUp: true } : {}),
    ...(run.sessionId ? { agentSession: run.sessionId } : {}),
    tokens: run.tokens,
    commits: run.commits,
    retro,
  };
  appendRecord(options.cwd, record);
}

function runStartReason(run: AgentRun, staleReason: string | undefined): string | undefined {
  return run.startReason ?? (run.start === "new" ? staleReason : undefined);
}

/**
 * The fixer's report: from its reply, and when an entry is missing or the reply can't be read, once more from the
 * same session. The report is `null` when it is still incomplete.
 */
async function reportFrom(
  params: FixRunParams,
  baseAgent: AgentProvider,
  sandbox: Sandbox,
  main: AgentRun,
): Promise<FixReport | null> {
  if (params.labels.length === 0) return {};
  const first = parseFixReport(main.stdout);
  let missing = missingLabels(first.report, params.labels);
  if (missing.length === 0) return first.report;
  if (!main.sessionId || !baseAgent.sessionStorage) return null;
  const name = `fixer-${params.ticket.feature}-${params.ticket.number}-report`;
  const asked = await executeAgent(params, baseAgent, sandbox, {
    prompt: reportRequest(missing, first.problem),
    name,
    stepModel: params.chosenModel,
    resumeSession: main.sessionId,
  });
  // What it commits while answering is the fixer's work too, so the check has to see it.
  main.commits.push(...asked.commits);
  if (asked.failure) return null;
  const merged = { ...first.report, ...parseFixReport(asked.stdout).report };
  missing = missingLabels(merged, params.labels);
  return missing.length === 0 ? merged : null;
}

function writeFindings(
  params: FixRunParams,
  retro: Awaited<ReturnType<typeof runRetro>>,
  startedAt: string,
  changedBranch: boolean,
): void {
  const { options, ticket, session, warn } = params;
  const source = {
    role: "fixer",
    project: basename(options.cwd),
    ticket: ticket.id,
    session,
    startedAt,
  };
  for (const finding of retro.output?.findings ?? []) {
    if (keepsBackLesson(params.config.projectLessons, finding.kind, changedBranch)) continue;
    try {
      writeFinding(finding.kind, finding, source);
    } catch (error) {
      warn(`Could not write the ${finding.kind} "${finding.summary}": ${(error as Error).message}`);
    }
  }
}

const skipReasonFor = (main: AgentRun, report: FixReport | null): string | undefined =>
  main.runFailure?.kind === "limit-reached"
    ? "limit reached"
    : main.failure
      ? "the run failed"
      : main.asked
        ? "the run asked a Question; the retro runs when the work ends"
        : report === null
          ? "the report was incomplete"
          : undefined;

async function runFixUpWithRestart(
  params: FixRunParams,
  active: RoleSandbox,
  input: ExecuteRun,
  kind: "check" | "analysis",
): Promise<AgentRun> {
  const before = branchHead(params);
  const attempt = async (input: ExecuteRun): Promise<AgentRun> => {
    logFixerSwitch(params, input.stepModel);
    const agent = buildFixerAgent(params, input.stepModel.model);
    const run = await executeAgent(params, agent, active.current, input);
    warnOnFixerCommits(params, run.commits);
    const reason =
      run.runFailure?.kind === "limit-reached"
        ? "limit reached"
        : kind === "check"
          ? "the check's fix-up has no retro of its own"
          : ANALYSIS_FIX_UP_NO_RETRO;
    writeRunRecord(params, run, { ...NO_RETRO, reason }, kind);
    return run;
  };
  const run = await attempt(input);
  const retry = await restartFixer(params, active, { before, input, run, keepCommits: false });
  return retry ? attempt(retry) : run;
}

async function runCheckFixUp(
  params: FixRunParams,
  active: RoleSandbox,
  main: AgentRun,
  prompt: string,
): Promise<{ fixUp: FixUpRun; failure?: string }> {
  const decision = await chooseFixerStepModel(params);
  if (!decision.ok) {
    return { fixUp: { stopped: true, commits: [] }, failure: decision.low.reason };
  }
  const stepModel = decidedOf(decision);
  const name = `fixer-${params.ticket.feature}-${params.ticket.number}`;
  const run = await runFixUpWithRestart(
    params,
    active,
    {
      prompt,
      name,
      stepModel,
      continueSession: {
        freshPrompt: prompt,
        agentSession: main.sessionId,
        previousModel: main.model,
        missingSessionReason: "no agent session was captured for the fixer",
      },
    },
    "check",
  );
  main.sessionId = run.start === "fresh" ? run.sessionId : (run.sessionId ?? main.sessionId);
  main.model = run.model;
  const failure =
    run.failure ??
    (run.asked
      ? "The fixer asked a Question while fixing the check, and a fix can't take Questions yet."
      : undefined);
  return {
    fixUp: { stopped: failure !== undefined, commits: run.commits },
    ...(failure !== undefined ? { failure } : {}),
  };
}

/** The project's check for the fixer's commits, with its one fix-up by the fixer. */
async function checkFixerCommits(
  params: FixRunParams,
  active: RoleSandbox,
  main: AgentRun,
): Promise<FixChecks> {
  const { options, config, ticket, signal } = params;
  if (!config.check) return { check: "none" };
  if (
    main.commits.length === 0 &&
    !params.checkFailed &&
    !hasFixCommits(params) &&
    !needsAnalysisAfterRefusal(params)
  )
    return { check: "not-run" };
  let fixUpFailure: string | undefined;
  const runFixUp = async (prompt: string): Promise<FixUpRun> => {
    const ran = await runCheckFixUp(params, active, main, prompt);
    fixUpFailure = ran.failure;
    return ran.fixUp;
  };
  const result = await runCheckWithFixUp({
    sandbox: { exec: (command, controls) => active.current.exec(command, controls) },
    commands: config.check,
    ticket,
    live: params.live,
    log: params.log,
    ...(options.checkTimeoutSeconds !== undefined
      ? { checkTimeoutSeconds: options.checkTimeoutSeconds }
      : {}),
    ...(signal ? { signal } : {}),
    runFixUp,
  });
  const record = result.record;
  if (fixUpFailure) return { failure: fixUpFailure, check: "failed", checkRecord: record };
  return {
    check: result.passed ? (record.outcome === "fixed" ? "fixed" : "passed") : "failed",
    checkRecord: record,
  };
}

function branchHead(params: FixRunParams): string {
  return git(params.options.cwd, "rev-parse", `refs/heads/${params.ticket.branch}`);
}

function hasFixCommits(params: FixRunParams): boolean {
  return params.config.analysis !== undefined && branchHead(params) !== params.before;
}

function needsAnalysisAfterRefusal(params: FixRunParams): boolean {
  return params.refusedCommit !== undefined && branchHead(params) !== params.refusedCommit;
}

/** Restore the status before checking the revision that the resumed fix will publish. */
function restoreAnalyzedStatus(params: FixRunParams, sandbox: Sandbox): void {
  const { config, restoreStatus, ticket } = params;
  if (config.analysis === undefined || !restoreStatus) return;
  if (statusOnBranch(params.options.cwd, ticket.branch, ticket) === restoreStatus) return;
  commitStatusInWorktree(
    sandbox.worktreePath,
    ticket,
    restoreStatus,
    `Restore the status of ${ticket.id} to ${restoreStatus} after the fixer's Question`,
  );
}

function analyzeFix(
  params: FixRunParams,
  analysis: NonNullable<Config["analysis"]>,
  commit: string,
): Promise<AnalysisResult> {
  const { options, config, ticket, baseBranch, log, warn, live, signal, packageCache } = params;
  return runProjectAnalysis({
    cwd: options.cwd,
    config: { ...config, analysis },
    branch: ticket.branch,
    baseBranch,
    ticketPath: ticket.path,
    commit,
    log,
    warn,
    live,
    sandbox: options.sandbox,
    packageCache,
    ...(signal ? { signal } : {}),
    ...(options.checkTimeoutSeconds === undefined
      ? {}
      : { timeoutMs: options.checkTimeoutSeconds * 1000 }),
  });
}

type FixChecks = Omit<FixerRun, "after" | "report">;

interface AnalysisFixState {
  analysis: NonNullable<Config["analysis"]>;
  checked: FixChecks;
  attempts: AnalysisResult[];
  checks: CheckAttempt[];
  used: number;
  session: string | undefined;
  sessionModel: string;
}

async function recheckFix(
  params: FixRunParams,
  sandbox: Sandbox,
  checks: CheckAttempt[],
): Promise<void> {
  const { config, options, ticket, signal, log, live } = params;
  if (!config.check) return;
  checks.push(
    await runProjectCheck({
      sandbox,
      commands: config.check,
      ticketPath: ticket.path,
      live,
      log,
      ...(signal ? { signal } : {}),
      ...(options.checkTimeoutSeconds === undefined
        ? {}
        : { checkTimeoutSeconds: options.checkTimeoutSeconds }),
    }),
  );
}

function analysisRepairPrompt(
  params: FixRunParams,
  state: AnalysisFixState,
  failedCheck: CheckAttempt | undefined,
): string | undefined {
  const last = state.attempts.at(-1);
  if (last?.outcome !== "refused" || state.used >= MAX_ANALYSIS_FIX_UPS || params.signal?.aborted)
    return undefined;
  return failedCheck
    ? buildCheckFixUpPrompt(params.ticket, failingCommands(failedCheck))
    : buildAnalysisFixUpPrompt(params.ticket, last);
}

function latestCheckFailure(state: AnalysisFixState): CheckAttempt | undefined {
  const latest = state.checks.at(-1);
  return latest && !attemptPassed(latest) ? latest : undefined;
}

async function runAnalysisFixUp(
  params: FixRunParams,
  active: RoleSandbox,
  state: AnalysisFixState,
  prompt: string,
): Promise<{ ok: true; run: AgentRun } | { ok: false; reason: string }> {
  const decision = await chooseFixerStepModel(params);
  if (!decision.ok) return { ok: false, reason: decision.low.reason };
  const stepModel = decidedOf(decision);
  const run = await runFixUpWithRestart(
    params,
    active,
    {
      prompt,
      name: `fixer-${params.ticket.feature}-${params.ticket.number}`,
      stepModel,
      continueSession: {
        freshPrompt: prompt,
        agentSession: state.session,
        previousModel: state.sessionModel,
        missingSessionReason: "no agent session was captured for the fixer",
      },
    },
    "analysis",
  );
  state.used++;
  return { ok: true, run };
}

/** Returns the result when publication can proceed or the fixer has to stop. */
async function analysisFixStep(
  params: FixRunParams,
  active: RoleSandbox,
  state: AnalysisFixState,
  canRepair: boolean,
): Promise<FixChecks | undefined> {
  const commit = branchHead(params);
  const failedCheck = latestCheckFailure(state);
  if (!failedCheck && state.attempts.at(-1)?.commit !== commit) {
    state.attempts.push(await analyzeFix(params, state.analysis, commit));
  }
  const outcome = fixCheckResults(state.checked, state.checks, state.attempts);
  if (!canRepair) return outcome;
  const prompt = analysisRepairPrompt(params, state, failedCheck);
  if (prompt === undefined) return outcome;
  const ran = await runAnalysisFixUp(params, active, state, prompt);
  if (!ran.ok) return { ...outcome, failure: ran.reason };
  const { run } = ran;
  if (run.failure) return { ...outcome, failure: run.failure };
  if (run.asked) return { ...outcome, asked: run.asked, analysisFixUpsUsed: state.used };
  state.session = run.start === "fresh" ? run.sessionId : (run.sessionId ?? state.session);
  state.sessionModel = run.model;
  if (branchHead(params) === commit) return undefined;
  restoreAnalyzedStatus(params, active.current);
  await recheckFix(params, active.current, state.checks);
  return undefined;
}

/** After Analysis has started, any further check failures use its remaining fix-up budget. */
async function analyzeFixerCommits(
  params: FixRunParams,
  active: RoleSandbox,
  main: AgentRun,
  checked: FixChecks,
  committed: boolean,
): Promise<FixChecks> {
  const { config, signal } = params;
  if (
    config.analysis === undefined ||
    checked.failure ||
    checked.check === "failed" ||
    signal?.aborted
  )
    return checked;
  const progress = params.resume?.analysisProgress;
  if (!committed && !progress && !needsAnalysisAfterRefusal(params)) return checked;
  const state = analysisFixState(config.analysis, checked, main.sessionId, main.model, progress);
  if (progress) await recheckFix(params, active.current, state.checks);
  let outcome: FixChecks | undefined;
  do {
    outcome = await analysisFixStep(params, active, state, committed);
  } while (outcome === undefined);
  return outcome;
}

function analysisFixState(
  analysis: NonNullable<Config["analysis"]>,
  checked: FixChecks,
  session: string | undefined,
  sessionModel: string,
  progress: FixResume["analysisProgress"],
): AnalysisFixState {
  return {
    checked,
    analysis,
    attempts: [...(progress?.record.attempts ?? [])],
    checks: [...(checked.checkRecord?.attempts ?? [])],
    used: progress?.used ?? 0,
    session,
    sessionModel,
  };
}

function fixCheckResults(
  checked: FixChecks,
  attempts: readonly CheckAttempt[],
  analysisAttempts: readonly AnalysisResult[],
): FixChecks {
  const analysis = buildAnalysisRecord(analysisAttempts);
  if (attempts.length === 0) return { ...checked, analysis };
  const checkRecord = buildCheckRecord(attempts);
  return { check: checkRecord.outcome, checkRecord, analysis };
}

/** Why the fix ends before its check, when it does. */
function endingFailure(
  params: FixRunParams,
  main: AgentRun,
  report: FixReport | null,
): string | undefined {
  if (main.failure) return main.failure;
  if (params.signal?.aborted) return "The fix was stopped; nothing was pushed.";
  if (report === null) {
    return `The fixer's report is still incomplete after asking once (it needs an entry for ${params.labels.join(", ")}); nothing was pushed.`;
  }
  return undefined;
}

function freshFixContext(params: FixRunParams, resume: FixResume): string {
  const failedCheck = resume.analysisProgress?.checkRecord?.attempts.at(-1);
  if (failedCheck) return buildCheckFixUpPrompt(params.ticket, failingCommands(failedCheck));
  const findings = resume.analysisProgress?.record.attempts.at(-1);
  return findings ? buildAnalysisFixUpPrompt(params.ticket, findings) : fixerPrompt(params);
}

/** The fixer's first run, with the Question and its context when starting fresh after an answer. */
function mainRun(params: FixRunParams, name: string): ExecuteRun {
  const { resume } = params;
  if (!resume) return { prompt: fixerPrompt(params), name, stepModel: params.chosenModel };
  const answer = resume.analysisProgress
    ? buildAnalysisAnswerPrompt(params.ticket, resume.question.number)
    : answerPrompt(params, resume);
  const glossaryInSandbox = glossarySandboxPath(params.config.sandbox, params.glossary);
  return {
    prompt: withGlossaryContext(answer, glossaryInSandbox),
    name,
    stepModel: params.chosenModel,
    continueSession: {
      freshPrompt: [freshFixContext(params, resume), questionAndAnswer(resume), answer].join(
        "\n\n",
      ),
      agentSession: resume.agentSession,
      previousModel: resume.model,
      staleReason: params.staleReason,
    },
  };
}

/** How the fix ends before its check, when it does: with the Question the fixer asked, or with why it failed. */
function earlyEnd(
  params: FixRunParams,
  main: AgentRun,
  report: FixReport | null,
): Omit<FixerRun, "after"> | undefined {
  if (main.asked && !main.failure) return { asked: main.asked, report: null, check: "not-run" };
  const ending = endingFailure(params, main, report);
  return ending ? { failure: ending, report, check: "not-run" } : undefined;
}

async function runMainAttempt(
  params: FixRunParams,
  sandbox: Sandbox,
  input: ExecuteRun,
): Promise<{ main: AgentRun; report: FixReport | null }> {
  logFixerSwitch(params, input.stepModel);
  const baseAgent = buildFixerAgent(params, input.stepModel.model);
  const main = await executeAgent(params, baseAgent, sandbox, input);
  const progress = params.resume?.analysisProgress;
  const report =
    main.failure || main.asked
      ? null
      : (progress?.report ?? (await reportFrom(params, baseAgent, sandbox, main)));
  const skipReason =
    progress && main.runFailure?.kind !== "limit-reached"
      ? ANALYSIS_FIX_UP_NO_RETRO
      : skipReasonFor(main, report);
  const retro = await runRetro({
    enabled: params.config.retro,
    sandbox,
    agent: baseAgent,
    sessionId: main.sessionId,
    name: input.name,
    ...(params.signal ? { signal: params.signal } : {}),
    promptExtra: retroExtra(
      params.config.projectLessons,
      RETRO_EXTRA,
      params.glossary !== undefined,
    ),
    ...(skipReason ? { skipReason } : {}),
  });
  warnOnRetroCommit(
    params.config.projectLessons,
    params.ticket.branch,
    retro.record.commits,
    params.warn,
  );
  warnOnFixerCommits(params, [...main.commits, ...retro.record.commits]);
  writeFindings(params, retro, main.startedAt, retro.record.commits.length > 0);
  writeRunRecord(params, main, retro.record, progress === undefined ? undefined : "analysis");
  return { main, report };
}

async function runMainAndRetro(
  params: FixRunParams,
  active: RoleSandbox,
): ReturnType<typeof runMainAttempt> {
  const runStartHead = branchHead(params);
  const input = mainRun(params, `fixer-${params.ticket.feature}-${params.ticket.number}`);
  const first = await runMainAttempt(params, active.current, input);
  const retry = await restartFixer(params, active, {
    before: runStartHead,
    input,
    run: first.main,
    keepCommits: true,
  });
  return retry ? runMainAttempt(params, active.current, retry) : first;
}

async function checkAndAnalyze(
  params: FixRunParams,
  active: RoleSandbox,
  main: AgentRun,
): Promise<FixChecks> {
  const committed = hasFixCommits(params);
  restoreAnalyzedStatus(params, active.current);
  const restoredHead = params.config.analysis === undefined ? undefined : branchHead(params);
  const checked =
    params.resume?.analysisProgress === undefined
      ? await checkFixerCommits(params, active, main)
      : ({ check: params.config.check ? "not-run" : "none" } satisfies FixChecks);
  return analyzeFixerCommits(
    params,
    active,
    main,
    checked,
    committed || (restoredHead !== undefined && branchHead(params) !== restoredHead),
  );
}

async function workInSandbox(
  params: FixRunParams,
  active: RoleSandbox,
): Promise<Omit<FixerRun, "after">> {
  const { main, report } = await runMainAndRetro(params, active);
  const early = earlyEnd(params, main, report);
  if (early) {
    const progress = params.resume?.analysisProgress;
    return progress
      ? {
          ...early,
          report: progress.report,
          analysis: progress.record,
          analysisFixUpsUsed: progress.used,
          ...(progress.checkRecord && { checkRecord: progress.checkRecord }),
        }
      : early;
  }
  const analyzed = await checkAndAnalyze(params, active, main);
  const failure =
    analyzed.failure ??
    (params.signal?.aborted ? "The fix was stopped; nothing was pushed." : undefined);
  return {
    report,
    ...analyzed,
    ...(failure ? { failure } : {}),
  };
}

/** Runs the fixer, its retro and the project's check in a Sandcastle sandbox on the ticket branch, and writes the run records. */
export async function runFixer(params: FixRunParams): Promise<FixerRun> {
  const { options, ticket, before } = params;
  let sandbox: RoleSandbox | undefined;
  let outcome: Omit<FixerRun, "after">;
  try {
    sandbox = new RoleSandbox(await openSandbox(params));
    outcome = await workInSandbox(params, sandbox);
  } catch (error) {
    outcome = {
      failure:
        params.config.analysis !== undefined && params.signal?.aborted
          ? "The fix was stopped; nothing was pushed."
          : `The fixer could not run: ${(error as Error).message}`,
      report: null,
      check: "not-run",
    };
  }
  try {
    await sandbox?.close();
  } catch (error) {
    outcome.failure ??= `Could not close the sandbox: ${(error as Error).message}`;
  }
  const after = gitOk(
    options.cwd,
    "rev-parse",
    "--verify",
    "--quiet",
    `refs/heads/${ticket.branch}`,
  )
    ? git(options.cwd, "rev-parse", `refs/heads/${ticket.branch}`)
    : before;
  return { ...outcome, after };
}
