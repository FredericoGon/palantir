import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { answer } from "../src/answer.ts";
import { plan } from "../src/plan.ts";
import { retry } from "../src/retry.ts";
import { run } from "../src/session.ts";
import { tickets } from "../src/overview.ts";
import { loadRoles, hashRoleText } from "../src/roles.ts";
import type { PullRequestOpener, PullRequestRequest } from "../src/publisher.ts";
import { holdClaim } from "./hold-claim.ts";
import {
  CODEX_ENTRY,
  holderNow,
  holdForOtherProject,
  leaveStaleHold,
  OTHER_REFUSAL,
  restoreIsengardHome,
  useScratchIsengardHome,
} from "./codex-hold-fixture.ts";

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

describe("isengard plan", () => {
  it("opens a pull request titled `<feature>: tickets` listing the tickets and their blockers", async () => {
    const roles: string[] = [];
    const { requests, promise } = go(PLANNER, "true", {}, roles);
    const result = await promise;
    expect(result).toMatchObject({ feature: "f", outcome: "done", pullRequest: "https://example.test/pull/1" });
    expect(roles).toEqual(["planner", "reviewer"]);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ branch: BRANCH, base: "main", title: "f: tickets" });
    expect(requests[0].draft).toBeUndefined();
    expect(requests[0].body).toContain(".scratch/f/issues/01-first.md`: 01: First (blocked by: none)");
    expect(requests[0].body).toContain(".scratch/f/issues/02-second.md`: 02: Second (blocked by: 01)");
    expect(git(dir, "show", `${BRANCH}:${SPEC}`)).toContain("**Status:** planned");
    expect(git(dir, "branch", "--show-current")).toBe("main");
  });

  it("writes run records and a ticket record under `<feature>/plan` with the role hashes", async () => {
    await go().promise;
    const all = records();
    const runs = all.filter((r) => r.kind === "run");
    expect(runs.map((r) => [r.ticket, r.role, r.schemaVersion])).toEqual([
      ["f/plan", "planner", 11],
      ["f/plan", "reviewer", 11],
    ]);
    const roleFiles = loadRoles();
    expect(runs.map((r) => r.roleHash)).toEqual([hashRoleText(roleFiles.planner!.text), hashRoleText(roleFiles.reviewer!.text)]);
    expect(runs[0]).toMatchObject({ ticketPath: SPEC, branch: BRANCH, retro: { outcome: expect.any(String) } });
    const ticket = all.find((r) => r.kind === "ticket");
    expect(ticket).toMatchObject({ ticket: "f/plan", outcome: "done", pullRequest: "https://example.test/pull/1", startedBy: "plan", schemaVersion: 11 });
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
      expect(requests[0].title).toBe("f: tickets");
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
    for (let i = 0; i < 100 && statuses.length === 0; i++) {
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
  }, 30_000);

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
    for (let i = 0; i < 100 && !existsSync(join(dir, ".isengard/status.json")); i++) {
      await new Promise((r) => setTimeout(r, 50));
    }
    await new Promise((r) => setTimeout(r, 200));
    process.emit("SIGINT");
    expect((await promise).outcome).toBe("failed");
    expect(holderNow()).toBeUndefined();
  });
});

describe("isengard plan: primary provider in reserve", () => {
  it("uses the primary provider for a new plan even when the primary is marked reserve", async () => {
    mkdirSync(join(dir, ".isengard"), { recursive: true });
    writeFileSync(
      join(dir, ".isengard/config.json"),
      JSON.stringify({
        sandbox: "bwrap",
        providers: [{ name: "claude-code", reserve: true }, { name: "antigravity" }],
      }),
    );
    const providers: string[] = [];
    const { promise } = go(PLANNER, "true", {
      providerRefusal: () => undefined,
      agent: (role, settings) => {
        providers.push(`${role}:${settings.provider}`);
        return fakeAgent(role === "reviewer" ? "true" : PLANNER);
      },
    });
    expect((await promise).outcome).toBe("done");
    expect(providers).toEqual(["planner:claude-code", "reviewer:claude-code"]);
  });
});
