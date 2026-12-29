import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import type { AnalysisConfig, Config } from "../config.ts";
import type { PublicAnalysisSummary } from "../core/analysis.ts";
import { openForFinish } from "../core/feature-branch.ts";
import {
  finalPullRequestBody,
  finalPullRequestTitle,
  replaceAnalysisSection,
  replaceTicketList,
} from "../core/final-pull-request.ts";
import { PACKAGE_CACHE_PATH } from "../core/package-cache.ts";
import { ticketKeyFor } from "../core/ticket-key.ts";
import { specPath } from "../core/ticket-paths.ts";
import { git, gitOk } from "../git.ts";
import { ghPublisher, type OpenPullRequest, type Publisher } from "../publisher.ts";
import { ticketsOnBranch, type BranchTicket } from "../tickets.ts";
import { analysisEnvPreflight } from "./analysis-env.ts";
import { runAnalysis } from "./analysis.ts";
import { loadFeatureConfig, type Feature } from "./feature-config.ts";
import { commitsBehind } from "./feature-state.ts";
import { readPackageCacheState, selectPackageCacheInputs } from "./package-cache.ts";
import type { SessionPackageCache } from "./ready-sandbox.ts";

export interface FinishOptions {
  /** The project's root directory. */
  cwd: string;
  rolesDir?: string | undefined;
  log?: ((line: string) => void) | undefined;
  warn?: ((line: string) => void) | undefined;
  publisher?: Publisher | undefined;
  skipAnalysis?: boolean;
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

interface FetchedBranches {
  readonly head: string;
  readonly base: string;
}

function fetchOriginBranches(cwd: string, feature: Feature): FetchedBranches {
  if (!gitOk(cwd, "remote", "get-url", "origin")) {
    throw new Error('Cannot reach origin: no remote named "origin" is configured.');
  }
  fetchOriginBranch(cwd, feature.branch);
  fetchOriginBranch(cwd, feature.into);
  return {
    head: git(cwd, "rev-parse", `refs/remotes/origin/${feature.branch}`),
    base: git(cwd, "rev-parse", `refs/remotes/origin/${feature.into}`),
  };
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

function checkTicketsForFinish(
  cwd: string,
  feature: Feature,
  ticketsDir: string,
  head: string,
): BranchTicket[] {
  const tickets = ticketsOnBranch(cwd, head, feature.name, ticketsDir);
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

function checkMergeWithBase(cwd: string, feature: Feature, { head, base }: FetchedBranches): void {
  const result = spawnSync(
    "git",
    ["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", base, head],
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
  const baseTree = git(cwd, "rev-parse", `${base}^{tree}`);
  if (mergedTree === baseTree) {
    throw new Error(
      `Merging ${feature.branch} into ${feature.into} would change nothing (for example, the feature may already have been merged).`,
    );
  }
}

function collectWarnings(
  cwd: string,
  feature: Feature,
  { head, base }: FetchedBranches,
  warn: (line: string) => void,
): void {
  const behind = commitsBehind(cwd, head, base);
  if (behind !== null && behind > 0) {
    const commits = behind === 1 ? "1 commit" : `${String(behind)} commits`;
    warn(
      `Warning: ${feature.branch} is ${commits} behind origin/${feature.into} (no conflicts); carrying on.`,
    );
  }
  const localAhead = commitsBehind(cwd, head, `refs/heads/${feature.branch}`);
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

interface FinishFlow {
  readonly cwd: string;
  readonly config: Config;
  readonly feature: Feature;
  readonly publisher: Publisher;
  readonly signal: AbortSignal;
  readonly log: (line: string) => void;
  readonly warn: (line: string) => void;
}

function checkFetchedBranches(
  { cwd, config, feature }: FinishFlow,
  fetched: FetchedBranches,
): BranchTicket[] {
  const tickets = checkTicketsForFinish(cwd, feature, config.ticketsDir, fetched.head);
  checkMergeWithBase(cwd, feature, fetched);
  return tickets;
}

function existingPackageCache({
  cwd,
  config,
  feature,
  warn,
}: FinishFlow): SessionPackageCache | undefined {
  if (!config.packageCache) return undefined;
  // Filling the package cache requires a project claim. Finish can use an existing matching fill.
  const { active } = readPackageCacheState(cwd);
  if (active === undefined) return undefined;
  try {
    const inputs = selectPackageCacheInputs({
      ...config,
      gitDir: cwd,
      projectDir: cwd,
      baseBranch: feature.into,
    });
    if (inputs.kind !== "eligible" || inputs.fingerprint !== active.fingerprint) return undefined;
    return {
      copy: {
        directory: join(cwd, PACKAGE_CACHE_PATH, active.directory),
        archives: active.archives,
      },
      warn,
    };
  } catch {
    warn("Warning: could not select the package cache for Analysis.");
    return undefined;
  }
}

async function analyzeFeature(
  flow: FinishFlow,
  analysisConfig: AnalysisConfig,
  fetched: FetchedBranches,
  tickets: readonly BranchTicket[],
): Promise<{ analysis: PublicAnalysisSummary; tickets: readonly BranchTicket[] }> {
  const { cwd, config, feature, signal, log, warn } = flow;
  log(`Running Analysis for ${feature.branch}...`);
  const result = await runAnalysis({
    cwd,
    config: { ...config, analysis: analysisConfig },
    branch: feature.branch,
    baseBranch: feature.into,
    commit: fetched.head,
    packageCache: existingPackageCache(flow),
    signal,
    onLine: log,
    warn,
  });
  signal.throwIfAborted();
  const refreshed = fetchOriginBranches(cwd, feature);
  if (refreshed.head !== fetched.head) {
    throw new Error(`origin/${feature.branch} moved during Analysis. Run isengard finish again.`);
  }
  const checkedTickets =
    refreshed.base === fetched.base ? tickets : checkFetchedBranches(flow, refreshed);
  if (result.outcome === "refused") {
    throw new Error(
      `Analysis refused ${feature.branch}. The final pull request was neither opened nor changed. Fix the feature branch or add tickets, then run isengard finish again.`,
    );
  }
  if (result.outcome === "not-analyzed") {
    warn(`Warning: Analysis could not be completed: ${result.reason}`);
    return { analysis: { outcome: "not-analyzed" }, tickets: checkedTickets };
  }
  return {
    analysis: { outcome: "passed", commit: git(cwd, "rev-parse", "--short", fetched.head) },
    tickets: checkedTickets,
  };
}

async function publishFinalPullRequest(
  { cwd, config, feature, publisher, signal, log, warn }: FinishFlow,
  existing: OpenPullRequest | null,
  head: string,
  tickets: readonly BranchTicket[],
  analysis: PublicAnalysisSummary | undefined,
): Promise<Pick<FinishResult, "pullRequest" | "action">> {
  if (existing !== null) {
    signal.throwIfAborted();
    const request = { cwd, number: existing.number };
    const currentBody = await publisher.readPullRequestBody(request);
    const nextBody = replaceAnalysisSection(replaceTicketList(currentBody, tickets), analysis);
    await setImmediate();
    signal.throwIfAborted();
    if (nextBody === currentBody) {
      log(`Final pull request already up to date: ${existing.url}`);
      return { pullRequest: existing.url, action: "up-to-date" };
    }
    await publisher.updatePullRequestBody({ ...request, body: nextBody });
    log(`Final pull request updated: ${existing.url}`);
    return { pullRequest: existing.url, action: "updated" };
  }

  const path = specPath(config.ticketsDir, feature.name);
  const specText = specOnBranch(cwd, head, path);
  const key = ticketKeyFor(config.ticketKey, feature.name, warn);
  const title = finalPullRequestTitle(feature.name, specText, key);
  const body = finalPullRequestBody(path, tickets, analysis);
  // A signal received during synchronous Git work is delivered when the event loop resumes.
  await setImmediate();
  signal.throwIfAborted();
  const pullRequest = await publisher.openPullRequest({
    cwd,
    branch: feature.branch,
    base: feature.into,
    title,
    body,
    skipPush: true,
  });
  log(`Final pull request opened: ${pullRequest}`);
  return { pullRequest, action: "opened" };
}

async function finishWithSignal(
  options: FinishOptions,
  signal: AbortSignal,
): Promise<FinishResult> {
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
    preflight: analysisEnvPreflight(recordWarn),
  });
  if (feature === undefined) {
    throw new Error(
      'This project has no "featureBranch" setting, so there is no feature branch to finish.',
    );
  }
  checkGitVersion(cwd);
  const flow = { cwd, config, feature, publisher, log, warn: recordWarn, signal };
  const fetched = fetchOriginBranches(cwd, feature);
  let tickets: readonly BranchTicket[] = checkFetchedBranches(flow, fetched);
  collectWarnings(cwd, feature, fetched, recordWarn);
  if (options.skipAnalysis === true && config.analysis === undefined) {
    throw new Error("--skip-analysis requires configured Analysis.");
  }

  signal.throwIfAborted();
  const existing = await publisher.findOpenPullRequest({
    cwd,
    branch: feature.branch,
    base: feature.into,
    signal,
  });
  signal.throwIfAborted();
  let analysis: PublicAnalysisSummary | undefined;
  if (options.skipAnalysis === true) {
    analysis = { outcome: "skipped" };
  } else if (config.analysis !== undefined) {
    ({ analysis, tickets } = await analyzeFeature(flow, config.analysis, fetched, tickets));
  }
  const publication = await publishFinalPullRequest(
    flow,
    existing,
    fetched.head,
    tickets,
    analysis,
  );
  return {
    feature: feature.name,
    branch: feature.branch,
    base: feature.into,
    ...publication,
    warnings,
  };
}

/**
 * Checks the feature on origin and opens or refreshes its final pull request.
 * Takes no claim, writes no run record and starts no agent.
 */
export async function finish(options: FinishOptions): Promise<FinishResult> {
  const controller = new AbortController();
  const interrupt = () => {
    controller.abort(new Error("Finish interrupted."));
  };
  process.on("SIGINT", interrupt);
  try {
    return await finishWithSignal(options, controller.signal);
  } finally {
    process.off("SIGINT", interrupt);
  }
}
