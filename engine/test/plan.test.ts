import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { answer } from "../src/answer.ts";
import { readPackageCacheState } from "../src/adapters/package-cache.ts";
import { claimHolder } from "../src/adapters/project-claim.ts";
import { ChoiceError, type Terminal } from "../src/choice.ts";
import { PACKAGE_CACHE_PATH } from "../src/core/package-cache.ts";
import { formatLocalDateTime } from "../src/core/quota.ts";
import { plan } from "../src/plan.ts";
import type { ProviderQuota } from "../src/quota.ts";
import { appendRecord, RECORD_SCHEMA_VERSION } from "../src/records.ts";
import { retry } from "../src/retry.ts";
import { run } from "../src/session.ts";
import { readStatus } from "../src/status.ts";
import { tickets } from "../src/overview.ts";
import { loadRoles, hashRoleText, type AgentSettings } from "../src/roles.ts";
import type { PullRequestOpener, PullRequestRequest } from "../src/publisher.ts";
import { holdClaim } from "./hold-claim.ts";
import { BROKEN_FILL, CACHE_SETUP, STOP_FILL, cacheSandbox } from "./package-cache-command-fixture.ts";
import {
  CODEX_ENTRY,
  holderNow,
  holdForOtherProject,
  leaveStaleHold,
  OTHER_REFUSAL,
  restoreIsengardHome,
  useScratchIsengardHome,
} from "./codex-hold-fixture.ts";
import { timeLimit } from "./time-limit.ts";

let dir: string;
let remote: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const SPEC = ".scratch/f/spec.md";
const BRANCH = "sandcastle/f/plan";

function fakeAgent(script: string, seen?: string[]): AgentProvider {
  return {
    name: "fake",
    env: {},
    captureSessions: false,
    buildPrintCommand: ({ prompt }) => {
      seen?.push(prompt);
      return { command: `sh -c '${script.replaceAll("'", "'\\''")}'` };
    },
    parseStreamLine: () => [],
  };
}

const PLANNER = [
  "mkdir -p .scratch/f/issues",
  `printf '# 01: First\\n\\n**What to build:** a\\n\\n**Blocked by:** None (can start immediately)\\n\\n**Status:** ready-for-agent\\n' > .scratch/f/issues/01-first.md`,
  `printf '# 02: Second\\n\\n**What to build:** b\\n\\n**Blocked by:** 01\\n\\n**Status:** ready-for-agent\\n' > .scratch/f/issues/02-second.md`,
  `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** planned/' ${SPEC}`,
  `git add -A && git commit -qm "f: tickets"`,
].join(" && ");

function fakePublisher() {
  const requests: PullRequestRequest[] = [];
  const publisher: PullRequestOpener = {
    async openPullRequest(request) {
      requests.push(request);
      git(request.cwd, "push", "-u", "origin", request.branch);
      return `https://example.test/pull/${requests.length}`;
    },
  };
  return { requests, publisher };
}

function go(planner = PLANNER, reviewer = "true", extra: Partial<Parameters<typeof plan>[0]> = {}, roles?: string[]) {
  const { requests, publisher } = fakePublisher();
  const logs: string[] = [];
  const promise = plan({
    cwd: dir,
    feature: "f",
    log: (l) => logs.push(l),
    warn: (l) => logs.push(l),
    agent: (role) => {
      roles?.push(role);
      return fakeAgent(role === "reviewer" ? reviewer : planner);
    },
    sandbox: noSandbox(),
    publisher,
    ...extra,
  });
  return { requests, logs, promise };
}

const records = () =>
  readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));

const commitAll = (message: string) => {
  git(dir, "add", "-A");
  git(dir, "commit", "-m", message);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-plan-"));
  remote = mkdtempSync(join(tmpdir(), "isengard-plan-remote-"));
  git(remote, "init", "--bare", "-b", "main");
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "Test");
  git(dir, "remote", "add", "origin", remote);
  mkdirSync(join(dir, ".scratch/f"), { recursive: true });
  writeFileSync(join(dir, SPEC), "# Spec for f\n\n**Status:** ready-for-planner\n");
  commitAll("spec");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(remote, { recursive: true, force: true });
});

function cachePlanConfig(overrides: object = {}) {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(
    join(dir, ".isengard/config.json"),
    JSON.stringify({
      sandbox: "bwrap",
      packageCache: true,
      setup: [CACHE_SETUP],
      retro: false,
      minQuotaPercent: 0,
      ...overrides,
    }),
  );
  commitAll("configure package cache");
}

describe("plan with a package cache", () => {
  const options = { sandbox: undefined, providerRefusal: () => undefined };

  it("fills from the last fetched project base before opening the plan sandbox on a feature branch", async () => {
    cachePlanConfig({ featureBranch: "feature/{feature}" });
    git(dir, "push", "-u", "origin", "main");
    const baseCommit = git(dir, "rev-parse", "origin/main");
    git(dir, "commit", "--allow-empty", "-qm", "unpublished base change");
    git(dir, "switch", "-c", "feature/f");
    writeFileSync(join(dir, "package-lock.json"), "{}\n");
    commitAll("feature packages");
    git(dir, "push", "-u", "origin", "feature/f");
    const logs: string[] = [];
    const { promise } = go(
      `test -f setup-saw-copy && rm setup-saw-copy && ${PLANNER}`,
      'test -f "$HOME/.npm/_cacache/download"',
      {
        ...options,
        log(line) {
          logs.push(line);
          if (!line.startsWith("Filling the package cache")) return;
          expect(claimHolder(dir)?.command).toBe("plan");
          expect(readStatus(dir)?.current).toBeNull();
          expect(git(dir, "branch", "--list", BRANCH)).toBe("");
          expect(existsSync(join(dir, ".isengard/runs.jsonl"))).toBe(false);
        },
      },
    );
    expect(await promise).toMatchObject({ outcome: "done" });
    expect(logs.join("\n")).toContain("Filling the package cache from base branch main");
    expect(readPackageCacheState(dir).active).toMatchObject({ baseCommit, archives: ["npm.tar"] });
    expect(cacheSandbox.mounts).toHaveLength(1);
  });

  it.each(["setup", "check"])("stops before planning on the first Ctrl-C during fill %s", async (phase) => {
    cachePlanConfig({ [phase]: [STOP_FILL] });
    git(dir, "push", "-u", "origin", "main");
    const roles: string[] = [];
    expect(await go(PLANNER, "true", options, roles).promise).toMatchObject({ outcome: "stopped" });
    expect(cacheSandbox.stopped).toBe(true);
    expect(roles).toEqual([]);
    expect(git(dir, "branch", "--list", BRANCH, "isengard/package-cache-*")).toBe("");
    expect(existsSync(join(dir, ".isengard/runs.jsonl"))).toBe(false);
    expect(readPackageCacheState(dir)).toEqual({});
    expect(claimHolder(dir)).toBeUndefined();
  });

  it("warns about a failed fill and plans without it", async () => {
    cachePlanConfig({ setup: [BROKEN_FILL] });
    git(dir, "push", "-u", "origin", "main");
    const { promise, logs } = go(PLANNER, "true", options);
    expect(await promise).toMatchObject({ outcome: "done" });
    expect(logs.join("\n")).toContain("going on without a package cache");
    expect(readPackageCacheState(dir).failed?.reason).toContain("Setup");
  });
});

it("reuses a fill made by run for the local base when there is no origin", async () => {
  git(dir, "remote", "remove", "origin");
  mkdirSync(join(dir, ".scratch/other/issues"), { recursive: true });
  const other = ".scratch/other/issues/01-first.md";
  writeFileSync(join(dir, other), "# 01: First\n\n**Blocked by:** None\n\n**Status:** ready-for-agent\n");
  writeFileSync(join(dir, ".gitignore"), ".sandcastle/\n");
  cachePlanConfig({ pipeline: ["implementer"] });
  const options = {
    cwd: dir,
    providerRefusal: () => undefined,
    publisher: { openPullRequest: () => Promise.resolve("https://example.test/pull/1") },
  };
  const result = await run({
    ...options,
    dryRun: false,
    agent: () => fakeAgent(`perl -pi -e 's/ready-for-agent/done/' ${other} && git commit -qam done`),
  });
  expect(result.results.at(0)?.outcome).toBe("done");
  const initial = readPackageCacheState(dir).active;
  expect(initial).toMatchObject({ baseCommit: git(dir, "rev-parse", "main"), archives: ["npm.tar"] });
  const { promise, logs } = go(`test -f setup-saw-copy && rm setup-saw-copy && ${PLANNER}`, "true", {
    ...options,
    sandbox: undefined,
  });
  expect(await promise).toMatchObject({ outcome: "done" });
  expect(readPackageCacheState(dir).active).toEqual(initial);
  expect(logs.join("\n")).not.toContain("Filling the package cache");
});

