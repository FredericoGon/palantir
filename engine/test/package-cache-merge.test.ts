import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readPackageCacheState } from "../src/adapters/package-cache.ts";
import { claimHolder } from "../src/adapters/project-claim.ts";
import { answer } from "../src/answer.ts";
import { PACKAGE_CACHE_PATH, packageCacheUnpackWarning } from "../src/core/package-cache.ts";
import { run } from "../src/session.ts";
import { readStatus } from "../src/status.ts";
import {
  BRANCH,
  BROKEN_BY_MERGE,
  FIX_CHECK,
  LOW_QUOTA,
  MERGER_ASKS,
  NO_AGENT,
  NO_FINDINGS,
  PLAN_BRANCH,
  QUOTA_NOW,
  RESOLVE_CONFLICT,
  SPEC,
  baseCheckBranches,
  dir,
  fakeMerger,
  fakePublisher,
  git,
  githubChecks,
  go,
  hasRecords,
  lastTicketRecord,
  localHead,
  moveBase,
  moveBaseOnRemote,
  passedBuild,
  pushBranch,
  pushPlan,
  records,
  remote,
  remoteHead,
  useMergeFixture,
  useScratchHome,
  writeConfig,
} from "./merge-fixture.ts";
import {
  BROKEN_FILL,
  CACHE_SETUP,
  STOP_FILL,
  cacheSandbox,
} from "./package-cache-command-fixture.ts";

useMergeFixture();
let restoreHome: () => void;
beforeEach(() => {
  restoreHome = useScratchHome();
});
afterEach(() => {
  vi.useRealTimers();
  restoreHome();
});

function configure(overrides: object = {}) {
  const config = {
    sandbox: "bwrap",
    packageCache: true,
    setup: [CACHE_SETUP],
    check: ["true"],
    retro: false,
    minQuotaPercent: 0,
    ...overrides,
  };
  const { setup, check, ...projectConfig } = config;
  writeConfig(projectConfig);
  writeFileSync(join(dir, ".isengard/config.local.json"), JSON.stringify({ setup, check }));
}

function capture() {
  const logs: string[] = [];
  const warnings: string[] = [];
  return {
    logs,
    warnings,
    fills: () => logs.filter((line) => line.startsWith("Filling the package cache")),
    options: {
      providerRefusal: () => undefined,
      log: (line: string) => {
        logs.push(line);
      },
      warn: (line: string) => {
        warnings.push(line);
      },
    },
  };
}

const state = () => readPackageCacheState(dir);
const assertCopy = "test -f setup-saw-copy && rm ~/.npm/_cacache/download";
const checkCopy = `case "$(git branch --show-current)" in
  isengard/package-cache-*) exit 0 ;;
  *) ${assertCopy} || exit 1 ;;
esac`;

it("fills before a check-first merge and gives the branch check, base check, merger and recheck private copies", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-24T12:00:00Z"));
  pushBranch();
  moveBase("base.txt", "base moved\n");
  configure({ check: [`${checkCopy}\n${BROKEN_BY_MERGE}`] });
  const observed = capture();
  const result = await go(fakePublisher().publisher, {
    ...observed.options,
    log(line) {
      observed.options.log(line);
      if (!line.startsWith("Filling the package cache")) return;
      expect(claimHolder(dir)?.command).toBe("merge");
      expect(readStatus(dir)).toMatchObject({
        state: "running",
        current: null,
        queue: [{ ticket: "f/01" }],
      });
      expect(git(dir, "branch", "--list", BRANCH)).toBe("");
      expect(hasRecords()).toBe(false);
      vi.setSystemTime(new Date("2026-12-24T12:02:00Z"));
    },
    agent: fakeMerger({ shell: `${assertCopy} || exit 1; ${FIX_CHECK}` }, NO_FINDINGS),
  });
  expect(result.outcome, result.reason).toBe("look-again");
  expect(observed.fills()).toHaveLength(1);
  expect(cacheSandbox.mounts).toHaveLength(4);
  expect(new Set(cacheSandbox.mounts).size).toBe(1);
  expect(lastTicketRecord().merge?.baseCheck?.outcome).toBe("passed");
  expect(records().at(-1)).toMatchObject({
    startedAt: "2026-12-24T12:02:00.000Z",
    endedAt: "2026-12-24T12:02:00.000Z",
  });
});

