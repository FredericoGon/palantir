import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { answer } from "../src/answer.ts";
import { holdCodex } from "../src/adapters/codex-hold.ts";
import { fixerAdvisoryForProvider, withFixerAdvisories } from "../src/adapters/fixer-advisory.ts";
import { antigravity } from "../src/antigravity.ts";
import { loadConfig } from "../src/config.ts";
import { formatLocalDateTime } from "../src/core/quota.ts";
import { merge } from "../src/merge.ts";
import { plan } from "../src/plan.ts";
import type { OpenPullRequest, Publisher, PullRequestRequest } from "../src/publisher.ts";
import type { ProviderQuota, QuotaReport } from "../src/quota.ts";
import {
  appendRecord,
  RECORD_SCHEMA_VERSION,
  RECORDS_DIR,
  RECORDS_FILE,
  type AnswerRecord,
  type RunRecord,
  type TicketRecord,
} from "../src/records.ts";
import { run } from "../src/session.ts";
import { watch } from "../src/watch.ts";
import { restoreIsengardHome, signInCodexForTest } from "./codex-hold-fixture.ts";
import { fakeCodexAppServer, trialReply } from "./codex-quota-fixture.ts";
import { declareClaudeToken } from "./claude-token-fixture.ts";
import { timeLimit } from "./time-limit.ts";

let dir: string;
let remote: string;
let scratch: string;
let home: string;
let streamSeq = 0;

const SPEC = ".scratch/f/spec.md";
const PLAN_BRANCH = "sandcastle/f/plan";
const T1 = ".scratch/f/issues/01-a.md";
const B1 = "sandcastle/f/01-a";
const NOW = new Date("2026-12-15T15:00:00.000Z");
const RESET = "2026-12-15T18:30:00.000Z";
const AFTER_RESET = new Date("2026-12-15T19:00:00.000Z");
const CLI = join(import.meta.dirname, "../src/cli.ts");
const noop = (): void => undefined;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const PLANNER_SCRIPT = [
  "mkdir -p .scratch/f/issues",
  `printf '# 01: First\\n\\n**What to build:** a\\n\\n**Blocked by:** None\\n\\n**Status:** ready-for-agent\\n' > ${T1}`,
  `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** planned/' ${SPEC}`,
  `git add -A && git commit -qm "f: tickets"`,
].join(" && ");

const askOn = (path: string) =>
  [
    `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** needs-info/' ${path}`,
    `printf '\\n## Questions\\n\\n### Question 1\\n\\n- **What**: Pick A or B.\\n- **Why**: Unclear.\\n- **Options**: A or B.\\n' >> ${path}`,
    `git add -A && git commit -qm "ask question 1"`,
  ].join(" && ");

const markDone = (path: string) =>
  `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** done/' ${path} && git add -A && git commit -qm done`;

const claudeQuota = (
  remaining: number | null,
  resetsAt: string | null = RESET,
  readAt = "2026-12-15T14:55:00.000Z",
): ProviderQuota => ({
  provider: "claude-code",
  limits: [{ label: "5-hour", remaining, resetsAt, readAt }],
});

const agyQuota = (
  geminiRemaining: number,
  claudeRemaining: number,
  resetsAt: string | null = RESET,
  readAt = "2026-12-15T14:55:00.000Z",
): ProviderQuota => ({
  provider: "antigravity",
  limits: [
    {
      label: "Gemini Models: Five Hour Limit Remaining",
      group: "Gemini Models",
      remaining: geminiRemaining,
      resetsAt,
      readAt,
    },
    {
      label: "Claude and GPT models: Five Hour Limit Remaining",
      group: "Claude and GPT models",
      remaining: claudeRemaining,
      resetsAt,
      readAt,
    },
  ],
});

const AGY_LIMIT_LINE = JSON.stringify({
  event: "result",
  result: { status: "ERROR", error: "5-hour third-party usage limit reached. Resets in 30m." },
});

function fakeAgent(script: string, name = "claude-code"): AgentProvider {
  return {
    name,
    env: {},
    captureSessions: false,
    buildPrintCommand: () => ({ command: `sh -c '${script.replaceAll("'", "'\\''")}'` }),
    parseStreamLine: () => [],
  };
}

function scriptedAgyAgent(
  model: string,
  preScript: string,
  streamLines: readonly string[],
  exitCode = 0,
): AgentProvider {
  const file = join(scratch, `stream-${String(streamSeq++)}`);
  writeFileSync(file, `${streamLines.join("\n")}\n`);
  const base = antigravity(model);
  const parts = [
    preScript,
    `cat "${file}"`,
    ...(exitCode !== 0 ? [`exit ${String(exitCode)}`] : []),
  ]
    .filter(Boolean)
    .join("; ");
  return {
    ...base,
    env: {},
    captureSessions: false,
    buildPrintCommand: () => ({ command: `sh -c '${parts.replaceAll("'", "'\\''")}'` }),
  };
}

function fakePublisher(
  findPr: () => Promise<OpenPullRequest | null> = () => Promise.resolve(null),
) {
  const requests: PullRequestRequest[] = [];
  const merged: { number: number; head: string }[] = [];
  const comments: { number: number; body: string }[] = [];
  const markedReady: number[] = [];
  const publisher: Publisher = {
    openPullRequest(request) {
      requests.push(request);
      git(request.cwd, "push", "-u", "origin", request.branch);
      return Promise.resolve(`https://example.test/pull/${String(requests.length)}`);
    },
    findOpenPullRequest() {
      return findPr();
    },
    mergePullRequest(req) {
      merged.push({ number: req.number, head: req.head });
      return Promise.resolve();
    },
    commentOnPullRequest(req) {
      comments.push({ number: req.number, body: req.body });
      return Promise.resolve();
    },
    markPullRequestReady(req) {
      markedReady.push(req.number);
      return Promise.resolve();
    },
    readReviewComments: () =>
      Promise.resolve({ account: "dev", threads: [], reviews: [], comments: [] }),
    convertToDraft: () => Promise.resolve(),
    readPullRequestBody: () => Promise.resolve(""),
    updatePullRequestBody: () => Promise.resolve(),
    readEarlierChecks: () => Promise.resolve([]),
    readVisibility: () => Promise.resolve("public"),
  };
  return { requests, merged, comments, markedReady, publisher };
}

type AnyRecord = RunRecord | TicketRecord | AnswerRecord;

function readRecords(): AnyRecord[] {
  const path = join(dir, RECORDS_DIR, RECORDS_FILE);
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as AnyRecord);
}

function writeConfig(config: unknown): void {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify(config));
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "config");
  git(dir, "push", "-q", "origin", "main");
}

function writeClaudeQuotaFile(utilization: number, resetsAtSec: number): void {
  mkdirSync(join(home, "quota"), { recursive: true });
  writeFileSync(
    join(home, "quota/claude-code.json"),
    JSON.stringify({
      seenAt: new Date().toISOString(),
      info: {
        unifiedWindows: {
          five_hour: { utilization, resetsAt: resetsAtSec },
        },
      },
    }),
  );
}

function addTicketOnBase(path = T1, status = "ready-for-agent"): void {
  mkdirSync(join(dir, ".scratch/f/issues"), { recursive: true });
  writeFileSync(join(dir, path), `# Ticket\n\n**Blocked by:** None\n\n**Status:** ${status}\n`);
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "add ticket");
  git(dir, "push", "-q", "origin", "main");
}

