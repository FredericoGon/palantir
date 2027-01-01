import type { AgentProvider, SandboxProvider } from "@ai-hero/sandcastle";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { buildSummary, CHECK_LABEL, failingCommandNames, NOTE_LABEL } from "../core/fix-report.ts";
import { analysisSummaryFromRecord, type AnalysisRecord } from "../core/analysis.ts";
import {
  chooseComments,
  labelComments,
  type ChosenComments,
  type HandledThread,
  type LabelledComment,
  type ReviewComments,
} from "../core/fix-comments.ts";
import type { ClaimHandle } from "../core/claim.ts";
import { resumeProvider } from "../choice.ts";
import type { Config } from "../config.ts";
import { featureOfTicketId } from "../core/feature-branch.ts";
import { loadFeatureConfig, type FeatureConfig } from "./feature-config.ts";
import { analysisEnvPreflight, resolveAnalysisEnv } from "./analysis-env.ts";
import { shortAnalyzedCommit } from "./analysis.ts";
import { git, gitOk } from "../git.ts";
import { ghPublisher, type OpenPullRequest, type Publisher } from "../publisher.ts";
import {
  appendRecord,
  lastTicketRecords,
  RECORD_SCHEMA_VERSION,
  RECORDS_DIR,
  type FixCommentRecord,
  type FixRecord,
  type StartedBy,
} from "../records.ts";
import type { AgentSettings, ProviderName } from "../roles.ts";
import {
  checkProvider,
  matchingFirstRoleModel,
  ownInterrupts,
  toChosenModel,
  type ChosenModel,
} from "../session.ts";
import { StatusWriter, type WatchSection } from "../status.ts";
import { resumeFor, statusOnBranch, type Ticket } from "../tickets.ts";
import {
  branchRefusal,
  findFixableTicket,
  fixerSettings,
  fixProvider,
  normalizeNote,
  nothingToFixRefusal,
  openQuestionRefusal,
  quotaRefusal,
} from "./fix-refusals.ts";
import { checkDocker, type DockerRunner } from "./docker-ready.ts";
import { checkDockerGlossary, checkGlossary } from "./glossary.ts";
import { latestFixFailures } from "./fix-check.ts";
import { askedFix, earlierFixes, type AskedFix, type EarlierFixes } from "./fix-handled.ts";
import { runFixer, type FixerRun, type FixResume, type FixRunParams } from "./fix-run.ts";
import { prepareSessionPackageCache } from "./package-cache-fill.ts";
import { packageCacheWarningScope } from "./ready-sandbox.ts";
import { backUpCommits } from "./branches.ts";
import {
  commitStatus,
  isSandcastleWorktree,
  restoreBranch,
  updateLocalBranch,
  worktrees,
} from "./pull-request-branch.ts";
import { underClaim } from "./project-claim.ts";
import { holdCodexForWork, releaseIfThrows, type CodexHoldHandle } from "./codex-hold.ts";
import type { QuotaReader } from "./run-failure.ts";

export { readNote } from "./fix-refusals.ts";

export interface FixOptions {
  /** The project's root directory. */
  cwd: string;
  /** `<feature>/<NN>` */
  ticket: string;
  /** The developer's note; an empty or whitespace-only one counts as none. */
  note?: string | undefined;
  /** `--ignore-quota`: skip the quota check before starting the fixer. */
  ignoreQuota?: boolean | undefined;
  /** What started the fix, as its ticket record says; `fix` when absent. `answer`, `run` and `watch` resume a fixer's Question. */
  startedBy?: StartedBy | undefined;
  /** The caller has already chosen the fixer's model before handing over, as `answer`, `run` and a watch do before they resume. */
  firstRoleModel?: ChosenModel | undefined;
  /** Why a provider cannot run now, or undefined; replaces the real check of `agy` and the sign-in, for tests. */
  providerRefusal?: ((provider: ProviderName) => string | undefined) | undefined;
  /** Runs `docker` for the Docker check before an agent starts; for tests. */
  dockerRunner?: DockerRunner | undefined;
  /** The claim the caller already holds for this fix; without it, and without `watch`, the fix takes its own. */
  claim?: ClaimHandle | undefined;
  /** The Codex hold the caller already took for this fix (an answer continuing it); the fix then takes none. */
  codexHold?: CodexHoldHandle | undefined;
  watch?: WatchSection | undefined;
  /** Ends the fix as a stopped one when aborted; a caller that has none gets Ctrl-C. */
  signal?: AbortSignal | undefined;
  /** Stops a cache fill on the first Ctrl-C when a run or watch is carrying on the fix. */
  stopBeforeTicketSignal?: AbortSignal | undefined;
  log?: ((line: string) => void) | undefined;
  warn?: ((line: string) => void) | undefined;
  publisher?: Publisher | undefined;
  statusRefreshMs?: number | undefined;
  /** Overrides, for tests: the agent the fixer runs with, the sandbox and the folder of role files. */
  agent?: ((role: string, settings: AgentSettings) => AgentProvider) | undefined;
  sandbox?: SandboxProvider | undefined;
  rolesDir?: string | undefined;
  now?: (() => Date) | undefined;
  readQuota?: QuotaReader | undefined;
  idleTimeoutSeconds?: number | undefined;
  checkTimeoutSeconds?: number | undefined;
}

