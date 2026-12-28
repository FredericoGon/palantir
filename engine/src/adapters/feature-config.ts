import { loadConfig, type Config } from "../config.ts";
import {
  featureBranchFor,
  featureOfBranch,
  missingFeatureBranchRefusal,
  notCheckedOutRefusal,
  notFetchedRefusal,
  notOnFeatureBranchRefusal,
  notOnOriginRefusal,
  watchFeatureRefusal,
  watchSettingRefusal,
} from "../core/feature-branch.ts";
import { git, gitOk } from "../git.ts";
import { readStatus } from "../status.ts";
import { claimHolder } from "./project-claim.ts";

/** The feature a folder works on, when the project sets `featureBranch`. */
export interface Feature {
  /** The feature's folder name in the tickets folder. */
  name: string;
  /** Its feature branch, which has taken the place of `baseBranch`. */
  branch: string;
  /** The project's own base branch, where the final pull request goes. */
  into: string;
}

export interface FeatureConfig {
  /** The configuration, with the feature branch as `baseBranch` and `feature` set when there is a feature. */
  config: Config;
  feature: Feature | undefined;
}

export interface FeatureConfigOptions {
  rolesDir?: string | undefined;
  pipeline?: string[] | undefined;
  /** The feature the command names, such as `plan <feature>` or `run <feature>/<NN>`; its branch must be checked out. */
  named?: string | undefined;
  /** Refuse when `origin` answers and lacks the feature branch; a check that can't reach `origin` passes. */
  checkOrigin?: boolean;
  /** Execution commands can refuse before feature branch detection contacts origin. */
  preflight?: (cwd: string, config: Config) => void;
  /** Explicit feature branch (passed on by a watch to its sessions, merges and fixes) instead of the checked-out one. */
  branch?: string | undefined;
  /** While a live watch holds the project's claim, read its feature branch from the live status instead of the checked-out one. */
  fromWatch?: boolean;
}

/** The feature branch of a live watch holding the project's claim, or undefined when none does. */
function watchFeatureBranch(cwd: string): string | undefined {
  const holder = claimHolder(cwd);
  if (holder?.command !== "watch") return undefined;
  const watch = readStatus(cwd)?.watch;
  return watch?.pid === holder.pid ? watch.featureBranch : undefined;
}

/** The watch's feature branch when the command works for or beside a watch; refuses when the settings don't fit it. */
function watchBranchFor(
  cwd: string,
  options: FeatureConfigOptions,
  pattern: string | undefined,
): string | undefined {
  const branch =
    options.branch ?? (options.fromWatch === true ? watchFeatureBranch(cwd) : undefined);
  if (branch === undefined) return undefined;
  if (pattern === undefined || featureOfBranch(pattern, branch) === undefined)
    throw new Error(watchSettingRefusal(branch));
  return branch;
}

function currentBranch(cwd: string): string {
  try {
    return git(cwd, "branch", "--show-current");
  } catch {
    return "";
  }
}

/** What `origin` has under the branch's name: `true`, `false`, or `undefined` when there is no `origin` or it can't be reached. */
function originHas(cwd: string, branch: string): boolean | undefined {
  if (!gitOk(cwd, "remote", "get-url", "origin")) return undefined;
  try {
    return git(cwd, "ls-remote", "--heads", "origin", `refs/heads/${branch}`) !== "";
  } catch {
    return undefined;
  }
}

/** The path of another worktree of the repository that has the branch checked out, if one does. */
function worktreeWith(cwd: string, branch: string): string | undefined {
  let listing: string;
  try {
    listing = git(cwd, "worktree", "list", "--porcelain");
  } catch {
    return undefined;
  }
  for (const entry of listing.split("\n\n")) {
    const lines = entry.split("\n");
    if (!lines.includes(`branch refs/heads/${branch}`)) continue;
    const path = lines.find((l) => l.startsWith("worktree "));
    if (path !== undefined) return path.slice("worktree ".length);
  }
  return undefined;
}

/** Whether `git switch` finds the branch without a fetch: it is a local branch, or one already fetched from `origin`. */
function canSwitchTo(cwd: string, branch: string): boolean {
  return (
    gitOk(cwd, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`) ||
    gitOk(cwd, "rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`)
  );
}

/** Why the folder can't work on the named feature, which isn't the checked-out one. */
function namedFeatureRefusal(cwd: string, config: Config, pattern: string, named: string): string {
  const branch = featureBranchFor(pattern, named);
  if (canSwitchTo(cwd, branch))
    return notCheckedOutRefusal(named, branch, worktreeWith(cwd, branch));
  if (originHas(cwd, branch) === true) return notFetchedRefusal(named, branch);
  return missingFeatureBranchRefusal(named, branch, config.baseBranch);
}

/**
 * The project's configuration for a command that works on one feature. Without `featureBranch` it is what
 * `loadConfig` gives. With it, the feature comes from the branch checked out in `cwd`, and that branch takes the place
 * of `baseBranch`; the command refuses, before anything starts, when that can't be worked out or isn't the feature it
 * names. Under a watch the feature is the watch's, and the command also refuses when the settings on the checked-out
 * branch have no `featureBranch` that matches it.
 */
export function loadFeatureConfig(cwd: string, options: FeatureConfigOptions = {}): FeatureConfig {
  const config = loadConfig(cwd, options.rolesDir, options.pipeline);
  options.preflight?.(cwd, config);
  const pattern = config.featureBranch;
  const watchBranch = watchBranchFor(cwd, options, pattern);
  if (pattern === undefined) return { config, feature: undefined };
  const current = watchBranch ?? currentBranch(cwd);
  const name = featureOfBranch(pattern, current);
  if (options.named !== undefined && name !== options.named) {
    if (watchBranch !== undefined) {
      throw new Error(
        watchFeatureRefusal(watchBranch, options.named, featureBranchFor(pattern, options.named)),
      );
    }
    throw new Error(namedFeatureRefusal(cwd, config, pattern, options.named));
  }
  if (name === undefined)
    throw new Error(notOnFeatureBranchRefusal(pattern, current, config.baseBranch));
  if (options.checkOrigin === true && originHas(cwd, current) === false)
    throw new Error(notOnOriginRefusal(current));
  return {
    config: { ...config, baseBranch: current, feature: name },
    feature: { name, branch: current, into: config.baseBranch },
  };
}