function setupBranchForMerge(opts: { behind: boolean; status?: string; draft?: boolean }) {
  addTicketOnBase(T1);
  git(dir, "checkout", "-q", "-b", B1);
  writeFileSync(
    join(dir, T1),
    `# Ticket\n\n**Blocked by:** None\n\n**Status:** ${opts.status ?? "done"}\n`,
  );
  writeFileSync(join(dir, "feature.txt"), "work\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "finish ticket");
  const head = git(dir, "rev-parse", "HEAD");
  git(dir, "push", "-q", "-u", "origin", B1);
  git(dir, "checkout", "-q", "main");
  if (opts.behind) {
    writeFileSync(join(dir, "base.txt"), "base change\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "advance main");
    git(dir, "push", "-q", "origin", "main");
  }
  const pr: OpenPullRequest = {
    number: 7,
    url: "https://example.test/pull/7",
    head,
    draft: opts.draft === true,
    checks: [],
  };
  return { head, pr, ...fakePublisher(() => Promise.resolve(pr)) };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-qcmd-"));
  remote = mkdtempSync(join(tmpdir(), "isengard-qcmd-remote-"));
  scratch = mkdtempSync(join(tmpdir(), "isengard-qcmd-scratch-"));
  home = mkdtempSync(join(tmpdir(), "isengard-qcmd-home-"));
  process.env.ISENGARD_HOME = home;
  git(remote, "init", "--bare", "-b", "main");
  git(dir, "init", "-b", "main");
  declareClaudeToken(dir);
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "Test");
  git(dir, "remote", "add", "origin", remote);
  mkdirSync(join(dir, ".scratch/f"), { recursive: true });
  writeFileSync(join(dir, SPEC), "# Spec for f\n\n**Status:** ready-for-planner\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "spec");
  git(dir, "push", "-q", "-u", "origin", "main");
});

afterEach(() => {
  for (const d of [dir, remote, scratch, home]) rmSync(d, { recursive: true, force: true });
});

describe("isengard plan: quota refusal before planner", () => {
  it("refuses with the reason when quota is too low for the planner, leaving no branch or record", async () => {
    const roles: string[] = [];
    const expectedReset = formatLocalDateTime(RESET);
    await expect(
      plan({
        cwd: dir,
        feature: "f",
        now: () => NOW,
        readQuota: () => claudeQuota(0.05),
        log: noop,
        warn: noop,
        sandbox: noSandbox(),
        publisher: fakePublisher().publisher,
        agent: (role) => {
          roles.push(role);
          return fakeAgent(PLANNER_SCRIPT);
        },
      }),
    ).rejects.toThrow(`claude-code's 5-hour is at 5% (minimum 10%), resets ${expectedReset}`);

    expect(roles).toEqual([]);
    expect(git(dir, "branch", "--list", PLAN_BRANCH)).toBe("");
    expect(existsSync(join(dir, RECORDS_DIR, RECORDS_FILE))).toBe(false);
  });

  it("exits 1 from the CLI when quota is too low for the planner, leaving no branch or record", () => {
    const futureSec = Math.floor(Date.now() / 1000) + 3600;
    writeClaudeQuotaFile(0.95, futureSec);
    const res = spawnSync(process.execPath, [CLI, "plan", "f"], {
      cwd: dir,
      env: { ...process.env, ISENGARD_HOME: home },
      encoding: "utf8",
    });
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/claude-code's 5-hour is at 5% \(minimum 10%\)/);
    expect(git(dir, "branch", "--list", PLAN_BRANCH)).toBe("");
    expect(existsSync(join(dir, RECORDS_DIR, RECORDS_FILE))).toBe(false);
  });
});

it("prints live Codex quota and gives its saved percentages, reset times and read time in JSON", () => {
  writeConfig({ sandbox: "bwrap", providers: [{ name: "codex" }] });
  const savedHome = process.env.ISENGARD_HOME;
  process.env.ISENGARD_HOME = home;
  signInCodexForTest();
  const quota = (...args: string[]) =>
    spawnSync(process.execPath, [CLI, "quota", ...args], {
      cwd: dir,
      encoding: "utf8",
      timeout: timeLimit(15_000),
    });
  try {
    const reset = Math.floor(Date.now() / 1000) + 3600;
    const reply = trialReply
      .replaceAll("1798138232", String(reset))
      .replaceAll("1798725032", String(reset + 604800));
    const trace = fakeCodexAppServer(reply);
    const live = quota();
    expect(live.status).toBe(0);
    const dailyReset = new Date(reset * 1000).toISOString();
    const weeklyReset = new Date((reset + 604800) * 1000).toISOString();
    expect(live.stdout).toContain(`5-hour: 83% left, resets ${formatLocalDateTime(dailyReset)}`);
    expect(live.stdout).toContain(`7-day: 97% left, resets ${formatLocalDateTime(weeklyReset)}`);
    const shownReadAt = /read (\S+ \S+)$/m.exec(live.stdout)?.at(1);
    const held = holdCodex({ kind: "work", project: "project-a", ticket: "f/01" });
    try {
      const saved = quota("--json");
      expect(saved.status).toBe(0);
      const report = JSON.parse(saved.stdout) as QuotaReport;
      const readAt = report.quotas.at(0)?.limits.at(0)?.readAt ?? "";
      expect(formatLocalDateTime(readAt)).toBe(shownReadAt);
      expect(report).toEqual({
        schemaVersion: 1,
        quotas: [
          {
            provider: "codex",
            limits: [
              { label: "5-hour", remaining: 0.83, resetsAt: dailyReset, readAt },
              { label: "7-day", remaining: 0.97, resetsAt: weeklyReset, readAt },
            ],
          },
        ],
        suggestion: { providers: ["codex"] },
      });
      expect(readFileSync(trace, "utf8")).toBe(
        "initialize\ninitialized\naccount/rateLimits/read\n",
      );
    } finally {
      held.release();
    }
  } finally {
    restoreIsengardHome(savedHome);
  }
});

describe("isengard plan: pausing when reviewer quota is low", () => {
  it("pauses before reviewer, refuses before reset, and continues from reviewer after reset", async () => {
    const { requests, publisher } = fakePublisher();
    const roles: string[] = [];
    const readings = [claudeQuota(0.5), claudeQuota(0.04)];
    let idx = 0;

    const first = await plan({
      cwd: dir,
      feature: "f",
      now: () => NOW,
      readQuota: () => readings[idx++] ?? claudeQuota(0.04),
      log: noop,
      warn: noop,
      sandbox: noSandbox(),
      publisher,
      agent: (role) => {
        roles.push(role);
        return fakeAgent(role === "planner" ? PLANNER_SCRIPT : "true");
      },
    });

    expect(first.outcome).toBe("paused");
    expect(first.pause).toEqual({ role: "reviewer", provider: "claude-code" });
    expect(first.lowLimit?.remainingPercent).toBe(4);
    expect(roles).toEqual(["planner"]);
    expect(requests).toEqual([]);
    expect(git(dir, "branch", "--list", PLAN_BRANCH)).toContain(PLAN_BRANCH);
    expect(
      readRecords()
        .filter((r): r is RunRecord => r.kind === "run")
        .map((r) => r.role),
    ).toEqual(["planner"]);

    await expect(
      plan({
        cwd: dir,
        feature: "f",
        now: () => NOW,
        readQuota: () => claudeQuota(0.04),
        log: noop,
        warn: noop,
        sandbox: noSandbox(),
        publisher,
        agent: (role) => {
          roles.push(role);
          return fakeAgent("true");
        },
      }),
    ).rejects.toThrow(/claude-code's 5-hour is at 4%/);
    expect(roles).toEqual(["planner"]);

    const second = await plan({
      cwd: dir,
      feature: "f",
      now: () => AFTER_RESET,
      readQuota: () => claudeQuota(0.9, "2026-12-16T00:00:00.000Z", AFTER_RESET.toISOString()),
      log: noop,
      warn: noop,
      sandbox: noSandbox(),
      publisher,
      agent: (role) => {
        roles.push(role);
        return fakeAgent("true");
      },
    });

    expect(second).toMatchObject({
      feature: "f",
      outcome: "done",
      pullRequest: "https://example.test/pull/1",
    });
    expect(roles).toEqual(["planner", "reviewer"]);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ branch: PLAN_BRANCH, title: "f: tickets" });
  });
});

