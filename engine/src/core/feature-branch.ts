/**
 * The `featureBranch` setting: a branch name pattern such as `feature/{feature}`, where `{feature}` stands for a
 * feature's folder name in the tickets folder. This file checks a pattern, matches a branch to its feature and words the
 * refusals about the feature branch. It runs no Git.
 */

const FEATURE = "{feature}";

/** A feature's branch under the pattern. */
export function featureBranchFor(pattern: string, feature: string): string {
  return pattern.replace(FEATURE, feature);
}

/** The feature a ticket or plan id (`<feature>/<NN>` or `<feature>/plan`) names, or undefined when it has no `/`. */
export function featureOfTicketId(id: string): string | undefined {
  const feature = /^([^/\\]+)\/[^/]+$/.exec(id.trim())?.[1];
  return feature === undefined || feature === "." || feature === ".." ? undefined : feature;
}

/** The feature whose branch this is under the pattern, or undefined when the branch is not a feature branch. */
export function featureOfBranch(pattern: string, branch: string): string | undefined {
  const at = pattern.indexOf(FEATURE);
  if (at < 0) return undefined;
  const before = pattern.slice(0, at);
  const after = pattern.slice(at + FEATURE.length);
  if (branch.length <= before.length + after.length) return undefined;
  if (!branch.startsWith(before) || !branch.endsWith(after)) return undefined;
  const feature = branch.slice(before.length, branch.length - after.length);
  return feature.includes("/") ? undefined : feature;
}

/** `a/b/c` gives `a` and `a/b`: the folders Git would need for the branch. */
function folders(branch: string): string[] {
  const parts = branch.split("/");
  return parts.slice(1).map((_, i) => parts.slice(0, i + 1).join("/"));
}

/** A feature branch that one of `others` would need as a folder, or that would need one of them as a folder. */
function folderClash(
  pattern: string,
  features: string[],
  others: string[],
): { branch: string; other: string } | undefined {
  for (const other of others) {
    const folder = folders(other).find((f) => featureOfBranch(pattern, f) !== undefined);
    if (folder !== undefined) return { branch: folder, other };
    for (const feature of features) {
      const branch = featureBranchFor(pattern, feature);
      if (branch === other || branch.startsWith(`${other}/`)) return { branch, other };
    }
  }
  return undefined;
}

/**
 * Why the pattern can't be used next to this base branch and ticket branch pattern, or undefined when it can. The
 * reason reads after the key's name.
 */
export function featureBranchProblem(
  pattern: string,
  baseBranch: string,
  branchPattern: string,
): string | undefined {
  const count = pattern.split(FEATURE).length - 1;
  if (count !== 1) {
    return `must hold {feature} exactly once, where the feature's folder name goes, as in "feature/{feature}" (it holds it ${String(count)} times)`;
  }
  if (featureOfBranch(pattern, baseBranch) !== undefined) {
    return `also matches the base branch ${baseBranch}, so Isengard couldn't tell it from a feature branch`;
  }
  const features = ["csv-export", ...baseBranch.split("/")];
  const ticketBranches = features.flatMap((feature) =>
    ["01-first", "plan"].map((name) =>
      branchPattern.replaceAll(FEATURE, feature).replaceAll("{name}", name),
    ),
  );
  const matched = ticketBranches.find((b) => featureOfBranch(pattern, b) !== undefined);
  if (matched !== undefined) {
    return `also matches ticket and plan branches such as ${matched} ("branchPattern": "${branchPattern}"), so Isengard couldn't tell them from a feature branch`;
  }
  const clash = folderClash(pattern, features, [baseBranch, ...ticketBranches]);
  if (clash !== undefined) {
    const what =
      clash.other === baseBranch
        ? "the base branch"
        : `the ticket and plan branches ("branchPattern": "${branchPattern}"), such as`;
    return `gives branches such as ${clash.branch}, which Git can't hold next to ${what} ${clash.other}: one would be a folder of the other`;
  }
  return undefined;
}

/** The commands that create a feature's branch from the base branch and push it. */
function createCommands(branch: string, baseBranch: string): string {
  return `git switch -c ${branch} --no-track origin/${baseBranch}, then git push -u origin ${branch}`;
}

/**
 * The refusal when the checked-out branch is not a feature branch and the command names no feature. `isengard
 * tickets` gives it too, and Palantír shows that as a note of at most 300 characters.
 */
