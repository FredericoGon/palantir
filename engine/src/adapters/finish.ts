import { execFileSync, spawnSync } from "node:child_process";
import { openForFinish } from "../core/feature-branch.ts";
import {
  finalPullRequestBody,
  finalPullRequestTitle,
  replaceTicketList,
} from "../core/final-pull-request.ts";
import { ticketKeyFor } from "../core/ticket-key.ts";
import { specPath } from "../core/ticket-paths.ts";
import { git, gitOk } from "../git.ts";
import { ghPublisher, type OpenPullRequest, type Publisher } from "../publisher.ts";
import type { BranchTicket } from "../tickets.ts";
import { loadFeatureConfig, type Feature } from "./feature-config.ts";
import { resolveAnalysisEnv } from "./analysis-env.ts";
import { commitsBehind, originFeatureTickets } from "./feature-state.ts";

export interface FinishOptions {
  /** The project's root directory. */
  cwd: string;
  rolesDir?: string | undefined;
  log?: ((line: string) => void) | undefined;
  warn?: ((line: string) => void) | undefined;
  publisher?: Publisher | undefined;
}

export type FinishAction = "opened" | "updated" | "up-to-date";

export interface FinishResult {
  feature: string;
  branch: string;
  base: string;
  pullRequest: string;
  action: FinishAction;
  warnings: string[];
}

const MIN_GIT_MAJOR = 2;
const MIN_GIT_MINOR = 38;

function checkGitVersion(cwd: string): void {
  const match = /(\d+)\.(\d+)/.exec(git(cwd, "version"));
  if (match === null) return;
  const major = Number(match.at(1));
  const minor = Number(match.at(2));
  if (major < MIN_GIT_MAJOR || (major === MIN_GIT_MAJOR && minor < MIN_GIT_MINOR)) {
    throw new Error(
      `Git ${String(MIN_GIT_MAJOR)}.${String(MIN_GIT_MINOR)} or newer is needed to finish (this is ${match[0]}).`,
    );
  }
}

function errorLine(error: unknown): string {
  const err = error as Error & { stderr?: string | Buffer | null };
  const stderr =
    typeof err.stderr === "string"
      ? err.stderr
      : Buffer.isBuffer(err.stderr)
        ? err.stderr.toString("utf8")
        : "";
  const raw = stderr.trim() !== "" ? stderr : err.message;
  return (
    raw
      .split("\n")
      .find((line) => line.trim() !== "")
      ?.trim() ?? "git fetch failed"
  );
}

