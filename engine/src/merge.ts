import { withQuotaRecording } from "./quota.ts";
import { createSandbox, type AgentProvider, type SandboxProvider } from "@ai-hero/sandcastle";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { buildAgent, buildSandbox, hasAttributionPreference, readyCommands, withSignInLink, withRunTotals, withSessionId } from "./agents.ts";
import { withOwnCommitList } from "./adapters/commits.ts";
import { checkQuotaBeforeRun } from "./adapters/quota-check.ts";
import { resolveRunFailure, withFailureSignals, type QuotaReader } from "./adapters/run-failure.ts";
import { loadConfig, type Config } from "./config.ts";
import { git, gitOk } from "./git.ts";
import { writeFinding } from "./home.ts";
import { ghPublisher, type OpenPullRequest, type Publisher } from "./publisher.ts";
import {
  appendRecord,
  openQuestionRecords,
  RECORD_SCHEMA_VERSION,
  sumUsage,
  UNKNOWN_TOKENS,
  type RunFailure,
  type RunOutcome,
  type RunStart,
  type RunRecord,
  type StartedBy,
  type Tokens,
  type TicketOutcome,
} from "./records.ts";
import { runRetro } from "./retro.ts";
import { buildPrompt, hashRoleText, loadRoles, type AgentSettings, type ProviderName } from "./roles.ts";
import { resumeProvider } from "./choice.ts";
import { checkProvider, modelForRole, ownInterrupts } from "./session.ts";
import { underClaim } from "./adapters/project-claim.ts";
import type { ClaimHandle } from "./core/claim.ts";
import { StatusWriter, type WatchSection } from "./status.ts";
import { listTickets, normalizeId, openQuestionOnBranch, planTicket, resumeFor, statusOnBranch, type OpenQuestion, type Ticket } from "./tickets.ts";

