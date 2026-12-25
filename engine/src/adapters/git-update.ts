import { spawnSync } from "node:child_process";
import { git } from "../git.ts";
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

/**
 * Makes the merge commit with Git alone, with no checkout and no worktree, pushes that exact commit to `origin` by its
 * id, and then sets the local branch to it. Returns the commit. A rejected push throws, leaving the local branch as it was.
 */
export function updateWithGit(cwd: string, update: GitUpdate): string {
  const { branch, head, baseCommit, tree, message } = update;
  const commit = git(cwd, "commit-tree", tree, "-p", head, "-p", baseCommit, "-m", message);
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
  return commit;
}