export interface FixResult {
  ticket: string;
  outcome: "fixed" | "check-failed" | "not-fixed" | "asked";
  pullRequest: string;
  /** The Question the fixer asked, when the outcome is `asked`: it is committed on the local branch and nothing is pushed. */
  question?: { number: number; text: string };
  /** Why the ticket was not fixed, when the outcome is `not-fixed`. */
  reason?: string;
  /** Where the commits of an unsuccessful fix were kept; null when it had made none. */
  failedRef?: string | null;
  /** What went wrong after the push, the fix having happened all the same, or while keeping an unsuccessful fix's commits. */
  warnings: string[];
}

/**
 * Fixes a ticket's open pull request: runs the fixer on the ticket branch with the developer's comments and note, then its retro
 * and the project's check, pushes and posts one summary comment. Refuses, starting nothing and writing no record, when
 * there is nothing to fix or the branch isn't in a state to be changed. Anything after that is recorded as `fixed` or
 * `not-fixed`.
 */
export async function fix(options: FixOptions): Promise<FixResult> {
  const log = options.log ?? console.log;
  const { cwd } = options;
  const delegated = options.claim !== undefined || options.watch !== undefined;
  const loaded = loadFeatureConfig(cwd, {
    rolesDir: options.rolesDir,
    named: featureOfTicketId(options.ticket),
    branch: options.watch?.featureBranch,
    preflight: delegated ? resolveAnalysisEnv : analysisEnvPreflight(options.warn),
  });
  const base = join(cwd, RECORDS_DIR, "base");
  const checkout = options.watch !== undefined && existsSync(base) ? base : cwd;
  const ticket = findFixableTicket(cwd, loaded.config, options.ticket, checkout);
  return underClaim(cwd, "fix", log, delegated, () => fixClaimed(options, loaded, ticket));
}

/** What a refused fix found: everything the run needs. */
interface Ready {
  pr: OpenPullRequest;
  provider: ProviderName;
  settings: AgentSettings;
  chosenModel: ChosenModel;
  staleReason: string | undefined;
  /** The comments to send, labelled in order. */
  comments: LabelledComment[];
  /** The open threads whose comments by the account were all handled before. */
  handledThreads: HandledThread[];
  /** Whether the latest fix of any of these comments ended `check-failed`. */
  earlierCheckFailed: boolean;
  /** Resolved host path of the shared glossary, when configured. */
  glossary?: string;
  /** Set when the fix carries on after its own Question. */
  resume?: Resuming;
  /** The Codex hold this fix took, released when the fix ends; unset when it runs on another provider or the caller holds it. */
  codexHold?: CodexHoldHandle | undefined;
}

/** A fixer's answered Question and what it saved: the fix carries on with these. */
export interface Resuming {
  saved: AskedFix;
  answer: string;
  agentSession: string | undefined;
  provider: string | undefined;
  model: string | undefined;
}

/** The fixer's answered Question on the local branch, with what its fix saved; undefined when there is none to resume. */
export function resumingOf(cwd: string, ticket: Ticket): Resuming | undefined {
  const asker = resumeFor(cwd, cwd, ticket);
  if (asker?.role !== "fixer") return undefined;
  const saved = askedFix(cwd, ticket.id);
  if (saved?.question.number !== asker.question) return undefined;
  return {
    saved,
    answer: asker.answer,
    agentSession: asker.agentSession,
    provider: asker.provider,
    model: asker.model,
  };
}

/** Whether `origin` answers and has no such branch: only then is a remote-tracking ref of it stale. */
function remoteHasNoBranch(cwd: string, branch: string): boolean {
  try {
    return git(cwd, "ls-remote", "--heads", "origin", branch) === "";
  } catch {
    return false;
  }
}