it("fills for a conflict before constructing the merger agent", async () => {
  pushBranch();
  moveBase("work.txt", "conflict\n");
  configure({ check: [checkCopy] });
  const observed = capture();
  const agent = fakeMerger({ shell: `${assertCopy} || exit 1; ${RESOLVE_CONFLICT}` }, NO_FINDINGS);
  const result = await go(fakePublisher().publisher, {
    ...observed.options,
    agent(role) {
      expect(state().active?.archives).toEqual(["npm.tar"]);
      return agent(role);
    },
  });
  expect(result.outcome, result.reason).toBe("look-again");
  expect(observed.fills()).toHaveLength(1);
  expect(cacheSandbox.mounts).toHaveLength(2);
});

it("keeps Ctrl-C under Isengard control while opening the merger sandbox with a cache", async () => {
  pushBranch();
  moveBase("work.txt", "conflict\n");
  configure();
  const before = remoteHead();
  const nativeShutdown = vi.fn<() => void>();
  const observed = capture();
  cacheSandbox.beforeReady = async () => {
    if (cacheSandbox.mounts.length === 0) return;
    process.on("SIGINT", nativeShutdown);
    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      process.emit("SIGINT");
    } finally {
      process.off("SIGINT", nativeShutdown);
    }
  };
  const result = await go(fakePublisher().publisher, {
    ...observed.options,
    agent: fakeMerger({ shell: RESOLVE_CONFLICT }, NO_FINDINGS),
  });
  expect(cacheSandbox.mounts).toHaveLength(1);
  expect(nativeShutdown).not.toHaveBeenCalled();
  expect(result.reason).toMatch(/stopped/i);
  expect(remoteHead()).toBe(before);
  expect(claimHolder(dir)).toBeUndefined();
});

it("merges an up-to-date pull request without a cache sandbox", async () => {
  pushBranch();
  configure({ setup: [STOP_FILL] });
  const observed = capture();
  const result = await go(fakePublisher().publisher, { ...observed.options, agent: NO_AGENT });
  expect(result.outcome).toBe("merged");
  expect(observed.fills()).toEqual([]);
  expect(existsSync(join(dir, PACKAGE_CACHE_PATH))).toBe(false);
});

it.each(["ready", "low quota", "stopped"])(
  "keeps the first Git-only push when a new conflict makes the second round %s",
  async (scenario) => {
    pushBranch();
    pushPlan();
    const firstBase = moveBase("base.txt", "first base\n");
    const planHead = () => git(remote, "--git-dir", remote, "rev-parse", PLAN_BRANCH);
    const before = planHead();
    configure({ minQuotaPercent: 10, ...(scenario === "stopped" ? { setup: [STOP_FILL] } : {}) });
    const observed = capture();
    let firstPush = "";
    let secondBase = "";
    const { publisher, clock } = githubChecks(() => {
      firstPush = planHead();
      expect(observed.fills()).toEqual([]);
      secondBase = moveBaseOnRemote(SPEC, "# Conflicting spec\n");
      return { head: firstPush, checks: [passedBuild] };
    });
    const resolve = RESOLVE_CONFLICT.replace(
      "echo resolved > work.txt; git add work.txt",
      `git checkout --ours ${SPEC}; git add ${SPEC}`,
    );
    const readiness: string[] = [];
    const result = await go(publisher, {
      ...clock,
      ...observed.options,
      ticket: "f/plan",
      now: QUOTA_NOW,
      readQuota(provider) {
        expect(observed.fills()).toEqual([]);
        readiness.push(provider);
        return scenario === "low quota" ? LOW_QUOTA(provider) : undefined;
      },
      agent: scenario === "ready" ? fakeMerger({ shell: resolve }, NO_FINDINGS) : NO_AGENT,
    });
    expect(readiness).toContain("claude-code");
    expect(git(dir, "log", "-1", "--format=%P", firstPush)).toBe(`${before} ${firstBase}`);
    if (scenario === "ready") {
      expect(result.outcome, result.reason).toBe("look-again");
      expect(state().active?.baseCommit).toBe(secondBase);
      expect(cacheSandbox.mounts).toHaveLength(1);
      expect(git(dir, "log", "-1", "--format=%P", planHead())).toBe(`${firstPush} ${secondBase}`);
    } else {
      expect(result.reason).toMatch(scenario === "stopped" ? /stopped/i : /minimum 10%/);
      expect(planHead()).toBe(firstPush);
      expect(git(dir, "rev-parse", PLAN_BRANCH)).toBe(firstPush);
      expect(state()).toEqual({});
    }
    expect(observed.fills()).toHaveLength(scenario === "low quota" ? 0 : 1);
    expect(hasRecords()).toBe(scenario !== "stopped");
  },
);