export interface MergeOptions {
  /** The project's root directory. */
  cwd: string;
  /** Why a provider cannot run now, or undefined; replaces the real check of `agy` and the sign-in, for tests. */
  providerRefusal?: (provider: ProviderName) => string | undefined;
  /** `<feature>/<NN>` */
  ticket: string;
  /** The pull request head the developer looked at; the merge is refused when the pull request is no longer there. */
  head?: string;
  /** The developer did the check a `ready-for-human` ticket leaves to them. */
  checked?: boolean;
  /** `--ignore-quota`: skip the quota check before starting the merger, including limits just hit. */
  ignoreQuota?: boolean;
  /** Internal: caller already checked the merger's quota just before handing over. */
  quotaChecked?: boolean;
  /** What started the merge, as its ticket record says; `merge` when absent. `answer`, `run` and `watch` resume a merger's Question. */
  startedBy?: StartedBy;
  /** Set by a watch handing a ticket over: its section stays in the live status, and the merge works under the watch's claim. */
  watch?: WatchSection;
  /** The claim the caller already holds for this merge; without it, and without `watch`, the merge takes its own. */
  claim?: ClaimHandle;
  /** Ends the merge as a stopped one when aborted; a caller that has none gets Ctrl-C. */
  signal?: AbortSignal;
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

const MIN_GIT = [2, 38];

function checkGitVersion(cwd: string): void {
  const match = git(cwd, "version").match(/(\d+)\.(\d+)/);
  if (!match) return;
  const [major, minor] = [Number(match[1]), Number(match[2])];
  if (major < MIN_GIT[0] || (major === MIN_GIT[0] && minor < MIN_GIT[1])) {
    throw new Error(`Git ${MIN_GIT.join(".")} or newer is needed to merge (this is ${match[0]}).`);
  }
}

/** The worktrees of the repository, each with the branch it has checked out (when it has one). */
function worktrees(cwd: string): { path: string; branch?: string }[] {
  const found: { path: string; branch?: string }[] = [];
  for (const block of git(cwd, "worktree", "list", "--porcelain").split("\n\n")) {
    const path = block.match(/^worktree (.+)$/m)?.[1];
    if (!path) continue;
    found.push({ path, branch: block.match(/^branch refs\/heads\/(.+)$/m)?.[1] });
  }
  return found;
}

const isSandcastleWorktree = (path: string) => path.includes("/.sandcastle/worktrees/");

/** Why the pull request cannot be merged now, or undefined when it can; changes nothing. */
function refusal(
  cwd: string,
  ticket: Ticket,
  pr: OpenPullRequest | null,
  head: string | undefined,
  checked: boolean,
  resuming: boolean,
): string | undefined {
  const { branch } = ticket;
  const remoteBranch = `origin/${branch}`;
  if (!pr) return `${ticket.id} has no open pull request for branch ${branch}.`;
  if (openQuestionRecords(cwd).has(ticket.id) || openQuestionOnBranch(cwd, remoteBranch, ticket)) {
    return `${ticket.id} has an open Question. Answer it with \`isengard answer ${ticket.id}\` first.`;
  }
  if (!gitOk(cwd, "rev-parse", "--verify", "--quiet", remoteBranch)) return `Branch ${branch} is not on origin.`;
  const hasLocal = gitOk(cwd, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`);
  if (hasLocal && git(cwd, "rev-list", "--count", `${remoteBranch}..refs/heads/${branch}`) !== "0") {
    // The merger's Question and its answer are local commits on purpose: that is a resume.
    if (!resuming) return `The local branch ${branch} has commits that origin's doesn't. Push them or delete the branch, then merge again.`;
    if (!gitOk(cwd, "merge-base", "--is-ancestor", remoteBranch, `refs/heads/${branch}`)) {
      return `The local branch ${branch} and origin's have diverged since the merger asked. Delete the local branch, then merge again.`;
    }
  }
  for (const tree of worktrees(cwd).filter((w) => w.branch === branch)) {
    if (!isSandcastleWorktree(tree.path)) return `Branch ${branch} is checked out in ${tree.path}. Check out another branch there first.`;
    if (git(tree.path, "status", "--porcelain") !== "") return `Branch ${branch} is checked out in the Sandcastle worktree ${tree.path}, which has uncommitted changes.`;
  }
  if (head !== undefined && (head.length < 7 || !pr.head.startsWith(head))) {
    return `The pull request's head is ${pr.head}, not ${head}: it changed since you looked. Look at it again, then merge.`;
  }
  if (git(cwd, "rev-parse", remoteBranch) !== pr.head) {
    return `origin/${branch} is not at the pull request's head ${pr.head}; try again in a moment.`;
  }
  const status = statusOnBranch(cwd, remoteBranch, ticket);
  if (ticket.plan) {
    if (status !== "planned") return `The spec of ${ticket.id} has status ${status || "missing"} on ${branch}, not planned.`;
  } else if (status === "ready-for-human") {
    if (!checked && !resuming) {
      return `${ticket.id} is ready-for-human: a check only a human can do remains. Do it, then merge with \`isengard merge ${ticket.id} --checked\`.`;
    }
  } else if (status !== "done") return `${ticket.id} has status ${status || "missing"} on ${branch}, not done.`;
  const bad = pr.checks.find((c) => c.state === "failed") ?? pr.checks.find((c) => c.state === "pending");
  if (bad) return `The check ${bad.name} on the pull request ${bad.state === "failed" ? "failed" : "is still running"}.`;
  return undefined;
}

