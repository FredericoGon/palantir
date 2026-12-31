import { execFileSync, spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { claudeCode, type AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, assert, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CODEX_HOLD_SCHEMA_VERSION,
  codexHoldHolder,
  codexHoldPath,
} from "../src/adapters/codex-hold.ts";
import { restoreIsengardHome, signInCodexForTest } from "./codex-hold-fixture.ts";
import { answer } from "../src/answer.ts";
import { run } from "../src/session.ts";
import { setWatchSection } from "../src/status.ts";
import { ConfigError, loadConfig } from "../src/config.ts";
import type { PullRequestOpener, PullRequestRequest } from "../src/publisher.ts";
import { retry } from "../src/retry.ts";
import { claimHolder } from "../src/adapters/project-claim.ts";
import { watch, type WatchOptions } from "../src/watch.ts";
import { holdClaim } from "./hold-claim.ts";
import { timeLimit } from "./time-limit.ts";

let dir: string;
let remote: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const T1 = ".scratch/f/issues/01-a.md";
const T2 = ".scratch/f/issues/02-b.md";
const B1 = "sandcastle/f/01-a";
const B2 = "sandcastle/f/02-b";

const ticket = (title: string, blockedBy: string, status = "ready-for-agent") =>
  `# ${title}\n\n**Blocked by:** ${blockedBy}\n\n**Status:** ${status}\n`;

const DONE = `perl -pi -e 's/^\\*\\*Status:\\*\\* ready-for-agent/**Status:** done/' .scratch/f/issues/*.md && git add -A && git commit -qm work`;

function fakeAgent(script: string, prompts?: string[]): AgentProvider {
  return {
    name: "fake",
    env: {},
    captureSessions: false,
    buildPrintCommand: ({ prompt }) => {
      prompts?.push(prompt);
      return { command: `sh -c '${script.replaceAll("'", "'\\''")}'` };
    },
    parseStreamLine: () => [],
  };
}

function setup(publisherHook?: (request: PullRequestRequest) => void) {
  const requests: PullRequestRequest[] = [];
  const publisher: PullRequestOpener = {
    async openPullRequest(request) {
      requests.push(request);
      git(request.cwd, "push", "-u", "origin", request.branch);
      publisherHook?.(request);
      return `https://example.test/pull/${requests.length}`;
    },
  };
  const logs: string[] = [];
  const prompts: string[] = [];
  const options = (script: string, extra: Partial<WatchOptions> = {}): WatchOptions => ({
    cwd: dir,
    maxChecks: 1,
    sleep: async () => {},
    log: (l) => logs.push(l),
    warn: (l) => logs.push(l),
    agent: (role) => fakeAgent(role === "reviewer" ? "true" : script, prompts),
    sandbox: noSandbox(),
    publisher,
    ...extra,
  });
  return { requests, logs, prompts, options };
}

/** Changes origin/main the way merging a pull request on the host does. */
function mergeOnRemote(change: (clone: string) => void) {
  const clone = mkdtempSync(join(tmpdir(), "isengard-clone-"));
  try {
    git(clone, "clone", "-q", remote, ".");
    git(clone, "config", "user.email", "t@example.com");
    git(clone, "config", "user.name", "Test");
    change(clone);
    git(clone, "add", "-A");
    git(clone, "commit", "-qm", "merge");
    git(clone, "push", "-q", "origin", "main");
  } finally {
    rmSync(clone, { recursive: true, force: true });
  }
}

const readStatus = () => JSON.parse(readFileSync(join(dir, ".isengard/status.json"), "utf8"));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-watch-"));
  remote = mkdtempSync(join(tmpdir(), "isengard-watch-remote-"));
  git(remote, "init", "--bare", "-b", "main");
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "Test");
  git(dir, "remote", "add", "origin", remote);
  mkdirSync(join(dir, ".scratch/f/issues"), { recursive: true });
  writeFileSync(join(dir, ".scratch/f/spec.md"), "# Spec for f\n");
  writeFileSync(join(dir, T1), ticket("First", "None"));
  writeFileSync(join(dir, T2), ticket("Second", "01"));
  writeFileSync(join(dir, "notes.txt"), "committed\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-m", "tickets");
  git(dir, "push", "-u", "origin", "main");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(remote, { recursive: true, force: true });
});

