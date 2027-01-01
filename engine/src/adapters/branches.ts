import { git, gitOk } from "../git.ts";

/** Removes any git worktree checked out on `branch` (discarding uncommitted edits) while keeping the branch itself. */
export function removeBranchWorktrees(cwd: string, branch: string): void {
  let listing: string;
  try {
    listing = git(cwd, "worktree", "list", "--porcelain");
  } catch {
    listing = "";
  }
  for (const block of listing.split("\n\n")) {
    const path = /^worktree (.+)$/m.exec(block)?.[1];
    if (path && block.split("\n").includes(`branch refs/heads/${branch}`)) {
      gitOk(cwd, "worktree", "remove", "--force", path);
    }
  }
  gitOk(cwd, "worktree", "prune");
}

/** Where a removed ticket branch's commits are kept: a local ref that is never pushed or fetched. */
export function failedBranchRef(branch: string, at: Date): string {
  return `refs/isengard/failed/${branch}/${at
    .toISOString()
    .replace(/\.\d+Z$/, "Z")
    .replaceAll(":", "")}`;
}

/**
 * Copies the branch's commits beyond `from` (the base branch, or a fix's starting commit) to a failed-branch ref, and
 * returns that ref, or undefined when the branch holds none. A run's own list of commits can't tell: one that
 * crashed after committing never reports them, so git is asked.
 */
export function backUpCommits(
  cwd: string,
  branch: string,
  from: string,
  at: Date,
): string | undefined {
  let ahead: string;
  try {
    ahead = git(cwd, "rev-list", "--count", `${from}..refs/heads/${branch}`);
  } catch {
    return undefined;
  }
  if (ahead === "0") return undefined;
  let time = at.getTime();
  let ref = failedBranchRef(branch, at);
  while (gitOk(cwd, "show-ref", "--verify", "--quiet", ref)) {
    time += 1000;
    ref = failedBranchRef(branch, new Date(time));
  }
  return gitOk(cwd, "update-ref", ref, `refs/heads/${branch}`, "") ? ref : undefined;
}

/**
 * Deletes a ticket branch so the ticket starts over, with the Sandcastle worktree still using it. Sandcastle keeps a
 * worktree that has uncommitted changes (a run stopped at once mid-edit), and git won't delete a branch a worktree
 * uses, so without this the branch stays and the ticket looks awaiting review for good. Uncommitted work in it is
 * discarded, as it is when a run ends with no commits. Commits on the branch are first copied to a failed-branch
 * ref (ADR 0015), whose name is returned.
 */
export function dropBranch(
  cwd: string,
  branch: string,
  baseBranch: string,
  at: Date,
): string | undefined {
  if (!gitOk(cwd, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`)) return undefined;
  const backup = backUpCommits(cwd, branch, baseBranch, at);
  removeBranchWorktrees(cwd, branch);
  gitOk(cwd, "branch", "-D", branch);
  return backup;
}

/**
 * Deletes the ticket branch from `origin` when it has one, so a fresh attempt can push. Returns whether a remote
 * branch was deleted. Throws, naming the branch and git's error, when the remote can't be asked or refuses.
 */
export function deleteRemoteBranch(cwd: string, branch: string): boolean {
  if (!gitOk(cwd, "remote", "get-url", "origin")) return false;
  try {
    if (git(cwd, "ls-remote", "--heads", "origin", branch) === "") return false;
    git(cwd, "push", "origin", "--delete", branch);
    return true;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Could not delete the remote branch ${branch}: ${detail}`, { cause: error });
  }
}

/** Whether a local branch of this name exists. */
export function localBranchExists(cwd: string, branch: string): boolean {
  return gitOk(cwd, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`);
}

/** The newest failed-branch ref kept for `branch` (refs are named by UTC time), or undefined when there is none. */
export function newestFailedRef(cwd: string, branch: string): string | undefined {
  try {
    const refs = git(cwd, "for-each-ref", "--format=%(refname)", `refs/isengard/failed/${branch}/`);
    return refs.split("\n").filter(Boolean).sort().at(-1);
  } catch {
    return undefined;
  }
}
