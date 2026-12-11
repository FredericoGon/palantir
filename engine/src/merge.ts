import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { loadConfig } from "./config.ts";
import { git, gitOk } from "./git.ts";
import { ghPublisher, type OpenPullRequest, type Publisher } from "./publisher.ts";
import { appendRecord, openQuestionRecords, RECORD_SCHEMA_VERSION, type TicketOutcome } from "./records.ts";
import { ownInterrupts } from "./session.ts";
import { runningSession, StatusWriter } from "./status.ts";
import { listTickets, normalizeId, openQuestionOnBranch, statusOnBranch, type Ticket } from "./tickets.ts";

export interface MergeOptions {
  /** The project's root directory. */
  cwd: string;
  /** `<feature>/<NN>` */
  ticket: string;
  /** The pull request head the developer looked at; the merge is refused when the pull request is no longer there. */
  head?: string;
  log?: (line: string) => void;
  warn?: (line: string) => void;
  publisher?: Publisher;
  statusRefreshMs?: number;
}

export interface MergeResult {
  ticket: string;
  outcome: Extract<TicketOutcome, "merged" | "look-again" | "not-merged">;
  pullRequest: string;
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
function refusal(cwd: string, ticket: Ticket, pr: OpenPullRequest | null, head: string | undefined): string | undefined {
  const { branch } = ticket;
  const remoteBranch = `origin/${branch}`;
  if (!pr) return `${ticket.id} has no open pull request for branch ${branch}.`;
  const alive = runningSession(cwd);
  if (alive?.watch) return `A watch is running in this project (pid ${alive.watch.pid}). Stop it with Ctrl-C in its terminal first.`;
  if (alive) return `A session is running in this project (pid ${alive.pid}). Wait for it or run \`isengard stop\`.`;
  if (openQuestionRecords(cwd).has(ticket.id) || openQuestionOnBranch(cwd, remoteBranch, ticket)) {
    return `${ticket.id} has an open Question. Answer it with \`isengard answer ${ticket.id}\` first.`;
  }
  if (!gitOk(cwd, "rev-parse", "--verify", "--quiet", remoteBranch)) return `Branch ${branch} is not on origin.`;
  const hasLocal = gitOk(cwd, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`);
  if (hasLocal && git(cwd, "rev-list", "--count", `${remoteBranch}..refs/heads/${branch}`) !== "0") {
    return `The local branch ${branch} has commits that origin's doesn't. Push them or delete the branch, then merge again.`;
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
  if (status === "ready-for-human") {
    return `${ticket.id} is ready-for-human: a check only a human can do remains, and merging it needs \`--checked\`, which comes in a later version.`;
  }
  if (status !== "done") return `${ticket.id} has status ${status || "missing"} on ${branch}, not done.`;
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
 * Merges the open pull request of a ticket whose branch already contains `origin/<base>`, with a merge commit and no
 * agent, only if its head is the commit expected. Refuses, starting nothing and writing no record, when the pull
 * request is not in a state to be merged. Anything after that is recorded as `merged`, `look-again` or `not-merged`.
 */
export async function merge(options: MergeOptions): Promise<MergeResult> {
  const log = options.log ?? console.log;
  const { cwd } = options;
  const publisher = options.publisher ?? ghPublisher;
  const config = loadConfig(cwd);
  const id = normalizeId(options.ticket);
  const ticket = listTickets(cwd, config).find((t) => t.id === id);
  if (!ticket) throw new Error(`No ticket ${id}. Use <feature>/<NN>, as in the records.`);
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
  const why = refusal(cwd, ticket, pr, options.head);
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
  const interrupts = ownInterrupts({ cwd, dryRun: false }, log, true);
  const status = new StatusWriter(cwd, session, [ticket], [], options.statusRefreshMs);
  let outcome: MergeResult["outcome"];
  let reason: string | undefined;
  try {
    log(`\n=== Merging ${ticket.path} (${pr.url})`);
    status.startTicket(ticket, ["merge"]);
    status.setRole("merge", "working");
    try {
      updateLocalBranch(cwd, ticket.branch);
      if (!gitOk(cwd, "merge-base", "--is-ancestor", `origin/${base}`, `origin/${ticket.branch}`)) {
        outcome = "not-merged";
        reason = `${ticket.branch} is behind origin/${base} and the merger isn't available yet. Merge ${base} into the branch, push it, and merge again.`;
      } else if (interrupts.options.signal?.aborted) {
        outcome = "not-merged";
        reason = "The merge was stopped before the pull request was merged.";
      } else {
        try {
          await publisher.mergePullRequest({ cwd, number: pr.number, head: pr.head });
          outcome = "merged";
        } catch (error) {
          outcome = "not-merged";
          reason = `GitHub refused to merge the pull request: ${(error as Error).message}`;
        }
      }
    } catch (error) {
      outcome = "not-merged";
      reason = (error as Error).message;
    }
    status.setRole("merge", outcome === "merged" ? "done" : "failed");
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
      startedBy: "merge",
      endedAt: new Date().toISOString(),
      outcome,
      pullRequest: pr.url,
      ...(reason ? { reason } : {}),
    });
    if (outcome === "merged") {
      // Only once the merge is on record: nothing that goes wrong here may make it look refused.
      const warn = options.warn ?? console.warn;
      try {
        cleanUp(cwd, ticket.branch, base, pr.head, log, warn);
      } catch (error) {
        warn(`Warning: could not finish cleaning up after the merge: ${(error as Error).message}`);
      }
    }
    status.finishTicket(ticket, outcome, pr.url);
  } finally {
    interrupts.release();
    status.end();
  }
  log(outcome === "merged" ? `Merged ${pr.url}.` : `Not merged: ${reason}`);
  return { ticket: ticket.id, outcome, pullRequest: pr.url, ...(reason ? { reason } : {}) };
}
