import { execFileSync } from "node:child_process";
import { isReadyToFinish, readyToFinishMessage } from "../core/feature-branch.ts";
import { git, gitOk } from "../git.ts";
import { ticketsOnBranch, type BranchTicket } from "../tickets.ts";
import type { Feature } from "./feature-config.ts";

/** The feature's tickets as committed on `origin/<feature branch>`, or `[]` when that ref doesn't exist. */
export function originFeatureTickets(
  cwd: string,
  feature: Pick<Feature, "name" | "branch">,
  ticketsDir: string,
): BranchTicket[] {
  return ticketsOnBranch(cwd, `refs/remotes/origin/${feature.branch}`, feature.name, ticketsDir);
}

/** True when every ticket of the feature on `origin/<feature branch>` is `done` or `wontfix`, with at least one `done`. */
export function isFeatureReadyToFinish(
  cwd: string,
  feature: Pick<Feature, "name" | "branch">,
  ticketsDir: string,
): boolean {
  return isReadyToFinish(originFeatureTickets(cwd, feature, ticketsDir));
}

/** Commits on `targetRef` not yet on `branchRef`, or `null` when git can't count them (e.g. a ref was never fetched). */
export function commitsBehind(cwd: string, branchRef: string, targetRef: string): number | null {
  try {
    const raw = git(cwd, "rev-list", "--count", `${branchRef}..${targetRef}`);
    return /^\d+$/.test(raw) ? Number(raw) : null;
  } catch {
    return null;
  }
}

/**
 * Fetches the project's base branch from `origin` so `behind` counts new commits on it.
 * A failure only warns and never stops the run or the watch check.
 */
export function fetchBaseBranch(
  cwd: string,
  baseBranch: string,
  warn: (line: string) => void,
): void {
  if (!gitOk(cwd, "remote", "get-url", "origin")) return;
  try {
    execFileSync(
      "git",
      ["fetch", "--quiet", "origin", `+refs/heads/${baseBranch}:refs/remotes/origin/${baseBranch}`],
      {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      },
    );
  } catch (error) {
    const err = error as Error & { stderr?: string | null };
    const stderr = err.stderr?.trim() ?? "";
    const raw = stderr !== "" ? stderr : err.message;
    const reason =
      raw
        .split("\n")
        .find((l) => l.trim() !== "")
        ?.trim() ?? "git fetch failed";
    warn(
      `Warning: cannot fetch base branch ${baseBranch} from origin (${reason}); carrying on with what is known.`,
    );
  }
}

/** Logs the `isengard finish` prompt when the feature is ready to finish on `origin/<feature branch>`. */
export function logIfReadyToFinish(
  cwd: string,
  feature: Feature | undefined,
  ticketsDir: string,
  log: (line: string) => void,
): void {
  if (feature !== undefined && isFeatureReadyToFinish(cwd, feature, ticketsDir)) {
    log(readyToFinishMessage(feature.branch, feature.into));
  }
}