describe("isengard watch", () => {
  it("starts a ticket ready on origin/<base> at its first check and leaves the developer's checkout alone", async () => {
    git(dir, "checkout", "-q", "-b", "dev");
    writeFileSync(join(dir, "notes.txt"), "my uncommitted work\n");
    const { requests, prompts, options } = setup();

    const result = await watch(options(DONE));

    expect(result.checks).toBe(1);
    expect(result.sessions.at(0)?.results.map((r) => [r.ticket.id, r.outcome])).toEqual([["f/01", "done"]]);
    expect(requests).toMatchObject([{ branch: B1, base: "main" }]);
    expect(git(dir, "--git-dir", remote, "branch", "--list", B1)).toContain(B1);
    expect(git(dir, "branch", "--show-current")).toBe("dev");
    expect(readFileSync(join(dir, "notes.txt"), "utf8")).toBe("my uncommitted work\n");
    expect(git(dir, "status", "--porcelain", "--untracked-files=no")).toBe("M notes.txt");
    expect(prompts[0]).toContain("# Spec for f");
    expect(git(dir, "merge-base", "--is-ancestor", "origin/main", B1)).toBe("");

    const records = readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(records.filter((r) => r.kind === "ticket").map((r) => [r.ticket, r.outcome])).toEqual([["f/01", "done"]]);
    expect(existsSync(join(dir, ".isengard/base/.scratch/f/spec.md"))).toBe(true);
    expect(git(join(dir, ".isengard/base"), "rev-parse", "HEAD")).toBe(git(dir, "rev-parse", "origin/main"));
  });

  it("starts a dependent ticket at the next check once its blocker is merged on the remote, cut from the merged base", async () => {
    const { requests, prompts, options } = setup();
    const merged: string[] = [];

    const result = await watch(
      options(DONE, {
        maxChecks: 3,
        sleep: async () => {
          if (merged.length === 0) {
            merged.push("x");
            mergeOnRemote((clone) => writeFileSync(join(clone, T1), ticket("First", "None", "done")));
          }
        },
      }),
    );

    expect(result.checks).toBe(3);
    expect(result.sessions.map((s) => s.results.map((r) => r.ticket.id))).toEqual([["f/01"], ["f/02"]]);
    expect(requests.map((r) => r.branch)).toEqual([B1, B2]);
    expect(git(dir, "merge-base", "--is-ancestor", "origin/main", B2)).toBe("");
    expect(git(dir, "show", `origin/main:${T1}`)).toContain("**Status:** done");
    expect(prompts.some((p) => p.includes("# Second"))).toBe(true);
  });

  it("runs the checks one interval apart and keeps the watch section alive between them", async () => {
    const { options } = setup();
    const seen: { status: any; ms: number; alive: boolean; second: string }[] = [];

    await watch(
      options("true", {
        intervalMinutes: 2,
        maxChecks: 2,
        sleep: async (ms) => {
          const status = readStatus();
          let second = "started";
          await watch(options("true")).catch((e) => (second = (e as Error).message));
          seen.push({ status, ms, alive: claimHolder(dir) !== undefined, second });
        },
      }),
    );

    expect(seen).toHaveLength(1);
    const sample = seen.at(0);
    assert.isDefined(sample, "Expected a watch status sample between checks");
    expect(sample.ms).toBe(120_000);
    expect(sample.alive).toBe(true);
    expect(sample.second).toContain(`A watch is running in this project (pid ${process.pid}, since`);
    expect(sample.status).toMatchObject({
      schemaVersion: 2,
      state: "ended",
      watch: { pid: process.pid, intervalMinutes: 2, fetchFailure: null },
    });
    expect(sample.status.watch.lastCheckAt).toMatch(/^\d{4}-/);
    expect(sample.status.watch.nextCheckAt).toMatch(/^\d{4}-/);
    expect(readStatus().watch).toBeUndefined();
    expect(claimHolder(dir)).toBeUndefined();
  });

  it("refuses to start while a session is running in the project", async () => {
    holdClaim(dir, "run");
    const { options } = setup();
    await expect(watch(options("true"))).rejects.toThrow(/A session is running/);
  });

  it("uses the interval from the config, and the flag over it; rejects values that are not positive integers", async () => {
    mkdirSync(join(dir, ".isengard"), { recursive: true });
    writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify({ watch: { intervalMinutes: 7 } }));
    const { options } = setup();
    const waits: number[] = [];
    const sleep = async (ms: number) => void waits.push(ms);
    await watch(options("true", { maxChecks: 2, sleep }));
    await watch(options("true", { maxChecks: 2, sleep, intervalMinutes: 1 }));
    expect(waits).toEqual([7 * 60_000, 60_000]);
    expect(loadConfig(dir).watch).toEqual({ intervalMinutes: 7, maxTicketsPerDay: 10 });
    await expect(watch(options("true", { maxTicketsPerDay: 0 }))).rejects.toThrow(/positive whole number/);
    writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify({ watch: { intervalMinutes: 0 } }));
    expect(() => loadConfig(dir)).toThrow(ConfigError);
  });

  it("resets the base worktree after each fetch and re-creates it when it is broken", async () => {
    const { options } = setup();
    const base = join(dir, ".isengard/base");
    await watch(options("true"));
    writeFileSync(join(base, "stray.txt"), "x");
    writeFileSync(join(base, "notes.txt"), "edited");
    await watch(options("true"));
    expect(existsSync(join(base, "stray.txt"))).toBe(false);
    expect(readFileSync(join(base, "notes.txt"), "utf8")).toBe("committed\n");

    rmSync(join(base, ".git"));
    mergeOnRemote((clone) => writeFileSync(join(clone, "notes.txt"), "merged\n"));
    await watch(options("true"));
    expect(readFileSync(join(base, "notes.txt"), "utf8")).toBe("merged\n");
    expect(git(base, "rev-parse", "HEAD")).toBe(git(dir, "rev-parse", "origin/main"));

    rmSync(base, { recursive: true, force: true });
    await watch(options("true"));
    expect(readFileSync(join(base, "notes.txt"), "utf8")).toBe("merged\n");
  });

  it("starts nothing when the fetch fails, shows why in the live status, and retries at the next check", async () => {
    const { requests, logs, options } = setup();
    git(dir, "remote", "set-url", "origin", join(remote, "missing"));
    const seen: any[] = [];

    const result = await watch(
      options(DONE, {
        maxChecks: 3,
        sleep: async () => {
          seen.push(readStatus().watch.fetchFailure);
          if (seen.length === 2) git(dir, "remote", "set-url", "origin", remote);
        },
      }),
    );

    expect(seen[0].reason).toMatch(/\S/);
    expect(seen[0].since).toMatch(/^\d{4}-/);
    expect(seen[1].since).toBe(seen[0].since);
    expect(result.fetchFailures).toHaveLength(2);
    expect(logs.some((l) => l.includes("Fetch failed") && l.includes(seen[0].reason))).toBe(true);
    expect(result.sessions.map((s) => s.results.map((r) => r.ticket.id))).toEqual([["f/01"]]);
    expect(requests).toHaveLength(1);
  });

  it("keeps the last check's skips while a fetch fails", async () => {
    const { options } = setup();
    await watch(options("exit 1"));
    const seen: any[] = [];

    await watch(
      options(DONE, {
        maxChecks: 3,
        sleep: async () => {
          seen.push(readStatus().watch);
          if (seen.length === 1) git(dir, "remote", "set-url", "origin", join(remote, "missing"));
        },
      }),
    );

    const skip = { ticket: "f/01", reason: "needs a human after failed; change the ticket or run `isengard retry f/01`" };
    expect(seen[0]).toMatchObject({ fetchFailure: null, skipped: [skip] });
    expect(seen[1].fetchFailure.reason).toMatch(/\S/);
    expect(seen[1].skipped).toEqual([skip]);
  });

  it("stops after the current ticket on the first SIGINT", async () => {
    mergeOnRemote((clone) => writeFileSync(join(clone, T2), ticket("Second", "None")));
    const { requests, options } = setup(() => void process.emit("SIGINT"));
    const slept: number[] = [];

    const result = await watch(options(DONE, { maxChecks: 5, sleep: async (ms) => void slept.push(ms) }));

    expect(requests.map((r) => r.branch)).toEqual([B1]);
    expect(result.sessions.at(0)?.results.map((r) => r.ticket.id)).toEqual(["f/01"]);
    expect(slept).toEqual([]);
    expect(readStatus().watch).toBeUndefined();
  });

  it("stops at once on a second SIGINT, ending the ticket at work as failed", async () => {
    const { requests, options } = setup();
    const timer = setTimeout(() => {
      process.emit("SIGINT");
      process.emit("SIGINT");
    }, 1500);
    const started = Date.now();

    const result = await watch(options("sleep 60", { maxChecks: 5 }));
    clearTimeout(timer);

    expect(Date.now() - started).toBeLessThan(30_000);
    expect(requests).toEqual([]);
    expect(result.sessions.at(0)?.results.map((r) => r.outcome)).toEqual(["failed"]);
    expect(readStatus().watch).toBeUndefined();
  }, timeLimit(40_000));

  describe("run and answer while a watch is alive", () => {
    const SESSION = "6f1c0d0e-52d1-4a4e-9a57-3c2f4c1d9b10";
    const LINES = [
      JSON.stringify({ type: "system", subtype: "init", cwd: "/work", session_id: SESSION, model: "claude-sonnet-5-5", permissionMode: "default" }),
      JSON.stringify({
        type: "result", subtype: "success", is_error: false, session_id: SESSION,
        usage: { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 3, cache_creation_input_tokens: 4 },
        result: "I need a decision.",
      }),
    ];
    const ASK = `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** needs-info/' ${T1} && printf '\\n## Questions\\n\\n### Question 1\\n\\n**What:** Which?\\n' >> ${T1} && git add -A && git commit -qm ask`;
    const FINISH = `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** done/' ${T1} && git add -A && git commit -qm finish`;

    function resumable(shell: string): AgentProvider {
      const stream = join(dir, "..", `stream-${process.pid}`);
      writeFileSync(stream, LINES.map((l) => `${l}\n`).join(""));
      return {
        ...claudeCode("sonnet"),
        name: "claude-code",
        env: {},
        captureSessions: false,
        sessionStorage: {
          captureToHost: async () => {},
          resumeIntoSandbox: async () => {},
          readHostSession: async () => undefined,
          existsOnHost: async () => true,
          hostSessionFilePath: () => undefined,
          findByIdOnHost: async () => ({ path: "/fake", searchedRoot: "/fake" }),
        },
        buildPrintCommand: () => ({ command: `sh -c '${`${shell}; cat '${stream}'`.replaceAll("'", "'\\''")}'` }),
      };
    }

    const aliveWatch = (pid = process.pid) => {
      holdClaim(dir, "watch", pid);
      setWatchSection(dir, {
        pid, startedAt: new Date().toISOString(), lastCheckAt: null, nextCheckAt: null, intervalMinutes: 5, fetchFailure: null,
        startedToday: 0, maxTicketsPerDay: 10, skipped: [],
      });
    };

    it("refuses `run`, dry runs included, and answer defers; the watch then resumes the ticket from the role that asked", async () => {
      const { requests, options } = setup();
      await watch(options(ASK, { agent: (role) => resumable(role === "implementer" ? ASK : "true") }));
      expect(readStatus().watch).toBeUndefined();

      aliveWatch();
      for (const dryRun of [true, false]) {
        await expect(run({ cwd: dir, dryRun, log: () => {} })).rejects.toThrow(
          `A watch is running in this project (pid ${process.pid}, since`,
        );
      }
      const lines: string[] = [];
      const answered = await answer({ cwd: dir, ticket: "f/01", text: "Use memory.", log: (l) => lines.push(l) });
      expect(answered.resumed).toBe(false);
      expect(lines).toContain("A watch is running in this project; it will resume f/01 at its next check.");
      const all = () => readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
      expect(all().filter((r) => r.kind === "run")).toHaveLength(1);
      expect(all().at(-1)).toMatchObject({ kind: "answer", resumed: false });

      setWatchSection(dir, null);
      rmSync(join(dir, ".isengard/claim.json"));
      const { options: again } = setup((r) => requests.push(r));
      const second = await watch(again(FINISH, { agent: (role) => resumable(role === "implementer" ? FINISH : "true") }));
      expect(second.sessions.at(0)?.results.map((r) => [r.ticket.id, r.outcome])).toEqual([["f/01", "done"]]);
      const runs = all().filter((r) => r.kind === "run");
      expect(runs.at(-2)).toMatchObject({ ticket: "f/01", role: "implementer", start: "resumed", agentSession: SESSION });
    });

    it("counts a watch whose process is gone as not running", async () => {
      aliveWatch(2 ** 22 + 12345);
      const { options } = setup();
      await watch(options(ASK, { agent: (role) => resumable(role === "implementer" ? ASK : "true") }));
      const lines: string[] = [];
      const result = await answer({ cwd: dir, ticket: "f/01", text: "x", noResume: true, log: (l) => lines.push(l) });
      expect(result.resumed).toBe(false);
      expect(lines.join("\n")).not.toMatch(/watch is running/);
      aliveWatch(2 ** 22 + 12345);
      await expect(run({ cwd: dir, dryRun: true, log: () => {} })).resolves.toBeDefined();
    });
  });

  describe("never loops", () => {
    const records = () =>
      readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const skipped = () => readStatus().watch.skipped;
    const FAIL = "exit 1";
    const NOTHING = "true";
    const STOP = "echo x > work.txt && git add -A && git commit -qm work";

    it("records the ticket's blob and size from the watch checkout", async () => {
      mergeOnRemote((clone) => {
        writeFileSync(join(clone, T1), `${ticket("First", "None")}**Size:** large (~750 lines)\n`);
      });
      const { options } = setup();
      await watch(options(DONE));
      const record = records().find((r) => r.kind === "ticket");
      expect(record).toMatchObject({
        schemaVersion: 13,
        startedBy: "watch",
        ticketBlob: git(dir, "rev-parse", `origin/main:${T1}`),
        size: { label: "large", estimatedLines: 750 },
      });
      expect(record.startedAt).toMatch(/^\d{4}-/);
    });

    for (const [name, script, outcome] of [
      ["failed", FAIL, "failed"],
      ["committed nothing", NOTHING, "no-commits"],
      ["stopped", STOP, "blocked"],
    ] as const) {
      it(`skips a ticket whose last attempt ${name}, with the reason in the live status`, async () => {
        const { requests, options } = setup();
        const seen: any[] = [];
        const result = await watch(
          options(script, { maxChecks: 3, sleep: async () => void seen.push(skipped()) }),
        );
        expect(result.sessions.map((s) => s.results.map((r) => [r.ticket.id, r.outcome]))).toEqual([[["f/01", outcome]]]);
        expect(requests).toEqual([]);
        const reason = `needs a human after ${outcome}; change the ticket or run \`isengard retry f/01\``;
        expect(seen[0]).toEqual([]);
        expect(seen[1]).toEqual([{ ticket: "f/01", reason }]);
        expect(records().filter((r) => r.kind === "ticket")).toHaveLength(1);
      });
    }

    it("starts a skipped ticket again once its file changes on origin/<base>", async () => {
      const { requests, options } = setup();
      await watch(options(FAIL));
      await watch(options(DONE));
      expect(requests).toEqual([]);
      mergeOnRemote((clone) => writeFileSync(join(clone, T1), `${ticket("First", "None")}\nClarified.\n`));
      const result = await watch(options(DONE));
      expect(result.sessions.at(0)?.results.map((r) => [r.ticket.id, r.outcome])).toEqual([["f/01", "done"]]);
      expect(requests).toHaveLength(1);
    });

    it("starts a skipped ticket again after `isengard retry`, with or without a running watch", async () => {
      const { requests, options } = setup();
      await watch(options(FAIL));
      const retried: string[] = [];
      const result = await watch(
        options(DONE, {
          maxChecks: 2,
          sleep: async () => {
            expect(skipped().map((s: any) => s.ticket)).toEqual(["f/01"]);
            expect(claimHolder(dir)).toBeDefined();
            retried.push(retry({ cwd: dir, ticket: "f/1", log: (l) => logs.push(l) }).ticket);
          },
        }),
      );
      expect(retried).toEqual(["f/01"]);
      expect(result.sessions.map((s) => s.results.map((r) => r.ticket.id))).toEqual([["f/01"]]);
      expect(requests).toHaveLength(1);
      expect(records().find((r) => r.kind === "retry")).toMatchObject({ schemaVersion: 13, ticket: "f/01" });
    });

    const logs: string[] = [];
    it("`isengard retry` refuses an unknown ticket, says what happens next, and appends one record", () => {
      expect(() => retry({ cwd: dir, ticket: "f/09" })).toThrow(/No ticket f\/09/);
      expect(existsSync(join(dir, ".isengard/runs.jsonl"))).toBe(false);
      retry({ cwd: dir, ticket: "f/01", log: (l) => logs.push(l) });
      expect(logs.join("\n")).toMatch(/next watch check, or the next `isengard run`, may start it/);
      expect(records()).toHaveLength(1);
    });

    it("keeps to a daily cap, ignores sessions started by `isengard run`, and resets on the next local day", async () => {
      mergeOnRemote((clone) => writeFileSync(join(clone, T2), ticket("Second", "None")));
      mkdirSync(join(dir, ".isengard"), { recursive: true });
      const byRun = { schemaVersion: 7, kind: "ticket", ticket: "g/01", startedBy: "run", startedAt: new Date(2026, 5, 10, 9).toISOString() };
      appendFileSync(join(dir, ".isengard/runs.jsonl"), `${JSON.stringify(byRun)}\n`);
      let clock = new Date(2026, 5, 10, 10);
      const { requests, logs: watchLogs, options } = setup();
      const seen: any[] = [];

      const result = await watch(
        options(DONE, {
          maxChecks: 4,
          maxTicketsPerDay: 1,
          now: () => clock,
          sleep: async () => {
            seen.push(readStatus().watch);
            if (seen.length === 2) clock = new Date(2026, 5, 11, 0, 5);
          },
        }),
      );

      expect(requests.map((r) => r.branch)).toEqual([B1, B2]);
      expect(result.sessions.map((s) => s.results.map((r) => r.ticket.id))).toEqual([["f/01"], [], ["f/02"]]);
      const cap = { ticket: "f/02", reason: "daily cap of 1 reached" };
      expect(seen[0]).toMatchObject({ startedToday: 1, maxTicketsPerDay: 1, skipped: [cap] });
      expect(seen[1].skipped).toContainEqual(cap);
      expect(seen[1].startedToday).toBe(1);
      expect(seen[2].startedToday).toBe(1);
      expect(seen[2].skipped).not.toContainEqual(cap);
      // the terminal says why too, and omits a capped ticket from Ready tickets once the daily cap is already reached
      expect(watchLogs).toContain(`Skipping ${T2}: daily cap of 1 reached`);
      expect(watchLogs.filter((l) => l.startsWith("Ready tickets:") && l.includes(T2))).toHaveLength(2);
      expect(watchLogs.filter((l) => l === "No ready tickets.")).toHaveLength(2);
    });
  });
});