describe("isengard plan: pausing when reviewer hits a limit", () => {
  it("pauses when reviewer hits a limit, cleans up worktree, and continues after reset", async () => {
    writeConfig({
      sandbox: "bwrap",
      retro: false,
      providers: [
        {
          name: "antigravity",
          agents: {
            planner: { model: "gemini-4-neon" },
            reviewer: { model: "claude-sonnet-5-5-medium", secondModel: false },
          },
        },
      ],
    });
    const { requests, publisher } = fakePublisher();
    const roles: string[] = [];
    const reviewerPre =
      "echo tweak > review-note.txt && git add review-note.txt && git commit -qm tweak && echo dirty > uncommitted.txt";

    const first = await plan({
      cwd: dir,
      feature: "f",
      now: () => NOW,
      providerRefusal: () => undefined,
      readQuota: () => agyQuota(0.8, 0.8),
      log: noop,
      warn: noop,
      sandbox: noSandbox(),
      publisher,
      agent: (role, settings) => {
        roles.push(role);
        if (role === "planner") return fakeAgent(PLANNER_SCRIPT, "antigravity");
        return scriptedAgyAgent(settings.model, reviewerPre, [AGY_LIMIT_LINE]);
      },
    });

    expect(first.outcome).toBe("paused");
    expect(first.pause).toEqual({ role: "reviewer", provider: "antigravity" });
    expect(first.failure?.kind).toBe("limit-reached");
    expect(requests).toEqual([]);
    expect(git(dir, "show", `${PLAN_BRANCH}:review-note.txt`)).toBe("tweak");
    expect(git(dir, "worktree", "list").split("\n")).toHaveLength(1);
    const reviewerRun = readRecords()
      .filter((r): r is RunRecord => r.kind === "run")
      .find((r) => r.role === "reviewer");
    expect(reviewerRun).toMatchObject({
      outcome: "failed",
      failure: { kind: "limit-reached", limit: "5-hour third-party" },
      retro: { outcome: "skipped", reason: "limit reached" },
    });

    const second = await plan({
      cwd: dir,
      feature: "f",
      now: () => AFTER_RESET,
      providerRefusal: () => undefined,
      readQuota: () => agyQuota(0.9, 0.9, "2026-12-16T00:00:00.000Z", AFTER_RESET.toISOString()),
      log: noop,
      warn: noop,
      sandbox: noSandbox(),
      publisher,
      agent: (role) => {
        roles.push(role);
        return fakeAgent("true", "antigravity");
      },
    });

    expect(second).toMatchObject({
      feature: "f",
      outcome: "done",
      pullRequest: "https://example.test/pull/1",
    });
    expect(roles).toEqual(["planner", "reviewer", "reviewer"]);
    expect(requests).toHaveLength(1);
  });
});

it.each([false, true])(
  "restarts the planner from the base even with --ignore-quota (second limit=%s)",
  async (stops) => {
    writeConfig({ sandbox: "bwrap", retro: false, providers: [{ name: "antigravity" }] });
    const { publisher } = fakePublisher();
    const models: string[] = [];
    const secondLimit = AGY_LIMIT_LINE.replace("third-party ", "");
    const options = {
      cwd: dir,
      feature: "f",
      now: () => NOW,
      ignoreQuota: true,
      providerRefusal: () => undefined,
      readQuota: () => {
        throw new Error("Quota reads are disabled");
      },
      log: noop,
      warn: noop,
      sandbox: noSandbox(),
      publisher,
    };
    const result = await plan({
      ...options,
      agent: (role, { model }) => {
        if (role !== "planner") return fakeAgent("true", "antigravity");
        models.push(model);
        if (models.length === 1) {
          return scriptedAgyAgent(
            model,
            "touch partial && git add partial && git commit -qm partial",
            [stops ? AGY_LIMIT_LINE : AGY_LIMIT_LINE.replace(" Resets in 30m.", "")],
          );
        }
        if (stops) {
          return scriptedAgyAgent(
            model,
            "test ! -e partial && touch second && git add second && git commit -qm second",
            [secondLimit],
          );
        }
        return fakeAgent(`test ! -e partial && ${PLANNER_SCRIPT}`, "antigravity");
      },
    });
    expect(result.outcome).toBe(stops ? "failed" : "done");
    expect(models).toEqual(["claude-opus-5-5-medium", "gemini-4-neon-high"]);
    const runs = readRecords().filter((r) => r.kind === "run" && r.role === "planner");
    expect(runs).toMatchObject([
      { start: "new", outcome: "failed", failure: { kind: "limit-reached" } },
      {
        start: "new",
        model: "gemini-4-neon-high",
        switchedFrom: { model: "claude-opus-5-5-medium" },
      },
    ]);
    expect(
      git(dir, "log", "--format=%s", "--glob=refs/isengard/failed/*", "^main").split("\n").sort(),
    ).toEqual(stops ? ["partial", "second"] : ["partial"]);
    if (!stops) return;
    expect(git(dir, "branch", "--list", PLAN_BRANCH)).toBe("");
    const nextModels: string[] = [];
    const next = await plan({
      ...options,
      agent: (_role, { model }) => {
        nextModels.push(model);
        return scriptedAgyAgent(model, "", [AGY_LIMIT_LINE]);
      },
    });
    expect(next.outcome).toBe("failed");
    expect(nextModels).toEqual(["claude-opus-5-5-medium"]);
  },
);

describe("isengard plan: planner hits a limit", () => {
  it("fails and removes the branch when planner hits a limit, and starts over after reset", async () => {
    writeConfig({
      sandbox: "bwrap",
      retro: false,
      providers: [
        {
          name: "antigravity",
          agents: {
            planner: { model: "claude-opus-5-5-medium", secondModel: false },
            reviewer: { model: "gemini-4-neon" },
          },
        },
      ],
    });
    const { requests, publisher } = fakePublisher();
    const roles: string[] = [];

    const first = await plan({
      cwd: dir,
      feature: "f",
      now: () => NOW,
      providerRefusal: () => undefined,
      readQuota: () => agyQuota(0.8, 0.8),
      log: noop,
      warn: noop,
      sandbox: noSandbox(),
      publisher,
      agent: (role, settings) => {
        roles.push(role);
        return scriptedAgyAgent(settings.model, PLANNER_SCRIPT, [AGY_LIMIT_LINE]);
      },
    });

    expect(first.outcome).toBe("failed");
    expect(git(dir, "branch", "--list", PLAN_BRANCH)).toBe("");
    expect(requests).toEqual([]);

    await expect(
      plan({
        cwd: dir,
        feature: "f",
        now: () => NOW,
        providerRefusal: () => undefined,
        readQuota: () => agyQuota(0.8, 0.8, RESET, "2026-12-15T14:55:00.000Z"),
        log: noop,
        warn: noop,
        sandbox: noSandbox(),
        publisher,
        agent: (role) => {
          roles.push(role);
          return fakeAgent(PLANNER_SCRIPT, "antigravity");
        },
      }),
    ).rejects.toThrow(/is at 0%/);

    const second = await plan({
      cwd: dir,
      feature: "f",
      now: () => AFTER_RESET,
      providerRefusal: () => undefined,
      readQuota: () => agyQuota(0.9, 0.9, "2026-12-16T00:00:00.000Z", AFTER_RESET.toISOString()),
      log: noop,
      warn: noop,
      sandbox: noSandbox(),
      publisher,
      agent: (role) => {
        roles.push(role);
        return fakeAgent(role === "planner" ? PLANNER_SCRIPT : "true", "antigravity");
      },
    });

    expect(second).toMatchObject({
      feature: "f",
      outcome: "done",
      pullRequest: "https://example.test/pull/1",
    });
    expect(roles).toEqual(["planner", "planner", "reviewer"]);
    expect(requests).toHaveLength(1);
  });
});

