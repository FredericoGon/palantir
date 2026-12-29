import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createBindMountSandboxProvider,
  type AgentProvider,
  type ExecResult,
  type SandboxExecOptions,
} from "@ai-hero/sandcastle";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { removeBranchWorktrees } from "../src/adapters/branches.ts";
import { readPackageCacheState } from "../src/adapters/package-cache.ts";
import { claimHolder } from "../src/adapters/project-claim.ts";
import type { SandboxOptions } from "../src/agents.ts";
import { CONFIG_PATH } from "../src/config.ts";
import { PACKAGE_CACHE_PATH } from "../src/core/package-cache.ts";
import { git } from "../src/git.ts";
import { RECORDS_DIR, RECORDS_FILE, lastTicketOutcomes } from "../src/records.ts";
import { run, type RunOptions } from "../src/session.ts";
import { readStatus } from "../src/status.ts";
import { BASE_WORKTREE, watch } from "../src/watch.ts";
import {
  CODEX_ENTRY,
  OTHER_REFUSAL,
  holdForOtherProject,
  holderNow,
} from "./codex-hold-fixture.ts";
import { timeLimit } from "./time-limit.ts";

const ticket = ".scratch/f/issues/01-a.md";
const branch = "sandcastle/f/01-a";
const cached = 'test -f "$HOME/.npm/_cacache/download"';
const inFill = 'case "$(git branch --show-current)" in isengard/package-cache-*)';
const setup = `${inFill}
  mkdir -p ~/.npm/_cacache && touch ~/.npm/_cacache/download ;;
  *) ${cached} && touch ready ;;
esac`;
const check = `${inFill}
  touch ~/.npm/_cacache/checked ;;
  *) ${cached} && test -f ~/.npm/_cacache/checked && test -f ready && test -f agent-saw-copy ;;
esac`;
const complete = `sed 's/ready-for-agent/done/' ${ticket} > completed &&
  mv completed ${ticket} && git add ${ticket} && git commit -qm done`;

let dir: string;
let project: string;
let logs: string[];
let onFillOutput: (() => void) | undefined;
let beforeSandboxReady: (() => Promise<void>) | undefined;
let bwrapReady: boolean;

function runShell(
  command: string,
  cwd: string,
  home: string,
  options?: SandboxExecOptions,
): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    const child = spawn("sh", ["-c", command], {
      cwd,
      env: { ...process.env, HOME: home },
      signal: options?.signal,
    });
    let stdout = "";
    let stderr = "";
    let error: Error | undefined;
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
      options?.onLine?.(chunk);
      if (chunk.includes("stop-during-fill")) onFillOutput?.();
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (failure) => {
      error = failure;
    });
    child.on("close", (code) => {
      if (error === undefined) resolve({ stdout, stderr, exitCode: code ?? 1 });
      else reject(error);
    });
  });
}

vi.mock("@ai-hero/sandcastle/sandboxes/bwrap", () => ({
  bwrap(options?: SandboxOptions) {
    if (!bwrapReady) throw new Error("Sandbox unavailable");
    return createBindMountSandboxProvider({
      name: "bwrap",
      env: options?.env ?? {},
      async create({ worktreePath }) {
        const home = mkdtempSync(join(dir, "home-"));
        await beforeSandboxReady?.();
        return {
          worktreePath,
          exec: (command, execOptions) =>
            runShell(command, execOptions?.cwd ?? worktreePath, home, execOptions),
          copyFileIn: () => Promise.reject(new Error("Unexpected copy in")),
          copyFileOut: () => Promise.reject(new Error("Unexpected copy out")),
          close() {
            rmSync(home, { recursive: true, force: true });
            return Promise.resolve();
          },
        };
      },
    });
  },
}));

const cacheDir = () => join(project, PACKAGE_CACHE_PATH);
const active = () => readPackageCacheState(project).active;
const cacheLogs = () => logs.filter((line) => /package cache|packageCache/.test(line));
const fills = () => logs.filter((line) => line.startsWith("Filling the package cache"));