it("refuses a plan with an unavailable sandbox before starting a fill", async () => {
  cachePlanConfig();
  git(dir, "push", "-u", "origin", "main");
  cacheSandbox.ready = false;
  const roles: string[] = [];
  const { promise, logs } = go(PLANNER, "true", { sandbox: undefined, providerRefusal: () => undefined }, roles);
  await expect(promise).rejects.toThrow("Sandbox unavailable");
  expect(logs.join("\n")).not.toContain("Filling the package cache");
  expect(existsSync(join(dir, PACKAGE_CACHE_PATH))).toBe(false);
  expect(roles).toEqual([]);
});

it.each([
  {
    config: {},
    overrides: { providerRefusal: () => "Provider unavailable" },
    why: /Provider unavailable/,
  },
  {
    config: { minQuotaPercent: 10 },
    overrides: { now: () => PLAN_NOW, readQuota: (provider: string) => quotaOf(provider, 0.01) },
    why: /minimum 10%/,
  },
  { config: { glossary: "missing.md" }, overrides: {}, why: /missing\.md/ },
  {
    config: { sandbox: "docker" },
    overrides: {
      dockerRunner: () => Promise.resolve({ ok: false, timedOut: false, stdout: "" }),
    },
    why: /Docker/,
  },
])("refuses a plan before the fill on $why", async ({ config, overrides, why }) => {
  cachePlanConfig(config);
  git(dir, "push", "-u", "origin", "main");
  const roles: string[] = [];
  const { promise, logs } = go(PLANNER, "true", {
    sandbox: undefined,
    providerRefusal: () => undefined,
    ...overrides,
  }, roles);
  await expect(promise).rejects.toThrow(why);
  expect(logs.join("\n")).not.toContain("Filling the package cache");
  expect(existsSync(join(dir, PACKAGE_CACHE_PATH))).toBe(false);
  expect(roles).toEqual([]);
});