export async function pullRequestOf(
  options: Pick<FixOptions, "cwd" | "publisher">,
  ticket: Ticket,
  base: string,
): Promise<OpenPullRequest | null> {
  const { cwd } = options;
  try {
    git(cwd, "fetch", "--quiet", "origin", base);
  } catch (error) {
    throw new Error(`Cannot fetch ${base} from origin: ${(error as Error).message}`, {
      cause: error,
    });
  }
  const fetched = gitOk(
    cwd,
    "fetch",
    "--quiet",
    "origin",
    `+refs/heads/${ticket.branch}:refs/remotes/origin/${ticket.branch}`,
  );
  // A branch deleted on origin leaves its remote-tracking ref behind; it would pass for a branch that is still there.
  if (!fetched && remoteHasNoBranch(cwd, ticket.branch)) {
    gitOk(cwd, "update-ref", "-d", `refs/remotes/origin/${ticket.branch}`);
  }
  try {
    return await (options.publisher ?? ghPublisher).findOpenPullRequest({
      cwd,
      branch: ticket.branch,
    });
  } catch (error) {
    throw new Error(
      `Cannot look up the pull request of ${ticket.branch}: ${(error as Error).message}`,
      { cause: error },
    );
  }
}

/**
 * Reads the pull request's comments and chooses among them, for a fix and for `--list` alike. A failing read throws
 * with `gh`'s message, also when there is a note.
 */
export async function readAndChoose(
  options: Pick<FixOptions, "cwd" | "publisher">,
  ticket: Ticket,
  pr: OpenPullRequest,
): Promise<{ read: ReviewComments; chosen: ChosenComments; earlier: EarlierFixes }> {
  const { cwd } = options;
  let read: ReviewComments;
  try {
    read = await (options.publisher ?? ghPublisher).readReviewComments({ cwd, number: pr.number });
  } catch (error) {
    throw new Error(`Cannot read the comments of ${pr.url}: ${(error as Error).message}`, {
      cause: error,
    });
  }
  const earlier = earlierFixes(cwd, ticket.id);
  return { read, chosen: chooseComments(read, earlier.handled), earlier };
}

/** The developer's comments on the pull request, chosen and labelled. */
async function chooseFor(
  options: FixOptions,
  ticket: Ticket,
  pr: OpenPullRequest,
): Promise<Pick<Ready, "comments" | "handledThreads" | "earlierCheckFailed">> {
  const { read, chosen, earlier } = await readAndChoose(options, ticket, pr);
  const comments = labelComments(chosen.send, read);
  return {
    comments,
    handledThreads: [...chosen.handledThreads],
    earlierCheckFailed: comments.some((c) => earlier.checkFailed.has(c.id)),
  };
}

/** What a fix is given: the saved comments of a resumed one, or the pull request's own, which can leave nothing to fix. */
async function commentsFor(
  options: FixOptions,
  ticket: Ticket,
  pr: OpenPullRequest,
  note: string | null,
  resume: Resuming | undefined,
): Promise<Pick<Ready, "comments" | "handledThreads" | "earlierCheckFailed">> {
  if (resume) {
    const { saved } = resume;
    return {
      comments: saved.comments,
      handledThreads: saved.handledThreads,
      earlierCheckFailed: saved.earlierCheckFailed,
    };
  }
  const chosen = await chooseFor(options, ticket, pr);
  const refusal = nothingToFixRefusal(options.cwd, ticket, note, chosen.comments.length);
  if (refusal) throw new Error(refusal);
  return chosen;
}

/** The provider a fix runs on: the one that asked, for a fix that carries on after its Question, or the ticket's. */
export function providerFor(
  cwd: string,
  config: Config,
  ticket: Ticket,
  resume: Resuming | undefined,
): { provider: ProviderName; staleReason?: string } {
  if (!resume) return fixProvider(cwd, config, ticket);
  const { provider } = resume;
  return resumeProvider(config.providers, provider === undefined ? undefined : { provider });
}

type RunsOn = Pick<Ready, "provider" | "settings" | "staleReason">;

/** Refusal 7, first part: the provider the fix runs on has a fixer model and can run. Returns what the run needs of it. */
function refuseProvider(
  options: FixOptions,
  config: Config,
  ticket: Ticket,
  resume: Resuming | undefined,
): RunsOn {
  const { provider, staleReason } = providerFor(options.cwd, config, ticket, resume);
  const settings = fixerSettings(config, provider);
  if (typeof settings === "string") throw new Error(settings);
  checkProvider(options, config, provider);
  return { provider, settings, staleReason };
}

/** Refusal 7, second part: the provider has quota for the fixer's model, unless the caller chose it already. */
async function refuseQuota(
  options: FixOptions,
  config: Config,
  runsOn: RunsOn,
): Promise<ChosenModel> {
  const handedOver = matchingFirstRoleModel(options.firstRoleModel, "fixer", runsOn.provider);
  if (handedOver !== undefined) return handedOver;
  const decision = await quotaRefusal({
    cwd: options.cwd,
    config,
    provider: runsOn.provider,
    model: runsOn.settings.model,
    secondModel: runsOn.settings.secondModel,
    ignoreQuota: options.ignoreQuota === true,
    now: options.now ? options.now() : new Date(),
    readQuota: options.readQuota,
    signal: options.signal,
  });
  if (!decision.ok) throw new Error(decision.low.reason);
  return toChosenModel("fixer", runsOn.provider, decision);
}