it("uses the project folder's Analysis credential while running from the fetched checkout", async () => {
  const file = ".isengard/analysis.env";
  mkdirSync(join(dir, ".isengard"));
  appendFileSync(join(dir, ".gitignore"), `\n/${file}\n`);
  writeFileSync(join(dir, file), "TEST_ANALYZER_TOKEN=file-value\n");
  writeFileSync(join(dir, ".isengard/config.local.json"), JSON.stringify({
    analysis: { commands: ["true"], env: ["TEST_ANALYZER_TOKEN"] },
  }));
  const { requests, options } = setup();
  vi.stubEnv("TEST_ANALYZER_TOKEN", undefined);
  try {
    await watch(options(DONE));
  } finally {
    vi.unstubAllEnvs();
  }
  expect(requests).toMatchObject([{ branch: B1, base: "main" }]);
  expect(existsSync(join(dir, ".isengard/base", file))).toBe(false);
});

function configureWatchCheck(checkCommand: string): void {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify({ check: [checkCommand] }));
  git(dir, "add", ".isengard/config.json");
  git(dir, "commit", "-qm", "configure check");
  git(dir, "push", "-q", "origin", "main");
}

function removeTicketBranch(branchName: string): void {
  git(dir, "branch", "-D", branchName);
  git(dir, "push", "-q", "origin", "--delete", branchName);
}