function configure(overrides: Record<string, unknown> = {}): void {
  writeFileSync(
    join(project, CONFIG_PATH),
    JSON.stringify({
      packageCache: true,
      sandbox: "bwrap",
      pipeline: ["implementer"],
      retro: false,
      minQuotaPercent: 0,
      setup: [setup],
      check: [check],
      ...overrides,
    }),
  );
}

function commit(): void {
  git(project, "add", "-A");
  git(project, "commit", "-qm", "inputs");
}

function push(branchName = "main"): void {
  const remote = join(dir, "origin.git");
  if (!existsSync(remote)) {
    mkdirSync(remote);
    git(remote, "init", "--bare", "-b", "main");
    git(project, "remote", "add", "origin", remote);
  }
  git(project, "push", "-u", "origin", branchName);
}

function removeTicketBranch(): void {
  removeBranchWorktrees(project, branch);
  git(project, "branch", "-D", branch);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "package-cache-run-"));
  project = join(dir, "project");
  logs = [];
  onFillOutput = undefined;
  beforeSandboxReady = undefined;
  bwrapReady = true;
  mkdirSync(join(project, ".isengard"), { recursive: true });
  mkdirSync(join(project, ".scratch/f/issues"), { recursive: true });
  git(project, "init", "-b", "main");
  git(project, "config", "user.name", "Test");
  git(project, "config", "user.email", "test@example.test");
  writeFileSync(join(project, ".gitignore"), ".sandcastle/\n");
  writeFileSync(join(project, ".scratch/f/spec.md"), "# Spec for f\n");
  writeFileSync(
    join(project, ticket),
    "# 01: A\n\n**Blocked by:** None\n\n**Status:** ready-for-agent\n",
  );
  writeFileSync(join(project, "package-lock.json"), "{}\n");
  configure();
  commit();
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

function agent(script: string): AgentProvider {
  return {
    name: "fake",
    env: {},
    captureSessions: false,
    buildPrintCommand: () => ({ command: script }),
    parseStreamLine: () => [],
  };
}

function options(script = `${cached} && touch agent-saw-copy && ${complete}`) {
  const log = (line: string) => {
    logs.push(line);
  };
  return {
    cwd: project,
    dryRun: false,
    log,
    warn: log,
    providerRefusal: () => undefined,
    agent: () => agent(script),
    publisher: { openPullRequest: () => Promise.resolve("https://example.test/pull/1") },
  } satisfies RunOptions;
}

async function finishTicket(overrides: Partial<RunOptions> = {}, script?: string): Promise<void> {
  const result = await run({ ...options(script), ...overrides });
  expect(
    result.results.map(({ outcome }) => outcome),
    logs.join("\n"),
  ).toEqual(["done"]);
}

it("fills before a ticket's setup, agent and check, reuses it and refills after a base lockfile change", async () => {
  const opts = options();
  await finishTicket({
    log(line) {
      opts.log(line);
      if (!line.startsWith("Filling the package cache")) return;
      expect(claimHolder(project)?.command).toBe("run");
      expect(readStatus(project)?.current).toBeNull();
      expect(git(project, "branch", "--list", branch)).toBe("");
      expect(existsSync(join(project, RECORDS_DIR, RECORDS_FILE))).toBe(false);
    },
    now() {
      return new Date(active() === undefined ? "2026-01-01" : "2026-01-02");
    },
  });
  const records = readFileSync(join(project, RECORDS_DIR, RECORDS_FILE), "utf8");
  expect(records).toMatch(/"kind":"ticket"[^\n]*"startedAt":"2026-01-02T00:00:00\.000Z"/);
  const initial = active();
  expect(initial?.archives).toEqual(["npm.tar"]);
  removeTicketBranch();
  await finishTicket();
  expect(active()).toEqual(initial);
  expect(fills()).toHaveLength(1);

  removeTicketBranch();
  writeFileSync(join(project, "package-lock.json"), '{"changed":true}\n');
  commit();
  await finishTicket();
  expect(active()?.fingerprint).not.toBe(initial?.fingerprint);
  expect(fills()).toHaveLength(2);
});

