import { execFileSync } from "node:child_process";
import { existsSync, realpathSync, rmSync } from "node:fs";
import type { AgentProvider, SandboxProvider } from "@ai-hero/sandcastle";
import { join } from "node:path";
import type { Config } from "./config.ts";
import { loadFeatureConfig, type Feature } from "./adapters/feature-config.ts";
import { analysisEnvPreflight } from "./adapters/analysis-env.ts";
import { fetchBaseBranch } from "./adapters/feature-state.ts";
import { git, gitOk } from "./git.ts";
import type { PullRequestOpener } from "./publisher.ts";
import { RECORDS_DIR, ensureRecordsDir, watchStartsOnDay } from "./records.ts";
import type { AgentSettings, ProviderName } from "./roles.ts";
import { run, type RunResult } from "./session.ts";
import { DockerNotReadyError, type DockerRunner } from "./adapters/docker-ready.ts";
import { GlossaryNotReadyError } from "./adapters/glossary.ts";
import { claimProject } from "./adapters/project-claim.ts";
import type { QuotaReader } from "./adapters/run-failure.ts";
import { setWatchSection, type WatchSection } from "./status.ts";

/** The watch's own checkout of the remote base branch, inside the project's Isengard folder. */
export const BASE_WORKTREE = `${RECORDS_DIR}/base`;

export interface WatchOptions {
  /** The project's root directory. */
  cwd: string;
  /** Minutes between the end of one check and the start of the next; overrides the config. */
  intervalMinutes?: number;
  /** The daily cap on tickets the watch starts. Overrides the config. */
  maxTicketsPerDay?: number;
  /** Stops after this many checks; for tests, which run one check at a time. */
  maxChecks?: number;
  /** Waits between checks; for tests. Resolves early when the signal aborts (the first SIGINT). */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** How often the live status is refreshed when nothing changes; for tests. */
  statusRefreshMs?: number;
  /** The clock the watch reads the local day from; for tests. */
  now?: () => Date;
  /** Reads a provider's quota before a ticket starts or on a limit failure; for tests. */
  readQuota?: QuotaReader;
  /** Replaces the real provider readiness check (`agy` and sign-in); for tests. */
  providerRefusal?: (provider: ProviderName) => string | undefined;
  /** Runs `docker` for the Docker check before a ticket starts; for tests. */
  dockerRunner?: DockerRunner;
  log?: (line: string) => void;
  warn?: (line: string) => void;
  /** Overrides, for tests: the agent a role runs with, the sandbox and the publisher. */
  agent?: (role: string, settings: AgentSettings) => AgentProvider;
  sandbox?: SandboxProvider;
  publisher?: PullRequestOpener;
}

export interface WatchResult {
  checks: number;
  /** One per check that found something to run. */
  sessions: RunResult[];
  /** Why each failed fetch failed. */
  fetchFailures: string[];
}

const checkFailureMessage = (error: unknown): string => {
  if (error instanceof GlossaryNotReadyError) {
    return `The shared glossary is not ready, nothing started until the next check: ${error.message}`;
  }
  if (error instanceof DockerNotReadyError) {
    return `Docker is not ready, nothing started until the next check: ${error.message}`;
  }
  return `The check failed: ${(error as Error).message}`;
};

const positive = (name: string, value: number | undefined): void => {
  if (value !== undefined && (!Number.isInteger(value) || value < 1)) throw new Error(`${name} needs a positive whole number`);
};

function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

