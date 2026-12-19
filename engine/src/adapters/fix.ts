import type { AgentProvider, SandboxProvider } from "@ai-hero/sandcastle";
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { buildSummary, CHECK_LABEL, failingCommandNames, NOTE_LABEL } from "../core/fix-report.ts";
import {
  chooseComments,
  labelComments,
  type ChosenComments,
  type HandledThread,
  type LabelledComment,
  type ReviewComments,
} from "../core/fix-comments.ts";
import type { ClaimHandle } from "../core/claim.ts";
import { loadConfig, type Config } from "../config.ts";
import { git, gitOk } from "../git.ts";
import { ghPublisher, type OpenPullRequest, type Publisher } from "../publisher.ts";
import {
  appendRecord,
  lastTicketRecords,
  RECORD_SCHEMA_VERSION,
  type FixCommentRecord,
  type FixRecord,
} from "../records.ts";
import type { AgentSettings, ProviderName } from "../roles.ts";
import { checkProvider, ownInterrupts } from "../session.ts";
import { StatusWriter, type WatchSection } from "../status.ts";
import { statusOnBranch, type Ticket } from "../tickets.ts";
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
import { latestFailingCheck } from "./fix-check.ts";
import { earlierFixes, type EarlierFixes } from "./fix-handled.ts";
import { runFixer, type FixerRun } from "./fix-run.ts";
import { backUpCommits } from "./branches.ts";
import {
  isSandcastleWorktree,
  restoreBranch,
  updateLocalBranch,
  worktrees,
} from "./pull-request-branch.ts";
import { underClaim } from "./project-claim.ts";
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
  ignoreQuota?: boolean;
  /** Why a provider cannot run now, or undefined; replaces the real check of `agy` and the sign-in, for tests. */
  providerRefusal?: (provider: ProviderName) => string | undefined;
  /** The claim the caller already holds for this fix; without it, and without `watch`, the fix takes its own. */
  claim?: ClaimHandle;
  watch?: WatchSection;
  /** Ends the fix as a stopped one when aborted; a caller that has none gets Ctrl-C. */
  signal?: AbortSignal;
  log?: (line: string) => void;
  warn?: (line: string) => void;
  publisher?: Publisher;
  statusRefreshMs?: number;
  /** Overrides, for tests: the agent the fixer runs with, the sandbox and the folder of role files. */
  agent?: (role: string, settings: AgentSettings) => AgentProvider;
  sandbox?: SandboxProvider;
  rolesDir?: string;
  now?: () => Date;
  readQuota?: QuotaReader;
  idleTimeoutSeconds?: number;
  checkTimeoutSeconds?: number;
}

export interface FixResult {
  ticket: string;
  outcome: "fixed" | "check-failed" | "not-fixed";
  pullRequest: string;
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
  const config = loadConfig(cwd, options.rolesDir);
  const ticket = findFixableTicket(cwd, config, options.ticket);
  return underClaim(
    cwd,
    "fix",
    log,
    options.claim !== undefined || options.watch !== undefined,
    () => fixClaimed(options, config, ticket),
  );
}