/**
 * Refusals 2 to 7, in order, all before a sandbox is made. Throws the first. A fix that carries on after its Question
 * skips refusal 2, allows the fixer's own unpushed commits in refusal 4, and skips 6: it has its saved comments and note.
 */
async function refuseOrPrepare(
  options: FixOptions,
  config: Config,
  ticket: Ticket,
  note: string | null,
): Promise<Ready> {
  const { cwd } = options;
  const resume = resumingOf(cwd, ticket);
  if (resume && note !== null) {
    throw new Error(
      `${ticket.id} has an answered Question, which \`isengard fix\` resumes with the comments and note saved before it. Run it without --note.`,
    );
  }
  const pr = await pullRequestOf(options, ticket, config.baseBranch);
  const early =
    (resume ? undefined : openQuestionRefusal(cwd, ticket)) ??
    branchRefusal(cwd, ticket, pr, resume !== undefined);
  if (early || !pr) throw new Error(early);
  const chosen = await commentsFor(options, ticket, pr, note, resume);
  const runsOn = refuseProvider(options, config, ticket, resume);
  // Codex is held from before the quota check until the fixer, its retro and the check's fix-up are done.
  const codexHold = await holdCodexForWork({
    cwd,
    ticket: ticket.id,
    provider: runsOn.provider,
    held: options.codexHold,
    now: options.now,
  });
  return releaseIfThrows(codexHold, async () => {
    const chosenModel = await refuseQuota(options, config, runsOn);
    const glossary = checkGlossary(cwd, config.glossary);
    await checkDocker(options, config, [runsOn.provider]);
    await checkDockerGlossary(options, config, glossary);
    return {
      pr,
      ...runsOn,
      chosenModel,
      ...chosen,
      ...(glossary !== undefined ? { glossary } : {}),
      ...(resume ? { resume } : {}),
      codexHold,
    };
  });
}

/** Pushes the fix to its branch without forcing it. Returns why when the push was rejected. */
function pushBranch(cwd: string, branch: string, commit?: string): string | undefined {
  try {
    git(
      cwd,
      "push",
      "--quiet",
      "origin",
      `${commit ?? `refs/heads/${branch}`}:refs/heads/${branch}`,
    );
    return undefined;
  } catch (error) {
    return `Pushing ${branch} was rejected: ${(error as Error).message}`;
  }
}

/** Posts the summary comment. A failure is a warning: the push has happened, so the fix has too. */
async function postSummary(params: {
  options: FixOptions;
  pr: OpenPullRequest;
  summary: string;
  log: (line: string) => void;
  warn: (line: string) => void;
}): Promise<{ url: string | null; warning?: string }> {
  const { options, pr, summary } = params;
  try {
    const url: unknown = await (options.publisher ?? ghPublisher).commentOnPullRequest({
      cwd: options.cwd,
      number: pr.number,
      body: summary,
    });
    return { url: typeof url === "string" ? url : null };
  } catch (error) {
    const warning = `Could not comment on the pull request: ${(error as Error).message}`;
    params.warn(`Warning: ${warning}`);
    params.log(`The summary comment that could not be posted:\n${summary}`);
    return { url: null, warning };
  }
}

interface Ended {
  outcome: FixResult["outcome"];
  reason?: string;
  /** Where the commits of an unsuccessful fix were kept; null when it had made none. Absent on a successful fix. */
  failedRef?: string | null;
  /** The Question the fixer asked, when the outcome is `asked`. */
  question?: { number: number; text: string; role: string; analysisFixUpsUsed?: number };
  summaryComment: string | null;
  warnings: string[];
}

/**
 * Puts the branch back where the fix started: the commits beyond that commit are first kept in a failed-branch ref
 * (ADR 0015), whose name is returned, then the local branch is reset and the Sandcastle worktree removed. The branch
 * itself stays, since it has an open pull request. Commits that couldn't be kept give a warning naming the last one,
 * which git still holds for a while.
 */
function putBack(
  cwd: string,
  branch: string,
  before: string,
  at: Date,
): { failedRef: string | null; warnings: string[] } {
  const head = git(cwd, "rev-parse", `refs/heads/${branch}`);
  const failedRef = backUpCommits(cwd, branch, before, at) ?? null;
  restoreBranch(cwd, branch, before);
  const lost = failedRef === null && head !== before;
  return {
    failedRef,
    warnings: lost
      ? [`The fix's commits could not be kept in a ref; the last one is ${head}.`]
      : [],
  };
}