describe("isengard watch: check-failed", () => {
  const readTicketRecords = () =>
    readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { kind: string; ticket?: string; outcome?: string })
      .filter((r) => r.kind === "ticket");

  it("leaves a check-failed ticket alone until it changes on origin/<base>, then starts it again", async () => {
    configureWatchCheck("test -f pass.ok");
    const { requests, options } = setup();
    const seenSkips: { ticket: string; reason: string }[][] = [];
    const first = await watch(
      options(DONE, {
        maxChecks: 3,
        sleep: () => {
          const status = readStatus() as { watch: { skipped: { ticket: string; reason: string }[] } };
          seenSkips.push(status.watch.skipped);
          return Promise.resolve();
        },
      }),
    );

    expect(first.sessions.map((s) => s.results.map((r) => [r.ticket.id, r.outcome]))).toEqual([
      [["f/01", "check-failed"]],
    ]);
    expect(requests).toHaveLength(1);
    expect(requests.at(0)?.draft).toBe(true);
    const reason = "needs a human after check-failed; change the ticket or run `isengard retry f/01`";
    expect(seenSkips.at(0)).toEqual([]);
    expect(seenSkips.at(1)).toEqual([{ ticket: "f/01", reason }]);
    expect(readTicketRecords()).toHaveLength(1);

    removeTicketBranch(B1);
    const stillSkipped = await watch(options(DONE));
    expect(stillSkipped.sessions).toEqual([]);
    expect(requests).toHaveLength(1);

    mergeOnRemote((clone) => {
      writeFileSync(join(clone, T1), `${ticket("First", "None")}\nClarified.\n`);
      writeFileSync(join(clone, "pass.ok"), "ok\n");
    });
    const rerun = await watch(options(DONE));
    expect(rerun.sessions.at(0)?.results.map((r) => [r.ticket.id, r.outcome])).toEqual([["f/01", "done"]]);
    expect(requests).toHaveLength(2);
    expect(requests.at(1)?.draft).toBeFalsy();
  });

  it("starts a check-failed ticket again after `isengard retry`", async () => {
    configureWatchCheck("test -f pass.ok");
    const { requests, options } = setup();
    await watch(options(DONE));
    expect(requests).toHaveLength(1);
    expect(readTicketRecords().at(0)?.outcome).toBe("check-failed");

    removeTicketBranch(B1);
    mergeOnRemote((clone) => {
      writeFileSync(join(clone, "pass.ok"), "ok\n");
    });
    const beforeRetry = await watch(options(DONE));
    expect(beforeRetry.sessions).toEqual([]);

    const retryLogs: string[] = [];
    retry({ cwd: dir, ticket: "f/01", log: (l) => void retryLogs.push(l) });
    const afterRetry = await watch(options(DONE));
    expect(afterRetry.sessions.at(0)?.results.map((r) => [r.ticket.id, r.outcome])).toEqual([["f/01", "done"]]);
    expect(requests).toHaveLength(2);
  });
});