export function notOnFeatureBranchRefusal(
  pattern: string,
  current: string,
  baseBranch: string,
): string {
  const placeholder = featureBranchFor(pattern, "<feature>");
  const on = current === "" ? "a detached HEAD" : current;
  return `No feature branch is checked out: ${on} doesn't match ${pattern}. Check one out: git switch ${placeholder}. Or start a feature: ${createCommands(placeholder, baseBranch)}.`;
}

/** The refusal when the command names a feature whose branch exists neither here nor on `origin`. */
export function missingFeatureBranchRefusal(
  feature: string,
  branch: string,
  baseBranch: string,
): string {
  return `The feature ${feature} has no branch ${branch}, here or on origin. Create it from ${baseBranch} and push it: ${createCommands(branch, baseBranch)}.`;
}

/** The refusal when the command names a feature whose branch exists but isn't checked out in this folder. */
export function notCheckedOutRefusal(
  feature: string,
  branch: string,
  worktree: string | undefined,
): string {
  const where =
    worktree === undefined
      ? `Check it out: git switch ${branch}`
      : `It is checked out in the worktree ${worktree}: run Isengard there`;
  return `The feature ${feature} is worked on from its branch ${branch}, which isn't checked out here. ${where}.`;
}

/** The refusal when the command names a feature whose branch is on `origin` but was never fetched, so `git switch` alone would fail. */
export function notFetchedRefusal(feature: string, branch: string): string {
  return `The feature ${feature} is worked on from its branch ${branch}, which is on origin but not here yet. Get it and check it out: git fetch origin, then git switch ${branch}.`;
}

/** The refusal when `origin` answers and has no feature branch, so pull requests would have nowhere to go. */
export function notOnOriginRefusal(branch: string): string {
  return `origin has no branch ${branch}, so the pull requests would have nowhere to go. Push it first: git push -u origin ${branch}`;
}

/**
 * The refusal when `featureBranch` is set and a ticket's or plan's open pull request goes into another branch,
 * because merging it would move that branch instead of the feature branch.
 */
export function wrongPullRequestBaseRefusal(
  pullRequest: { number: number; url: string },
  actualBase: string | undefined,
  featureBranch: string,
): string {
  const into = actualBase ?? "an unknown branch";
  return `Pull request #${String(pullRequest.number)} (${pullRequest.url}) goes into ${into}, not the feature branch ${featureBranch}. Change the pull request's base to ${featureBranch} on GitHub first.`;
}

/**
 * The refusal when the settings on the checked-out branch don't fit the feature branch a watch started on: without it
 * the watch's work would go into the base branch.
 */
export function watchSettingRefusal(watchBranch: string): string {
  return `A watch is running on ${watchBranch}, but the "featureBranch" setting on the branch checked out now is missing or doesn't match it. Nothing starts until the settings match again: git switch ${watchBranch}, or stop the watch.`;
}

/** The refusal when a watch holds the project on one feature branch and a command names another feature. */
export function watchFeatureRefusal(watchBranch: string, named: string, branch: string): string {
  return `A watch is running on ${watchBranch}, so this folder is working on that feature, not ${named} (${branch}). Stop the watch first, or work on ${named} in a worktree of ${branch}.`;
}

/** Tickets whose status is neither `done` nor `wontfix`, so they still hold back the final pull request. */
export function openForFinish<T extends { status: string }>(tickets: readonly T[]): T[] {
  return tickets.filter((t) => t.status !== "done" && t.status !== "wontfix");
}

/** Whether a feature's tickets on `origin/<feature branch>` are ready for `isengard finish`: every ticket `done` or `wontfix`, with at least one `done`. */
export function isReadyToFinish(tickets: readonly { status: string }[]): boolean {
  return tickets.some((t) => t.status === "done") && openForFinish(tickets).length === 0;
}

/** How far behind the base branch the feature branch is, for the first line of `isengard tickets`. */
function formatBehind(behind: number | null, into: string): string {
  if (behind === null) return `commits behind ${into} unknown`;
  const commits = behind === 1 ? "1 commit" : `${String(behind)} commits`;
  return `${commits} behind ${into}`;
}

/** The first line of `isengard tickets` when the project sets `featureBranch`. */
export function featureOverviewHeader(
  branch: string,
  source: "local" | "origin",
  into: string,
  behind: number | null,
): string {
  return `Feature branch ${branch} (${source}), ${formatBehind(behind, into)}`;
}

/** Shown by `tickets`, `run` and `merge` once every ticket of the feature is `done` or `wontfix` on `origin/<feature branch>`. */
export function readyToFinishMessage(branch: string, into: string): string {
  return `Ready to finish ${branch}. Run \`isengard finish\` to open the final pull request into ${into}.`;
}