/**
 * A warning when the fixer left uncommitted changes: Sandcastle then keeps its worktree. The check saw those changes
 * but the pull request doesn't have them, so a check that passed says nothing certain about the branch.
 */
function uncommittedWarning(cwd: string, branch: string): string | undefined {
  const left = worktrees(cwd).find(
    (w) =>
      w.branch === branch &&
      isSandcastleWorktree(w.path) &&
      git(w.path, "status", "--porcelain") !== "",
  );
  return left
    ? `The fixer left uncommitted changes in ${left.path}; the check saw them but the pull request doesn't have them.`
    : undefined;
}

/** Changes the pull request's draft state after the push and the comment; a failure is a warning, never a different outcome. */
async function settleDraft(params: {
  options: FixOptions;
  pr: OpenPullRequest;
  ticket: Ticket;
  checkFailed: boolean;
  /** Whether the fixer left uncommitted changes, so that a passing check doesn't vouch for the branch. */
  uncommitted: boolean;
  warn: (line: string) => void;
}): Promise<string | undefined> {
  const { options, pr, ticket } = params;
  const publisher = options.publisher ?? ghPublisher;
  const request = { cwd: options.cwd, number: pr.number };
  try {
    if (params.checkFailed) {
      if (!pr.draft) await publisher.convertToDraft(request);
    } else if (
      pr.draft &&
      !params.uncommitted &&
      statusOnBranch(options.cwd, `refs/heads/${ticket.branch}`, ticket) === "done"
    ) {
      await publisher.markPullRequestReady(request);
    }
    return undefined;
  } catch (error) {
    const warning = `Could not change the pull request's draft state: ${(error as Error).message}`;
    params.warn(`Warning: ${warning}`);
    return warning;
  }
}

/** After the fixer's Question the status is the answer's; puts back the one origin's branch has. Returns why it couldn't. */
function restoreOriginStatus(params: {
  options: FixOptions;
  ticket: Ticket;
  restoreStatus?: string;
}): string | undefined {
  const { cwd } = params.options;
  const { ticket, restoreStatus } = params;
  // Empty when origin's ticket has no status: then there is none to put back.
  if (restoreStatus === undefined || restoreStatus === "") return undefined;
  if (statusOnBranch(cwd, `refs/heads/${ticket.branch}`, ticket) === restoreStatus)
    return undefined;
  try {
    commitStatus(
      cwd,
      ticket,
      restoreStatus,
      `Restore the status of ${ticket.id} to ${restoreStatus} after the fixer's Question`,
    );
    return undefined;
  } catch (error) {
    return (error as Error).message;
  }
}

/** What happens once the fixer has run: nothing is pushed unless it succeeded; then the push, the comment, the draft state. */
async function conclude(params: {
  options: FixOptions;
  sandbox: string;
  pr: OpenPullRequest;
  ticket: Ticket;
  note: string | null;
  labels: readonly string[];
  comments: readonly LabelledComment[];
  /** The ticket branch's commit the fix started from; a resumed fix keeps the asking fix's. */
  before: string;
  /** The status the ticket has on origin's branch, to put back after the fixer's Question; set when the fix is a resumed one. */
  restoreStatus?: string;
  refusedCommit: string | undefined;
  ran: FixerRun;
  log: (line: string) => void;
  warn: (line: string) => void;
}): Promise<Ended> {
  const { options, ticket, ran, before } = params;
  const { cwd } = options;
  const notFixed = (reason: string): Ended => {
    const kept = putBack(cwd, ticket.branch, before, options.now?.() ?? new Date());
    return { outcome: "not-fixed", reason, summaryComment: null, ...kept };
  };
  if (ran.asked) return askedEnding(ran.asked, ran.analysisFixUpsUsed);
  if (ran.failure || ran.report === null)
    return notFixed(ran.failure ?? "The fixer gave no report; nothing was pushed.");
  // Read before the status restore, which removes a Sandcastle worktree that still holds the fixer's uncommitted changes.
  const uncommitted = uncommittedWarning(cwd, ticket.branch);
  const restored = restoreOriginStatus(params);
  if (restored) return notFixed(restored);
  if (params.restoreStatus !== undefined || ran.after !== params.pr.head) {
    const rejected = pushBranch(cwd, ticket.branch, ran.analysis ? ran.after : undefined);
    if (rejected) return notFixed(rejected);
  }
  return publishFixSummary(params, uncommitted);
}

function askedEnding(asked: NonNullable<FixerRun["asked"]>, used: number | undefined): Ended {
  const { number, text } = asked;
  return {
    outcome: "asked",
    question: {
      number,
      text,
      role: "fixer",
      ...(used === undefined ? {} : { analysisFixUpsUsed: used }),
    },
    summaryComment: null,
    warnings: [],
  };
}