describe("isengard plan", () => {
  it("opens a pull request titled `<feature>: tickets` listing the tickets and their blockers", async () => {
    const roles: string[] = [];
    const { requests, promise } = go(PLANNER, "true", {}, roles);
    const result = await promise;
    expect(result).toMatchObject({ feature: "f", outcome: "done", pullRequest: "https://example.test/pull/1" });
    expect(roles).toEqual(["planner", "reviewer"]);
    expect(requests).toHaveLength(1);
    const request = requests.at(0);
    expect(request).toMatchObject({ branch: BRANCH, base: "main", title: "f: tickets" });
    expect(request?.draft).toBeUndefined();
    expect(request?.body).toContain(".scratch/f/issues/01-first.md`: 01: First (blocked by: none)");
    expect(request?.body).toContain(".scratch/f/issues/02-second.md`: 02: Second (blocked by: 01)");
    expect(git(dir, "show", `${BRANCH}:${SPEC}`)).toContain("**Status:** planned");
    expect(git(dir, "branch", "--show-current")).toBe("main");
  });

  it("writes run records and a ticket record under `<feature>/plan` with the role hashes", async () => {
    await go().promise;
    const all = records();
    const runs = all.filter((r) => r.kind === "run");
    expect(runs.map((r) => [r.ticket, r.role, r.schemaVersion])).toEqual([
      ["f/plan", "planner", 13],
      ["f/plan", "reviewer", 13],
    ]);
    const roleFiles = loadRoles();
    expect(runs.map((r) => r.roleHash)).toEqual([hashRoleText(roleFiles.planner!.text), hashRoleText(roleFiles.reviewer!.text)]);
    expect(runs[0]).toMatchObject({ ticketPath: SPEC, branch: BRANCH, effort: "medium", retro: { outcome: expect.any(String) } });
    const ticket = all.find((r) => r.kind === "ticket");
    expect(ticket).toMatchObject({ ticket: "f/plan", outcome: "done", pullRequest: "https://example.test/pull/1", startedBy: "plan", schemaVersion: 13 });
    expect(ticket).not.toHaveProperty("size");
  });

  it("tells the plan's reviewer to omit the report and keeps the plan description", async () => {
    const prompts: string[] = [];
    const { requests, promise } = go(PLANNER, "true", {
      agent: (role) => role === "reviewer" ? fakeAgent("true", prompts) : fakeAgent(PLANNER),
    });
    await promise;
    expect(prompts.at(0)).toContain("A plan has no review report and no search for private details.");
    expect(requests.at(0)?.body.startsWith("Tickets for `.scratch/f/spec.md`, written by the planner and checked by the reviewer.")).toBe(true);
    expect(records().at(1)).not.toHaveProperty("report");
    expect(records().at(-1)).not.toHaveProperty("review");
    expect(requests.at(0)?.body).not.toContain("**Requirements**");
  });

  it("gives the planner the spec and the plan branch in its prompt, and uses Opus with medium effort by default", async () => {
    const prompts: string[] = [];
    const { requests, publisher } = fakePublisher();
    let settings: unknown;
    await plan({
      cwd: dir,
      feature: "f",
      log: () => {},
      warn: () => {},
      agent: (role, s) => {
        if (role === "planner") settings = s;
        return fakeAgent(role === "reviewer" ? "true" : PLANNER, role === "planner" ? prompts : undefined);
      },
      sandbox: noSandbox(),
      publisher,
    });
    expect(settings).toMatchObject({ model: "opus", effort: "medium" });
    expect(prompts[0]).toContain("# Role: planner");
    expect(prompts[0]).toContain(`branch \`${BRANCH}\``);
    expect(prompts[0]).toContain("# Spec for f");
    expect(requests).toHaveLength(1);
  });

  it("lets the project's agents settings win over the planner's defaults", async () => {
    mkdirSync(join(dir, ".isengard"), { recursive: true });
    writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify({ agents: { planner: { model: "sonnet", effort: "high" } } }));
    let settings: unknown;
    const { publisher } = fakePublisher();
    await plan({
      cwd: dir,
      feature: "f",
      log: () => {},
      warn: () => {},
      agent: (role, s) => {
        if (role === "planner") settings = s;
        return fakeAgent(role === "reviewer" ? "true" : PLANNER);
      },
      sandbox: noSandbox(),
      publisher,
    });
    expect(settings).toMatchObject({ model: "sonnet", effort: "high" });
  });

  it("opens no pull request and removes the branch when the planner commits nothing", async () => {
    const { requests, promise } = go("true");
    const result = await promise;
    expect(result.outcome).toBe("no-commits");
    expect(requests).toEqual([]);
    expect(git(dir, "branch", "--list", BRANCH)).toBe("");
  });

  it("leaves the spec needs-info and opens no pull request when the planner asks", async () => {
    const asks = `printf '\\n## Questions\\n\\n### Question 1\\n\\n**What**: x\\n' >> ${SPEC} && perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** needs-info/' ${SPEC} && git add -A && git commit -qm ask`;
    const { requests, promise } = go(asks);
    const result = await promise;
    expect(result).toMatchObject({ outcome: "asked", question: { number: 1, role: "planner" } });
    expect(requests).toEqual([]);
    expect(git(dir, "show", `${BRANCH}:${SPEC}`)).toContain("needs-info");
  });

    const ASKS = `printf '\\n## Questions\\n\\n### Question 1\\n\\n**What**: x\\n' >> ${SPEC} && perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** needs-info/' ${SPEC} && git add -A && git commit -qm ask`;
    const answerIt = (extra: Partial<Parameters<typeof answer>[0]> = {}, seen: string[] = [], roles: string[] = []) => {
      const { requests, publisher } = fakePublisher();
      const promise = answer({
        cwd: dir,
        ticket: "f",
        text: "Use X.",
        log: () => {},
        warn: () => {},
        agent: (role) => {
          roles.push(role);
          return fakeAgent(role === "reviewer" ? "true" : PLANNER, seen);
        },
        sandbox: noSandbox(),
        publisher,
        ...extra,
      });
      return { requests, promise };
    };

  describe("isengard answer <feature>", () => {
    it("writes the answer into the spec, sets it ready-for-planner and continues from the planner to a pull request", async () => {
      await go(ASKS).promise;
      const seen: string[] = [];
      const roles: string[] = [];
      const { requests, promise } = answerIt({}, seen, roles);
      const result = await promise;
      expect(result).toMatchObject({ ticket: "f/plan", question: 1, branch: BRANCH, resumed: true });
      expect(roles).toEqual(["planner", "reviewer"]);
      expect(seen[0]).toContain("answered Question 1 in the spec");
      expect(seen[0]).toContain("Isengard changed the spec's status line to `ready-for-planner`");
      expect(seen[0]).toContain("Set the status line to `planned` whatever its current value is");
      expect(requests).toHaveLength(1);
      expect(requests.at(0)?.title).toBe("f: tickets");
      const spec = git(dir, "show", `${BRANCH}:${SPEC}`);
      expect(spec).toContain("**Answer**");
      expect(spec).toContain("Use X.");
      expect(git(dir, "log", "--format=%s", BRANCH)).toContain("Answer question 1 on f/plan");
      expect(readFileSync(join(dir, SPEC), "utf8")).toContain("ready-for-planner");
      const lines = records();
      expect(lines.find((r) => r.kind === "answer")).toMatchObject({ ticket: "f/plan", question: 1, resumed: true });
      expect(lines.filter((r) => r.kind === "run").map((r) => r.role)).toEqual(["planner", "planner", "reviewer"]);
    });

    it("sets the spec to ready-for-planner and starts nothing with --no-resume", async () => {
      await go(ASKS).promise;
      const roles: string[] = [];
      const { requests, promise } = answerIt({ noResume: true }, [], roles);
      expect(await promise).toMatchObject({ resumed: false });
      expect(roles).toEqual([]);
      expect(requests).toEqual([]);
      const spec = git(dir, "show", `${BRANCH}:${SPEC}`);
      expect(spec).toMatch(/\*\*Status:\*\* ready-for-planner/);
    });

    it("refuses a feature with no open Question, and one with no spec", async () => {
      await expect(answerIt().promise).rejects.toThrow(/has no branch/);
      await go(PLANNER).promise;
      await expect(answerIt().promise).rejects.toThrow(/no open Question/);
      await expect(answerIt({ ticket: "nope" }).promise).rejects.toThrow(/no spec/);
    });
  });

  describe("isengard answer <feature> and the claim", () => {
    it("is refused while the project is held, writing nothing, but --no-resume records the answer", async () => {
      await go(ASKS).promise;
      holdClaim(dir, "run");
      const count = records().length;
      const tip = git(dir, "rev-parse", BRANCH);
      await expect(answerIt().promise).rejects.toThrow(/A session is running in this project/);
      expect(records()).toHaveLength(count);
      expect(git(dir, "rev-parse", BRANCH)).toBe(tip);
      expect(await answerIt({ noResume: true }).promise).toMatchObject({ resumed: false });
      expect(existsSync(join(dir, ".isengard/claim.json"))).toBe(true);
    });

    it("holds the claim while the plan resumes and gives it up afterwards", async () => {
      await go(ASKS).promise;
      const claim = join(dir, ".isengard/claim.json");
      const during: boolean[] = [];
      const { publisher } = fakePublisher();
      await answerIt({
        publisher: {
          openPullRequest: async (request) => {
            during.push(existsSync(claim));
            return publisher.openPullRequest(request);
          },
        },
      }).promise;
      expect(during).toEqual([true]);
      expect(existsSync(claim)).toBe(false);
    });
  });

  describe("refuses, giving the reason and starting nothing", () => {
    const refuses = async (pattern: RegExp) => {
      const roles: string[] = [];
      await expect(go(PLANNER, "true", {}, roles).promise).rejects.toThrow(pattern);
      expect(roles).toEqual([]);
      expect(existsSync(join(dir, ".isengard/runs.jsonl"))).toBe(false);
      expect(git(dir, "branch", "--list", "sandcastle/*")).toBe("");
    };

    it("when the spec is not ready-for-planner", async () => {
      writeFileSync(join(dir, SPEC), "# Spec for f\n\n**Status:** ready-for-agent\n");
      commitAll("status");
      await refuses(/status ready-for-agent, not ready-for-planner/);
    });

    it("when the feature has no spec", async () => {
      await expect(plan({ cwd: dir, feature: "g", log: () => {} })).rejects.toThrow(/g has no spec/);
    });

    it("when the feature already has an issues folder", async () => {
      mkdirSync(join(dir, ".scratch/f/issues"));
      writeFileSync(join(dir, ".scratch/f/issues/01-a.md"), "# A\n\n**Status:** ready-for-agent\n");
      commitAll("tickets");
      await refuses(/already has tickets/);
    });

    it("when the plan branch exists", async () => {
      git(dir, "branch", BRANCH);
      await expect(go().promise).rejects.toThrow(/plan branch sandcastle\/f\/plan already exists/);
    });

    it("when the plan branch exists only on the remote", async () => {
      git(dir, "push", "origin", `main:${BRANCH}`);
      await expect(go().promise).rejects.toThrow(/plan branch sandcastle\/f\/plan already exists/);
    });

    it("when a session is running in the project", async () => {
      holdClaim(dir, "run");
      await refuses(/A session is running/);
    });

    it("when a watch is running in the project", async () => {
      holdClaim(dir, "watch");
      await refuses(/A watch is running/);
    });

    it("with the project held first, ahead of the spec's own refusals", async () => {
      writeFileSync(join(dir, SPEC), "# Spec for f\n\n**Status:** ready-for-agent\n");
      commitAll("status");
      holdClaim(dir, "run");
      await refuses(/A session is running in this project \(pid \d+, isengard run, since .*, no ticket started yet\)/);
    });

    it("and gives its claim up after it ends, whatever the outcome", async () => {
      await go(PLANNER).promise;
      expect(existsSync(join(dir, ".isengard/claim.json"))).toBe(false);
      await expect(go(PLANNER).promise).rejects.toThrow();
      expect(existsSync(join(dir, ".isengard/claim.json"))).toBe(false);
    });

    it("when the checkout is not on the base branch", async () => {
      git(dir, "checkout", "-q", "-b", "other");
      await refuses(/Check out main first/);
    });
  });

  it("is left alone by `isengard run`, `run --dry-run` and the watch's skip", async () => {
    const { requests, publisher } = fakePublisher();
    const result = await run({ cwd: dir, dryRun: false, log: () => {}, warn: () => {}, agent: () => fakeAgent("true"), sandbox: noSandbox(), publisher });
    expect(result.ready).toEqual([]);
    expect(result.results).toEqual([]);
    expect(requests).toEqual([]);
    expect(git(dir, "branch", "--list", "sandcastle/*")).toBe("");
    await expect(run({ cwd: dir, dryRun: true, ticket: "f/plan", log: () => {} })).rejects.toThrow(/Unknown ticket/);
    expect(tickets({ cwd: dir }).features.flatMap((f) => f.tickets)).toEqual([]);
  });

  it("writes the live status under `<feature>/plan`, and a stop signal ends the session as failed", async () => {
    const statuses: unknown[] = [];
    const planner = "sleep 5";
    const { promise } = go(planner, "true", {
      statusRefreshMs: 20,
    });
    for (const end = Date.now() + timeLimit(5_000); Date.now() < end && statuses.length === 0; ) {
      await new Promise((r) => setTimeout(r, 50));
      try {
        const status = JSON.parse(readFileSync(join(dir, ".isengard/status.json"), "utf8"));
        if (status.current?.role === "planner") statuses.push(status);
      } catch {}
    }
    expect(statuses[0]).toMatchObject({ state: "running", pid: process.pid, current: { ticket: "f/plan", path: SPEC, pipeline: [{ role: "planner" }, { role: "reviewer" }] } });
    process.emit("SIGINT");
    const result = await promise;
    expect(result.outcome).toBe("failed");
    expect(JSON.parse(readFileSync(join(dir, ".isengard/status.json"), "utf8")).state).toBe("ended");
    expect(records().find((r) => r.kind === "ticket")).toMatchObject({ ticket: "f/plan", outcome: "failed" });
    expect(git(dir, "branch", "--list", BRANCH)).toBe("");
  });

  it("`isengard retry <feature>/plan` clears a failed plan, and refuses an unknown feature", async () => {
    await go("true").promise;
    expect(retry({ cwd: dir, ticket: "f/plan", log: () => {} })).toEqual({ ticket: "f/plan" });
    expect(records().at(-1)).toMatchObject({ kind: "retry", ticket: "f/plan" });
    expect(() => retry({ cwd: dir, ticket: "g/plan" })).toThrow(/No ticket g\/plan/);
  });
});