const CODEX_WATCH_ENTRY = {
  name: "codex",
  agents: {
    implementer: { model: "gpt-6.2-sol" },
    reviewer: { model: "gpt-6.2-sol" },
    planner: { model: "gpt-6.2-sol" },
    merger: { model: "gpt-6.2-sol" },
  },
};

function configureWatchProviders(providers: readonly unknown[]): void {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify({ retro: false, providers }));
  git(dir, "add", ".isengard/config.json");
  git(dir, "commit", "-qm", "configure providers");
  git(dir, "push", "-q", "origin", "main");
}

function createPeerProject(root: string, name: string): string {
  const peer = join(root, name);
  const peerRemote = join(root, `${name}-remote.git`);
  mkdirSync(peer, { recursive: true });
  mkdirSync(peerRemote, { recursive: true });
  git(peerRemote, "init", "--bare", "-b", "main");
  git(peer, "init", "-b", "main");
  git(peer, "config", "user.email", "t@example.com");
  git(peer, "config", "user.name", "Test");
  git(peer, "remote", "add", "origin", peerRemote);
  mkdirSync(join(peer, ".scratch/f/issues"), { recursive: true });
  mkdirSync(join(peer, ".isengard"), { recursive: true });
  writeFileSync(join(peer, ".scratch/f/spec.md"), "# Spec\n");
  writeFileSync(join(peer, T1), ticket("Peer ticket", "None"));
  writeFileSync(
    join(peer, ".isengard/config.json"),
    JSON.stringify({ retro: false, providers: [CODEX_WATCH_ENTRY] }),
  );
  git(peer, "add", "-A");
  git(peer, "commit", "-qm", "init");
  git(peer, "push", "-u", "-q", "origin", "main");
  return peer;
}