async function publishFixSummary(
  params: Parameters<typeof conclude>[0],
  uncommitted: string | undefined,
): Promise<Ended> {
  const { options, ticket, ran } = params;
  const summary = fixSummary(params);
  const posted = await postSummary({
    options,
    pr: params.pr,
    summary,
    log: params.log,
    warn: params.warn,
  });
  if (uncommitted) params.warn(`Warning: ${uncommitted}`);
  const analysisRefused =
    ran.analysis === undefined
      ? params.refusedCommit !== undefined
      : ran.analysis.outcome === "refused";
  const checkFailed = ran.check === "failed" || analysisRefused;
  const draftWarning = await settleDraft({
    options,
    pr: params.pr,
    ticket,
    checkFailed,
    uncommitted: uncommitted !== undefined,
    warn: params.warn,
  });
  return {
    outcome: checkFailed ? "check-failed" : "fixed",
    summaryComment: posted.url,
    warnings: [posted.warning, uncommitted, draftWarning].filter((w) => w !== undefined),
  };
}

function fixSummary(params: Parameters<typeof conclude>[0]): string {
  const { ran } = params;
  const analysis = ran.check === "failed" ? undefined : ran.analysis;
  return buildSummary({
    report: ran.report ?? {},
    labels: params.labels,
    note: params.note,
    check: ran.check,
    sandbox: params.options.sandbox?.name ?? params.sandbox,
    failing: failingCommandNames(ran.checkRecord),
    commentUrls: new Map(params.comments.map((c) => [c.label, c.url])),
    analysis: analysis
      ? analysisSummaryFromRecord(analysis, shortAnalyzedCommit(params.options.cwd, analysis))
      : undefined,
  });
}

/** The ticket file's blob id on the base ref, or null when it can't be read. */
function blobOnBase(cwd: string, base: string, ticket: Ticket): string | null {
  try {
    return git(cwd, "rev-parse", `origin/${base}:${ticket.path}`);
  } catch {
    return null;
  }
}

/** The comment as the record keeps it; with its text too when the fix asked a Question, so that a fresh session after the answer can have it. */
function commentRecord(c: LabelledComment, withText: boolean): FixCommentRecord {
  const own = { label: c.label, id: c.id, kind: c.kind, path: c.path, line: c.line, url: c.url };
  return withText ? { ...own, body: c.body, outdated: c.outdated, diffHunk: c.diffHunk } : own;
}

/** What a fix that asks a Question saves besides its comments, for the resume. */
function savedInputs(
  ready: Ready,
  checkFailed: boolean,
): Pick<FixRecord, "handledThreads" | "earlierCheckFailed" | "checkFailed"> {
  return {
    handledThreads: ready.handledThreads.map((t) => ({
      id: t.id,
      path: t.path,
      line: t.line,
      outdated: t.outdated,
      comments: t.comments.map((c) => ({ id: c.id, body: c.body, url: c.url })),
    })),
    earlierCheckFailed: ready.earlierCheckFailed,
    checkFailed,
  };
}

/** The ticket record of the fix: what it did, and the note, which stays in the local records. */
function writeTicketRecord(params: {
  options: FixOptions;
  ticket: Ticket;
  pr: OpenPullRequest;
  session: string;
  startedAt: string;
  ticketBlob: string | null;
  before: string;
  note: string | null;
  comments: readonly LabelledComment[];
  ran: FixerRun;
  ended: Ended;
  ready: Ready;
  startedBy: StartedBy;
  checkFailed: boolean;
  refusedAnalysis: AnalysisRecord | undefined;
}): void {
  const { options, ticket, pr, ran, ended } = params;
  const asked = ended.outcome === "asked";
  const commit =
    ended.outcome === "fixed" || ended.outcome === "check-failed"
      ? git(options.cwd, "rev-parse", `refs/heads/${ticket.branch}`)
      : undefined;
  const analysis = ran.analysis ?? unchangedAnalysisRefusal(params.refusedAnalysis, commit);
  const fix: FixRecord = {
    note: params.note,
    comments: params.comments.map((c) => commentRecord(c, asked)),
    ...(asked ? savedInputs(params.ready, params.checkFailed) : {}),
    ...(params.ready.resume ? { resumed: true } : {}),
    report: ran.report,
    startCommit: params.before,
    summaryComment: ended.summaryComment,
    warnings: ended.warnings,
    ...(ended.failedRef !== undefined ? { failedRef: ended.failedRef } : {}),
  };
  appendRecord(options.cwd, {
    schemaVersion: RECORD_SCHEMA_VERSION,
    kind: "ticket",
    session: params.session,
    project: basename(options.cwd),
    ticket: ticket.id,
    ticketPath: ticket.path,
    branch: ticket.branch,
    startedAt: params.startedAt,
    ticketBlob: params.ticketBlob,
    startedBy: params.startedBy,
    endedAt: new Date().toISOString(),
    outcome: ended.outcome,
    pullRequest: pr.url,
    ...(commit !== undefined ? { commit } : {}),
    ...(ran.checkRecord ? { check: ran.checkRecord } : {}),
    ...(analysis ? { analysis } : {}),
    ...(ended.reason ? { reason: ended.reason } : {}),
    ...(ended.question ? { question: ended.question } : {}),
    fix,
  });
}

