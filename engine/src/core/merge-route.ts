import { commitPrefix } from "./commit-key.ts";

/**
 * How a merge goes once the refusals let it through: `up-to-date` merges as it is, `git` updates the branch with Git
 * alone, `check` updates it with Git and runs the project's check on the result with no agent, and `merger` starts
 * the merger.
 */
export type MergeRoute = "up-to-date" | "git" | "check" | "merger";

/** What the route depends on, all known before anything starts. */
export interface MergeSituation {
  /** Whether the branch lacks the fetched base commit. */
  behind: boolean;
  /** Whether a merger's answered Question is being resumed. */
  resuming: boolean;
  /** Whether Git's own merge of the base into the branch conflicts. */
  conflict: boolean;
  /** Whether the branch is a feature's plan. */
  plan: boolean;
  /** Whether the project sets `check`. */
  hasCheck: boolean;
}

export interface MergeDecision {
  route: MergeRoute;
  /** Whether to tell the developer that setting `check` would let Isengard merge without an agent. */
  suggestCheck: boolean;
  /** Whether to check the merger's committed update after a conflict or an answer. */
  checkResolution?: boolean;
}

/** The line Isengard prints when a behind ticket needs the merger only because the project has no `check`. */
export const SUGGEST_CHECK_LINE =
  "Setting `check` in `.isengard/config.json` lets Isengard merge a branch that is behind without an agent.";

/** Decides the route of a merge; a behind ticket with no conflict is checked when the project sets `check`. */
export function mergeRoute(situation: MergeSituation): MergeDecision {
  if (situation.resuming) {
    return {
      route: "merger",
      suggestCheck: false,
      checkResolution: situation.hasCheck && !situation.plan,
    };
  }
  if (!situation.behind) return { route: "up-to-date", suggestCheck: false };
  if (situation.conflict) {
    return {
      route: "merger",
      suggestCheck: false,
      checkResolution: situation.hasCheck && !situation.plan,
    };
  }
  if (situation.plan) return { route: "git", suggestCheck: false };
  if (situation.hasCheck) return { route: "check", suggestCheck: false };
  return { route: "merger", suggestCheck: true };
}

/** The message of the merge commit Isengard makes with Git: `Merge <base> into <branch>`, after the key's prefix when there is one. */
export function gitMergeMessage(base: string, branch: string, key: string | undefined): string {
  const message = `Merge ${base} into ${branch}`;
  return key === undefined ? message : `${commitPrefix(key)}${message}`;
}