function waitForMarker(path: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const poll = (): void => {
      if (existsSync(path)) {
        resolve();
        return;
      }
      if (Date.now() > deadline) {
        reject(new Error(`Timed out waiting for ${path}`));
        return;
      }
      setTimeout(poll, 20);
    };
    poll();
  });
}

async function spawnDeadPid(): Promise<number> {
  const child = spawn(process.execPath, ["-e", "0"], { stdio: "ignore" });
  await new Promise((resolve) => child.once("exit", resolve));
  return child.pid ?? 0;
}

const silent = (): void => undefined;

interface PeerCodexRun {
  finish(): Promise<unknown>;
}

async function startPeerCodexHold(root: string, name: string): Promise<PeerCodexRun> {
  const peer = createPeerProject(root, name);
  const entered = join(root, `${name}-entered`);
  const releaseFile = join(root, `${name}-release`);
  const gate = `touch '${entered}' && while [ ! -f '${releaseFile}' ]; do sleep 0.02; done && ${DONE}`;
  const peerPub: PullRequestOpener = {
    openPullRequest(request) {
      git(request.cwd, "push", "-u", "origin", request.branch);
      return Promise.resolve("https://example.test/pull/peer");
    },
  };
  const done = run({
    cwd: peer,
    dryRun: false,
    log: silent,
    warn: silent,
    agent: (role) => fakeAgent(role === "implementer" ? gate : "true"),
    sandbox: noSandbox(),
    publisher: peerPub,
  });
  await waitForMarker(entered);
  return {
    finish: () => {
      if (!existsSync(releaseFile)) writeFileSync(releaseFile, "go");
      return done;
    },
  };
}