const PLAN_ASKS = `printf '\\n## Questions\\n\\n### Question 1\\n\\n**What**: x\\n' >> ${SPEC} && perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** needs-info/' ${SPEC} && git add -A && git commit -qm ask`;

/** Plans `f` with Codex as the primary provider, noting for each agent command its role, provider and who held Codex. */
function planOnCodex(planner: string, seen: unknown[][] = []) {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify({ providers: [CODEX_ENTRY] }));
  const quiet = (): void => undefined;
  return plan({
    cwd: dir,
    feature: "f",
    log: quiet,
    warn: quiet,
    agent: (role, settings) => {
      const agent = fakeAgent(role === "reviewer" ? "true" : planner);
      return {
        ...agent,
        buildPrintCommand: (options) => {
          seen.push([role, settings.provider, holderNow()]);
          return agent.buildPrintCommand(options);
        },
      };
    },
    sandbox: noSandbox(),
    publisher: fakePublisher().publisher,
  });
}

describe("isengard plan and the Analysis credentials", () => {
  const configure = (copyToWorktree: string[]) => {
    writeProjectConfig({
      copyToWorktree,
      retro: false,
      analysis: { commands: ["true"], env: ["PLAN_ANALYZER_TOKEN"] },
    });
    writeFileSync(join(dir, ".gitignore"), "/.isengard/analysis.env\n");
    commitAll("configure analysis");
  };

  it.each([".isengard", ".isengard/analysis.env", "."])(
    "refuses to copy the credential file to the planner through %s",
    async (path) => {
      configure([path]);
      writeFileSync(join(dir, ".isengard/analysis.env"), "PLAN_ANALYZER_TOKEN=dummy-secret\n");
      const roles: string[] = [];
      const { requests, logs, promise } = go(PLANNER, "true", {}, roles);
      await expect(promise).rejects.toThrow('"copyToWorktree" must not copy .isengard/analysis.env');
      expect(roles).toEqual([]);
      expect(requests).toEqual([]);
      expect(git(dir, "branch", "--list", BRANCH)).toBe("");
      expect(logs.join("\n")).not.toContain("dummy-secret");
    },
  );

  it("refuses a credential file that Git tracks", async () => {
    configure([]);
    writeFileSync(join(dir, ".isengard/analysis.env"), "PLAN_ANALYZER_TOKEN=dummy-secret\n");
    git(dir, "add", "-f", ".isengard/analysis.env");
    git(dir, "commit", "-qm", "track the file by mistake");
    const roles: string[] = [];
    await expect(go(PLANNER, "true", {}, roles).promise).rejects.toThrow("is tracked by Git");
    expect(roles).toEqual([]);
  });

  it("refuses a credential file that Git does not ignore", async () => {
    configure([]);
    git(dir, "rm", "-q", ".gitignore");
    git(dir, "commit", "-qm", "stop ignoring the file");
    writeFileSync(join(dir, ".isengard/analysis.env"), "PLAN_ANALYZER_TOKEN=dummy-secret\n");
    const roles: string[] = [];
    await expect(go(PLANNER, "true", {}, roles).promise).rejects.toThrow("must be ignored by Git");
    expect(roles).toEqual([]);
  });

  it("plans without the credential, which it never uses", async () => {
    configure([]);
    const { requests, promise } = go();
    await promise;
    expect(requests).toHaveLength(1);
  });

  it("plans beside an ignored credential file, which the planner does not get", async () => {
    configure([]);
    writeFileSync(join(dir, ".isengard/analysis.env"), "PLAN_ANALYZER_TOKEN=dummy-secret\n");
    const { requests, promise } = go(`test ! -e .isengard/analysis.env && ${PLANNER}`);
    await promise;
    expect(requests).toHaveLength(1);
  });
});

describe("isengard plan on Codex: the hold", () => {
  let savedHome: string | undefined;
  beforeEach(() => {
    savedHome = useScratchIsengardHome();
  });
  afterEach(() => {
    restoreIsengardHome(savedHome);
  });

  it("plans on Codex when it is primary, holding it through every agent of the plan, then frees it", async () => {
    const seen: unknown[][] = [];
    const result = await planOnCodex(PLANNER, seen);
    expect(result.outcome).toBe("done");
    expect(seen.length).toBeGreaterThanOrEqual(2);
    expect(seen.map((s) => s.slice(0, 2))).toContainEqual(["reviewer", "codex"]);
    const dirName = dir.split("/").at(-1) ?? "";
    for (const entry of seen) expect(entry.slice(1)).toEqual(["codex", [dirName, "f/plan", true]]);
    expect(holderNow()).toBeUndefined();
  });

  it("is refused at once while another project holds Codex, starting nothing", async () => {
    const other = holdForOtherProject();
    const seen: unknown[][] = [];
    try {
      await expect(planOnCodex(PLANNER, seen)).rejects.toThrow(OTHER_REFUSAL);
    } finally {
      other.release();
    }
    expect(seen).toEqual([]);
    expect(git(dir, "branch", "--list", BRANCH)).toBe("");
    expect(existsSync(join(dir, ".isengard/runs.jsonl"))).toBe(false);
  });

  it("frees Codex when the plan fails or asks a Question, and takes over a crashed holder's hold", async () => {
    expect((await planOnCodex("exit 1")).outcome).toBe("failed");
    expect(holderNow()).toBeUndefined();
    await leaveStaleHold();
    const seen: unknown[][] = [];
    expect((await planOnCodex(PLAN_ASKS, seen)).outcome).toBe("asked");
    expect(seen.at(0)?.at(2)).toMatchObject([expect.any(String), "f/plan", true]);
    expect(holderNow()).toBeUndefined();
  });

  it("keeps the answer to a planner's Question while Codex is in use, saying to go on once it is free", async () => {
    expect((await planOnCodex(PLAN_ASKS)).outcome).toBe("asked");
    const lines: string[] = [];
    const quiet = (): void => undefined;
    const other = holdForOtherProject();
    try {
      const publisher = fakePublisher().publisher;
      const agent = () => fakeAgent("exit 1");
      const refused = await answer({ cwd: dir, ticket: "f", text: "Yes.", log: (l) => lines.push(l), warn: quiet, agent, sandbox: noSandbox(), publisher });
      expect(refused.resumed).toBe(false);
    } finally {
      other.release();
    }
    expect(lines).toContain(
      `The answer is recorded but nothing was started: ${OTHER_REFUSAL} Run \`isengard plan f\` to continue once Codex is free.`,
    );
  });

  it("frees Codex when the plan is stopped", async () => {
    const promise = planOnCodex("sleep 5");
    for (const end = Date.now() + timeLimit(5_000); Date.now() < end && !existsSync(join(dir, ".isengard/status.json")); ) {
      await new Promise((r) => setTimeout(r, 50));
    }
    await new Promise((r) => setTimeout(r, 200));
    process.emit("SIGINT");
    expect((await promise).outcome).toBe("failed");
    expect(holderNow()).toBeUndefined();
  });
});

interface RecordedPlanCall {
  role: string;
  provider: string;
  model: string;
  retro: boolean;
}

interface ParsedRunRecord {
  role: string | undefined;
  provider: string | undefined;
  retroOutcome: string | undefined;
}

const PLAN_NOW = new Date("2026-12-25T10:00:00.000Z");
const PLAN_RESET = "2026-12-25T15:00:00.000Z";
const CLI_PATH = join(import.meta.dirname, "../src/cli.ts");
const quietLog = (): void => undefined;