describe("isengard plan: existing branch refusals and --ignore-quota", () => {
  it("refuses a plain existing branch and a paused plan whose branch has an open PR or unreadable PR lookup", async () => {
    git(dir, "branch", PLAN_BRANCH);
    await expect(
      plan({
        cwd: dir,
        feature: "f",
        log: noop,
        warn: noop,
        sandbox: noSandbox(),
        publisher: fakePublisher().publisher,
        agent: () => fakeAgent("true"),
      }),
    ).rejects.toThrow(/plan branch sandcastle\/f\/plan already exists/);
    git(dir, "branch", "-D", PLAN_BRANCH);

    const readings = [claudeQuota(0.5), claudeQuota(0.04)];
    let idx = 0;
    await plan({
      cwd: dir,
      feature: "f",
      now: () => NOW,
      readQuota: () => readings[idx++] ?? claudeQuota(0.04),
      log: noop,
      warn: noop,
      sandbox: noSandbox(),
      publisher: fakePublisher().publisher,
      agent: (role) => fakeAgent(role === "planner" ? PLANNER_SCRIPT : "true"),
    });

    const openPr: OpenPullRequest = {
      number: 12,
      url: "https://example.test/pull/12",
      head: git(dir, "rev-parse", PLAN_BRANCH),
      draft: false,
      checks: [],
    };
    const roles: string[] = [];
    await expect(
      plan({
        cwd: dir,
        feature: "f",
        now: () => AFTER_RESET,
        readQuota: () => claudeQuota(0.9, "2026-12-16T00:00:00.000Z", AFTER_RESET.toISOString()),
        log: noop,
        warn: noop,
        sandbox: noSandbox(),
        publisher: fakePublisher(() => Promise.resolve(openPr)).publisher,
        agent: (role) => {
          roles.push(role);
          return fakeAgent("true");
        },
      }),
    ).rejects.toThrow(/open pull request \(https:\/\/example\.test\/pull\/12\)/);
    expect(roles).toEqual([]);

    await expect(
      plan({
        cwd: dir,
        feature: "f",
        now: () => AFTER_RESET,
        readQuota: () => claudeQuota(0.9, "2026-12-16T00:00:00.000Z", AFTER_RESET.toISOString()),
        log: noop,
        warn: noop,
        sandbox: noSandbox(),
        publisher: fakePublisher(() => Promise.reject(new Error("gh offline"))).publisher,
        agent: (role) => {
          roles.push(role);
          return fakeAgent("true");
        },
      }),
    ).rejects.toThrow(/Could not check for an open pull request.*gh offline/);
    expect(roles).toEqual([]);
  });
});

describe("isengard plan: --ignore-quota", () => {
  it("starts with --ignore-quota even when quota is low for both planner and reviewer", async () => {
    const { requests, publisher } = fakePublisher();
    const roles: string[] = [];
    let quotaReads = 0;

    const result = await plan({
      cwd: dir,
      feature: "f",
      ignoreQuota: true,
      now: () => NOW,
      readQuota: () => {
        quotaReads++;
        return claudeQuota(0.01);
      },
      log: noop,
      warn: noop,
      sandbox: noSandbox(),
      publisher,
      agent: (role) => {
        roles.push(role);
        return fakeAgent(role === "planner" ? PLANNER_SCRIPT : "true");
      },
    });

    expect(result).toMatchObject({
      feature: "f",
      outcome: "done",
      pullRequest: "https://example.test/pull/1",
    });
    expect(roles).toEqual(["planner", "reviewer"]);
    expect(quotaReads).toBe(0);
    expect(requests).toHaveLength(1);
  });
});

describe("isengard merge: quota refusal and no-agent merges", () => {
  it("refuses with the reason when quota is too low for the merger, changing and recording nothing", async () => {
    const { head, merged, comments, markedReady, publisher } = setupBranchForMerge({
      behind: true,
      status: "ready-for-human",
      draft: true,
    });
    const oldLocal = git(dir, "rev-parse", "main~1");
    git(dir, "branch", "-f", B1, oldLocal);
    const remoteBefore = git(remote, "--git-dir", remote, "rev-parse", B1);
    const roles: string[] = [];

    await expect(
      merge({
        cwd: dir,
        ticket: "f/01",
        checked: true,
        now: () => NOW,
        readQuota: () => claudeQuota(0.03),
        log: noop,
        warn: noop,
        sandbox: noSandbox(),
        publisher,
        agent: (role) => {
          roles.push(role);
          return fakeAgent("true");
        },
      }),
    ).rejects.toThrow(
      `claude-code's 5-hour is at 3% (minimum 10%), resets ${formatLocalDateTime(RESET)}`,
    );

    expect(roles).toEqual([]);
    expect(git(dir, "rev-parse", B1)).toBe(oldLocal);
    expect(git(remote, "--git-dir", remote, "rev-parse", B1)).toBe(remoteBefore);
    expect(remoteBefore).toBe(head);
    expect(merged).toEqual([]);
    expect(comments).toEqual([]);
    expect(markedReady).toEqual([]);
    expect(existsSync(join(dir, RECORDS_DIR, RECORDS_FILE))).toBe(false);
  });

  it("does not read the quota for a merge that needs no agent", async () => {
    const { merged, publisher } = setupBranchForMerge({ behind: false });
    let quotaReads = 0;

    const result = await merge({
      cwd: dir,
      ticket: "f/01",
      now: () => NOW,
      readQuota: () => {
        quotaReads++;
        return claudeQuota(0.0);
      },
      log: noop,
      warn: noop,
      sandbox: noSandbox(),
      publisher,
    });

    expect(result.outcome).toBe("merged");
    expect(quotaReads).toBe(0);
    expect(merged).toHaveLength(1);
  });
});

describe("isengard merge: merger limit hits and --ignore-quota", () => {
  it("ends not-merged with the reason recorded when the merger hits a limit, and allows --ignore-quota", async () => {
    writeConfig({
      sandbox: "bwrap",
      retro: false,
      providers: [
        {
          name: "antigravity",
          agents: { merger: { model: "claude-opus-5-5-medium", secondModel: false } },
        },
      ],
    });
    const { head, publisher } = setupBranchForMerge({ behind: true });

    const hit = await merge({
      cwd: dir,
      ticket: "f/01",
      now: () => NOW,
      providerRefusal: () => undefined,
      readQuota: () => agyQuota(0.8, 0.8),
      log: noop,
      warn: noop,
      sandbox: noSandbox(),
      publisher,
      agent: (_role, settings) => scriptedAgyAgent(settings.model, "", [AGY_LIMIT_LINE]),
    });

    expect(hit.outcome).toBe("not-merged");
    expect(hit.reason).toContain("5-hour third-party usage limit reached");
    expect(git(remote, "--git-dir", remote, "rev-parse", B1)).toBe(head);
    const runRec = readRecords().find(
      (r): r is RunRecord => r.kind === "run" && r.role === "merger",
    );
    const ticketRec = readRecords().find((r): r is TicketRecord => r.kind === "ticket");
    expect(runRec).toMatchObject({
      outcome: "failed",
      failure: { kind: "limit-reached", limit: "5-hour third-party" },
      retro: { outcome: "skipped", reason: "limit reached" },
    });
    expect(ticketRec?.outcome).toBe("not-merged");
    expect(ticketRec?.reason).toContain("5-hour third-party usage limit reached");

    await expect(
      merge({
        cwd: dir,
        ticket: "f/01",
        now: () => NOW,
        providerRefusal: () => undefined,
        readQuota: () => agyQuota(0.8, 0.8, RESET, "2026-12-15T14:55:00.000Z"),
        log: noop,
        warn: noop,
        sandbox: noSandbox(),
        publisher,
        agent: () => fakeAgent("true", "antigravity"),
      }),
    ).rejects.toThrow(/is at 0%/);

    const ignored = await merge({
      cwd: dir,
      ticket: "f/01",
      ignoreQuota: true,
      now: () => NOW,
      providerRefusal: () => undefined,
      readQuota: () => agyQuota(0.01, 0.01),
      log: noop,
      warn: noop,
      sandbox: noSandbox(),
      publisher,
      agent: () => fakeAgent("git merge --no-edit origin/main", "antigravity"),
    });
    expect(ignored.outcome).toBe("merged");
  });
});

