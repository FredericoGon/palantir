import { spawnSync } from "node:child_process";
import { git, gitRaw } from "../git.ts";
import { worktrees } from "./pull-request-branch.ts";

/** The tree of Git's own merge of `baseCommit` into `head`, or undefined when that merge conflicts; changes nothing. */
export function mergeTreeOf(cwd: string, head: string, baseCommit: string): string | undefined {
  const result = spawnSync("git", ["merge-tree", "--write-tree", head, baseCommit], {
    cwd,
    encoding: "utf8",
  });
  if (result.status === 1) return undefined;
  if (result.status !== 0) {
    throw new Error(
      `git merge-tree failed: ${result.stderr.trim() || `exit ${String(result.status)}`}`,
    );
  }
  const tree = result.stdout.split("\n")[0]?.trim() ?? "";
  if (tree === "") throw new Error("git merge-tree printed no tree");
  return tree;
}

export interface GitUpdate {
  branch: string;
  /** The branch's head before the update: the merge commit's first parent. */
  head: string;
  /** The fetched base commit: the merge commit's second parent. */
  baseCommit: string;
  /** Git's own merge tree of the two. */
  tree: string;
  message: string;
}

/** Makes the merge commit with Git alone, with no checkout and no worktree, and returns it; changes no branch. */
export function makeMergeCommit(cwd: string, update: GitUpdate): string {
  const { head, baseCommit, tree, message } = update;
  return git(cwd, "commit-tree", tree, "-p", head, "-p", baseCommit, "-m", message);
}

/**
 * Pushes `commit` to `origin` by its id, never the local branch, and then sets the local branch to it. A rejected
 * push throws, leaving the local branch as it was.
 */
export function pushMergeCommit(cwd: string, branch: string, commit: string): void {
  try {
    git(cwd, "push", "--quiet", "origin", `${commit}:refs/heads/${branch}`);
  } catch (error) {
    throw new Error(`Pushing ${branch} was rejected: ${(error as Error).message}`, {
      cause: error,
    });
  }
  const checkedOut = worktrees(cwd).find((w) => w.branch === branch);
  if (checkedOut) git(checkedOut.path, "reset", "--hard", "--quiet", commit);
  else git(cwd, "branch", "--force", branch, commit);
}

/** Makes the merge commit, pushes it by its id and sets the local branch to it. Returns the commit. */
export function updateWithGit(cwd: string, update: GitUpdate): string {
  const commit = makeMergeCommit(cwd, update);
  pushMergeCommit(cwd, update.branch, commit);
  return commit;
}

/** Whether `after` is exactly what Git's own merge of `baseCommit` into `before` gives. */
export function isPlainMerge(
  cwd: string,
  before: string,
  baseCommit: string,
  after: string,
): boolean {
  return mergeTreeOf(cwd, before, baseCommit) === git(cwd, "rev-parse", `${after}^{tree}`);
}

/** Whether `after` differs from Git's own merge of `baseCommit` into `before` at most in `ticketPath`. */
export function isPlainMergeExcept(
  cwd: string,
  before: string,
  baseCommit: string,
  after: string,
  ticketPath: string,
): boolean {
  const tree = mergeTreeOf(cwd, before, baseCommit);
  if (tree === undefined) return false;
  const changed = gitRaw(cwd, "diff-tree", "-r", "--name-only", "-z", tree, after)
    .split("\0")
    .filter((file) => file !== "");
  return changed.every((file) => file === ticketPath);
}

/** Fetches `origin/<base>` and returns whether it moved away from `expected`. */
export function hasBaseMoved(cwd: string, base: string, expected: string): boolean {
  try {
    git(cwd, "fetch", "--quiet", "origin", base);
  } catch (error) {
    throw new Error(`Cannot fetch ${base} from origin: ${(error as Error).message}`, {
      cause: error,
    });
  }
  return git(cwd, "rev-parse", `origin/${base}`) !== expected;
}