function unchangedAnalysisRefusal(
  analysis: AnalysisRecord | undefined,
  commit: string | undefined,
): AnalysisRecord | undefined {
  return commit !== undefined && analysis?.attempts.at(-1)?.commit === commit
    ? analysis
    : undefined;
}

/**
 * Where the fix starts. A fresh fix brings the local branch to origin's. One that carries on after the fixer's Question
 * keeps the local branch, where the Question and its answer are, and puts the branch back to the asking fix's starting
 * commit when it fails.
 */
function startingPoint(
  cwd: string,
  ticket: Ticket,
  base: string,
  resume: Resuming | undefined,
): { head: string; before: string; baseCommit: string } {
  if (!resume) updateLocalBranch(cwd, ticket.branch);
  const head = git(cwd, "rev-parse", `refs/heads/${ticket.branch}`);
  return {
    head,
    before: resume ? resume.saved.startCommit : head,
    baseCommit: git(cwd, "rev-parse", `origin/${base}`),
  };
}

/** What the ticket's last check adds to the fix: the failing output, whether the check must run, and the labels the report covers. */
function checkInputs(
  cwd: string,
  ticket: Ticket,
  note: string | null,
  ready: Ready,
  includeAnalysis: boolean,
) {
  const {
    findings: failingCheck,
    refusedCommit,
    refusedAnalysis,
  } = latestFixFailures(cwd, ticket.id, includeAnalysis);
  return {
    failingCheck,
    refusedCommit,
    refusedAnalysis,
    checkFailed: ready.resume
      ? ready.resume.saved.checkFailed
      : lastTicketRecords(cwd).get(ticket.id)?.outcome === "check-failed",
    labels: [
      ...ready.comments.map((c) => c.label),
      ...(note === null ? [] : [NOTE_LABEL]),
      ...(failingCheck === null ? [] : [CHECK_LABEL]),
    ],
  };
}

/** What the run needs of a fix that carries on after its Question. */
function resumeOf(ready: Ready, config: Config): FixResume | undefined {
  const { resume } = ready;
  return resume
    ? {
        question: resume.saved.question,
        answer: resume.answer,
        agentSession: resume.agentSession,
        ...(resume.model !== undefined ? { model: resume.model } : {}),
        ...(config.analysis && { analysisProgress: resume.saved.analysisProgress }),
      }
    : undefined;
}

/** What the fix is given and where it starts, worked out before anything runs. */
function fixInputs(cwd: string, config: Config, ticket: Ticket, ready: Ready, note: string | null) {
  const base = config.baseBranch;
  return {
    ...checkInputs(cwd, ticket, note, ready, config.analysis !== undefined),
    ticketBlob: blobOnBase(cwd, base, ticket),
    originStatus: ready.resume
      ? (statusOnBranch(cwd, `origin/${ticket.branch}`, ticket) ?? "")
      : undefined,
    ...startingPoint(cwd, ticket, base, ready.resume),
  };
}

/** Fields of `Ready` passed straight into `runFixer`. */
function readyRunFields(ready: Ready, resume: FixResume | undefined) {
  return {
    provider: ready.provider,
    settings: ready.settings,
    chosenModel: ready.chosenModel,
    staleReason: ready.staleReason,
    comments: ready.comments,
    handledThreads: ready.handledThreads,
    earlierCheckFailed: ready.earlierCheckFailed,
    glossary: ready.glossary,
    resume,
  };
}

async function fixClaimed(
  options: FixOptions,
  loaded: FeatureConfig,
  ticket: Ticket,
): Promise<FixResult> {
  const ready = await refuseOrPrepare(options, loaded.config, ticket, normalizeNote(options.note));
  try {
    return await fixReady(options, loaded, ticket, ready);
  } finally {
    ready.codexHold?.release();
  }
}