/** Fetches the base branch from `origin`; returns the failure's reason, or undefined when it worked. */
function fetchBase(cwd: string, baseBranch: string): string | undefined {
  try {
    execFileSync("git", ["fetch", "--quiet", "origin", baseBranch], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
    return undefined;
  } catch (error) {
    const e = error as Error & { stderr?: string };
    return (e.stderr?.trim() || e.message).split("\n").find((l) => l.trim() !== "")?.trim() ?? "git fetch failed";
  }
}

function resetBase(base: string, ref: string): void {
  git(base, "reset", "--hard", "--quiet", ref);
  git(base, "clean", "-ffdxq");
}

/**
 * Brings `.isengard/base/` to `ref`: created detached when missing, re-created when it is not a worktree of this
 * project any more, otherwise reset hard and cleaned. Returns the worktree's path.
 */
export function prepareBaseWorktree(cwd: string, ref: string): string {
  const base = join(cwd, BASE_WORKTREE);
  ensureRecordsDir(cwd);
  if (existsSync(base)) {
    try {
      const ours = realpathSync(base) === realpathSync(git(base, "rev-parse", "--show-toplevel"));
      const sameRepo = realpathSync(git(base, "rev-parse", "--path-format=absolute", "--git-common-dir")) ===
        realpathSync(git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"));
      if (ours && sameRepo) {
        resetBase(base, ref);
        return base;
      }
    } catch {
      // Broken: re-created below.
    }
    if (!gitOk(cwd, "worktree", "remove", "--force", base)) rmSync(base, { recursive: true, force: true });
  }
  gitOk(cwd, "worktree", "prune");
  git(cwd, "worktree", "add", "--quiet", "--detach", base, ref);
  return base;
}

/**
 * Runs until stopped. Each check fetches the remote, brings the base worktree to `origin/<base>` and runs the
 * ready tickets one at a time as ordinary sessions. The first SIGINT stops after the current ticket (at once when
 * idle); the second ends the current ticket as a failed one and stops.
 */
export async function watch(options: WatchOptions): Promise<WatchResult> {
  const { cwd } = options;
  const { config, feature } = loadFeatureConfig(cwd, { checkOrigin: true, preflight: analysisEnvPreflight(options.warn) });
  positive("--interval", options.intervalMinutes);
  positive("--max-tickets-per-day", options.maxTicketsPerDay);
  // One claim from start to stop, between checks included; the sessions the watch runs work under it.
  const held = claimProject(cwd, "watch", options.log ?? console.log);
  try {
    return await watchHeld(options, config, feature);
  } finally {
    held.release();
  }
}

function initialWatchSection(
  cwd: string,
  intervalMinutes: number,
  maxTicketsPerDay: number,
  now: Date,
  feature: Feature | undefined,
): WatchSection {
  return {
    pid: process.pid,
    startedAt: new Date().toISOString(),
    lastCheckAt: null,
    nextCheckAt: null,
    intervalMinutes,
    fetchFailure: null,
    startedToday: watchStartsOnDay(cwd, now),
    maxTicketsPerDay,
    skipped: [],
    ...(feature !== undefined ? { featureBranch: feature.branch } : {}),
  };
}

function watchRunOverrides(options: WatchOptions) {
  return {
    ...(options.readQuota ? { readQuota: options.readQuota } : {}),
    ...(options.providerRefusal ? { providerRefusal: options.providerRefusal } : {}),
    ...(options.dockerRunner ? { dockerRunner: options.dockerRunner } : {}),
    ...(options.statusRefreshMs === undefined ? {} : { statusRefreshMs: options.statusRefreshMs }),
    ...(options.agent ? { agent: options.agent } : {}),
    ...(options.sandbox ? { sandbox: options.sandbox } : {}),
    ...(options.publisher ? { publisher: options.publisher } : {}),
  };
}

async function watchHeld(options: WatchOptions, config: Config, feature: Feature | undefined): Promise<WatchResult> {
  const log = options.log ?? console.log;
  const warn = options.warn ?? console.warn;
  const { cwd } = options;
  const intervalMinutes = options.intervalMinutes ?? config.watch.intervalMinutes;
  const maxTicketsPerDay = options.maxTicketsPerDay ?? config.watch.maxTicketsPerDay;
  const baseRef = `origin/${config.baseBranch}`;
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? (() => new Date());

  const section = initialWatchSection(cwd, intervalMinutes, maxTicketsPerDay, now(), feature);
  const publish = () => setWatchSection(cwd, section);
  publish();

  const wake = new AbortController();
  const abort = new AbortController();
  let stopping = false;
  let busy = false;
  const onSigint = () => {
    if (!stopping) {
      stopping = true;
      wake.abort();
      log(busy ? "Stopping after the current ticket. Press Ctrl-C again to stop at once." : "Stopping.");
    } else if (!abort.signal.aborted) {
      log("Stopping at once.");
      abort.abort(new Error("The watch was stopped at once."));
    }
  };
  process.on("SIGINT", onSigint);

  const result: WatchResult = { checks: 0, sessions: [], fetchFailures: [] };
  log(`Watching ${cwd}: a check every ${intervalMinutes} minute${intervalMinutes === 1 ? "" : "s"} (at most ${maxTicketsPerDay} tickets a day).`);
  try {
    while (!stopping) {
      result.checks++;
      section.lastCheckAt = new Date().toISOString();
      section.nextCheckAt = null;
      busy = true;
      try {
        await check();
      } finally {
        busy = false;
      }
      if (stopping || (options.maxChecks !== undefined && result.checks >= options.maxChecks)) break;
      section.nextCheckAt = new Date(Date.now() + intervalMinutes * 60_000).toISOString();
      publish();
      log(`Next check at ${section.nextCheckAt}.`);
      await sleep(intervalMinutes * 60_000, wake.signal);
    }
  } finally {
    process.off("SIGINT", onSigint);
    setWatchSection(cwd, null);
  }
  log("Watch stopped.");
  return result;

  async function check(): Promise<void> {
    log(`\nChecking ${baseRef}.`);
    section.startedToday = watchStartsOnDay(cwd, now());
    // `skipped` keeps the last check's list until a session replaces it, so a failed fetch or an unusable base
    // worktree still shows why tickets were waiting.
    const failure = fetchBase(cwd, config.baseBranch);
    if (failure) {
      section.fetchFailure = { reason: failure, since: section.fetchFailure?.since ?? new Date().toISOString() };
      result.fetchFailures.push(failure);
      publish();
      warn(`Fetch failed, nothing started until the next check: ${failure}`);
      return;
    }
    section.fetchFailure = null;
    if (feature !== undefined) fetchBaseBranch(cwd, feature.into, warn);
    let checkout: string;
    try {
      checkout = prepareBaseWorktree(cwd, baseRef);
    } catch (error) {
      publish();
      warn(`Cannot prepare ${BASE_WORKTREE}, nothing started until the next check: ${(error as Error).message}`);
      return;
    }
    publish();
    try {
      const session = await run({
        cwd,
        dryRun: false,
        checkout,
        baseRef,
        watch: section,
        startedBy: "watch",
        now,
        ...watchRunOverrides(options),
        cap: { remaining: Math.max(0, maxTicketsPerDay - section.startedToday), reason: `daily cap of ${maxTicketsPerDay} reached` },
        shouldStop: () => stopping,
        stopBeforeTicketSignal: wake.signal,
        signal: abort.signal,
        log,
        warn,
      });
      if (session.ready.length > 0) result.sessions.push(session);
    } catch (error) {
      warn(checkFailureMessage(error));
    }
    section.startedToday = watchStartsOnDay(cwd, now());
    setWatchSection(cwd, section);
  }
}