function fakeProviderAgent(script: string, providerName: string): AgentProvider {
  return {
    ...fakeAgent(script),
    name: providerName,
  };
}

let codexWatchHome: string;
let codexPeerRoot: string;
let savedWatchHome: string | undefined;

function setupCodexWatchHome(): void {
  savedWatchHome = process.env.ISENGARD_HOME;
  codexPeerRoot = mkdtempSync(join(tmpdir(), "isengard-watch-codex-"));
  codexWatchHome = join(codexPeerRoot, "home");
  mkdirSync(codexWatchHome, { recursive: true, mode: 0o700 });
  process.env.ISENGARD_HOME = codexWatchHome;
  signInCodexForTest();
}

function teardownCodexWatchHome(): void {
  restoreIsengardHome(savedWatchHome);
  rmSync(codexPeerRoot, { recursive: true, force: true });
}

describe("isengard watch: Codex hold retry and daily cap", () => {
  beforeEach(setupCodexWatchHome);
  afterEach(teardownCodexWatchHome);

  it("skips a busy Codex ticket without spending the daily cap, keeps primary provider, and starts it on the next check", async () => {
    configureWatchProviders([CODEX_WATCH_ENTRY, { name: "claude-code" }]);
    const peer = await startPeerCodexHold(codexPeerRoot, "project-a");
    const { requests, options } = setup();
    const seenProviders: string[] = [];
    const snapshots: { startedToday: number; skipped: { ticket: string; reason: string }[] }[] = [];

    try {
      const result = await watch(
        options(DONE, {
          maxChecks: 2,
          maxTicketsPerDay: 1,
          agent: (role, settings) => {
            seenProviders.push(settings.provider);
            return fakeProviderAgent(role === "implementer" ? DONE : "true", settings.provider);
          },
          sleep: async () => {
            const w = (
              readStatus() as {
                watch: { startedToday: number; skipped: { ticket: string; reason: string }[] };
              }
            ).watch;
            snapshots.push({ startedToday: w.startedToday, skipped: [...w.skipped] });
            await peer.finish();
          },
        }),
      );

      const refusal = "Codex is in use by project-a (ticket f/01).";
      expect(result.checks).toBe(2);
      expect(snapshots).toEqual([{ startedToday: 0, skipped: [{ ticket: "f/01", reason: refusal }] }]);
      expect(result.sessions.map((s) => s.results.map((r) => [r.ticket.id, r.outcome]))).toEqual([
        [],
        [["f/01", "done"]],
      ]);
      expect(seenProviders).toEqual(["codex", "codex"]);
      expect(requests.map((r) => r.branch)).toEqual([B1]);
      expect(git(dir, "log", "--all", "--format=%B")).not.toContain("project-a");
      expect(codexHoldHolder()).toBeUndefined();
    } finally {
      await peer.finish();
    }
  });
});

