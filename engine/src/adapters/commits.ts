import type { Sandbox } from "@ai-hero/sandcastle";
import { lstatSync, rmdirSync } from "node:fs";
import { resolve } from "node:path";
import { git } from "../git.ts";

/** A run ended, but Git could not say what it committed. The branch may hold work, so it must be kept. */
export class UnreadableCommitsError extends Error {}

/**
 * Wraps a sandbox so that each run's commits are read by Isengard. Sandcastle returns an empty list when its own
 * `git rev-list` fails, which looks like an agent that committed nothing, and Isengard deletes such a branch.
 * Here a failure to read them throws `UnreadableCommitsError` instead.
 */
export function withOwnCommitList(
  sandbox: Sandbox,
  warn: (line: string) => void,
  onFailedRunCommits?: (shas: string[]) => void,
): Sandbox {
  // Git is asked from the ticket's worktree: it keeps working there when `.git/commondir` breaks the main repository.
  const { worktreePath, branch } = sandbox;
  return {
    ...sandbox,
    run: async (options) => {
      removeStrayCommondir(worktreePath, warn);
      const before = git(worktreePath, "rev-parse", "HEAD");
      let result;
      try {
        result = await sandbox.run(options);
      } catch (error) {
        try {
          onFailedRunCommits?.(commitsSince(worktreePath, before, branch).map(({ sha }) => sha));
        } catch {
          // Measuring the failed run is best effort. Preserve its original error if Git cannot read the branch.
        }
        throw error;
      }
      removeStrayCommondir(worktreePath, warn);
      return { ...result, commits: commitsSince(worktreePath, before, branch) };
    },
  };
}

export function commitsSince(
  worktreePath: string,
  before: string,
  branch: string,
): { sha: string }[] {
  try {
    const listed = git(worktreePath, "rev-list", "--reverse", `${before}..refs/heads/${branch}`);
    return listed === "" ? [] : listed.split("\n").map((sha) => ({ sha }));
  } catch (error) {
    throw new UnreadableCommitsError(
      `Could not read the commits on ${branch}, so the branch was kept. Look at it before you run the ticket again. ${(error as Error).message}`,
      { cause: error },
    );
  }
}

/**
 * Sandcastle mounts the file `.git/commondir` into its containers, and Docker can leave an empty directory there
 * instead. Every Git command in the main repository then fails. Only an empty directory is ever removed.
 */
function removeStrayCommondir(worktreePath: string, warn: (line: string) => void): void {
  try {
    const path = resolve(
      worktreePath,
      git(worktreePath, "rev-parse", "--git-common-dir"),
      "commondir",
    );
    if (!lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) return;
    rmdirSync(path);
    warn(
      `Removed an empty directory at ${path}: the sandbox left it there, and it breaks every Git command in the repository.`,
    );
  } catch (error) {
    warn(`Could not check .git/commondir: ${(error as Error).message}`);
  }
}