describe("isengard merge: merger resume in run and watch", () => {
  it("skips a resumed merge when quota is low, keeps its answer, and does not count towards a watch daily cap", async () => {
    const { publisher } = setupBranchForMerge({ behind: true });
    const askedRes = await merge({
      cwd: dir,
      ticket: "f/01",
      now: () => NOW,
      readQuota: () => claudeQuota(0.8),
      log: noop,
      warn: noop,
      sandbox: noSandbox(),
      publisher,
      agent: () => fakeAgent(askOn(T1)),
    });
    expect(askedRes.outcome).toBe("asked");

    const answered = await answer({
      cwd: dir,
      ticket: "f/01",
      text: "Keep base change.",
      noResume: true,
      now: () => NOW,
      log: noop,
      warn: noop,
    });
    expect(answered.resumed).toBe(false);
    const branchWithAnswer = git(dir, "rev-parse", B1);

    const runLogs: string[] = [];
    const runLow = await run({
      cwd: dir,
      dryRun: false,
      now: () => NOW,
      readQuota: () => claudeQuota(0.05),
      log: (l) => runLogs.push(l),
      warn: noop,
      sandbox: noSandbox(),
      publisher,
      agent: () => fakeAgent("exit 1"),
    });
    expect(runLow.skipped).toHaveLength(1);
    expect(runLow.skipped[0]?.ticket.id).toBe("f/01");
    expect(runLow.skipped[0]?.reason).toContain("claude-code's 5-hour is at 5%");
    expect(runLogs.join("\n")).toContain("claude-code's 5-hour is at 5%");
    expect(git(dir, "rev-parse", B1)).toBe(branchWithAnswer);

    let check = 0;
    const watched = await watch({
      cwd: dir,
      maxTicketsPerDay: 1,
      maxChecks: 2,
      sleep: () => Promise.resolve(),
      now: () => (check <= 1 ? NOW : AFTER_RESET),
      readQuota: () =>
        check <= 1
          ? claudeQuota(0.05)
          : claudeQuota(0.9, "2026-12-16T00:00:00.000Z", AFTER_RESET.toISOString()),
      log: (l) => {
        if (l.includes("Checking origin/main")) check++;
      },
      warn: noop,
      sandbox: noSandbox(),
      publisher,
      agent: () => fakeAgent("git merge --no-edit origin/main"),
    });
    expect(watched.checks).toBe(2);
    expect(watched.sessions[0]?.skipped).toHaveLength(1);
    expect(watched.sessions[0]?.skipped[0]?.ticket.id).toBe("f/01");
    expect(watched.sessions[0]?.skipped[0]?.reason).toContain("claude-code's 5-hour is at 5%");
    const finalMergeRec = readRecords()
      .filter((r): r is TicketRecord => r.kind === "ticket")
      .at(-1);
    expect(finalMergeRec).toMatchObject({
      ticket: "f/01",
      outcome: "look-again",
      startedBy: "watch",
    });
  });
});

describe("isengard answer: low quota on a ticket", () => {
  it("records the answer when quota is low, says why resume did not start, and next watch check resumes it", async () => {
    addTicketOnBase(T1);
    const { requests, publisher } = fakePublisher();
    await run({
      cwd: dir,
      dryRun: false,
      now: () => NOW,
      readQuota: () => claudeQuota(0.8),
      log: noop,
      warn: noop,
      sandbox: noSandbox(),
      publisher,
      agent: (role) => fakeAgent(role === "implementer" ? askOn(T1) : "true"),
    });

    const logs: string[] = [];
    const ans = await answer({
      cwd: dir,
      ticket: "f/01",
      text: "Pick A.",
      now: () => NOW,
      readQuota: () => claudeQuota(0.04),
      log: (l) => logs.push(l),
      warn: noop,
      sandbox: noSandbox(),
      publisher,
      agent: () => fakeAgent("exit 1"),
    });

    expect(ans.resumed).toBe(false);
    expect(git(dir, "show", `${B1}:${T1}`)).toContain("Pick A.");
    expect(logs.join("\n")).toContain(
      `claude-code's 5-hour is at 4% (minimum 10%), resets ${formatLocalDateTime(RESET)}`,
    );
    expect(readRecords().find((r): r is AnswerRecord => r.kind === "answer")).toMatchObject({
      ticket: "f/01",
      resumed: false,
    });

    const watched = await watch({
      cwd: dir,
      maxChecks: 1,
      sleep: () => Promise.resolve(),
      now: () => AFTER_RESET,
      readQuota: () => claudeQuota(0.9, "2026-12-16T00:00:00.000Z", AFTER_RESET.toISOString()),
      log: noop,
      warn: noop,
      sandbox: noSandbox(),
      publisher,
      agent: (role) => fakeAgent(role === "implementer" ? markDone(T1) : "true"),
    });

    expect(watched.checks).toBe(1);
    expect(requests).toHaveLength(1);
    expect(
      readRecords()
        .filter((r): r is TicketRecord => r.kind === "ticket")
        .at(-1),
    ).toMatchObject({
      ticket: "f/01",
      outcome: "done",
    });
  });
});

describe("isengard answer: low quota on a spec", () => {
  it("records the answer, names `isengard plan`, and that command resumes from the asking role", async () => {
    const { requests, publisher } = fakePublisher();
    await plan({
      cwd: dir,
      feature: "f",
      now: () => NOW,
      readQuota: () => claudeQuota(0.8),
      log: noop,
      warn: noop,
      sandbox: noSandbox(),
      publisher,
      agent: (role) => fakeAgent(role === "planner" ? PLANNER_SCRIPT : askOn(SPEC)),
    });

    const logs: string[] = [];
    const ans = await answer({
      cwd: dir,
      ticket: "f",
      text: "Keep two tickets.",
      now: () => NOW,
      readQuota: () => claudeQuota(0.02),
      log: (l) => logs.push(l),
      warn: noop,
      sandbox: noSandbox(),
      publisher,
      agent: () => fakeAgent("exit 1"),
    });

    expect(ans).toMatchObject({ ticket: "f/plan", question: 1, resumed: false });
    expect(git(dir, "show", `${PLAN_BRANCH}:${SPEC}`)).toContain("Keep two tickets.");
    expect(logs.join("\n")).toContain("claude-code's 5-hour is at 2%");
    expect(logs.join("\n")).toContain("isengard plan f");

    const roles: string[] = [];
    const resumed = await plan({
      cwd: dir,
      feature: "f",
      now: () => AFTER_RESET,
      readQuota: () => claudeQuota(0.9, "2026-12-16T00:00:00.000Z", AFTER_RESET.toISOString()),
      log: noop,
      warn: noop,
      sandbox: noSandbox(),
      publisher,
      agent: (role) => {
        roles.push(role);
        return fakeAgent(
          `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** planned/' ${SPEC} && git add -A && git commit -qm approved`,
        );
      },
    });

    expect(resumed).toMatchObject({
      feature: "f",
      outcome: "done",
      pullRequest: "https://example.test/pull/1",
    });
    expect(roles).toEqual(["reviewer"]);
    expect(requests).toHaveLength(1);
  });
});

describe("isengard answer: --ignore-quota passthrough for plan", () => {
  it("passes --ignore-quota through to the resumed plan and its later roles", async () => {
    const { requests, publisher } = fakePublisher();
    await plan({
      cwd: dir,
      feature: "f",
      now: () => NOW,
      readQuota: () => claudeQuota(0.8),
      log: noop,
      warn: noop,
      sandbox: noSandbox(),
      publisher,
      agent: (role) => fakeAgent(role === "planner" ? askOn(SPEC) : "true"),
    });
    const roles: string[] = [];
    let quotaReads = 0;
    const ans = await answer({
      cwd: dir,
      ticket: "f",
      text: "Go ahead.",
      ignoreQuota: true,
      now: () => NOW,
      readQuota: () => {
        quotaReads++;
        return claudeQuota(0.01);
      },
      log: noop,
      warn: noop,
      sandbox: noSandbox(),
      publisher,
      agent: (role) => {
        roles.push(role);
        return fakeAgent(role === "planner" ? PLANNER_SCRIPT : "true");
      },
    });
    expect(ans.resumed).toBe(true);
    expect(roles).toEqual(["planner", "reviewer"]);
    expect(quotaReads).toBe(0);
    expect(requests).toHaveLength(1);
  });
});