/** Brings the local branch to `origin`'s, creating it when missing, without touching the developer's checkout. */
function updateLocalBranch(cwd: string, branch: string): void {
  const remoteBranch = `origin/${branch}`;
  const checkedOut = worktrees(cwd).find((w) => w.branch === branch);
  if (checkedOut) git(checkedOut.path, "reset", "--hard", "--quiet", remoteBranch);
  else git(cwd, "branch", "--force", branch, remoteBranch);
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


/**
 * Commits the ticket's status line on its local branch from a temporary worktree, as `isengard answer` does, and
 * returns the new head. Nothing is pushed.
 */
function commitStatus(cwd: string, ticket: Ticket, status: string, message: string): string {
  for (const tree of worktrees(cwd).filter((w) => w.branch === ticket.branch && isSandcastleWorktree(w.path))) {
    gitOk(cwd, "worktree", "remove", "--force", tree.path);
  }
  gitOk(cwd, "worktree", "prune");
  const worktree = mkdtempSync(join(tmpdir(), `isengard-status-${basename(cwd)}-`));
  try {
    try {
      git(cwd, "worktree", "add", "--quiet", worktree, ticket.branch);
    } catch (error) {
      throw new Error(`Cannot open branch ${ticket.branch} in a temporary worktree: ${(error as Error).message}`);
    }
    const file = join(worktree, ticket.path);
    writeFileSync(
      file,
      readFileSync(file, "utf8").replace(/^(\*{0,2}Status(?::\*{0,2}|\*{1,2}:)[ \t]*)(.*)$/im, (_all, prefix: string) => `${prefix}${status}`),
    );
    git(worktree, "add", "--", ticket.path);
    git(worktree, "commit", "--quiet", "-m", message);
    return git(worktree, "rev-parse", "HEAD");
  } finally {
    if (!gitOk(cwd, "worktree", "remove", "--force", worktree)) rmSync(worktree, { recursive: true, force: true });
    gitOk(cwd, "worktree", "prune");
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

/** Removes every worktree that has the branch checked out, then puts the branch back on `commit`. */
function restoreBranch(cwd: string, branch: string, commit: string): void {
  for (const tree of worktrees(cwd).filter((w) => w.branch === branch && isSandcastleWorktree(w.path))) {
    gitOk(cwd, "worktree", "remove", "--force", tree.path);
  }
  gitOk(cwd, "worktree", "prune");
  git(cwd, "branch", "--force", branch, commit);
}

/** A merger's answered Question, for the merger to pick up from. */
interface MergerResume {
  question: number;
  agentSession?: string;
  /** The provider that asked, when its record says. */
  provider?: string;
  /** The status the ticket has on `origin`'s copy of the branch, to put back. */
  originStatus: string;
}

interface MergerRun {
  failure?: string;
  /** The Question the merger asked: it is committed on the local branch, and nothing is pushed. */
  asked?: OpenQuestion;
  /** The branch after the merger and its retro. */
  after?: string;
}

/** Runs the merger and its retro in a Sandcastle sandbox on the ticket branch, and writes its run record. */
async function runMerger(params: {
  options: MergeOptions;
  ticket: Ticket;
  baseBranch: string;
  baseCommit: string;
  before: string;
  session: string;
  resume?: MergerResume;
  signal?: AbortSignal;
  log: (line: string) => void;
  warn: (line: string) => void;
  record: (r: Omit<RunRecord, "schemaVersion" | "kind" | "session" | "project" | "ticket" | "ticketPath" | "branch">) => void;
}): Promise<MergerRun> {
  const { options, ticket, baseBranch, baseCommit, before, session, resume, signal, warn } = params;
  const { cwd } = options;
  const config = loadConfig(cwd, options.rolesDir);
  const merger = loadRoles(options.rolesDir)["merger"]!;
  const roleHash = hashRoleText(merger.text);
  const resumed = resume ? resumeProvider(config.providers, resume) : undefined;
  const provider = resumed?.provider ?? config.providers[0]!;
  const settings = config.providerAgents[provider]?.["merger"] ?? config.agents["merger"] ?? merger.defaults;
  const attribution = (() => {
    try {
      return hasAttributionPreference(git(cwd, "show", `origin/${baseBranch}:.claude/settings.json`));
    } catch {
      return false;
    }
  })();
  const baseAgent = options.agent ? options.agent("merger", settings) : buildAgent("merger", settings, attribution);
  const stream = withSessionId(baseAgent);
  const signals = withFailureSignals(stream.agent);
  const { agent, tokens } = withRunTotals(withQuotaRecording(signals.agent));
  const clock = () => options.now?.() ?? new Date();
  const startedAt = clock().toISOString();
  const name = `merger-${ticket.feature}-${ticket.number}`;
  const idle = options.idleTimeoutSeconds !== undefined ? { idleTimeoutSeconds: options.idleTimeoutSeconds } : {};
  let commits: string[] = [];
  let runTokens: Tokens = { ...UNKNOWN_TOKENS };
  let runOutcome: RunOutcome = "failed";
  let sessionId: string | undefined;
  let failure: string | undefined;
  let runFailure: RunFailure | undefined;
  let endedAt: Date | undefined;
  let runStarted = false;
  let sandbox: Awaited<ReturnType<typeof createSandbox>> | undefined;
  let retro: Awaited<ReturnType<typeof runRetro>> | undefined;
  let asked: OpenQuestion | undefined;
  let start: RunStart = "new";
  let startReason: string | undefined;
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
    sandbox = withSignInLink(withOwnCommitList(created, warn), provider, builtByIsengard);
    // Isengard owns Ctrl-C here; Sandcastle's own handler would exit the process at once.
    for (const listener of process.listeners("SIGINT")) {
      if (!sigintBefore.has(listener)) process.off("SIGINT", listener);
    }
    const ticketText = git(cwd, "show", `${ticket.branch}:${ticket.path}`);
    const baseSection = [
      "## The base commit to merge",
      `Merge the commit \`${baseCommit}\` (the latest \`origin/${baseBranch}\`) into the branch. Use this commit, not the local \`${baseBranch}\`.`,
    ].join("\n\n");
    const prompt = [buildPrompt("merger", { projectDir: cwd, ticket, baseBranch, ticketText }, options.rolesDir), baseSection].join("\n\n");
    try {
      let result;
      if (resume) {
        const answerPrompt = [
          `A human answered Question ${resume.question} in \`${ticket.path}\`, on branch \`${ticket.branch}\`. Read the answer under that Question in the ticket.`,
          `Then redo the merge from the start: the merge you abandoned to ask is gone. ${baseSection.split("\n\n")[1]}`,
          `Answering set the ticket's status to its ready status; put its status line back to \`${resume.originStatus}\`, which is what it is on \`origin\`. If you still cannot go on, abandon the merge with \`git merge --abort\` and ask a new Question.`,
        ].join("\n\n");
        let unresumable: string | undefined;
        if (resumed?.staleReason) unresumable = resumed.staleReason;
        else if (!agent.sessionStorage) unresumable = `${agent.name} cannot resume a session`;
        else if (!resume.agentSession) unresumable = "no agent session was captured for the run that asked";
        if (!unresumable) {
          try {
            runStarted = true;
            result = await sandbox.run({ agent, prompt: answerPrompt, name, resumeSession: resume.agentSession, signal, ...idle });
            start = "resumed";
          } catch (error) {
            if (!/resumeSession/.test((error as Error).message)) throw error;
            unresumable = (error as Error).message;
          }
        }
        if (!result) {
          start = "fresh";
          startReason = unresumable;
          runStarted = true;
          result = await sandbox.run({ agent, prompt: `${prompt}\n\n${answerPrompt}`, name, signal, ...idle });
        }
      } else {
        runStarted = true;
        result = await sandbox.run({ agent, prompt, name, signal, ...idle });
      }
      sessionId = result.iterations.at(-1)?.sessionId;
      commits = result.commits.map((c) => c.sha);
      runTokens = tokens() ?? sumUsage(result.iterations);
      runOutcome = commits.length > 0 ? "committed" : "no-commits";
      asked = openQuestionOnBranch(cwd, ticket.branch, ticket);
      if (asked) runOutcome = "asked";
    } catch (error) {
      endedAt = clock();
      runFailure = resolveRunFailure({
        error,
        provider: agent.name,
        model: settings.model,
        aborted: signal?.aborted === true,
        started: runStarted,
        endedAt,
        signals: signals.signals(),
        ...(options.readQuota ? { readQuota: options.readQuota } : {}),
      });
      failure = signal?.aborted ? "The merge was stopped; nothing was pushed." : `The merger failed: ${(error as Error).message}`;
    }
    retro = await runRetro({
      enabled: config.retro,
      sandbox,
      agent: baseAgent,
      sessionId: sessionId || stream.sessionId(),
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
    });
  } catch (error) {
    endedAt ??= clock();
    runFailure ??= resolveRunFailure({
      error,
      provider: agent.name,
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
        runFailure ??= resolveRunFailure({
          error,
          provider: agent.name,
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
  const source = { role: "merger", project: basename(cwd), ticket: ticket.id, session, startedAt };
  for (const finding of retro?.output?.findings ?? []) {
    if (finding.kind === "project-lesson" && after !== before) continue;
    try {
      writeFinding(finding.kind, finding, source);
    } catch (error) {
      warn(`Could not write the ${finding.kind} "${finding.summary}": ${(error as Error).message}`);
    }
  }
  params.record({
    role: "merger",
    roleHash,
    provider: agent.name,
    model: settings.model,
    startedAt,
    endedAt: (endedAt ?? clock()).toISOString(),
    outcome: failure ? "failed" : runOutcome,
    ...(runFailure ? { failure: runFailure } : {}),
    ...(asked ? { question: asked.number } : {}),
    start,
    ...(startReason ? { startReason } : {}),
    ...(sessionId || stream.sessionId() ? { agentSession: sessionId || stream.sessionId() } : {}),
    tokens: runTokens,
    commits,
    retro: retro?.record ?? {
      outcome: "skipped",
      reason: "the run did not start",
      tokens: { ...UNKNOWN_TOKENS },
      commits: [],
      findings: [],
    },
  });
  if (failure) return { failure };
  if (asked) return { asked };
  if (after === before) return { failure: "The merger committed nothing, so the branch is still behind the base." };
  return { after };
}

/** The merge commit's message, then the commits after it, as the comment on the pull request. */
function lookAgainComment(cwd: string, ticketId: string, before: string, baseCommit: string, after: string): string {
  const range = [after, `^${before}`, `^${baseCommit}`];
  const mergeCommit = git(cwd, "rev-list", "--merges", "--max-count=1", ...range);
  const message = mergeCommit ? git(cwd, "log", "-1", "--format=%B", mergeCommit) : "";
  const later = git(cwd, "log", "--reverse", "--format=%H %h %s", ...range)
    .split("\n")
    .filter((line) => line && !(mergeCommit && line.startsWith(mergeCommit)))
    .map((line) => line.slice(line.indexOf(" ") + 1));
  return [
    message || `The base was merged into the branch of ${ticketId}.`,
    ...(later.length ? ["", "Other commits in this update:", ...later.map((line) => `- ${line}`)] : []),
    "",
    `This update holds code you haven't seen. Look again, then merge once more with \`isengard merge ${ticketId}\`.`,
  ].join("\n");
}

/** Whether the branch after the merger is exactly what Git's own merge of the base gives. */
function isPlainMerge(cwd: string, before: string, baseCommit: string, after: string): boolean {
  try {
    const tree = git(cwd, "merge-tree", "--write-tree", before, baseCommit).split("\n")[0];
    return tree === git(cwd, "rev-parse", `${after}^{tree}`);
  } catch {
    return false;
  }
}

/**
 * Merges the open pull request of a ticket whose branch already contains `origin/<base>`, with a merge commit and no
 * agent, only if its head is the commit expected. Refuses, starting nothing and writing no record, when the pull
 * request is not in a state to be merged. Anything after that is recorded as `merged`, `look-again` or `not-merged`.
 */
export async function merge(options: MergeOptions): Promise<MergeResult> {
  const log = options.log ?? console.log;
  const { cwd } = options;
  const config = loadConfig(cwd, options.rolesDir);
  const id = normalizeId(options.ticket);
  const planFeature = id.match(/^(.+)\/plan$/)?.[1];
  const ticket = planFeature ? planTicket(config, planFeature) : listTickets(cwd, config).find((t) => t.id === id);
  if (!ticket) throw new Error(`No ticket ${id}. Use <feature>/<NN> or <feature>/plan, as in the records.`);
  return underClaim(cwd, "merge", log, options.claim !== undefined || options.watch !== undefined, () => mergeClaimed(options, config, ticket));
}

async function mergeClaimed(options: MergeOptions, config: Config, ticket: Ticket): Promise<MergeResult> {
  const log = options.log ?? console.log;
  const warn = options.warn ?? console.warn;
  const { cwd } = options;
  const publisher = options.publisher ?? ghPublisher;
  checkProvider(options, config.providers[0]!);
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
  if (resuming) checkProvider(options, resumeProvider(config.providers, resuming).provider);
  const why = refusal(cwd, ticket, pr, options.head, options.checked === true, resuming !== undefined);
  if (why || !pr) throw new Error(why);

  const startedAt = new Date().toISOString();
  const session = randomUUID();
  const ticketBlob = (() => {
    try {
      return git(cwd, "rev-parse", `origin/${base}:${ticket.path}`);
    } catch {
      return null;
    }
  })();
  const behind = resuming !== undefined || !gitOk(cwd, "merge-base", "--is-ancestor", `origin/${base}`, `origin/${ticket.branch}`);
  if (behind && !options.quotaChecked) {
    const primary = config.providers.at(0) ?? "claude-code";
    const provider = resuming ? resumeProvider(config.providers, resuming).provider : primary;
    const quotaCheck = checkQuotaBeforeRun({
      cwd,
      provider,
      model: modelForRole(config, provider, "merger", options.rolesDir),
      minQuotaPercent: config.minQuotaPercent,
      ...(options.ignoreQuota ? { ignoreQuota: true } : {}),
      now: options.now ? options.now() : new Date(),
      ...(options.readQuota ? { readQuota: options.readQuota } : {}),
    });
    if (!quotaCheck.ok) throw new Error(quotaCheck.low.reason);
  }
  const role = behind ? "merger" : "merge";
  const interrupts = ownInterrupts({ cwd, dryRun: false, signal: options.signal }, log, true);
  const status = new StatusWriter(cwd, session, [ticket], [], options.statusRefreshMs, options.watch);
  let question: MergeResult["question"];
  let outcome = "not-merged" as MergeResult["outcome"];
  let reason: string | undefined;
  let mergedHead = pr.head;
  try {
    log(`\n=== Merging ${ticket.path} (${pr.url})`);
    status.startTicket(ticket, [role]);
    status.setRole(role, "working");
    const humanCheck = !ticket.plan && options.checked === true && statusOnBranch(cwd, `origin/${ticket.branch}`, ticket) === "ready-for-human";
    const finishMerge = async (tip: string, alreadyPushed: boolean) => {
      let head = tip;
      let pushed = alreadyPushed;
      if (humanCheck) {
        try {
          head = commitDone(cwd, ticket, tip);
          pushed = true;
        } catch (error) {
          outcome = "not-merged";
          reason = (error as Error).message;
          return;
        }
      }
      // Also when the ticket was already done: an earlier merge may have stopped between marking it done and this.
      if (pr.draft) {
        try {
          await publisher.markPullRequestReady({ cwd, number: pr.number });
        } catch (error) {
          outcome = "not-merged";
          reason = `The pull request could not be taken out of draft; merge again to retry: ${(error as Error).message}`;
          return;
        }
      }
      if (pushed && pr.checks.length > 0) {
        outcome = "not-merged";
        reason = "The pull request has checks, and they are running on the update just pushed. Merge again once they pass.";
        return;
      }
      if (interrupts.options.signal?.aborted) {
        outcome = "not-merged";
        reason = "The merge was stopped before the pull request was merged.";
        return;
      }
      try {
        const request = { cwd, number: pr.number, head };
        if (pushed) await mergeAfterPush(publisher, request, interrupts.options.signal);
        else await publisher.mergePullRequest(request);
        outcome = "merged";
        mergedHead = head;
      } catch (error) {
        outcome = "not-merged";
        reason = `GitHub refused to merge the pull request: ${(error as Error).message}`;
      }
    };
    try {
      // A resume keeps the local branch: the merger's Question and the answer are on it, and only there.
      if (!resuming) updateLocalBranch(cwd, ticket.branch);
      if (!behind) await finishMerge(pr.head, false);
      else {
        const before = git(cwd, "rev-parse", `refs/heads/${ticket.branch}`);
        const baseCommit = git(cwd, "rev-parse", `origin/${base}`);
        const record = (r: Parameters<typeof runMerger>[0]["record"] extends (x: infer R) => void ? R : never) =>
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
        const originStatus = statusOnBranch(cwd, `origin/${ticket.branch}`, ticket) ?? "";
        const ran = await runMerger({
          options,
          ticket,
          baseBranch: base,
          baseCommit,
          before,
          session,
          resume: resuming ? { question: resuming.question, agentSession: resuming.agentSession, provider: resuming.provider, originStatus } : undefined,
          signal: interrupts.options.signal,
          log,
          warn,
          record,
        });
        let after = ran.after;
        let failure = ran.failure;
        if (ran.asked) {
          question = { number: ran.asked.number, text: ran.asked.text, role: "merger" };
          outcome = "asked";
          after = undefined;
        } else if (!failure && interrupts.options.signal?.aborted) {
          // Stopped once the merger was done, during its retro.
          failure = "The merge was stopped; nothing was pushed.";
        } else if (after && !(gitOk(cwd, "merge-base", "--is-ancestor", before, after) && gitOk(cwd, "merge-base", "--is-ancestor", baseCommit, after))) {
          failure = `The merger's result does not contain both the old branch head and ${base}'s commit ${baseCommit}.`;
        }
        if (!failure && after && resuming && statusOnBranch(cwd, after, ticket) !== originStatus) {
          // The answer made the ticket ready again; the pushed branch must say what `origin`'s says.
          try {
            after = commitStatus(cwd, ticket, originStatus, `Restore the status of ${ticket.id} to ${originStatus} after the merger's Question`);
          } catch (error) {
            failure = (error as Error).message;
          }
        }
        if (ran.asked) {
          // Kept on the local branch for the answer; nothing is pushed and the pull request is untouched.
        } else if (failure || !after) {
          restoreBranch(cwd, ticket.branch, before);
          outcome = "not-merged";
          reason = failure;
        } else {
          const plain = !resuming && isPlainMerge(cwd, before, baseCommit, after);
          try {
            git(cwd, "push", "--quiet", "origin", `refs/heads/${ticket.branch}:refs/heads/${ticket.branch}`);
          } catch (error) {
            restoreBranch(cwd, ticket.branch, before);
            after = undefined;
            outcome = "not-merged";
            reason = `Pushing ${ticket.branch} was rejected: ${(error as Error).message}`;
          }
          if (after) {
            if (plain) await finishMerge(after, true);
            else {
              outcome = "look-again";
              try {
                await publisher.commentOnPullRequest({ cwd, number: pr.number, body: lookAgainComment(cwd, ticket.id, before, baseCommit, after) });
              } catch (error) {
                warn(`Warning: could not comment on the pull request: ${(error as Error).message}`);
              }
            }
          }
        }
      }
    } catch (error) {
      outcome = "not-merged";
      reason = (error as Error).message;
    }
    status.setRole(role, outcome === "not-merged" ? "failed" : "done");
    appendRecord(cwd, {
      schemaVersion: RECORD_SCHEMA_VERSION,
      kind: "ticket",
      session,
      project: basename(cwd),
      ticket: ticket.id,
      ticketPath: ticket.path,
      branch: ticket.branch,
      startedAt,
      ticketBlob,
      startedBy: options.startedBy ?? "merge",
      endedAt: new Date().toISOString(),
      outcome,
      pullRequest: pr.url,
      ...(question ? { question } : {}),
      ...(reason ? { reason } : {}),
    });
    if (outcome === "merged") {
      // Only once the merge is on record: nothing that goes wrong here may make it look refused.
      try {
        cleanUp(cwd, ticket.branch, base, mergedHead, log, warn);
      } catch (error) {
        warn(`Warning: could not finish cleaning up after the merge: ${(error as Error).message}`);
      }
    }
    status.finishTicket(ticket, outcome, pr.url);
  } finally {
    interrupts.release();
    status.end();
  }
  log(
    outcome === "merged"
      ? `Merged ${pr.url}.`
      : outcome === "asked"
        ? `The merger asked Question ${question?.number}; nothing was pushed and the pull request is untouched. Answer it with \`isengard answer ${ticket.id}\`.`
        : outcome === "look-again"
        ? `Pushed an update that holds code you haven't seen; look at ${pr.url}, then merge again.`
        : `Not merged: ${reason}`,
  );
  return { ticket: ticket.id, outcome, pullRequest: pr.url, ...(question ? { question } : {}), ...(reason ? { reason } : {}) };
}