it("uses the base ref in a feature watch and stores its fill in the project folder", async () => {
  push();
  const baseCommit = git(project, "rev-parse", "origin/main");
  git(project, "switch", "-c", "feature/f");
  configure({ featureBranch: "feature/{feature}" });
  writeFileSync(join(project, "package-lock.json"), '{"feature":true}\n');
  commit();
  push("feature/f");

  const result = await watch({ ...options(), maxChecks: 1 });
  expect(
    result.sessions.flatMap((session) => session.results.map(({ outcome }) => outcome)),
  ).toEqual(["done"]);
  expect(active()?.baseCommit).toBe(baseCommit);
  expect(existsSync(join(project, BASE_WORKTREE, PACKAGE_CACHE_PATH))).toBe(false);
  const initial = active();

  removeTicketBranch();
  writeFileSync(join(project, "package-lock.json"), '{"feature":2}\n');
  commit();
  push("feature/f");
  const second = await watch({ ...options(), maxChecks: 1 });
  expect(second.sessions.at(0)?.results.at(0)?.outcome).toBe("done");
  expect(active()).toEqual(initial);
  expect(fills()).toHaveLength(1);

  removeTicketBranch();
  git(project, "switch", "main");
  writeFileSync(join(project, "package-lock.json"), '{"base":true}\n');
  commit();
  push();
  git(project, "switch", "feature/f");
  const third = await watch({ ...options(), maxChecks: 1 });
  expect(third.sessions.at(0)?.results.at(0)?.outcome).toBe("done");
  expect(active()?.baseCommit).toBe(git(project, "rev-parse", "origin/main"));
  expect(active()?.fingerprint).not.toBe(initial?.fingerprint);
  expect(fills()).toHaveLength(2);
});

it("ignores a lockfile change committed by a ticket", async () => {
  await finishTicket(
    {},
    `${cached} && touch agent-saw-copy && echo ticket > package-lock.json &&
      git add package-lock.json && git commit -qm packages && ${complete}`,
  );
  const initial = active();
  expect(git(project, "show", `${branch}:package-lock.json`)).toBe("ticket");
  removeBranchWorktrees(project, branch);
  git(project, "branch", "-m", branch, "other-ticket");
  await finishTicket();
  expect(active()).toEqual(initial);
  expect(fills()).toHaveLength(1);
});

it.each([undefined, false])("is silent when packageCache is %s", async (packageCache) => {
  configure({ packageCache, setup: [], check: undefined });
  commit();
  await finishTicket({}, complete);
  expect(cacheLogs()).toEqual([]);
  expect(existsSync(cacheDir())).toBe(false);
});

it("logs once when the base has no setup or check", async () => {
  configure({ setup: [], check: undefined });
  commit();
  await finishTicket({}, complete);
  expect(cacheLogs()).toEqual([
    "There is nothing to fill the package cache with because the project has no setup commands or check.",
  ]);
  expect(existsSync(cacheDir())).toBe(false);
});

it("logs once and leaves the host home alone with no-sandbox", async () => {
  // Create a real fill to catch accidental unpacking in an unsupported sandbox.
  await finishTicket();
  const initial = active();
  removeTicketBranch();
  const home = join(dir, "host-home");
  mkdirSync(home);
  vi.stubEnv("HOME", home);
  configure({ sandbox: "no-sandbox", setup: [], check: undefined });
  commit();
  logs.length = 0;
  await finishTicket({}, complete);
  expect(cacheLogs()).toEqual(["packageCache has no effect in the no-sandbox sandbox."]);
  expect(active()).toEqual(initial);
  expect(existsSync(join(home, ".npm"))).toBe(false);
});