function fetchOriginBranch(cwd: string, branch: string): void {
  try {
    execFileSync(
      "git",
      ["fetch", "--quiet", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`],
      {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      },
    );
  } catch (error) {
    const reason = errorLine(error);
    if (/couldn't find remote ref/i.test(reason)) {
      throw new Error(`origin has no branch ${branch}.`, { cause: error });
    }
    throw new Error(`Cannot fetch ${branch} from origin: ${reason}`, { cause: error });
  }
}

function fetchOriginBranches(cwd: string, feature: Feature): void {
  if (!gitOk(cwd, "remote", "get-url", "origin")) {
    throw new Error('Cannot reach origin: no remote named "origin" is configured.');
  }
  fetchOriginBranch(cwd, feature.branch);
  fetchOriginBranch(cwd, feature.into);
}

function openTicketsRefusal(feature: Feature, open: readonly BranchTicket[]): string {
  const count = open.length === 1 ? "1 ticket is" : `${String(open.length)} tickets are`;
  const lines = open.map(
    (t) => `- ${t.id}: ${t.title} (${t.status !== "" ? t.status : "unknown"})`,
  );
  return [
    `Cannot finish ${feature.name}: ${count} neither done nor wontfix on origin/${feature.branch}:`,
    ...lines,
  ].join("\n");
}

function checkTicketsForFinish(cwd: string, feature: Feature, ticketsDir: string): BranchTicket[] {
  const tickets = originFeatureTickets(cwd, feature, ticketsDir);
  const open = openForFinish(tickets);
  if (open.length > 0) throw new Error(openTicketsRefusal(feature, open));
  if (!tickets.some((t) => t.status === "done")) {
    throw new Error(`Cannot finish ${feature.name}: origin/${feature.branch} has no done ticket.`);
  }
  return tickets;
}

function conflictRefusal(feature: Feature, files: readonly string[]): string {
  const fileLines = files.map((file) => `- ${file}`);
  return [
    `Merging ${feature.branch} into ${feature.into} would conflict:`,
    ...(fileLines.length > 0 ? fileLines : ["- (conflicted files not listed by git)"]),
    "",
    `Bring ${feature.into} into ${feature.branch} first:`,
    "  git fetch origin",
    `  git merge origin/${feature.into}`,
    "  # resolve the conflicts and commit",
    "  git push",
  ].join("\n");
}

function checkMergeWithBase(cwd: string, feature: Feature): void {
  const baseRef = `refs/remotes/origin/${feature.into}`;
  const featureRef = `refs/remotes/origin/${feature.branch}`;
  const result = spawnSync(
    "git",
    ["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", baseRef, featureRef],
    { cwd, encoding: "utf8" },
  );
  if (result.error !== undefined) throw result.error;
  if (result.status === 1) {
    const files = result.stdout
      .split("\0")
      .slice(1)
      .filter((file) => file !== "");
    throw new Error(conflictRefusal(feature, files));
  }
  if (result.status !== 0) {
    const reason = result.stderr.trim();
    throw new Error(
      reason !== ""
        ? reason
        : `git merge-tree failed with status ${String(result.status ?? "unknown")}`,
    );
  }
  const mergedTree = result.stdout.split("\0").at(0) ?? "";
  const baseTree = git(cwd, "rev-parse", `${baseRef}^{tree}`);
  if (mergedTree === baseTree) {
    throw new Error(
      `Merging ${feature.branch} into ${feature.into} would change nothing (for example, the feature may already have been merged).`,
    );
  }
}

function collectWarnings(cwd: string, feature: Feature, warn: (line: string) => void): void {
  const featureRef = `refs/remotes/origin/${feature.branch}`;
  const baseRef = `refs/remotes/origin/${feature.into}`;
  const behind = commitsBehind(cwd, featureRef, baseRef);
  if (behind !== null && behind > 0) {
    const commits = behind === 1 ? "1 commit" : `${String(behind)} commits`;
    warn(
      `Warning: ${feature.branch} is ${commits} behind origin/${feature.into} (no conflicts); carrying on.`,
    );
  }
  const localAhead = commitsBehind(cwd, featureRef, `refs/heads/${feature.branch}`);
  if (localAhead !== null && localAhead > 0) {
    const commits = localAhead === 1 ? "1 local commit" : `${String(localAhead)} local commits`;
    warn(`Warning: ${feature.branch} has ${commits} not on origin; not pushing.`);
  }
}

function specOnBranch(cwd: string, ref: string, specPath: string): string | undefined {
  try {
    return git(cwd, "show", `${ref}:${specPath}`);
  } catch {
    return undefined;
  }
}

async function refreshOpenPullRequest(
  cwd: string,
  publisher: Publisher,
  existing: OpenPullRequest,
  tickets: readonly BranchTicket[],
  log: (line: string) => void,
): Promise<"updated" | "up-to-date"> {
  const currentBody = await publisher.readPullRequestBody({ cwd, number: existing.number });
  const nextBody = replaceTicketList(currentBody, tickets);
  if (nextBody === currentBody) {
    log(`Final pull request already up to date: ${existing.url}`);
    return "up-to-date";
  }
  await publisher.updatePullRequestBody({ cwd, number: existing.number, body: nextBody });
  log(`Final pull request updated: ${existing.url}`);
  return "updated";
}

/**
 * Checks the folder's feature branch on `origin` against the base branch and opens or refreshes the final
 * pull request. Takes no claim, writes no record, starts no agent, and changes no local branch or file.
 */
export async function finish(options: FinishOptions): Promise<FinishResult> {
  const { cwd } = options;
  const log = options.log ?? console.log;
  const warnOut = options.warn ?? console.warn;
  const publisher = options.publisher ?? ghPublisher;
  const warnings: string[] = [];
  const recordWarn = (line: string): void => {
    warnings.push(line);
    warnOut(line);
  };

  const { config, feature } = loadFeatureConfig(cwd, {
    rolesDir: options.rolesDir,
    checkOrigin: true,
    preflight: resolveAnalysisEnv,
  });
  if (feature === undefined) {
    throw new Error(
      'This project has no "featureBranch" setting, so there is no feature branch to finish.',
    );
  }
  checkGitVersion(cwd);
  fetchOriginBranches(cwd, feature);
  const tickets = checkTicketsForFinish(cwd, feature, config.ticketsDir);
  checkMergeWithBase(cwd, feature);
  collectWarnings(cwd, feature, recordWarn);

  const existing = await publisher.findOpenPullRequest({
    cwd,
    branch: feature.branch,
    base: feature.into,
  });
  if (existing !== null) {
    const action = await refreshOpenPullRequest(cwd, publisher, existing, tickets, log);
    return {
      feature: feature.name,
      branch: feature.branch,
      base: feature.into,
      pullRequest: existing.url,
      action,
      warnings,
    };
  }

  const path = specPath(config.ticketsDir, feature.name);
  const specText = specOnBranch(cwd, `refs/remotes/origin/${feature.branch}`, path);
  const key = ticketKeyFor(config.ticketKey, feature.name, recordWarn);
  const title = finalPullRequestTitle(feature.name, specText, key);
  const body = finalPullRequestBody(path, tickets);
  const pullRequest = await publisher.openPullRequest({
    cwd,
    branch: feature.branch,
    base: feature.into,
    title,
    body,
    skipPush: true,
  });
  log(`Final pull request opened: ${pullRequest}`);
  return {
    feature: feature.name,
    branch: feature.branch,
    base: feature.into,
    pullRequest,
    action: "opened",
    warnings,
  };
}