describe("isengard watch: Codex hold sibling provider", () => {
  beforeEach(setupCodexWatchHome);
  afterEach(teardownCodexWatchHome);

  it("skips only a busy returning Codex ticket and carries on with another provider in the same check", async () => {
    mergeOnRemote((clone) => {
      writeFileSync(join(clone, T2), ticket("Second", "None"));
    });
    git(dir, "pull", "--quiet", "origin", "main");
    configureWatchProviders([{ name: "claude-code" }, CODEX_WATCH_ENTRY]);
    const ask = [
      `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** needs-info/' ${T1}`,
      `printf '\\n## Questions\\n\\n### Question 1\\n\\n- **What**: Pick.\\n' >> ${T1}`,
      `git add -A && git commit -qm ask`,
    ].join(" && ");
    await run({
      cwd: dir,
      dryRun: false,
      only: "f/01",
      provider: "codex",
      log: silent,
      warn: silent,
      agent: () => fakeProviderAgent(ask, "codex"),
      sandbox: noSandbox(),
    });
    await answer({ cwd: dir, ticket: "f/01", text: "Pick A.", noResume: true, log: silent });

    const peer = await startPeerCodexHold(codexPeerRoot, "project-a");
    const { requests, options } = setup();
    try {
      const result = await watch(
        options(DONE, {
          maxChecks: 2,
          maxTicketsPerDay: 2,
          agent: (role, settings) =>
            fakeProviderAgent(
              role === "implementer"
                ? `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** done/' .scratch/f/issues/*.md && git add -A && git commit -qm work`
                : "true",
              settings.provider,
            ),
          sleep: async () => {
            await peer.finish();
          },
        }),
      );

      expect(result.sessions.map((s) => s.results.map((r) => [r.ticket.id, r.outcome]))).toEqual([
        [["f/02", "done"]],
        [["f/01", "done"]],
      ]);
      expect(result.sessions.at(0)?.skipped.map((s) => [s.ticket.id, s.reason])).toEqual([
        ["f/01", "Codex is in use by project-a (ticket f/01)."],
      ]);
      expect(requests.map((r) => r.branch)).toEqual([B2, B1]);
      expect(codexHoldHolder()).toBeUndefined();
    } finally {
      await peer.finish();
    }
  });
});

describe("isengard watch: Codex hold stale takeover", () => {
  beforeEach(setupCodexWatchHome);
  afterEach(teardownCodexWatchHome);

  it("takes over a stale hold from a crashed process and frees it when the watch ticket finishes", async () => {
    configureWatchProviders([CODEX_WATCH_ENTRY]);
    writeFileSync(
      codexHoldPath(),
      JSON.stringify({
        schemaVersion: CODEX_HOLD_SCHEMA_VERSION,
        pid: await spawnDeadPid(),
        processStart: "dead",
        claimedAt: "2026-12-24T09:00:00.000Z",
        kind: "work",
        project: "project-a",
        ticket: "f/03",
      }),
    );
    const { requests, options } = setup();
    let observedProject: string | undefined;

    const result = await watch(
      options(DONE, {
        agent: (role) => {
          if (role === "implementer") observedProject = codexHoldHolder()?.project;
          return fakeProviderAgent(role === "implementer" ? DONE : "true", "codex");
        },
      }),
    );

    expect(result.sessions.at(0)?.results.map((r) => [r.ticket.id, r.outcome])).toEqual([
      ["f/01", "done"],
    ]);
    expect(observedProject).toBe(basename(dir));
    expect(requests.map((r) => r.branch)).toEqual([B1]);
    expect(codexHoldHolder()).toBeUndefined();
  });
});

describe("isengard watch: primary provider in reserve", () => {
  it("uses the primary provider for new tickets even when the primary is marked reserve", async () => {
    configureWatchProviders([{ name: "claude-code", reserve: true }, { name: "antigravity" }]);
    const { options } = setup();
    const seen: string[] = [];
    const result = await watch(
      options(DONE, {
        providerRefusal: () => undefined,
        agent: (role, settings) => {
          seen.push(`${role}:${settings.provider}`);
          return fakeProviderAgent(role === "implementer" ? DONE : "true", settings.provider);
        },
      }),
    );
    expect(result.sessions.map((s) => s.results.map((r) => [r.ticket.id, r.outcome]))).toEqual([[["f/01", "done"]]]);
    expect(seen).toEqual(["implementer:claude-code", "reviewer:claude-code"]);
  });
});
