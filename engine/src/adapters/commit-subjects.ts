import { unkeyedCommitWarning, type CommitSubject } from "../core/commit-key.ts";
import { git, gitOk } from "../git.ts";

/** The subject and merge state of each commit, in the order given. */
export function commitSubjects(cwd: string, shas: readonly string[]): CommitSubject[] {
  if (shas.length === 0) return [];
  const listed = git(cwd, "log", "--no-walk=unsorted", "--format=%H%x00%P%x00%s", ...shas, "--");
  return listed.split("\n").map((line) => {
    const [sha = "", parents = "", subject = ""] = line.split("\0");
    return { sha, subject, merge: parents.split(" ").length > 1 };
  });
}

/**
 * Warns once about the new commits whose message misses the ticket key's prefix. Without a key it does
 * nothing; it never changes a commit, and a failure to read the commits is only a warning of its own.
 */
export function warnOnUnkeyedCommits(
  cwd: string,
  key: string | undefined,
  branch: string,
  shas: readonly string[],
  warn: (line: string) => void,
): void {
  if (key === undefined || shas.length === 0) return;
  try {
    const warning = unkeyedCommitWarning(key, branch, commitSubjects(cwd, shas));
    if (warning !== undefined) warn(warning);
  } catch (error) {
    warn(
      `Could not check the commit messages on ${branch} for "${key}: ": ${(error as Error).message}`,
    );
  }
}

/** The commits that are not already on the base: those a merge of the base brought in are not the role's own. */
export const notFromBase = (cwd: string, shas: readonly string[], baseCommit: string): string[] =>
  shas.filter((sha) => !gitOk(cwd, "merge-base", "--is-ancestor", sha, baseCommit));