function writeProjectConfig(config: Record<string, unknown>): void {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify(config));
}

function quotaOf(
  provider: string,
  remaining: number,
  resetsAt: string | null = PLAN_RESET,
  label = "5-hour",
  group?: string,
): ProviderQuota {
  return {
    provider,
    limits: [
      {
        label,
        ...(group !== undefined ? { group } : {}),
        remaining,
        resetsAt,
        readAt: PLAN_NOW.toISOString(),
      },
    ],
  };
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readPlanRunRecords(): ParsedRunRecord[] {
  const path = join(dir, ".isengard/runs.jsonl");
  if (!existsSync(path)) return [];
  const out: ParsedRunRecord[] = [];
  for (const line of readFileSync(path, "utf8").trim().split("\n")) {
    const parsed: unknown = JSON.parse(line);
    if (!isObjectRecord(parsed) || parsed.kind !== "run") continue;
    const retro = isObjectRecord(parsed.retro) ? parsed.retro : undefined;
    out.push({
      role: typeof parsed.role === "string" ? parsed.role : undefined,
      provider: typeof parsed.provider === "string" ? parsed.provider : undefined,
      retroOutcome: typeof retro?.outcome === "string" ? retro.outcome : undefined,
    });
  }
  return out;
}

function recordPriorRun(provider: string): void {
  appendRecord(dir, {
    schemaVersion: RECORD_SCHEMA_VERSION,
    kind: "run",
    session: "s-prev",
    project: "p",
    ticket: "prev/01",
    ticketPath: ".scratch/prev/issues/01-a.md",
    branch: "sandcastle/prev/01-a",
    role: "implementer",
    roleHash: "000000000000",
    provider,
    model: "m",
    startedAt: PLAN_NOW.toISOString(),
    endedAt: PLAN_NOW.toISOString(),
    outcome: "committed",
    tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
    start: "new",
    commits: [],
    retro: {
      outcome: "skipped",
      tokens: { input: null, output: null, cacheRead: null, cacheWrite: null },
      commits: [],
      findings: [],
    },
  });
}

function resumablePlanAgent(
  role: string,
  settings: AgentSettings,
  script: string,
  calls: RecordedPlanCall[],
): AgentProvider {
  const retroJson = '<retro>{"findings":[],"failedCommands":[]}</retro>';
  let ran = false;
  return {
    name: settings.provider,
    env: {},
    captureSessions: false,
    sessionStorage: {
      captureToHost: () => Promise.resolve(),
      resumeIntoSandbox: () => Promise.resolve(),
      readHostSession: () => Promise.resolve(undefined),
      existsOnHost: () => Promise.resolve(true),
      hostSessionFilePath: () => undefined,
      findByIdOnHost: () => Promise.resolve({ path: "/fake", searchedRoot: "/fake" }),
    },
    buildPrintCommand: () => {
      const isRetro = ran;
      ran = true;
      calls.push({ role, provider: settings.provider, model: settings.model, retro: isRetro });
      if (isRetro) return { command: `sh -c 'printf "%s\\n" '"'"'TEXT:${retroJson}'"'"''` };
      const runPart = `${script} && printf 'SESSION:%s\\n' '${role}-sess'`;
      return { command: `sh -c '${runPart.replaceAll("'", "'\\''")}'` };
    },
    parseStreamLine: (line) => {
      if (line.startsWith("SESSION:")) return [{ type: "session_id", sessionId: line.slice(8) }];
      if (line.startsWith("TEXT:")) return [{ type: "text", text: line.slice(5) }];
      return [];
    },
  };
}

function runPlanWith(
  extra: Partial<Parameters<typeof plan>[0]> = {},
  planner = PLANNER,
  reviewer = "true",
) {
  const calls: RecordedPlanCall[] = [];
  const logs: string[] = [];
  const { requests, publisher } = fakePublisher();
  const promise = plan({
    cwd: dir,
    feature: "f",
    now: () => PLAN_NOW,
    log: (l) => logs.push(l),
    warn: (l) => logs.push(l),
    sandbox: noSandbox(),
    publisher,
    agent: (role, settings) =>
      resumablePlanAgent(role, settings, role === "reviewer" ? reviewer : planner, calls),
    ...extra,
  });
  return { calls, logs, requests, promise };
}

describe("isengard plan: primary provider in reserve", () => {
  it("suggests another provider while one can run instead of the reserve primary", async () => {
    writeProjectConfig({
      sandbox: "bwrap",
      providers: [{ name: "claude-code", reserve: true }, { name: "antigravity" }],
    });
    const { calls, logs, promise } = runPlanWith({
      providerRefusal: () => undefined,
      readQuota: () => undefined,
    });
    expect((await promise).outcome).toBe("done");
    expect(logs).toContain("Planning on antigravity.");
    expect(logs.join("\n")).not.toContain("Suggesting reserve");
    expect(readPlanRunRecords()).toEqual([
      { role: "planner", provider: "antigravity", retroOutcome: "done" },
      { role: "reviewer", provider: "antigravity", retroOutcome: "done" },
    ]);
    expect(calls.every((c) => c.provider === "antigravity")).toBe(true);
  });

  it("suggests the reserve primary with the reason only when no other provider can run", async () => {
    writeProjectConfig({
      sandbox: "bwrap",
      providers: [{ name: "claude-code", reserve: true }, { name: "antigravity" }],
    });
    const { logs, promise } = runPlanWith({
      providerRefusal: (p) => (p === "antigravity" ? "not signed in" : undefined),
      readQuota: () => undefined,
    });
    expect((await promise).outcome).toBe("done");
    expect(logs.some((l) => l.startsWith("Planning on claude-code.") && l.includes("Suggesting reserve:") && l.includes("antigravity"))).toBe(true);
    expect(readPlanRunRecords()).toEqual([
      { role: "planner", provider: "claude-code", retroOutcome: "done" },
      { role: "reviewer", provider: "claude-code", retroOutcome: "done" },
    ]);
  });

  it("uses the planner's model (not the implementer's or reviewer's) for the suggestion's quota check", async () => {
    writeProjectConfig({
      sandbox: "bwrap",
      providers: [
        { name: "claude-code", reserve: true },
        {
          name: "antigravity",
          agents: {
            planner: { model: "claude-opus-4-6", secondModel: false },
            implementer: { model: "gemini-3-pro" },
            reviewer: { model: "gemini-3-pro" },
          },
        },
      ],
    });
    const agyQuota: ProviderQuota = {
      provider: "antigravity",
      limits: [
        { label: "Claude: 5-hour", group: "Claude", remaining: 0.02, resetsAt: PLAN_RESET, readAt: PLAN_NOW.toISOString() },
        { label: "Gemini: 5-hour", group: "Gemini", remaining: 0.85, resetsAt: PLAN_RESET, readAt: PLAN_NOW.toISOString() },
      ],
    };
    const { logs, promise } = runPlanWith({
      providerRefusal: () => undefined,
      readQuota: (p) => (p === "antigravity" ? agyQuota : quotaOf(p, 0.9)),
    });
    expect((await promise).outcome).toBe("done");
    expect(logs.some((l) => l.startsWith("Planning on claude-code.") && l.includes("at 2% (minimum 10%)"))).toBe(true);
    expect(readPlanRunRecords().map((r) => r.provider)).toEqual(["claude-code", "claude-code"]);
  });
});

describe("isengard plan: named provider, alternate, no terminal and one provider", () => {
  it("runs planner, reviewer and their retros on the named provider and logs it", async () => {
    writeProjectConfig({
      sandbox: "bwrap",
      providers: [{ name: "claude-code" }, { name: "antigravity" }],
    });
    const { calls, logs, promise } = runPlanWith({
      provider: "antigravity",
      providerRefusal: () => undefined,
      readQuota: () => undefined,
    });
    expect((await promise).outcome).toBe("done");
    expect(logs).toContain("Planning on antigravity.");
    expect(readPlanRunRecords()).toEqual([
      { role: "planner", provider: "antigravity", retroOutcome: "done" },
      { role: "reviewer", provider: "antigravity", retroOutcome: "done" },
    ]);
    expect(calls.map((c) => [c.role, c.provider, c.retro])).toEqual([
      ["planner", "antigravity", false],
      ["planner", "antigravity", true],
      ["reviewer", "antigravity", false],
      ["reviewer", "antigravity", true],
    ]);
  });

  it("takes the suggestion for --provider alternate and for no terminal, without reading quotas when there is no reserve", async () => {
    writeProjectConfig({
      sandbox: "bwrap",
      providers: [{ name: "claude-code" }, { name: "antigravity" }],
    });
    recordPriorRun("claude-code");
    const quotaProviders: string[] = [];
    const alt = runPlanWith({
      provider: "alternate",
      providerRefusal: () => undefined,
      readQuota: (p) => {
        quotaProviders.push(p);
        return undefined;
      },
    });
    expect((await alt.promise).outcome).toBe("done");
    expect(alt.logs).toContain("Planning on antigravity.");
    expect(quotaProviders.includes("claude-code")).toBe(false);
    expect(readPlanRunRecords().slice(1)).toEqual([
      { role: "planner", provider: "antigravity", retroOutcome: "done" },
      { role: "reviewer", provider: "antigravity", retroOutcome: "done" },
    ]);

    git(dir, "branch", "-D", BRANCH);
    git(dir, "push", "origin", "--delete", BRANCH);
    const noTerm = runPlanWith({
      providerRefusal: () => undefined,
      readQuota: () => undefined,
    });
    expect((await noTerm.promise).outcome).toBe("done");
    expect(noTerm.logs).toContain("Planning on claude-code.");
    expect(readPlanRunRecords().slice(3)).toEqual([
      { role: "planner", provider: "claude-code", retroOutcome: "done" },
      { role: "reviewer", provider: "claude-code", retroOutcome: "done" },
    ]);
  });

  it("runs on the one listed provider as before with no suggestion and no extra line", async () => {
    const { logs, promise } = runPlanWith({ readQuota: () => undefined });
    expect((await promise).outcome).toBe("done");
    expect(logs.some((l) => l.startsWith("Planning on "))).toBe(false);
    expect(readPlanRunRecords()).toEqual([
      { role: "planner", provider: "claude-code", retroOutcome: "done" },
      { role: "reviewer", provider: "claude-code", retroOutcome: "done" },
    ]);
  });
});

describe("isengard plan: unlisted provider and CLI usage", () => {
  it("refuses an unlisted name with ChoiceError before claiming or writing any record", async () => {
    writeProjectConfig({
      sandbox: "bwrap",
      providers: [{ name: "claude-code" }, { name: "antigravity" }],
    });
    holdClaim(dir, "run");
    const err = await plan({ cwd: dir, feature: "f", provider: "codex", log: quietLog }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ChoiceError);
    expect((err as Error).message).toBe(
      'Unknown provider "codex". Use one of: claude-code, antigravity, or alternate.',
    );
    expect(existsSync(join(dir, ".isengard/runs.jsonl"))).toBe(false);
  });

  it("exits 2 from the CLI for an unlisted provider or bad --provider usage, and 1 for other refusals", () => {
    writeProjectConfig({
      sandbox: "bwrap",
      providers: [{ name: "claude-code" }, { name: "antigravity" }],
    });
    const unlisted = spawnSync(process.execPath, [CLI_PATH, "plan", "f", "--provider", "codex"], {
      cwd: dir,
      encoding: "utf8",
    });
    expect(unlisted.status).toBe(2);
    expect(unlisted.stderr.trim()).toBe(
      'Unknown provider "codex". Use one of: claude-code, antigravity, or alternate.',
    );
    expect(existsSync(join(dir, ".isengard/claim.json"))).toBe(false);
    expect(existsSync(join(dir, ".isengard/runs.jsonl"))).toBe(false);

    for (const badArgs of [["plan", "f", "--provider"], ["plan", "f", "--provider", "--ignore-quota"]]) {
      const bad = spawnSync(process.execPath, [CLI_PATH, ...badArgs], { cwd: dir, encoding: "utf8" });
      expect(bad.status).toBe(2);
      expect(bad.stderr).toContain("isengard plan <feature> [--provider <name>|alternate] [--ignore-quota]");
    }

    const missing = spawnSync(process.execPath, [CLI_PATH, "plan", "missing"], { cwd: dir, encoding: "utf8" });
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("missing has no spec");
  });
});

describe("isengard plan: resuming keeps its provider", () => {
  let savedHome: string | undefined;
  beforeEach(() => {
    savedHome = useScratchIsengardHome();
    writeProjectConfig({
      sandbox: "bwrap",
      providers: [{ name: "claude-code" }, CODEX_ENTRY],
    });
  });
  afterEach(() => {
    restoreIsengardHome(savedHome);
  });

  it("continues a paused plan on its provider, with and without --provider", async () => {
    let codexReads = 0;
    const paused = await runPlanWith({
      provider: "codex",
      readQuota: (p) => (p === "codex" && codexReads++ >= 1 ? quotaOf(p, 0.02) : quotaOf(p, 0.8)),
    }).promise;
    expect(paused.outcome).toBe("paused");

    const resumed = runPlanWith({
      provider: "claude-code",
      readQuota: (p) => quotaOf(p, 0.8),
    });
    expect((await resumed.promise).outcome).toBe("done");
    expect(resumed.logs.some((l) => l.includes("--provider claude-code") && l.includes("codex"))).toBe(true);
    expect(readPlanRunRecords()).toEqual([
      { role: "planner", provider: "codex", retroOutcome: "done" },
      { role: "reviewer", provider: "codex", retroOutcome: "done" },
    ]);

    git(dir, "branch", "-D", BRANCH);
    git(dir, "push", "origin", "--delete", BRANCH);
    rmSync(join(dir, ".isengard/runs.jsonl"), { force: true });
    codexReads = 0;
    const pausedAgain = await runPlanWith({
      provider: "codex",
      readQuota: (p) => (p === "codex" && codexReads++ >= 1 ? quotaOf(p, 0.02) : quotaOf(p, 0.8)),
    }).promise;
    expect(pausedAgain.outcome).toBe("paused");

    const resumedNoFlag = runPlanWith({ readQuota: (p) => quotaOf(p, 0.8) });
    expect((await resumedNoFlag.promise).outcome).toBe("done");
    expect(resumedNoFlag.logs.some((l) => l.includes("Ignoring --provider"))).toBe(false);
    expect(readPlanRunRecords()).toEqual([
      { role: "planner", provider: "codex", retroOutcome: "done" },
      { role: "reviewer", provider: "codex", retroOutcome: "done" },
    ]);
  });

  it("continues a plan with an answered Question on its provider through answer() and through plan(--provider)", async () => {
    expect((await runPlanWith({ provider: "codex", readQuota: () => undefined }, PLAN_ASKS).promise).outcome).toBe("asked");
    const calls: RecordedPlanCall[] = [];
    const ans = await answer({
      cwd: dir,
      ticket: "f",
      text: "Use X.",
      now: () => PLAN_NOW,
      log: quietLog,
      warn: quietLog,
      sandbox: noSandbox(),
      publisher: fakePublisher().publisher,
      readQuota: () => undefined,
      agent: (role, settings) =>
        resumablePlanAgent(role, settings, role === "reviewer" ? "true" : PLANNER, calls),
    });
    expect(ans.resumed).toBe(true);
    expect(readPlanRunRecords()).toEqual([
      { role: "planner", provider: "codex", retroOutcome: "skipped" },
      { role: "planner", provider: "codex", retroOutcome: "done" },
      { role: "reviewer", provider: "codex", retroOutcome: "done" },
    ]);

    git(dir, "branch", "-D", BRANCH);
    git(dir, "push", "origin", "--delete", BRANCH);
    rmSync(join(dir, ".isengard/runs.jsonl"), { force: true });
    expect((await runPlanWith({ provider: "codex", readQuota: () => undefined }, PLAN_ASKS).promise).outcome).toBe("asked");
    await answer({ cwd: dir, ticket: "f", text: "Use Y.", noResume: true, now: () => PLAN_NOW, log: quietLog });
    const continued = runPlanWith({ provider: "claude-code", readQuota: () => undefined });
    expect((await continued.promise).outcome).toBe("done");
    expect(continued.logs.some((l) => l.includes("--provider claude-code") && l.includes("codex"))).toBe(true);
    expect(readPlanRunRecords().map((r) => r.provider)).toEqual(["codex", "codex", "codex"]);
  });
});

describe("isengard plan: check order before and after provider choice", () => {
  it("refuses spec, tickets, plan branch and git preflight ahead of choosing or checking a provider", async () => {
    writeProjectConfig({
      sandbox: "bwrap",
      providers: [{ name: "claude-code", reserve: true }, { name: "antigravity" }],
    });
    let quotaCalls = 0;
    let refusalCalls = 0;
    const guards = {
      providerRefusal: () => {
        refusalCalls++;
        return "not signed in";
      },
      readQuota: () => {
        quotaCalls++;
        return quotaOf("claude-code", 0.01);
      },
    };
    git(dir, "checkout", "-q", "-b", "other");
    await expect(runPlanWith(guards).promise).rejects.toThrow(/Check out main first/);
    git(dir, "checkout", "-q", "main");
    git(dir, "branch", BRANCH);
    await expect(runPlanWith(guards).promise).rejects.toThrow(/plan branch sandcastle\/f\/plan already exists/);
    git(dir, "branch", "-D", BRANCH);
    expect(quotaCalls).toBe(0);
    expect(refusalCalls).toBe(0);
    await expect(runPlanWith(guards).promise).rejects.toThrow(/No provider is available:/);
    expect(refusalCalls).toBeGreaterThan(0);
  });
});

describe("isengard plan: provider refusals and --ignore-quota", () => {
  let savedHome: string | undefined;
  beforeEach(() => {
    savedHome = useScratchIsengardHome();
    writeProjectConfig({
      sandbox: "bwrap",
      providers: [{ name: "claude-code" }, CODEX_ENTRY, { name: "antigravity" }],
    });
  });
  afterEach(() => {
    restoreIsengardHome(savedHome);
  });

  it("refuses a low, unsigned-in or held named provider, and a low suggested provider without reserves, starting nothing", async () => {
    const reset = formatLocalDateTime(PLAN_RESET);
    const low = runPlanWith({
      provider: "codex",
      readQuota: (p) => (p === "codex" ? quotaOf(p, 0.01) : quotaOf(p, 0.9)),
    });
    await expect(low.promise).rejects.toThrow(`codex's 5-hour is at 1% (minimum 10%), resets ${reset}`);
    expect(low.calls).toEqual([]);

    const unsigned = runPlanWith({
      provider: "antigravity",
      providerRefusal: (p) => (p === "antigravity" ? "run `isengard login antigravity`" : undefined),
    });
    await expect(unsigned.promise).rejects.toThrow(/isengard login antigravity/);
    expect(unsigned.calls).toEqual([]);

    const other = holdForOtherProject();
    try {
      await expect(runPlanWith({ provider: "codex", readQuota: () => undefined }).promise).rejects.toThrow(OTHER_REFUSAL);
    } finally {
      other.release();
    }

    const lowSuggested = runPlanWith({
      readQuota: (p) => (p === "claude-code" ? quotaOf(p, 0.02) : quotaOf(p, 0.9)),
    });
    await expect(lowSuggested.promise).rejects.toThrow(`claude-code's 5-hour is at 2% (minimum 10%), resets ${reset}`);
    expect(existsSync(join(dir, ".isengard/runs.jsonl"))).toBe(false);
    expect(git(dir, "branch", "--list", BRANCH)).toBe("");
  });

  it("starts a low named provider with --ignore-quota", async () => {
    const { logs, promise } = runPlanWith({
      provider: "codex",
      ignoreQuota: true,
      readQuota: (p) => quotaOf(p, 0.01),
    });
    expect((await promise).outcome).toBe("done");
    expect(logs).toContain("Planning on codex.");
    expect(readPlanRunRecords().map((r) => r.provider)).toEqual(["codex", "codex"]);
  });
});

describe("isengard plan: all providers unavailable with reserves, and --ignore-quota", () => {
  let savedHome: string | undefined;
  beforeEach(() => {
    savedHome = useScratchIsengardHome();
    writeProjectConfig({
      sandbox: "bwrap",
      providers: [{ name: "claude-code", reserve: true }, CODEX_ENTRY, { name: "antigravity" }],
    });
  });
  afterEach(() => {
    restoreIsengardHome(savedHome);
  });

  it("refuses with every provider's reason and reset time when no provider can run", async () => {
    const reset = formatLocalDateTime(PLAN_RESET);
    const other = holdForOtherProject();
    try {
      const readQuota = (p: string) => (p === "claude-code" ? quotaOf(p, 0.01) : quotaOf(p, 0.9));
      const providerRefusal = (p: string) => (p === "antigravity" ? "not signed in" : undefined);
      for (const extra of [{}, { provider: "alternate" }]) {
        const res = runPlanWith({ ...extra, readQuota, providerRefusal });
        const err = await res.promise.catch((e: unknown) => e);
        expect(err).toBeInstanceOf(Error);
        const msg = (err as Error).message;
        expect(msg).toContain("No provider is available:");
        expect(msg).toContain(`claude-code's 5-hour is at 1% (minimum 10%), resets ${reset}`);
        expect(msg).toContain(OTHER_REFUSAL.replace(/\.$/, ""));
        expect(msg).toContain("antigravity: not signed in");
        expect(res.calls).toEqual([]);
      }
    } finally {
      other.release();
    }
    expect(existsSync(join(dir, ".isengard/runs.jsonl"))).toBe(false);
    expect(git(dir, "branch", "--list", BRANCH)).toBe("");
  });

  it("starts on the suggestion with --ignore-quota when low quota is the only obstacle", async () => {
    let quotaReads = 0;
    const { logs, promise } = runPlanWith({
      ignoreQuota: true,
      providerRefusal: () => undefined,
      readQuota: (p) => {
        quotaReads++;
        return quotaOf(p, 0.01);
      },
    });
    expect((await promise).outcome).toBe("done");
    expect(quotaReads).toBe(0);
    expect(logs).toContain("Planning on codex.");
    expect(readPlanRunRecords()).toEqual([
      { role: "planner", provider: "codex", retroOutcome: "done" },
      { role: "reviewer", provider: "codex", retroOutcome: "done" },
    ]);
  });
});

interface RecordedTerminal {
  readonly terminal: Terminal;
  readonly printed: string[];
  readonly prompts: string[];
  readonly closed: () => boolean;
}

function scriptedTerminal(answers: readonly string[]): RecordedTerminal {
  const queue = [...answers];
  const printed: string[] = [];
  const prompts: string[] = [];
  let closed = false;
  const terminal: Terminal = {
    print: (line) => {
      printed.push(line);
    },
    ask: (prompt) => {
      prompts.push(prompt);
      const next = queue.shift();
      if (next === undefined) return Promise.reject(new Error("unexpected prompt"));
      return Promise.resolve(next);
    },
    close: () => {
      closed = true;
    },
  };
  return { terminal, printed, prompts, closed: () => closed };
}

function waitingPlanTerminal(): {
  readonly terminal: Terminal;
  readonly asked: Promise<void>;
  readonly closed: () => boolean;
} {
  let closed = false;
  let markAsked: () => void = quietLog;
  const asked = new Promise<void>((resolve) => {
    markAsked = resolve;
  });
  const terminal: Terminal = {
    print: quietLog,
    ask: () => {
      markAsked();
      return new Promise<string>(quietLog);
    },
    close: () => {
      closed = true;
    },
  };
  return { terminal, asked, closed: () => closed };
}

describe("isengard plan: terminal provider question", () => {
  it("prints quotas, reserve reason and plan suggestion, and Enter starts on the suggestion", async () => {
    writeProjectConfig({
      sandbox: "bwrap",
      providers: [{ name: "claude-code", reserve: true }, { name: "antigravity" }],
    });
    const t = scriptedTerminal([""]);
    const { logs, promise } = runPlanWith({
      terminal: t.terminal,
      providerRefusal: (p) => (p === "antigravity" ? "not signed in" : undefined),
      readQuota: (p) => (p === "claude-code" ? quotaOf(p, 0.85) : { provider: p, limits: [], unknown: "not signed in" }),
    });
    expect((await promise).outcome).toBe("done");
    const shown = t.printed.join("\n");
    expect(shown).toContain("claude-code");
    expect(shown).toContain("85% left");
    expect(shown).toContain("antigravity\n  unknown: see the reason below");
    expect(shown.split("not signed in")).toHaveLength(2);
    expect(shown).toContain("Suggesting reserve:");
    expect(shown).toContain("Providers for the plan (claude-code, antigravity):");
    expect(shown).toContain("1. f/plan  claude-code  f: tickets");
    expect(shown).not.toContain("Providers for the tickets");
    expect(t.prompts).toEqual(["Enter accepts; 1 moves the plan to the next provider: "]);
    expect(logs).toContain("Planning on claude-code.");
    expect(readPlanRunRecords()).toEqual([
      { role: "planner", provider: "claude-code", retroOutcome: "done" },
      { role: "reviewer", provider: "claude-code", retroOutcome: "done" },
    ]);
  });

  it("moves the plan to the next provider on 1, explains another answer in plan wording, and runs on the choice", async () => {
    writeProjectConfig({
      sandbox: "bwrap",
      providers: [{ name: "claude-code" }, { name: "antigravity" }],
    });
    const t = scriptedTerminal(["2", "nope", "1", ""]);
    const { logs, promise } = runPlanWith({
      terminal: t.terminal,
      providerRefusal: () => undefined,
      readQuota: (p) => quotaOf(p, 0.9),
    });
    expect((await promise).outcome).toBe("done");
    const shown = t.printed.join("\n");
    expect(shown).toContain("1. f/plan  claude-code  f: tickets");
    expect(shown).toContain("1. f/plan  antigravity  f: tickets");
    const help = "Press Enter to accept, or type 1 to move the plan to the next provider.";
    expect(t.printed.filter((l) => l === help)).toHaveLength(2);
    expect(shown).not.toContain("ticket's number");
    expect(t.prompts).toHaveLength(4);
    expect(logs).toContain("Planning on antigravity.");
    expect(readPlanRunRecords()).toEqual([
      { role: "planner", provider: "antigravity", retroOutcome: "done" },
      { role: "reviewer", provider: "antigravity", retroOutcome: "done" },
    ]);
  });
});

describe("isengard plan: when the terminal question is skipped", () => {
  let savedHome: string | undefined;
  beforeEach(() => {
    savedHome = useScratchIsengardHome();
  });
  afterEach(() => {
    restoreIsengardHome(savedHome);
  });

  it("asks nothing with one provider or with --provider", async () => {
    const one = scriptedTerminal([]);
    expect((await runPlanWith({ terminal: one.terminal, readQuota: () => undefined }).promise).outcome).toBe("done");
    expect(one.printed).toEqual([]);
    expect(one.prompts).toEqual([]);

    git(dir, "branch", "-D", BRANCH);
    git(dir, "push", "origin", "--delete", BRANCH);
    writeProjectConfig({
      sandbox: "bwrap",
      providers: [{ name: "claude-code" }, { name: "antigravity" }],
    });
    const named = scriptedTerminal([]);
    expect(
      (
        await runPlanWith({
          terminal: named.terminal,
          provider: "antigravity",
          providerRefusal: () => undefined,
          readQuota: () => undefined,
        }).promise
      ).outcome,
    ).toBe("done");
    expect(named.printed).toEqual([]);
    expect(named.prompts).toEqual([]);

    git(dir, "branch", "-D", BRANCH);
    git(dir, "push", "origin", "--delete", BRANCH);
    const alt = scriptedTerminal([]);
    expect(
      (
        await runPlanWith({
          terminal: alt.terminal,
          provider: "alternate",
          providerRefusal: () => undefined,
          readQuota: () => undefined,
        }).promise
      ).outcome,
    ).toBe("done");
    expect(alt.printed).toEqual([]);
    expect(alt.prompts).toEqual([]);
  });

  it("asks nothing for a paused plan or one with an answered Question", async () => {
    writeProjectConfig({
      sandbox: "bwrap",
      providers: [{ name: "claude-code" }, CODEX_ENTRY],
    });
    let codexReads = 0;
    const paused = await runPlanWith({
      provider: "codex",
      readQuota: (p) => (p === "codex" && codexReads++ >= 1 ? quotaOf(p, 0.02) : quotaOf(p, 0.8)),
    }).promise;
    expect(paused.outcome).toBe("paused");
    const pausedTerm = scriptedTerminal([]);
    expect((await runPlanWith({ terminal: pausedTerm.terminal, readQuota: (p) => quotaOf(p, 0.8) }).promise).outcome).toBe("done");
    expect(pausedTerm.prompts).toEqual([]);
    expect(readPlanRunRecords().map((r) => r.provider)).toEqual(["codex", "codex"]);

    git(dir, "branch", "-D", BRANCH);
    git(dir, "push", "origin", "--delete", BRANCH);
    rmSync(join(dir, ".isengard/runs.jsonl"), { force: true });
    expect((await runPlanWith({ provider: "codex", readQuota: () => undefined }, PLAN_ASKS).promise).outcome).toBe("asked");
    await answer({ cwd: dir, ticket: "f", text: "Use X.", noResume: true, now: () => PLAN_NOW, log: quietLog });
    const answeredTerm = scriptedTerminal([]);
    expect((await runPlanWith({ terminal: answeredTerm.terminal, readQuota: () => undefined }).promise).outcome).toBe("done");
    expect(answeredTerm.prompts).toEqual([]);
    expect(readPlanRunRecords().map((r) => r.provider)).toEqual(["codex", "codex", "codex"]);
  });
});

describe("isengard plan: Ctrl-C at the provider question", () => {
  let savedHome: string | undefined;
  beforeEach(() => {
    savedHome = useScratchIsengardHome();
    writeProjectConfig({
      sandbox: "bwrap",
      providers: [CODEX_ENTRY, { name: "claude-code" }],
    });
  });
  afterEach(() => {
    restoreIsengardHome(savedHome);
  });

  it("holds the claim while waiting, and SIGINT starts nothing and leaves no claim, hold, status, record or branch", async () => {
    const w = waitingPlanTerminal();
    const { calls, logs, promise } = runPlanWith({
      terminal: w.terminal,
      readQuota: (p) => quotaOf(p, 0.9),
      agent: () => {
        throw new Error("started an agent");
      },
    });
    await w.asked;
    expect(existsSync(join(dir, ".isengard/claim.json"))).toBe(true);
    await expect(runPlanWith({ readQuota: () => undefined }).promise).rejects.toThrow(
      /A session is running in this project \(pid \d+, isengard plan, since .*, no ticket started yet\)/,
    );
    expect(holderNow()).toBeUndefined();
    process.emit("SIGINT");
    const result = await promise;
    expect(result).toEqual({ feature: "f", outcome: "stopped" });
    expect(logs).toContain("Stopped before the plan started.");
    expect(w.closed()).toBe(true);
    expect(calls).toEqual([]);
    expect(holderNow()).toBeUndefined();
    expect(existsSync(join(dir, ".isengard/claim.json"))).toBe(false);
    expect(existsSync(join(dir, ".isengard/status.json"))).toBe(false);
    expect(existsSync(join(dir, ".isengard/runs.jsonl"))).toBe(false);
    expect(git(dir, "branch", "--list", "sandcastle/*")).toBe("");
  });
});

describe("isengard plan: Antigravity switches in the terminal question", () => {
  it("shows that the planner would switch, and nothing with --ignore-quota", async () => {
    writeProjectConfig({ sandbox: "bwrap", providers: [{ name: "claude-code" }, { name: "antigravity" }] });
    const shownWith = async (ignoreQuota: boolean) => {
      const t = scriptedTerminal([]);
      const { promise } = runPlanWith({
        terminal: t.terminal,
        ignoreQuota,
        providerRefusal: () => undefined,
        readQuota: (p) => (p === "antigravity" ? quotaOf(p, 0.05, PLAN_RESET, "5-hour", "Claude") : quotaOf(p, 0.9)),
      });
      await expect(promise).rejects.toThrow("unexpected prompt");
      return t.printed.join("\n");
    };
    expect(await shownWith(false)).toContain(
      "  planner would run on gemini-4-neon-high instead of claude-opus-5-5-medium: antigravity's 5-hour is at 5%",
    );
    expect(await shownWith(true)).not.toContain("would run on");
  });
});