describe("isengard answer: --ignore-quota passthrough for ticket and merge", () => {
  it("passes --ignore-quota through to a resumed ticket and its later roles", async () => {
    addTicketOnBase(T1);
    const { requests, publisher } = fakePublisher();
    await run({
      cwd: dir,
      dryRun: false,
      now: () => NOW,
      readQuota: () => claudeQuota(0.8),
      log: noop,
      warn: noop,
      sandbox: noSandbox(),
      publisher,
      agent: (role) => fakeAgent(role === "implementer" ? askOn(T1) : "true"),
    });
    const roles: string[] = [];
    let quotaReads = 0;
    const ans = await answer({
      cwd: dir,
      ticket: "f/01",
      text: "Use A.",
      ignoreQuota: true,
      now: () => NOW,
      readQuota: () => {
        quotaReads++;
        return claudeQuota(0.01);
      },
      log: noop,
      warn: noop,
      sandbox: noSandbox(),
      publisher,
      agent: (role) => {
        roles.push(role);
        return fakeAgent(role === "implementer" ? markDone(T1) : "true");
      },
    });
    expect(ans.resumed).toBe(true);
    expect(roles).toEqual(["implementer", "reviewer"]);
    expect(quotaReads).toBe(0);
    expect(requests).toHaveLength(1);
  });

  it("passes --ignore-quota through to a resumed merge", async () => {
    const { comments, publisher } = setupBranchForMerge({ behind: true });
    await merge({
      cwd: dir,
      ticket: "f/01",
      now: () => NOW,
      readQuota: () => claudeQuota(0.8),
      log: noop,
      warn: noop,
      sandbox: noSandbox(),
      publisher,
      agent: () => fakeAgent(askOn(T1)),
    });
    let quotaReads = 0;
    const ans = await answer({
      cwd: dir,
      ticket: "f/01",
      text: "Keep both.",
      ignoreQuota: true,
      now: () => NOW,
      readQuota: () => {
        quotaReads++;
        return claudeQuota(0.01);
      },
      log: noop,
      warn: noop,
      sandbox: noSandbox(),
      publisher,
      agent: () => fakeAgent("git merge --no-edit origin/main"),
    });
    expect(ans.resumed).toBe(true);
    expect(quotaReads).toBe(0);
    expect(comments).toHaveLength(1);
  });
});

describe("CLI options and usage texts for --ignore-quota", () => {
  it("refuses --ignore-quota on `isengard watch` and documents it on run, plan, merge and answer", () => {
    const watchRes = spawnSync(process.execPath, [CLI, "watch", "--ignore-quota"], {
      cwd: dir,
      encoding: "utf8",
    });
    expect(watchRes.status).toBe(2);
    expect(watchRes.stderr).toContain("Usage: isengard watch");
    expect(watchRes.stderr).not.toContain("--ignore-quota");

    const topUsage = spawnSync(process.execPath, [CLI], { cwd: dir, encoding: "utf8" });
    expect(topUsage.status).toBe(2);
    expect(topUsage.stderr).toContain(
      "isengard run [<feature>/<NN>] [--dry-run] [--max-tickets N] [--provider <name>|alternate] [--ignore-quota]",
    );
    expect(topUsage.stderr).toContain(
      "isengard plan <feature> [--provider <name>|alternate] [--ignore-quota]",
    );
    expect(topUsage.stderr).toContain(
      "isengard merge <feature>/<NN | plan> [--checked] [--accept-failure] [--head <sha>] [--provider <name>] [--ignore-quota]",
    );
    expect(topUsage.stderr).toContain(
      "isengard answer <ticket | feature> <text> [--file <path>] [--no-resume] [--ignore-quota]",
    );
    const watchLine = topUsage.stderr.split("\n").find((l) => l.includes("isengard watch"));
    expect(watchLine).toBeDefined();
    expect(watchLine).not.toContain("--ignore-quota");

    for (const cmd of ["plan", "merge", "answer"]) {
      const res = spawnSync(process.execPath, [CLI, cmd], { cwd: dir, encoding: "utf8" });
      expect(res.status).toBe(2);
      expect(res.stderr).toContain("--ignore-quota");
    }
  });

  it("accepts --ignore-quota on `plan`, `merge` and `answer` via the CLI", () => {
    const futureSec = Math.floor(Date.now() / 1000) + 3600;
    writeClaudeQuotaFile(0.95, futureSec);

    const planBad = spawnSync(process.execPath, [CLI, "plan", "missing", "--ignore-quota"], {
      cwd: dir,
      env: { ...process.env, ISENGARD_HOME: home },
      encoding: "utf8",
    });
    expect(planBad.status).toBe(1);
    expect(planBad.stderr).toContain("missing has no spec");

    const mergeBad = spawnSync(
      process.execPath,
      [CLI, "merge", "f/01", "--ignore-quota", "--accept-failure"],
      {
        cwd: dir,
        env: { ...process.env, ISENGARD_HOME: home },
        encoding: "utf8",
      },
    );
    expect(mergeBad.status).toBe(1);
    expect(mergeBad.stderr).toContain("No ticket f/01");

    const answerBad = spawnSync(process.execPath, [CLI, "answer", "f/01", "hi", "--ignore-quota"], {
      cwd: dir,
      env: { ...process.env, ISENGARD_HOME: home },
      encoding: "utf8",
    });
    expect(answerBad.status).toBe(1);
    expect(answerBad.stderr).toContain("No ticket f/01");
  });
});

describe("CLI options for `isengard merge --provider`", () => {
  const mergeCli = (...args: string[]) =>
    spawnSync(process.execPath, [CLI, "merge", ...args], {
      cwd: dir,
      env: { ...process.env, ISENGARD_HOME: home },
      encoding: "utf8",
    });

  it("documents --provider in the merge usage", () => {
    const res = mergeCli();
    expect(res.status).toBe(2);
    expect(res.stderr).toContain(
      "Usage: isengard merge <feature>/<NN | plan> [--checked] [--accept-failure] [--head <sha>] [--provider <name>] [--ignore-quota]",
    );
  });

  it("is a usage error without a value", () => {
    const res = mergeCli("f/01", "--provider");
    expect(res.status).toBe(2);
    expect(res.stderr).toContain("Usage: isengard merge");
  });

  it("refuses an unlisted name with exit code 2", () => {
    mkdirSync(join(dir, ".scratch/f/issues"), { recursive: true });
    writeFileSync(
      join(dir, T1),
      "# 01: A\n\n**What to build:** a\n\n**Blocked by:** None\n\n**Status:** done\n",
    );
    const res = mergeCli("f/01", "--provider", "nope");
    expect(res.status).toBe(2);
    expect(res.stderr).toContain('Unknown provider "nope". Use one of: claude-code.');
  });

  it("accepts a listed name, then fails on what follows it with exit code 1", () => {
    const res = mergeCli("f/01", "--provider", "claude-code");
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("No ticket f/01");
  });
});

function runQuotaJson(env: NodeJS.ProcessEnv = process.env): QuotaReport {
  const res = spawnSync(process.execPath, [CLI, "quota", "--json"], {
    cwd: dir,
    env,
    encoding: "utf8",
    timeout: timeLimit(15_000),
  });
  expect(res.status).toBe(0);
  return JSON.parse(res.stdout) as QuotaReport;
}