it("fills from the project base while checking the feature branch update", async () => {
  const projectBase = moveBase("package.json", '{"name":"example"}\n');
  git(dir, "switch", "-qc", "feature/f");
  pushBranch();
  git(dir, "switch", "-q", "feature/f");
  writeFileSync(join(dir, "package.json"), '{"name":"feature"}\n');
  git(dir, "add", "package.json");
  git(dir, "commit", "-qm", "change packages in feature");
  git(dir, "push", "-qu", "origin", "feature/f");
  configure({
    featureBranch: "feature/{feature}",
    check: [checkCopy, "grep -q feature package.json"],
  });
  const observed = capture();
  const { publisher } = fakePublisher({ base: "feature/f" });
  const result = await go(publisher, { ...observed.options, agent: NO_AGENT });
  expect(result.outcome, result.reason).toBe("merged");
  expect(state().active?.baseCommit).toBe(projectBase);
  expect(observed.fills()).toHaveLength(1);
});

it.each([false, true])(
  "continues after a failed fill with previous cache = %s",
  async (previous) => {
    pushBranch();
    moveBase("base.txt", "base moved\n");
    const observed = capture();
    const { publisher } = fakePublisher();
    if (previous) {
      configure();
      const refused = fakePublisher({}, "Merge disabled").publisher;
      const first = await go(refused, { ...observed.options, agent: NO_AGENT });
      expect(first.reason).toContain("GitHub refused to merge");
      moveBase("base.txt", "base moved again\n");
    }
    const active = state().active;
    expect(active !== undefined).toBe(previous);
    configure(previous ? { setup: [BROKEN_FILL, CACHE_SETUP] } : { setup: [BROKEN_FILL] });
    const result = await go(publisher, { ...observed.options, agent: NO_AGENT });
    expect(result.outcome, result.reason).toBe("merged");
    expect(state().active).toEqual(active);
    expect(state().failed).toBeDefined();
    expect(cacheSandbox.mounts).toHaveLength(previous ? 2 : 0);
    expect(observed.logs.join("\n")).toContain(
      previous ? "using the previous package cache" : "going on without a package cache",
    );
    expect(readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8")).not.toContain("Package cache");
  },
);

it("resumes an answered merge through the matching failed fill without filling again", async () => {
  pushBranch();
  moveBase("work.txt", "conflict\n");
  configure({ setup: [BROKEN_FILL] });
  const observed = capture();
  const { publisher } = fakePublisher();
  const asked = await go(publisher, {
    ...observed.options,
    agent: fakeMerger({ shell: MERGER_ASKS }, NO_FINDINGS),
  });
  expect(asked.outcome, asked.reason).toBe("asked");
  const failed = state().failed;
  expect(failed).toBeDefined();
  const answered = await answer({
    cwd: dir,
    ticket: "f/01",
    text: "Keep both.",
    publisher,
    ...observed.options,
    agent: fakeMerger({ shell: RESOLVE_CONFLICT }, NO_FINDINGS),
  });
  expect(answered.resumed).toBe(true);
  expect(lastTicketRecord().outcome).toBe("look-again");
  expect(state().failed).toEqual(failed);
  expect(observed.fills()).toHaveLength(1);
  expect(
    observed.logs.filter((line) => line.startsWith("Skipping a repeat package cache fill")),
  ).toHaveLength(1);
});

it("stops a merge resumed by run on the first Ctrl-C during its fill", async () => {
  pushBranch();
  moveBase("work.txt", "conflict\n");
  configure({ packageCache: false, setup: [] });
  const { publisher } = fakePublisher();
  const observed = capture();
  const asked = await go(publisher, {
    ...observed.options,
    agent: fakeMerger({ shell: MERGER_ASKS }, NO_FINDINGS),
  });
  expect(asked.outcome, asked.reason).toBe("asked");
  await answer({
    cwd: dir,
    ticket: "f/01",
    text: "Keep both.",
    publisher,
    ...observed.options,
    noResume: true,
  });
  const answeredHead = localHead();
  const before = records();
  configure({ setup: [STOP_FILL] });
  await run({ cwd: dir, dryRun: false, publisher, ...observed.options, agent: NO_AGENT });
  expect(cacheSandbox.stopped).toBe(true);
  expect(observed.logs.join("\n")).toContain(
    "The merge was stopped while preparing the package cache.",
  );
  expect(localHead()).toBe(answeredHead);
  expect(records()).toEqual(before);
  expect(state()).toEqual({});
});

it("logs the unsupported sandbox once and still runs the check", async () => {
  pushBranch();
  moveBase("base.txt", "base moved\n");
  configure({ sandbox: "no-sandbox", setup: [STOP_FILL] });
  const observed = capture();
  const result = await go(fakePublisher().publisher, {
    ...observed.options,
    agent: NO_AGENT,
    sandbox: noSandbox(),
  });
  expect(result.outcome, result.reason).toBe("merged");
  expect(observed.logs.filter((line) => line.includes("packageCache"))).toEqual([
    "packageCache has no effect in the no-sandbox sandbox.",
  ]);
  expect(state()).toEqual({});
});

it("warns once if the same archive fails to unpack across check and merger sandboxes", async () => {
  pushBranch();
  moveBase("base.txt", "base moved\n");
  configure({
    setup: [`${CACHE_SETUP.trimEnd()} || true`],
    check: [BROKEN_BY_MERGE],
  });
  const observed = capture();
  const result = await go(fakePublisher().publisher, {
    ...observed.options,
    log(line) {
      observed.options.log(line);
      if (!line.startsWith("Filled the package cache")) return;
      const active = state().active;
      if (active === undefined) throw new Error("expected an active fill");
      writeFileSync(join(dir, PACKAGE_CACHE_PATH, active.directory, "npm.tar"), "bad tar");
    },
    agent: fakeMerger({ shell: FIX_CHECK }, NO_FINDINGS),
  });
  expect(result.outcome, result.reason).toBe("look-again");
  expect(cacheSandbox.mounts).toHaveLength(4);
  expect(
    observed.warnings.filter((line) => line === packageCacheUnpackWarning("npm")),
  ).toHaveLength(1);
});

it.each(["setup", "check"])(
  "stops a merge during fill %s without changing its branch or records",
  async (phase) => {
    pushBranch();
    moveBase("base.txt", "base moved\n");
    configure({ [phase]: [STOP_FILL] });
    const before = remoteHead();
    const result = await go(fakePublisher().publisher, { agent: NO_AGENT });
    expect(result.reason).toMatch(/stopped/i);
    expect(cacheSandbox.stopped).toBe(true);
    expect(git(dir, "branch", "--list", BRANCH)).toBe("");
    expect(remoteHead()).toBe(before);
    expect(baseCheckBranches()).toBe("");
    expect(hasRecords()).toBe(false);
    expect(state()).toEqual({});
    expect(claimHolder(dir)).toBeUndefined();
  },
);
