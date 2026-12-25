import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { git } from "./git.ts";
import type { CheckName, PullRequestCheck } from "./core/github-checks.ts";
import type { ReviewComments } from "./core/fix-comments.ts";
import { readEarlierChecks } from "./adapters/earlier-checks.ts";
import { readReviewComments } from "./adapters/review-reader.ts";

export interface PullRequestRequest {
  /** Directory of the project's git repository. */
  cwd: string;
  branch: string;
  base: string;
  title: string;
  body: string;
  /** Opens it as a draft: the work is finished but a human check remains. */
  draft?: boolean;
  /** When true, opens the pull request for what is already on `origin` without pushing the local branch. */
  skipPush?: boolean;
}

export type { PullRequestCheck } from "./core/github-checks.ts";

export interface OpenPullRequest {
  number: number;
  url: string;
  /** The commit the pull request's branch is at on GitHub. */
  head: string;
  /** The branch the pull request goes into (`baseRefName`), when reported. */
  base?: string;
  draft: boolean;
  checks: PullRequestCheck[];
}

/** Opens pull requests: all that a session of agents needs of GitHub. */
export interface PullRequestOpener {
  /** Publishes the branch and opens a pull request; returns its URL. */
  openPullRequest(request: PullRequestRequest): Promise<string>;
}

export interface Publisher extends PullRequestOpener {
  /** The open pull request whose head is the branch (and base matches when given), or null when there is none. */
  findOpenPullRequest(request: { cwd: string; branch: string; base?: string; signal?: AbortSignal | undefined; timeoutMs?: number }): Promise<OpenPullRequest | null>;
  /**
   * The checks GitHub ran on the pull request's latest commit before `head` that has any; an empty list when none has.
   * Right after a push GitHub lists no checks on the new commit yet, and this tells which to expect. Rejects with `gh`'s reason.
   */
  readEarlierChecks(request: { cwd: string; number: number; head: string }): Promise<CheckName[]>;
  /**
   * Merges the pull request with a merge commit, only when its head is still `head`. Rejects with GitHub's reason
   * when it refuses (a required review, a branch rule, a moved head).
   */
  mergePullRequest(request: { cwd: string; number: number; head: string }): Promise<void>;
  /** Takes the pull request out of draft. */
  markPullRequestReady(request: { cwd: string; number: number }): Promise<void>;
  /** Turns the pull request into a draft. Rejects with `gh`'s reason, as some GitHub plans don't support it. */
  convertToDraft(request: { cwd: string; number: number }): Promise<void>;
  /**
   * The signed-in account and the pull request's review threads, reviews and plain comments, each list read to its last
   * page. `pageSize` is for tests; the default is GitHub's largest. Rejects with `gh`'s reason.
   */
  readReviewComments(request: { cwd: string; number: number; pageSize?: number }): Promise<ReviewComments>;
  /** Adds one comment to the pull request. Resolves to the comment's URL (a string) when the publisher knows it. */
  commentOnPullRequest(request: { cwd: string; number: number; body: string }): Promise<unknown>;
  /** Reads the pull request's text (`body`). Rejects with `gh`'s reason. */
  readPullRequestBody(request: { cwd: string; number: number }): Promise<string>;
  /** Replaces the pull request's text (`body`), leaving its title and draft state alone. Rejects with `gh`'s reason. */
  updatePullRequestBody(request: { cwd: string; number: number; body: string }): Promise<void>;
  /**
   * Whether the repository pull requests open in is public. `PRIVATE` and `INTERNAL` are `not-public`; anything else,
   * a failed lookup included, is `public`, so a lookup that fails never weakens the search for private details. Never rejects.
   */
  readVisibility(request: { cwd: string }): Promise<Visibility>;
}

/** Whether the project's repository is public: `public` also stands for a visibility that could not be read. */
export type Visibility = "public" | "not-public";

/** The visibility `gh repo view --json visibility` printed: `not-public` only for `PRIVATE` and `INTERNAL`. */
function visibilityOf(out: string): Visibility {
  let parsed: unknown;
  try {
    parsed = JSON.parse(out);
  } catch {
    return "public";
  }
  if (typeof parsed !== "object" || parsed === null || !("visibility" in parsed)) return "public";
  return parsed.visibility === "PRIVATE" || parsed.visibility === "INTERNAL" ? "not-public" : "public";
}

interface RollupItem {
  name?: string;
  workflowName?: string;
  context?: string;
  status?: string;
  conclusion?: string;
  state?: string;
}

const execFileAsync = promisify(execFile);

function checkOf(item: RollupItem): PullRequestCheck {
  const name = item.name ?? item.context ?? "unnamed check";
  if (item.context !== undefined) {
    const state = (item.state ?? "").toUpperCase();
    return { name, state: state === "SUCCESS" ? "passed" : ["PENDING", "EXPECTED"].includes(state) ? "pending" : "failed" };
  }
  const workflow = item.workflowName ?? "";
  if ((item.status ?? "").toUpperCase() !== "COMPLETED") return { name, workflow, state: "pending" };
  return { name, workflow, state: ["SUCCESS", "NEUTRAL", "SKIPPED"].includes((item.conclusion ?? "").toUpperCase()) ? "passed" : "failed" };
}