function recordTicketRun(ticket: string, provider: string): void {
  appendRecord(dir, {
    schemaVersion: RECORD_SCHEMA_VERSION,
    kind: "run",
    session: "s-quota",
    project: "p",
    ticket,
    ticketPath: T1,
    branch: B1,
    role: "implementer",
    roleHash: "000000000000",
    provider,
    model: "m",
    startedAt: NOW.toISOString(),
    endedAt: NOW.toISOString(),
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

describe("isengard quota --json: shared provider suggestion", () => {
  it("rotates listed providers after the last ticket without reserves and omits reason", () => {
    writeConfig({
      sandbox: "bwrap",
      providers: [{ name: "claude-code" }, { name: "antigravity" }, { name: "codex" }],
    });
    recordTicketRun("f/01", "antigravity");
    const report = runQuotaJson({ ...process.env, ISENGARD_HOME: home });
    expect(report.suggestion).toEqual({ providers: ["codex", "claude-code", "antigravity"] });
  });

  it("omits reserve providers while non-reserves are available and rotates after the last ticket", () => {
    writeConfig({
      sandbox: "bwrap",
      providers: [
        { name: "claude-code", reserve: true },
        { name: "antigravity" },
        { name: "codex" },
      ],
    });
    recordTicketRun("f/01", "antigravity");
    const savedHome = process.env.ISENGARD_HOME;
    process.env.ISENGARD_HOME = home;
    signInCodexForTest();
    try {
      const reset = Math.floor(Date.now() / 1000) + 3600;
      const reply = trialReply
        .replaceAll("1798138232", String(reset))
        .replaceAll("1798725032", String(reset + 604800));
      fakeCodexAppServer(reply);
      const tokenFile = join(
        home,
        "antigravity",
        ".gemini",
        "antigravity-cli",
        "antigravity-oauth-token",
      );
      mkdirSync(join(home, "antigravity", ".gemini", "antigravity-cli"), { recursive: true });
      writeFileSync(tokenFile, "dummy");
      // A stand-in, so the test doesn't need the real `agy`. Its quota stays unknown, which doesn't rule a provider out.
      writeFileSync(join(home, "test-bin", "agy"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
      const report = runQuotaJson();
      expect(report.suggestion).toEqual({ providers: ["codex", "antigravity"] });
    } finally {
      restoreIsengardHome(savedHome);
    }
  });

  it("suggests the reserve provider with a reason when non-reserves cannot run, and notes when none can", () => {
    writeConfig({
      sandbox: "bwrap",
      providers: [
        { name: "claude-code", reserve: true },
        { name: "antigravity" },
        { name: "codex" },
      ],
    });
    const savedHome = process.env.ISENGARD_HOME;
    process.env.ISENGARD_HOME = home;
    signInCodexForTest();
    try {
      const held = holdCodex({ kind: "work", project: "project-a", ticket: "f/02" });
      try {
        const reserve = runQuotaJson();
        expect(reserve.suggestion?.providers).toEqual(["claude-code"]);
        expect(reserve.suggestion?.reason).toContain("Suggesting reserve:");
        expect(reserve.suggestion?.reason).toContain("antigravity");
        expect(reserve.suggestion?.reason).toContain("project-a");

        const futureSec = Math.floor(Date.now() / 1000) + 3600;
        writeClaudeQuotaFile(0.95, futureSec);
        const none = runQuotaJson();
        expect(none.suggestion?.providers).toEqual(["antigravity", "codex"]);
        expect(none.suggestion?.reason).toContain("No provider is available:");
      } finally {
        held.release();
      }
    } finally {
      restoreIsengardHome(savedHome);
    }
  });
});

interface AgyUsageFixture {
  command: {
    data: {
      groups: {
        name: string;
        buckets: {
          id: string;
          name: string;
          remaining_fraction?: number | null;
          reset_time?: string;
        }[];
      }[];
    };
  };
}

interface BucketPatch {
  remaining?: number | null;
  resetTime?: string;
}

const AGY_USAGE_FIXTURE = join(import.meta.dirname, "fixtures/antigravity/usage.json");

function makeAgyUsage(patches: Readonly<Record<string, BucketPatch>>): string {
  const usage = JSON.parse(readFileSync(AGY_USAGE_FIXTURE, "utf8")) as AgyUsageFixture;
  const patchMap = new Map(Object.entries(patches));
  for (const group of usage.command.data.groups) {
    for (const bucket of group.buckets) {
      const patch = patchMap.get(bucket.id);
      if (!patch) continue;
      if ("remaining" in patch) bucket.remaining_fraction = patch.remaining;
      if ("resetTime" in patch) bucket.reset_time = patch.resetTime;
    }
  }
  return JSON.stringify(usage);
}

function setupFakeAgy(usageJson: string | null): { env: NodeJS.ProcessEnv; callsFile: string } {
  const agyTokenDir = join(home, "antigravity", ".gemini", "antigravity-cli");
  mkdirSync(agyTokenDir, { recursive: true });
  writeFileSync(join(agyTokenDir, "antigravity-oauth-token"), "dummy");
  const binDir = join(scratch, `agy-bin-${String(streamSeq++)}`);
  mkdirSync(binDir, { recursive: true });
  const callsFile = join(binDir, "calls.log");
  if (usageJson === null) {
    writeFileSync(
      join(binDir, "agy"),
      `#!/bin/sh\necho call >> "${callsFile}"\necho "usage unavailable" >&2\nexit 1\n`,
      { mode: 0o755 },
    );
  } else {
    const usageFile = join(binDir, "usage.json");
    writeFileSync(usageFile, usageJson);
    writeFileSync(
      join(binDir, "agy"),
      `#!/bin/sh\necho call >> "${callsFile}"\ncat "${usageFile}"\n`,
      { mode: 0o755 },
    );
  }
  return {
    env: { ...process.env, ISENGARD_HOME: home, PATH: `${binDir}:${process.env.PATH ?? ""}` },
    callsFile,
  };
}

function runQuotaText(env: NodeJS.ProcessEnv): string {
  const res = spawnSync(process.execPath, [CLI, "quota"], {
    cwd: dir,
    env,
    encoding: "utf8",
    timeout: timeLimit(15_000),
  });
  expect(res.status).toBe(0);
  return res.stdout;
}

function futureIso(hoursAhead: number): string {
  return new Date(Date.now() + hoursAhead * 3_600_000).toISOString();
}

function pastIso(hoursAgo: number): string {
  return new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
}

function findProviderQuota(report: QuotaReport, provider: string): ProviderQuota {
  const entry = report.quotas.find((q) => q.provider === provider);
  if (!entry) throw new Error(`missing quota entry for ${provider}`);
  return entry;
}

function recordLimitHit(provider: string, model: string, resetsAt: string): void {
  appendRecord(dir, {
    schemaVersion: RECORD_SCHEMA_VERSION,
    kind: "run",
    session: "s-hit",
    project: "p",
    ticket: "f/01",
    ticketPath: T1,
    branch: B1,
    role: "fixer",
    roleHash: "000000000000",
    provider,
    model,
    startedAt: NOW.toISOString(),
    endedAt: NOW.toISOString(),
    outcome: "failed",
    failure: { kind: "limit-reached", message: "limit hit", limit: "5-hour", resetsAt },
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

describe("isengard quota --json: fixer advisory", () => {
  it("reports an 8% default fixer limit while implementer is healthy, reads once, and keeps text output unchanged", () => {
    writeConfig({
      sandbox: "bwrap",
      providers: [
        {
          name: "antigravity",
          agents: { implementer: { model: "gemini-4-neon-high" }, fixer: { secondModel: false } },
        },
      ],
    });
    const earlyReset = futureIso(2);
    const weeklyReset = futureIso(48);
    const usage = makeAgyUsage({
      "gemini-weekly": { remaining: 0.94, resetTime: weeklyReset },
      "gemini-5h": { remaining: 1, resetTime: earlyReset },
      "3p-weekly": { remaining: 0.08, resetTime: weeklyReset },
      "3p-5h": { remaining: 1, resetTime: earlyReset },
    });
    const { env, callsFile } = setupFakeAgy(usage);

    const report = runQuotaJson(env);
    expect(report.schemaVersion).toBe(1);
    const agy = findProviderQuota(report, "antigravity");
    expect(agy.limits).toHaveLength(4);
    expect(agy.fixerAdvisory).toEqual({
      model: "claude-opus-5-5-medium",
      limit: "Claude and GPT models: Weekly Limit Remaining",
      remainingPercent: 8,
    });
    expect(readFileSync(callsFile, "utf8").trim().split("\n")).toHaveLength(1);

    const text = runQuotaText(env);
    expect(text).toContain("Claude and GPT models: Weekly Limit Remaining: 8% left");
    expect(text).not.toMatch(/fixer|advisory/i);
  });

  it("omits the advisory at the 10% minimum and picks the binding limit when multiple fixer limits are low", () => {
    writeConfig({
      sandbox: "bwrap",
      providers: [
        {
          name: "antigravity",
          agents: { implementer: { model: "gemini-4-neon-high" }, fixer: { secondModel: false } },
        },
      ],
    });
    const earlyReset = futureIso(2);
    const weeklyReset = futureIso(48);

    const atMin = setupFakeAgy(
      makeAgyUsage({
        "gemini-weekly": { remaining: 0.94, resetTime: weeklyReset },
        "gemini-5h": { remaining: 1, resetTime: earlyReset },
        "3p-weekly": { remaining: 0.1, resetTime: weeklyReset },
        "3p-5h": { remaining: 1, resetTime: earlyReset },
      }),
    );
    const atMinAgy = findProviderQuota(runQuotaJson(atMin.env), "antigravity");
    expect("fixerAdvisory" in atMinAgy).toBe(false);

    const twoLow = setupFakeAgy(
      makeAgyUsage({
        "gemini-weekly": { remaining: 0.94, resetTime: weeklyReset },
        "gemini-5h": { remaining: 1, resetTime: earlyReset },
        "3p-weekly": { remaining: 0.08, resetTime: weeklyReset },
        "3p-5h": { remaining: 0.03, resetTime: earlyReset },
      }),
    );
    const twoLowAgy = findProviderQuota(runQuotaJson(twoLow.env), "antigravity");
    expect(twoLowAgy.fixerAdvisory).toEqual({
      model: "claude-opus-5-5-medium",
      limit: "Claude and GPT models: Weekly Limit Remaining",
      remainingPercent: 8,
    });
  });
});

describe("isengard quota --json: fixer advisory omissions", () => {
  it("omits the advisory for an unrelated model group, unknown, unavailable, expired readings, or limit hits alone", () => {
    writeConfig({
      sandbox: "bwrap",
      providers: [
        { name: "antigravity", agents: { implementer: { model: "gemini-4-neon-high" } } },
      ],
    });
    const earlyReset = futureIso(2);
    const weeklyReset = futureIso(48);
    recordLimitHit("antigravity", "claude-opus-5-5-medium", weeklyReset);

    const scenarios: (string | null)[] = [
      makeAgyUsage({
        "gemini-weekly": { remaining: 0.08, resetTime: weeklyReset },
        "gemini-5h": { remaining: 0.08, resetTime: earlyReset },
        "3p-weekly": { remaining: 0.98, resetTime: weeklyReset },
        "3p-5h": { remaining: 1, resetTime: earlyReset },
      }),
      makeAgyUsage({
        "gemini-weekly": { remaining: 0.94, resetTime: weeklyReset },
        "gemini-5h": { remaining: 1, resetTime: earlyReset },
        "3p-weekly": { remaining: null, resetTime: weeklyReset },
        "3p-5h": { remaining: null, resetTime: earlyReset },
      }),
      null,
      makeAgyUsage({
        "gemini-weekly": { remaining: 0.94, resetTime: weeklyReset },
        "gemini-5h": { remaining: 1, resetTime: earlyReset },
        "3p-weekly": { remaining: 0.05, resetTime: pastIso(2) },
        "3p-5h": { remaining: 0.05, resetTime: pastIso(1) },
      }),
    ];

    for (const usage of scenarios) {
      const { env } = setupFakeAgy(usage);
      const agy = findProviderQuota(runQuotaJson(env), "antigravity");
      expect(agy.fixerAdvisory).toBeUndefined();
    }
  });
});

describe("isengard quota --json: fixer advisory config and independence", () => {
  it("omits the advisory when a provider has a known low reading but no resolved fixer model", () => {
    writeConfig({ agents: { fixer: { provider: "copilot" } } });
    const futureSec = Math.floor(Date.now() / 1000) + 3600;
    writeClaudeQuotaFile(0.95, futureSec);

    const report = runQuotaJson({ ...process.env, ISENGARD_HOME: home });
    const cc = findProviderQuota(report, "claude-code");
    expect(cc.limits.at(0)?.remaining).toBe(0.05);
    expect("fixerAdvisory" in cc).toBe(false);
  });

  it("applies custom minimums, zero minimum, and explicit fixer model overrides", () => {
    const weeklyReset = futureIso(48);
    const earlyReset = futureIso(2);
    const usage = makeAgyUsage({
      "gemini-weekly": { remaining: 0.2, resetTime: weeklyReset },
      "gemini-5h": { remaining: 1, resetTime: earlyReset },
      "3p-weekly": { remaining: 0.98, resetTime: weeklyReset },
      "3p-5h": { remaining: 1, resetTime: earlyReset },
    });
    const { env } = setupFakeAgy(usage);

    writeConfig({
      sandbox: "bwrap",
      minQuotaPercent: 25,
      providers: [
        {
          name: "antigravity",
          agents: { fixer: { model: "gemini-4-neon-high", secondModel: false } },
        },
      ],
    });
    expect(findProviderQuota(runQuotaJson(env), "antigravity").fixerAdvisory).toEqual({
      model: "gemini-4-neon-high",
      limit: "Gemini Models: Weekly Limit Remaining",
      remainingPercent: 20,
    });

    writeConfig({
      sandbox: "bwrap",
      minQuotaPercent: 20,
      providers: [{ name: "antigravity", agents: { fixer: { model: "gemini-4-neon-high" } } }],
    });
    expect(findProviderQuota(runQuotaJson(env), "antigravity").fixerAdvisory).toBeUndefined();

    writeConfig({
      sandbox: "bwrap",
      minQuotaPercent: 0,
      providers: [{ name: "antigravity", agents: { fixer: { model: "gemini-4-neon-high" } } }],
    });
    expect(findProviderQuota(runQuotaJson(env), "antigravity").fixerAdvisory).toBeUndefined();
  });
});

describe("isengard quota --json: fixer advisory independence and shared evaluation", () => {
  it("keeps provider suggestions independent of a low fixer advisory", () => {
    writeConfig({
      sandbox: "bwrap",
      providers: [
        { name: "claude-code", reserve: true },
        {
          name: "antigravity",
          agents: { implementer: { model: "gemini-4-neon-high" }, fixer: { secondModel: false } },
        },
      ],
    });
    const { env } = setupFakeAgy(
      makeAgyUsage({
        "gemini-weekly": { remaining: 0.94, resetTime: futureIso(48) },
        "gemini-5h": { remaining: 1, resetTime: futureIso(2) },
        "3p-weekly": { remaining: 0.08, resetTime: futureIso(48) },
        "3p-5h": { remaining: 1, resetTime: futureIso(2) },
      }),
    );

    const report = runQuotaJson(env);
    expect(findProviderQuota(report, "antigravity").fixerAdvisory).toEqual({
      model: "claude-opus-5-5-medium",
      limit: "Claude and GPT models: Weekly Limit Remaining",
      remainingPercent: 8,
    });
    expect(findProviderQuota(report, "claude-code").fixerAdvisory).toBeUndefined();
    expect(report.suggestion).toEqual({ providers: ["antigravity"] });
  });

  it("exposes shared fixer advisory evaluation for manual run paths, respecting ignoreQuota and missing models", () => {
    writeConfig({
      sandbox: "no-sandbox",
      providers: [
        {
          name: "copilot",
          agents: {
            implementer: { model: "m" },
            reviewer: { model: "m" },
            planner: { model: "m" },
            merger: { model: "m" },
          },
        },
        { name: "claude-code" },
      ],
    });
    const config = loadConfig(dir);
    const lowCopilot: ProviderQuota = {
      provider: "copilot",
      limits: [{ label: "5-hour", remaining: 0.04, resetsAt: RESET, readAt: NOW.toISOString() }],
    };
    const lowClaude = claudeQuota(0.08);

    expect(
      fixerAdvisoryForProvider({ config, provider: "copilot", quota: lowCopilot, now: NOW }),
    ).toBeUndefined();
    expect(
      fixerAdvisoryForProvider({
        config,
        provider: "claude-code",
        quota: lowClaude,
        now: NOW,
        ignoreQuota: true,
      }),
    ).toBeUndefined();

    const evaluated = withFixerAdvisories([lowCopilot, lowClaude], config, NOW);
    expect(evaluated.at(0)?.fixerAdvisory).toBeUndefined();
    expect(evaluated.at(1)?.fixerAdvisory).toEqual({
      model: "opus",
      limit: "5-hour",
      remainingPercent: 8,
    });
  });
});