it.each([{ dryRun: true }, { only: "f/02" }, { cap: { remaining: 0, reason: "daily cap" } }])(
  "skips the fill when no ticket is taken with %j",
  async (overrides) => {
    const result = await run({ ...options(), ...overrides });
    expect(result.results).toEqual([]);
    expect(cacheLogs()).toEqual([]);
    expect(existsSync(cacheDir())).toBe(false);
  },
);

it("does not fill on a provider refusal or per-ticket quota skip", async () => {
  await expect(
    run({ ...options(), providerRefusal: () => "Provider unavailable" }),
  ).rejects.toThrow("Provider unavailable");
  configure({ minQuotaPercent: 10 });
  commit();
  const result = await run({
    ...options(),
    readQuota: () => ({
      provider: "claude-code",
      limits: [{ label: "5-hour", remaining: 0, resetsAt: null, readAt: new Date().toISOString() }],
    }),
  });
  expect(result.results).toEqual([]);
  expect(result.skipped).toHaveLength(1);
  expect(cacheLogs()).toEqual([]);
  expect(existsSync(cacheDir())).toBe(false);
});

it("does not fill when the shared glossary or bwrap is unavailable", async () => {
  configure({ glossary: "missing.md" });
  commit();
  await expect(run(options())).rejects.toThrow("The shared glossary");
  configure();
  commit();
  bwrapReady = false;
  await expect(run(options())).rejects.toThrow("Sandbox unavailable");
  expect(cacheLogs()).toEqual([]);
  expect(existsSync(cacheDir())).toBe(false);
  expect(claimHolder(project)).toBeUndefined();
  expect(readStatus(project)?.state).toBe("ended");
});

it("fills only while holding Codex for the ticket and releases it after a stop", async () => {
  configure({ providers: [CODEX_ENTRY] });
  commit();
  const other = holdForOtherProject();
  try {
    const result = await run(options());
    expect(result.results).toEqual([]);
    expect(result.skipped.map(({ reason }) => reason)).toEqual([OTHER_REFUSAL]);
    expect(cacheLogs()).toEqual([]);
    expect(existsSync(cacheDir())).toBe(false);
  } finally {
    other.release();
  }

  beforeSandboxReady = () => {
    expect(holderNow()).toEqual(["project", "f/01", true]);
    process.emit("SIGINT");
    return Promise.resolve();
  };
  const stopped = await run(options());
  expect(fills()).toHaveLength(1);
  expect(stopped.results).toEqual([]);
  expect(holderNow()).toBeUndefined();
  expect(claimHolder(project)).toBeUndefined();
});

const brokenSetup = `${inFill} exit 17 ;; *) touch ready ;; esac`;

it.each([true, false])("finishes after a failed fill with previous fill %s", async (previous) => {
  if (previous) {
    await finishTicket();
    removeTicketBranch();
  }
  const initial = active();
  configure({ setup: [brokenSetup], check: ["test -f ready && test -f agent-saw-copy"] });
  commit();
  const readCopy = previous ? cached : `! ${cached}`;
  const script = `${readCopy} && touch agent-saw-copy && ${complete}`;
  await finishTicket({}, script);
  expect(active()).toEqual(initial);
  expect(readPackageCacheState(project).failed?.reason).toContain("Setup");
  expect(cacheLogs().join("\n")).toContain(
    previous ? "using the previous package cache" : "going on without a package cache",
  );
  const attempts = fills().length;
  removeTicketBranch();
  await finishTicket({}, script);
  expect(fills()).toHaveLength(attempts);
  expect(cacheLogs().join("\n")).toContain("Skipping a repeat package cache fill");

  removeTicketBranch();
  rmSync(cacheDir(), { recursive: true });
  await finishTicket({}, `! ${cached} && touch agent-saw-copy && ${complete}`);
  expect(fills()).toHaveLength(attempts + 1);
});