/** What a refused fix found: everything the run needs. */
interface Ready {
  pr: OpenPullRequest;
  provider: ProviderName;
  settings: AgentSettings;
  staleReason: string | undefined;
  /** The comments to send, labelled in order. */
  comments: LabelledComment[];
  /** The open threads whose comments by the account were all handled before. */
  handledThreads: HandledThread[];
  /** Whether the latest fix of any of these comments ended `check-failed`. */
  earlierCheckFailed: boolean;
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

/** Refusals 2 to 7, in order, all before a sandbox is made. Throws the first. */
async function refuseOrPrepare(
  options: FixOptions,
  config: Config,
  ticket: Ticket,
  note: string | null,
): Promise<Ready> {
  const { cwd } = options;
  const pr = await pullRequestOf(options, ticket, config.baseBranch);
  const early = openQuestionRefusal(cwd, ticket) ?? branchRefusal(cwd, ticket, pr);
  if (early || !pr) throw new Error(early);
  const chosen = await chooseFor(options, ticket, pr);
  const refusal = nothingToFixRefusal(cwd, ticket, note, chosen.comments.length);
  if (refusal) throw new Error(refusal);
  const { provider, staleReason } = fixProvider(cwd, config, ticket);
  const settings = fixerSettings(config, provider);
  if (typeof settings === "string") throw new Error(settings);
  checkProvider(options, provider);
  const quota = quotaRefusal({
    cwd,
    config,
    provider,
    model: settings.model,
    ignoreQuota: options.ignoreQuota === true,
    now: options.now ? options.now() : new Date(),
    readQuota: options.readQuota,
  });
  if (quota) throw new Error(quota);
  return { pr, provider, settings, staleReason, ...chosen };
}

/** Pushes the branch as it is, never forcing it. Returns why when the push was rejected. */
function pushBranch(cwd: string, branch: string): string | undefined {
  try {
    git(cwd, "push", "--quiet", "origin", `refs/heads/${branch}:refs/heads/${branch}`);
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

/** What happens once the fixer has run: nothing is pushed unless it succeeded; then the push, the comment, the draft state. */
async function conclude(params: {
  options: FixOptions;
  pr: OpenPullRequest;
  ticket: Ticket;
  note: string | null;
  labels: readonly string[];
  comments: readonly LabelledComment[];
  before: string;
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
  if (ran.failure || ran.report === null)
    return notFixed(ran.failure ?? "The fixer gave no report; nothing was pushed.");
  if (ran.after !== before) {
    const rejected = pushBranch(cwd, ticket.branch);
    if (rejected) return notFixed(rejected);
  }
  const summary = buildSummary({
    report: ran.report,
    labels: params.labels,
    note: params.note,
    check: ran.check,
    failing: failingCommandNames(ran.checkRecord),
    commentUrls: new Map(params.comments.map((c) => [c.label, c.url])),
  });
  const posted = await postSummary({
    options,
    pr: params.pr,
    summary,
    log: params.log,
    warn: params.warn,
  });
  const uncommitted = uncommittedWarning(cwd, ticket.branch);
  if (uncommitted) params.warn(`Warning: ${uncommitted}`);
  const checkFailed = ran.check === "failed";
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

/** The ticket file's blob id on the base ref, or null when it can't be read. */
function blobOnBase(cwd: string, base: string, ticket: Ticket): string | null {
  try {
    return git(cwd, "rev-parse", `origin/${base}:${ticket.path}`);
  } catch {
    return null;
  }
}

function commentRecord(c: LabelledComment): FixCommentRecord {
  return { label: c.label, id: c.id, kind: c.kind, path: c.path, line: c.line, url: c.url };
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
}): void {
  const { options, ticket, pr, ran, ended } = params;
  const fix: FixRecord = {
    note: params.note,
    comments: params.comments.map(commentRecord),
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
    startedBy: "fix",
    endedAt: new Date().toISOString(),
    outcome: ended.outcome,
    pullRequest: pr.url,
    ...(ran.checkRecord ? { check: ran.checkRecord } : {}),
    ...(ended.reason ? { reason: ended.reason } : {}),
    fix,
  });
}

/** Brings the local branch to origin's, and says where the fix starts and which commit of the base it works against. */
function startingPoint(
  cwd: string,
  ticket: Ticket,
  base: string,
): { before: string; baseCommit: string } {
  updateLocalBranch(cwd, ticket.branch);
  return {
    before: git(cwd, "rev-parse", `refs/heads/${ticket.branch}`),
    baseCommit: git(cwd, "rev-parse", `origin/${base}`),
  };
}

/** What the ticket's last check adds to the fix: the failing output, whether the check must run, and the labels the report covers. */
function checkInputs(
  cwd: string,
  ticket: Ticket,
  note: string | null,
  comments: readonly LabelledComment[],
): { failingCheck: string | null; checkFailed: boolean; labels: string[] } {
  const failingCheck = latestFailingCheck(cwd, ticket.id);
  return {
    failingCheck,
    checkFailed: lastTicketRecords(cwd).get(ticket.id)?.outcome === "check-failed",
    labels: [
      ...comments.map((c) => c.label),
      ...(note === null ? [] : [NOTE_LABEL]),
      ...(failingCheck === null ? [] : [CHECK_LABEL]),
    ],
  };
}

async function fixClaimed(options: FixOptions, config: Config, ticket: Ticket): Promise<FixResult> {
  const log = options.log ?? console.log;
  const warn = options.warn ?? console.warn;
  const { cwd } = options;
  const note = normalizeNote(options.note);
  const ready = await refuseOrPrepare(options, config, ticket, note);
  const { pr, provider, settings, staleReason, comments } = ready;

  const startedAt = new Date().toISOString();
  const session = randomUUID();
  const base = config.baseBranch;
  const { failingCheck, checkFailed, labels } = checkInputs(cwd, ticket, note, comments);
  const ticketBlob = blobOnBase(cwd, base, ticket);
  const { before, baseCommit } = startingPoint(cwd, ticket, base);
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
  let ended: Ended;
  try {
    log(`\n=== Fixing ${ticket.path} (${pr.url})`);
    status.startTicket(ticket, ["fixer"]);
    status.setRole("fixer", "working");
    const ran = await runFixer({
      options,
      config,
      ticket,
      provider,
      settings,
      staleReason,
      baseBranch: base,
      baseCommit,
      before,
      session,
      note,
      failingCheck,
      checkFailed,
      labels,
      comments,
      handledThreads: ready.handledThreads,
      earlierCheckFailed: ready.earlierCheckFailed,
      signal: interrupts.options.signal,
      live: status,
      log,
      warn,
    });
    ended = await conclude({ options, pr, ticket, note, labels, comments, before, ran, log, warn });
    status.setRole("fixer", ended.outcome === "not-fixed" ? "failed" : "done");
    const written = { options, ticket, pr, session, startedAt, ticketBlob, before, note };
    writeTicketRecord({ ...written, comments, ran, ended });
    status.finishTicket(ticket, ended.outcome, pr.url);
  } finally {
    interrupts.release();
    status.end();
  }
  log(endLine(ended, pr.url));
  return resultOf(ticket, pr, ended);
}

function endLine(ended: Ended, url: string): string {
  if (ended.outcome === "fixed") return `Fixed ${url}.`;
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
    ...(ended.failedRef !== undefined ? { failedRef: ended.failedRef } : {}),
    warnings: ended.warnings,
  };
}