async function fixReady(
  options: FixOptions,
  loaded: FeatureConfig,
  ticket: Ticket,
  ready: Ready,
): Promise<FixResult> {
  const log = options.log ?? console.log;
  const warn = options.warn ?? console.warn;
  const { cwd } = options;
  const session = randomUUID();
  const interrupts = ownInterrupts(
    { cwd, dryRun: false, ...(options.signal ? { signal: options.signal } : {}) },
    log,
    true,
  );
  const status = new StatusWriter(
    cwd,
    session,
    [ticket],
    [],
    options.statusRefreshMs,
    options.watch,
  );
  try {
    const { signal } = interrupts.options;
    const cache = await prepareSessionPackageCache({ ...options, signal }, loaded, log);
    if (cache.kind === "stopped") {
      const reason = "Stopped before the fix started.";
      log(reason);
      return resultOf(ticket, ready.pr, {
        outcome: "not-fixed",
        reason,
        summaryComment: null,
        warnings: [],
      });
    }
    return await fixStarted(options, loaded.config, ticket, ready, status, {
      session,
      signal,
      log,
      warn,
      ...(cache.kind === "ready"
        ? { packageCache: { copy: cache, warn: packageCacheWarningScope(warn) } }
        : {}),
    });
  } finally {
    interrupts.release();
    status.end();
  }
}

async function fixStarted(
  options: FixOptions,
  config: Config,
  ticket: Ticket,
  ready: Ready,
  status: StatusWriter,
  run: Pick<FixRunParams, "session" | "signal" | "log" | "warn" | "packageCache">,
): Promise<FixResult> {
  const { session, log, warn } = run;
  const { cwd } = options;
  const { pr, comments } = ready;
  const note = ready.resume ? ready.resume.saved.note : normalizeNote(options.note);
  const startedAt = new Date().toISOString();
  const inputs = fixInputs(cwd, config, ticket, ready, note);
  const { failingCheck, checkFailed, labels, head, before, baseCommit } = inputs;
  const resume = resumeOf(ready, config);
  if (options.watch) options.watch.startedToday++;
  log(`\n=== Fixing ${ticket.path} (${pr.url})`);
  status.startTicket(ticket, ["fixer"]);
  status.setRole("fixer", "working");
  const ran = await runFixer({
    ...run,
    options,
    config,
    ticket,
    ...readyRunFields(ready, resume),
    baseBranch: config.baseBranch,
    baseCommit,
    before: config.analysis && !resume?.analysisProgress ? before : head,
    ...(inputs.originStatus === undefined ? {} : { restoreStatus: inputs.originStatus }),
    note,
    failingCheck,
    checkFailed,
    refusedCommit: inputs.refusedCommit,
    labels,
    live: status,
  });
  const restoreStatus = config.analysis === undefined ? inputs.originStatus : undefined;
  const concluding = {
    options,
    sandbox: config.sandbox,
    pr,
    ticket,
    note,
    labels,
    comments,
    before,
    ran,
    log,
    warn,
    refusedCommit: inputs.refusedCommit,
  };
  const ended = await conclude({
    ...concluding,
    ...(restoreStatus !== undefined ? { restoreStatus } : {}),
  });
  status.setRole("fixer", ended.outcome === "not-fixed" ? "failed" : "done");
  writeTicketRecord({
    options,
    ticket,
    pr,
    session,
    startedAt,
    ticketBlob: inputs.ticketBlob,
    before,
    note,
    comments,
    ran,
    ended,
    ready,
    checkFailed,
    startedBy: options.startedBy ?? "fix",
    refusedAnalysis: inputs.refusedAnalysis,
  });
  status.finishTicket(ticket, ended.outcome, pr.url);
  log(endLine(ended, pr.url, ticket.id));
  return resultOf(ticket, pr, ended);
}

function endLine(ended: Ended, url: string, ticketId: string): string {
  if (ended.outcome === "fixed") return `Fixed ${url}.`;
  if (ended.outcome === "asked") {
    return `The fixer asked Question ${String(ended.question?.number ?? 0)}; nothing was pushed and the pull request is untouched. Answer it with \`isengard answer ${ticketId}\`.`;
  }
  if (ended.outcome === "check-failed") {
    return `The project's check still fails; what the fixer committed is pushed to ${url}.`;
  }
  return notFixedLine(ended);
}

function notFixedLine(ended: Ended): string {
  const kept = ended.failedRef
    ? `Its commits are kept in ${ended.failedRef}.`
    : (ended.warnings[0] ?? "It had committed nothing to keep.");
  return `Not fixed: ${ended.reason ?? ""}\nThe pull request and the ticket are as they were. ${kept}`;
}

function resultOf(ticket: Ticket, pr: OpenPullRequest, ended: Ended): FixResult {
  return {
    ticket: ticket.id,
    outcome: ended.outcome,
    pullRequest: pr.url,
    ...(ended.reason ? { reason: ended.reason } : {}),
    ...(ended.question
      ? { question: { number: ended.question.number, text: ended.question.text } }
      : {}),
    ...(ended.failedRef !== undefined ? { failedRef: ended.failedRef } : {}),
    warnings: ended.warnings,
  };
}