it("warns once about a broken unpack and lets both tickets finish cold", async () => {
  configure({
    setup: [`${inFill} mkdir -p ~/.npm/_cacache && touch ~/.npm/_cacache/download ;; esac`],
    check: undefined,
  });
  commit();
  await finishTicket();
  const fill = active();
  if (fill === undefined) throw new Error("Missing package cache fill");
  truncateSync(join(cacheDir(), fill.directory, "npm.tar"), 1);
  removeTicketBranch();
  const second = ".scratch/f/issues/02-b.md";
  writeFileSync(
    join(project, second),
    "# 02: B\n\n**Blocked by:** None\n\n**Status:** ready-for-agent\n",
  );
  commit();
  const result = await run(
    options(`! ${cached} && sed 's/ready-for-agent/done/' ${second} > completed &&
      mv completed ${second} && git add ${second} && ${complete}`),
  );
  expect(result.results.map(({ outcome }) => outcome)).toEqual(["done", "done"]);
  expect(
    cacheLogs().filter((line) => line.includes("could not unpack the npm package cache")),
  ).toHaveLength(1);
});

it.each(["fill", "ticket"])(
  "keeps SIGINT under session control during %s sandbox startup",
  async (phase) => {
    if (phase === "ticket") {
      await finishTicket();
      removeTicketBranch();
    }
    const nativeShutdown = vi.fn<() => void>();
    beforeSandboxReady = async () => {
      process.on("SIGINT", nativeShutdown);
      try {
        await new Promise<void>((resolve) => setImmediate(resolve));
        process.emit("SIGINT");
      } finally {
        process.off("SIGINT", nativeShutdown);
      }
    };
    const result = await run(options());
    expect(nativeShutdown).not.toHaveBeenCalled();
    expect(result.results.map(({ outcome }) => outcome)).toEqual(phase === "fill" ? [] : ["done"]);
    if (phase === "fill") {
      expect(readPackageCacheState(project)).toEqual({});
      expect(readdirSync(cacheDir())).toEqual([]);
      expect(existsSync(join(project, RECORDS_DIR, RECORDS_FILE))).toBe(false);
    }
    expect(claimHolder(project)).toBeUndefined();
  },
);

it.each([
  { owner: "run", phase: "setup" },
  { owner: "run", phase: "check" },
  { owner: "watch", phase: "setup" },
  { owner: "watch", phase: "check" },
])(
  "aborts a fill on the first SIGINT during $phase under $owner",
  async ({ owner, phase }) => {
    const stop = `${inFill}
    if test ! -f "${join(dir, "resume")}"; then echo stop-during-fill; exec sleep 60; fi ;;
  esac`;
    configure({ [phase]: [stop, phase === "setup" ? setup : check] });
    commit();
    if (owner === "watch") push();
    let observed = false;
    let count: number | undefined;
    onFillOutput = () => {
      observed = true;
      count = readStatus(project)?.watch?.startedToday;
      process.emit("SIGINT");
    };
    const launch = () => (owner === "run" ? run(options()) : watch({ ...options(), maxChecks: 1 }));
    await launch();

    expect(observed).toBe(true);
    if (owner === "watch") expect(count).toBe(0);
    expect(claimHolder(project)).toBeUndefined();
    expect(git(project, "branch", "--list", "isengard/package-cache-*", branch)).toBe("");
    expect(git(project, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(
      owner === "watch" ? 2 : 1,
    );
    expect(readdirSync(dir).filter((entry) => entry.startsWith("home-"))).toEqual([]);
    expect(existsSync(join(project, RECORDS_DIR, RECORDS_FILE))).toBe(false);
    expect(readPackageCacheState(project)).toEqual({});
    expect(readdirSync(cacheDir())).toEqual([]);
    expect(cacheLogs().join("\n")).not.toContain("Package cache fill failed");

    writeFileSync(join(dir, "resume"), "");
    await launch();
    expect(active()?.archives).toEqual(["npm.tar"]);
    expect(lastTicketOutcomes(project).get("f/01")).toBe("done");
  },
  timeLimit(10_000),
);