function reasonOf(error: unknown): string {
  const stderr = (error as { stderr?: unknown }).stderr;
  const text = typeof stderr === "string" ? stderr : Buffer.isBuffer(stderr) ? stderr.toString("utf8") : "";
  return text.trim() || (error as Error).message;
}

/** Pushes with git and works with pull requests through the `gh` CLI. It never merges around a rule: no `--admin`, no `--auto`. */
export const ghPublisher: Publisher = {
  async openPullRequest({ cwd, branch, base, title, body, draft, skipPush }) {
    if (skipPush !== true) git(cwd, "push", "-u", "origin", branch);
    const args = ["pr", "create", "--base", base, "--head", branch, "--title", title, "--body", body];
    if (draft) args.push("--draft");
    return execFileSync("gh", args, { cwd, encoding: "utf8" }).trim();
  },

  async findOpenPullRequest({ cwd, branch, base, signal, timeoutMs }) {
    const args = ["pr", "list", "--state", "open", "--head", branch];
    if (base !== undefined) args.push("--base", base);
    args.push("--json", "number,url,headRefOid,baseRefName,isDraft,statusCheckRollup");
    let out: string;
    try {
      ({ stdout: out } = await execFileAsync("gh", args, { cwd, encoding: "utf8", signal, timeout: timeoutMs }));
    } catch (error) {
      throw new Error(reasonOf(error), { cause: error });
    }
    const found = (JSON.parse(out) as { number: number; url: string; headRefOid: string; baseRefName?: string; isDraft: boolean; statusCheckRollup?: RollupItem[] }[])[0];
    if (!found) return null;
    return {
      number: found.number,
      url: found.url,
      head: found.headRefOid,
      ...(found.baseRefName !== undefined ? { base: found.baseRefName } : {}),
      draft: found.isDraft,
      checks: (found.statusCheckRollup ?? []).map(checkOf),
    };
  },

  readEarlierChecks({ cwd, number, head }) {
    try {
      return Promise.resolve(readEarlierChecks(cwd, number, head));
    } catch (error) {
      return Promise.reject(new Error(reasonOf(error), { cause: error }));
    }
  },

  async commentOnPullRequest({ cwd, number, body }) {
    try {
      const out = execFileSync("gh", ["pr", "comment", String(number), "--body", body], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      return /https?:\/\/\S+/.exec(out)?.[0];
    } catch (error) {
      throw new Error(reasonOf(error));
    }
  },

  async markPullRequestReady({ cwd, number }) {
    try {
      execFileSync("gh", ["pr", "ready", String(number)], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      throw new Error(reasonOf(error));
    }
  },

  convertToDraft({ cwd, number }) {
    try {
      execFileSync("gh", ["pr", "ready", String(number), "--undo"], {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      return Promise.resolve();
    } catch (error) {
      return Promise.reject(new Error(reasonOf(error), { cause: error }));
    }
  },

  readReviewComments({ cwd, number, pageSize }) {
    try {
      return Promise.resolve(readReviewComments(cwd, number, pageSize));
    } catch (error) {
      return Promise.reject(new Error(reasonOf(error), { cause: error }));
    }
  },

  readPullRequestBody({ cwd, number }) {
    try {
      const out = execFileSync("gh", ["pr", "view", String(number), "--json", "body"], {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      const parsed: unknown = JSON.parse(out);
      if (typeof parsed !== "object" || parsed === null || !("body" in parsed)) {
        return Promise.reject(new Error("gh pr view returned an unexpected pull request body."));
      }
      if (typeof parsed.body === "string") return Promise.resolve(parsed.body);
      if (parsed.body === null) return Promise.resolve("");
      return Promise.reject(new Error("gh pr view returned an unexpected pull request body."));
    } catch (error) {
      return Promise.reject(new Error(reasonOf(error), { cause: error }));
    }
  },

  updatePullRequestBody({ cwd, number, body }) {
    try {
      execFileSync("gh", ["pr", "edit", String(number), "--body", body], {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      return Promise.resolve();
    } catch (error) {
      return Promise.reject(new Error(reasonOf(error), { cause: error }));
    }
  },

  readVisibility({ cwd }) {
    try {
      const out = execFileSync("gh", ["repo", "view", "--json", "visibility"], {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 30_000,
      });
      return Promise.resolve(visibilityOf(out));
    } catch {
      return Promise.resolve("public");
    }
  },

  async mergePullRequest({ cwd, number, head }) {
    try {
      execFileSync("gh", ["pr", "merge", String(number), "--merge", "--match-head-commit", head], {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      throw new Error(reasonOf(error));
    }
  },
};

/** The publisher as a full `Publisher` when it is one (a test's may only open pull requests); undefined otherwise. */
export function asPublisher(publisher: PullRequestOpener | undefined): Publisher | undefined {
  return publisher && "findOpenPullRequest" in publisher ? (publisher as Publisher) : undefined;
}
