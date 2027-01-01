import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answer } from "../src/answer.ts";
import { antigravity } from "../src/antigravity.ts";
import type { Terminal } from "../src/choice.ts";
import { formatLocalDateTime } from "../src/core/quota.ts";
import { NO_REVIEW_REPORT, type ReviewReport } from "../src/core/review-report.ts";
import type { OpenPullRequest, Publisher, PullRequestRequest } from "../src/publisher.ts";
import type { ProviderQuota } from "../src/quota.ts";
import { RECORDS_DIR, RECORDS_FILE, type RunRecord, type TicketRecord } from "../src/records.ts";
import { retry } from "../src/retry.ts";
import { runCommand } from "../src/run-command.ts";
import { run } from "../src/session.ts";
import { readStatus } from "../src/status.ts";
import { watch } from "../src/watch.ts";
import { timeLimit } from "./time-limit.ts";

let dir: string;
let remote: string;
let scratch: string;
let streamSeq = 0;

const T1 = ".scratch/f/issues/01-a.md";
const B1 = "sandcastle/f/01-a";
const NOW = new Date("2026-12-15T15:00:00.000Z");
const RESET = "2026-12-15T18:30:00.000Z";
const AFTER_RESET = new Date("2026-12-15T19:00:00.000Z");
const noop = (): void => undefined;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const ticketText = (title: string, blockedBy = "None", status = "ready-for-agent") =>
  `# ${title}\n\n**Blocked by:** ${blockedBy}\n\n**Status:** ${status}\n`;

const markDone = (path: string) =>
  `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** done/' ${path} && git add -A && git commit -qm work`;

const askQuestion = (path: string) =>
  [
    `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** needs-info/' ${path}`,
    `printf '\\n## Questions\\n\\n### Question 1\\n\\n- **What**: Pick A or B.\\n- **Why**: Ambiguous.\\n- **Options**: A or B.\\n' >> ${path}`,
    `git add -A && git commit -qm "ask question"`,
  ].join(" && ");

const writeConfig = (config: unknown) => {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify(config));
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "config");
  git(dir, "push", "-q", "origin", "main");
};

function fakeAgent(
  script: string,
  name = "claude-code",
  onPrompt?: (prompt: string) => void,
): AgentProvider {
  return {
    name,
    env: {},
    captureSessions: false,
    buildPrintCommand: ({ prompt }) => {
      onPrompt?.(prompt);
      return { command: `sh -c '${script.replaceAll("'", "'\\''")}'` };
    },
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
  let lookups = 0;
  const publisher: Publisher = {
    openPullRequest(request) {
      requests.push(request);
      git(request.cwd, "push", "-u", "origin", request.branch);
      return Promise.resolve(`https://example.test/pull/${String(requests.length)}`);
    },
    findOpenPullRequest() {
      lookups++;
      return findPr();
    },
    mergePullRequest: () => Promise.resolve(),
    markPullRequestReady: () => Promise.resolve(),
    readReviewComments: () =>
      Promise.resolve({ account: "dev", threads: [], reviews: [], comments: [] }),
    convertToDraft: () => Promise.resolve(),
    commentOnPullRequest: () => Promise.resolve(),
    readPullRequestBody: () => Promise.resolve(""),
    updatePullRequestBody: () => Promise.resolve(),
    readEarlierChecks: () => Promise.resolve([]),
    readVisibility: () => Promise.resolve("public"),
  };
  return { requests, publisher, lookups: () => lookups };
}

const claudeQuota = (
  remaining: number | null,
  resetsAt: string | null = RESET,
  readAt = "2026-12-15T14:50:00.000Z",
): ProviderQuota => ({
  provider: "claude-code",
  limits: [{ label: "5-hour", remaining, resetsAt, readAt }],
});

const agyQuota = (
  geminiRemaining: number,
  claudeRemaining: number,
  resetsAt: string | null = RESET,
  readAt = "2026-12-15T14:50:00.000Z",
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

type StoredRecord = RunRecord | TicketRecord;

const readRecords = (): StoredRecord[] =>
  readFileSync(join(dir, RECORDS_DIR, RECORDS_FILE), "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as StoredRecord);

const runRecords = (): RunRecord[] => readRecords().filter((r): r is RunRecord => r.kind === "run");

const ticketRecords = (): TicketRecord[] =>
  readRecords().filter((r): r is TicketRecord => r.kind === "ticket");

const branchList = () =>
  git(dir, "branch", "--format=%(refname:short)").split("\n").filter(Boolean);

const worktreeList = () =>
  git(dir, "worktree", "list", "--porcelain")
    .split("\n")
    .filter((l) => l.startsWith("worktree "));

const remoteBranches = () => git(dir, "ls-remote", "--heads", "origin");

// Real Antigravity error message from the spec's "What was checked".
const AGY_LIMIT_EVENT = JSON.stringify({
  event: "result",
  result: {
    status: "ERROR",
    error: "5-hour third-party usage limit reached. Resets in 43m33s.",
  },
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-pause-"));
  remote = mkdtempSync(join(tmpdir(), "isengard-pause-remote-"));
  scratch = mkdtempSync(join(tmpdir(), "isengard-pause-scratch-"));
  git(remote, "init", "--bare", "-b", "main");
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "Test");
  git(dir, "remote", "add", "origin", remote);
  mkdirSync(join(dir, ".scratch/f/issues"), { recursive: true });
  writeFileSync(join(dir, ".scratch/f/spec.md"), "# Spec\n");
  writeFileSync(join(dir, T1), ticketText("First"));
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
  git(dir, "push", "-u", "-q", "origin", "main");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(remote, { recursive: true, force: true });
  rmSync(scratch, { recursive: true, force: true });
});

describe("pausing when a later role's quota is low", () => {
  it("checks every role with a new reading and its own model, pauses before reviewer with no reviewer run record, and reports in summary and live status", async () => {
    writeConfig({
      providers: [
        {
          name: "antigravity",
          agents: {
            implementer: { model: "claude-sonnet-5-5-medium" },
            reviewer: { model: "gemini-4-neon-high", secondModel: false },
          },
        },
      ],
    });
    const { requests, publisher } = fakePublisher();
    const logs: string[] = [];
    const rolesRun: string[] = [];
    let quotaReads = 0;

    const result = await run({
      cwd: dir,
      dryRun: false,
      providerRefusal: () => undefined,
      now: () => NOW,
      readQuota: () => {
        quotaReads++;
        // Implementer uses Claude (80%), reviewer uses Gemini (4%).
        return agyQuota(0.04, 0.8);
      },
      log: (l) => logs.push(l),
      warn: (l) => logs.push(l),
      agent: (role) => {
        rolesRun.push(role);
        return fakeAgent(markDone(T1), "antigravity");
      },
      sandbox: noSandbox(),
      publisher,
    });

    expect(quotaReads).toBe(3);
    expect(rolesRun).toEqual(["implementer"]);
    expect(result.results.map((r) => [r.ticket.id, r.outcome])).toEqual([["f/01", "paused"]]);
    expect(requests).toHaveLength(0);
    expect(branchList()).toContain(B1);
    expect(remoteBranches()).not.toContain(B1);
    expect(worktreeList()).toHaveLength(1);

    const runs = runRecords();
    expect(runs.map((r) => r.role)).toEqual(["implementer"]);
    const ticketRec = ticketRecords().at(-1);
    expect(ticketRec).toMatchObject({
      outcome: "paused",
      pullRequest: null,
      pause: { role: "reviewer", provider: "antigravity" },
      lowLimit: {
        limit: "Gemini Models: Five Hour Limit Remaining",
        remaining: 0.04,
        remainingPercent: 4,
        minQuotaPercent: 10,
        resetsAt: RESET,
        reason: `antigravity's Gemini Models: Five Hour Limit Remaining is at 4% (minimum 10%), resets ${formatLocalDateTime(RESET)}`,
      },
    });
    expect(ticketRec?.failure).toBeUndefined();

    expect(readStatus(dir)).toMatchObject({
      state: "ended",
      finished: [{ ticket: "f/01", outcome: "paused", pullRequest: null }],
    });
    const summaryText = logs.find((l) => l.includes("=== Summary")) ?? "";
    expect(summaryText).toContain("Paused:\n");
    expect(summaryText).toContain(`${T1}: at reviewer,`);
  });
});

describe("pausing when a role hits a limit", () => {
  it("pauses when the reviewer hits a limit, keeps reviewer commits, removes uncommitted edits and worktree, and skips retro", async () => {
    writeConfig({ providers: [{ name: "antigravity" }] });
    const { requests, publisher } = fakePublisher();
    const logs: string[] = [];

    const result = await run({
      cwd: dir,
      dryRun: false,
      providerRefusal: () => undefined,
      now: () => NOW,
      readQuota: () => agyQuota(0.9, 0.9),
      log: (l) => logs.push(l),
      warn: (l) => logs.push(l),
      agent: (role) => {
        if (role === "implementer") return fakeAgent(markDone(T1), "antigravity");
        // Reviewer commits a fix, leaves an uncommitted file, then hits a limit.
        const reviewerPrep = [
          "echo reviewed > review-fix.txt && git add review-fix.txt && git commit -qm 'review fix'",
          "echo dirty > uncommitted.txt",
        ].join(" && ");
        return scriptedAgyAgent("claude-sonnet-5-5-medium", reviewerPrep, [AGY_LIMIT_EVENT]);
      },
      sandbox: noSandbox(),
      publisher,
    });

    expect(result.results.map((r) => [r.ticket.id, r.outcome])).toEqual([["f/01", "paused"]]);
    expect(requests).toHaveLength(0);
    expect(remoteBranches()).not.toContain(B1);
    expect(branchList()).toContain(B1);
    // Worktree (and its uncommitted file) must be gone.
    expect(worktreeList()).toHaveLength(1);
    // Reviewer's committed fix is kept on the branch, uncommitted edit is not.
    expect(git(dir, "show", `${B1}:review-fix.txt`)).toBe("reviewed");
    expect(() => git(dir, "show", `${B1}:uncommitted.txt`)).toThrow();

    const reviewerRun = runRecords().find((r) => r.role === "reviewer");
    const expectedReset = new Date(NOW.getTime() + (43 * 60 + 33) * 1000).toISOString();
    expect(reviewerRun).toMatchObject({
      outcome: "failed",
      failure: {
        kind: "limit-reached",
        limit: "5-hour third-party",
        resetsAt: expectedReset,
      },
      retro: { outcome: "skipped", reason: "limit reached" },
    });

    const ticketRec = ticketRecords().at(-1);
    expect(ticketRec).toMatchObject({
      outcome: "paused",
      pullRequest: null,
      pause: { role: "reviewer", provider: "antigravity" },
      failure: {
        kind: "limit-reached",
        limit: "5-hour third-party",
        resetsAt: expectedReset,
      },
    });
    expect(ticketRec?.lowLimit).toBeUndefined();
    expect(readStatus(dir)?.finished).toMatchObject([{ ticket: "f/01", outcome: "paused" }]);
    expect(logs.find((l) => l.includes("=== Summary"))).toContain("Paused:\n");
  });
});

describe("an Antigravity run in a sandbox Isengard did not build", () => {
  it("leaves the home's sign-in alone, as a script an agent runs in its own sandbox must", async () => {
    // On 2026-12-15 and 2026-12-16 an agent ran Isengard with a stand-in sandbox inside its own sandbox; the sign-in
    // link went to the agent's home, and the ticket's later roles could no longer sign in.
    writeConfig({ providers: [{ name: "antigravity" }] });
    const savedHome = process.env.HOME;
    const home = mkdtempSync(join(tmpdir(), "isengard-user-home-"));
    process.env.HOME = home;
    try {
      const result = await run({
        cwd: dir,
        dryRun: false,
        providerRefusal: () => undefined,
        now: () => NOW,
        readQuota: () => agyQuota(0.9, 0.9),
        log: noop,
        warn: noop,
        agent: (role) => fakeAgent(role === "implementer" ? markDone(T1) : "true", "antigravity"),
        sandbox: noSandbox(),
        publisher: fakePublisher().publisher,
      });
      expect(result.results.map((r) => r.outcome)).toEqual(["done"]);
      expect(existsSync(join(home, ".gemini"))).toBe(false);
    } finally {
      process.env.HOME = savedHome;
      rmSync(home, { recursive: true, force: true });
    }
  });
});

it("restarts the first role from the base with the cut-off commits backed up", async () => {
  writeConfig({ providers: [{ name: "antigravity" }], pipeline: ["implementer"], retro: false });
  const { publisher } = fakePublisher();
  const models: string[] = [];
  const result = await run({
    cwd: dir,
    dryRun: false,
    providerRefusal: () => undefined,
    now: () => NOW,
    readQuota: () => agyQuota(0.9, 0.9),
    log: noop,
    warn: noop,
    agent: (_role, { model }) => {
      models.push(model);
      return models.length === 1
        ? scriptedAgyAgent(model, "touch partial && git add partial && git commit -qm partial", [
            AGY_LIMIT_EVENT,
          ])
        : fakeAgent(`test ! -e partial && ${markDone(T1)}`, "antigravity");
    },
    sandbox: noSandbox(),
    publisher,
  });
  expect(result.results.map((entry) => entry.outcome)).toEqual(["done"]);
  expect(models).toEqual(["claude-sonnet-5-5-medium", "gemini-4-neon-high"]);
  expect(runRecords()).toMatchObject([
    { model: models[0], outcome: "failed", failure: { kind: "limit-reached" } },
    { model: models[1], start: "new", switchedFrom: { model: models[0] } },
  ]);
  expect(git(dir, "log", "--format=%s", "--glob=refs/isengard/failed/*", "^main")).toBe("partial");
  expect(git(dir, "log", "--format=%s", `main..${B1}`)).toBe("work");
});

const KEPT_REVIEW_WORK = "touch kept && git add kept && git commit -qm kept && touch dirty";
const EARLIER_RESET = "2026-12-15T15:10:00.000Z";
const SECOND_LIMIT_EVENT = AGY_LIMIT_EVENT.replace("third-party ", "").replace("43m33s", "1h");

it.each(["stop during quota read", "failed setup"])(
  "keeps the first attempt's commits after %s",
  async (failure) => {
    const marker = join(scratch, "cut-off");
    writeConfig({
      providers: [{ name: "antigravity" }],
      retro: false,
      ...(failure === "failed setup" ? { setup: [`test ! -f '${marker}'`] } : {}),
    });
    const stop = new AbortController();
    const models: string[] = [];
    const result = await run({
      ...checkedTicket(fakePublisher().publisher),
      signal: stop.signal,
      now: () => NOW,
      providerRefusal: () => undefined,
      readQuota: () => {
        if (failure === "stop during quota read" && models.length === 1) stop.abort();
        return agyQuota(0.9, 0.9);
      },
      agent: (_role, { model }) => {
        models.push(model);
        return scriptedAgyAgent(
          model,
          `touch partial && git add partial && git commit -qm partial && touch '${marker}'`,
          [AGY_LIMIT_EVENT],
        );
      },
    });
    expect(result.results.at(0)?.outcome).toBe("failed");
    expect(models).toEqual(["claude-sonnet-5-5-medium"]);
    expect(runRecords()).toMatchObject([{ failure: { kind: "limit-reached" } }]);
    expect(ticketRecords().at(-1)?.failure?.kind).toBe(
      failure === "failed setup" ? "other" : "stopped",
    );
    expect(git(dir, "log", "--format=%s", "--glob=refs/isengard/failed/*", "^main")).toBe(
      "partial",
    );
    expect(branchList()).toEqual(["main"]);
    expect(worktreeList()).toHaveLength(1);
  },
);

it("stops replacement setup and preserves the first attempt's commits", async () => {
  const cutOff = join(scratch, "cut-off");
  const setupStarted = join(scratch, "setup-started");
  const setupFinished = join(scratch, "setup-finished");
  writeConfig({
    providers: [{ name: "antigravity" }],
    retro: false,
    setup: [
      `if test -f '${cutOff}'; then touch '${setupStarted}'; sleep 2; touch '${setupFinished}'; fi`,
    ],
  });
  const stop = new AbortController();
  const models: string[] = [];
  const running = run({
    ...checkedTicket(fakePublisher().publisher),
    signal: stop.signal,
    now: () => NOW,
    providerRefusal: () => undefined,
    readQuota: () => agyQuota(0.9, 0.9),
    agent: (_role, { model }) => {
      models.push(model);
      return scriptedAgyAgent(
        model,
        `touch partial && git add partial && git commit -qm partial && touch '${cutOff}'`,
        [AGY_LIMIT_EVENT],
      );
    },
  });
  try {
    await vi.waitFor(
      () => {
        expect(existsSync(setupStarted)).toBe(true);
      },
      {
        timeout: timeLimit(4000),
      },
    );
  } finally {
    stop.abort();
    await running;
  }
  expect(existsSync(setupFinished)).toBe(false);
  expect(models).toEqual(["claude-sonnet-5-5-medium"]);
  expect(ticketRecords().at(-1)?.failure?.kind).toBe("stopped");
  expect(git(dir, "log", "--format=%s", "--glob=refs/isengard/failed/*", "^main")).toBe("partial");
  expect(worktreeList()).toHaveLength(1);
});

it.each(["review", "check", "analysis"] as const)(
  "restarts the %s on its branch with committed work and a clean worktree",
  async (step) => {
    writeConfig({
      providers: [{ name: "antigravity" }],
      retro: false,
      ...(step === "check" ? { check: ["test -f passed"] } : {}),
      ...(step === "analysis" ? { analysis: { commands: ["test -f passed"] } } : {}),
    });
    const models: string[] = [];
    const result = await run({
      ...checkedTicket(fakePublisher().publisher),
      now: () => NOW,
      providerRefusal: () => undefined,
      readQuota: () => agyQuota(0.9, 0.9),
      agent: (role, { model }) => {
        if (role === "implementer") return fakeAgent(markDone(T1), "antigravity");
        models.push(model);
        if (model === "gemini-4-neon-high") {
          if (step === "analysis" && models.length === 3) {
            return fakeAgent("test -f kept && test ! -f dirty", "antigravity");
          }
          return fakeAgent(
            "test -f kept && test ! -f dirty && touch passed && git add passed && git commit -qm passed",
            "antigravity",
          );
        }
        return models.length === 1 && step !== "review"
          ? fakeAgent("true", "antigravity")
          : scriptedAgyAgent(model, KEPT_REVIEW_WORK, [AGY_LIMIT_EVENT]);
      },
    });
    expect(result.results.at(0)?.outcome).toBe("done");
    const usual = "claude-sonnet-5-5-medium";
    const second = "gemini-4-neon-high";
    const expected = {
      review: [usual, second],
      check: [usual, usual, second],
      analysis: [usual, usual, second, second],
    };
    expect(models).toEqual(expected[step]);
    expect(runRecords().at(step === "analysis" ? -2 : -1)).toMatchObject({
      start: step === "review" ? "new" : "fresh",
      switchedFrom: { model: usual },
    });
    expect(git(dir, "log", "--format=%s", `main..${B1}`)).toBe("passed\nkept\nwork");
    expect(worktreeList()).toHaveLength(1);
  },
);

it.each(["low quota", "a second limit hit"])(
  "pauses at the first reset after %s",
  async (reason) => {
    writeConfig({ providers: [{ name: "antigravity" }], retro: false });
    const models: string[] = [];
    let observedCutoff = false;
    const result = await run({
      ...checkedTicket(fakePublisher().publisher),
      now: () => NOW,
      providerRefusal: () => undefined,
      readQuota: () => {
        if (models.length === 1) {
          observedCutoff = runRecords().at(-1)?.failure?.kind === "limit-reached";
          if (reason === "low quota") return agyQuota(0.02, 0.9, EARLIER_RESET);
        }
        return agyQuota(0.9, 0.9);
      },
      agent: (role, { model }) => {
        if (role === "implementer") return fakeAgent(markDone(T1), "antigravity");
        models.push(model);
        return model === "gemini-4-neon-high"
          ? scriptedAgyAgent(model, "test -f kept && test ! -f dirty || exit 2", [
              SECOND_LIMIT_EVENT,
            ])
          : scriptedAgyAgent(model, KEPT_REVIEW_WORK, [AGY_LIMIT_EVENT]);
      },
    });
    expect(result.results.at(0)?.outcome).toBe("paused");
    expect(observedCutoff).toBe(true);
    expect(models).toEqual(
      reason === "low quota"
        ? ["claude-sonnet-5-5-medium"]
        : ["claude-sonnet-5-5-medium", "gemini-4-neon-high"],
    );
    const failed = runRecords().filter((entry) => entry.outcome === "failed");
    const firstReset = "2026-12-15T15:43:33.000Z";
    expect(failed.at(0)).toMatchObject({ failure: { resetsAt: firstReset } });
    const paused = ticketRecords().at(-1);
    expect(paused).toMatchObject({
      failure: { resetsAt: reason === "low quota" ? EARLIER_RESET : firstReset },
    });
    if (reason === "a second limit hit") {
      expect(failed.at(1)).toMatchObject({ failure: { resetsAt: "2026-12-15T16:00:00.000Z" } });
      expect(paused).toMatchObject({ failure: { limit: "5-hour third-party" } });
      expect(paused?.failure?.message).toMatch(
        /claude-sonnet-5-5-medium: limit reached.*gemini-4-neon-high: limit reached/,
      );
    }
    if (reason === "low quota") {
      expect(paused).toMatchObject({ lowLimit: { resetsAt: EARLIER_RESET } });
      expect(paused?.lowLimit?.reason).toContain(
        "Gemini Models: Five Hour Limit Remaining is at 2%",
      );
    }
    expect(git(dir, "log", "--format=%s", `main..${B1}`)).toBe("kept\nwork");
    expect(worktreeList()).toHaveLength(1);
  },
);

describe("non-pausing failures on a limit or later role", () => {
  it("fails and removes the branch when the first role hits a limit, even after committing, so the next attempt starts over", async () => {
    writeConfig({
      providers: [{ name: "antigravity", agents: { implementer: { secondModel: false } } }],
    });
    const { requests, publisher } = fakePublisher();

    const first = await run({
      cwd: dir,
      dryRun: false,
      providerRefusal: () => undefined,
      now: () => NOW,
      readQuota: () => agyQuota(0.9, 0.9),
      log: noop,
      warn: noop,
      agent: () =>
        scriptedAgyAgent(
          "claude-sonnet-5-5-medium",
          "echo partial > partial.txt && git add partial.txt && git commit -qm partial",
          [AGY_LIMIT_EVENT],
        ),
      sandbox: noSandbox(),
      publisher,
    });

    expect(first.results.map((r) => [r.ticket.id, r.outcome])).toEqual([["f/01", "failed"]]);
    expect(branchList()).toEqual(["main"]);
    expect(worktreeList()).toHaveLength(1);
    expect(ticketRecords().at(-1)?.outcome).toBe("failed");
    expect(git(dir, "log", "--format=%s", "--glob=refs/isengard/failed/*", "^main")).toBe(
      "partial",
    );

    const rolesRun: string[] = [];
    const second = await run({
      cwd: dir,
      dryRun: false,
      providerRefusal: () => undefined,
      now: () => AFTER_RESET,
      readQuota: () => agyQuota(0.9, 0.9, "2026-12-16T00:00:00.000Z", AFTER_RESET.toISOString()),
      log: noop,
      warn: noop,
      agent: (role) => {
        rolesRun.push(role);
        return fakeAgent(role === "implementer" ? markDone(T1) : "true", "antigravity");
      },
      sandbox: noSandbox(),
      publisher,
    });

    expect(rolesRun).toEqual(["implementer", "reviewer"]);
    expect(second.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(requests.map((r) => r.branch)).toEqual([B1]);
  });

  it("ends the ticket as failed (not paused) when the reviewer fails for a non-limit reason", async () => {
    const { requests, publisher } = fakePublisher();
    const result = await run({
      cwd: dir,
      dryRun: false,
      now: () => NOW,
      readQuota: () => claudeQuota(0.9),
      log: noop,
      warn: noop,
      agent: (role) => fakeAgent(role === "implementer" ? markDone(T1) : "echo boom >&2; exit 1"),
      sandbox: noSandbox(),
      publisher,
    });

    expect(result.results.map((r) => [r.ticket.id, r.outcome])).toEqual([["f/01", "failed"]]);
    expect(requests).toHaveLength(0);
    expect(ticketRecords().at(-1)?.outcome).toBe("failed");
    expect(ticketRecords().at(-1)?.pause).toBeUndefined();
  });
});

describe("continuing a paused ticket", () => {
  it("skips before the reset, continues with --ignore-quota or after reset running only remaining roles in a new session, and opens the PR", async () => {
    const { requests, publisher } = fakePublisher();
    let reads = 0;

    // Implementer runs, reviewer is paused by low quota.
    const paused = await run({
      cwd: dir,
      dryRun: false,
      now: () => NOW,
      readQuota: () => {
        reads++;
        return reads <= 2 ? claudeQuota(0.8) : claudeQuota(0.05);
      },
      log: noop,
      warn: noop,
      agent: () => fakeAgent(markDone(T1)),
      sandbox: noSandbox(),
      publisher,
    });
    expect(paused.results.map((r) => r.outcome)).toEqual(["paused"]);

    // Before reset: `isengard run` skips the paused ticket with the reason.
    const beforeReset = await run({
      cwd: dir,
      dryRun: false,
      now: () => new Date("2026-12-15T16:00:00.000Z"),
      readQuota: () => claudeQuota(0.05),
      log: noop,
      warn: noop,
      agent: () => fakeAgent("exit 1"),
      sandbox: noSandbox(),
      publisher,
    });
    expect(beforeReset.results).toEqual([]);
    expect(beforeReset.skipped[0]?.reason).toBe(
      `claude-code's 5-hour is at 5% (minimum 10%), resets ${formatLocalDateTime(RESET)}`,
    );

    // After reset: continues with only the reviewer, normal instructions, new session, even with 0 reviewer commits.
    const rolesRun: string[] = [];
    const prompts: string[] = [];
    const continued = await run({
      cwd: dir,
      dryRun: false,
      now: () => AFTER_RESET,
      readQuota: () => claudeQuota(0.9, "2026-12-16T00:00:00.000Z", AFTER_RESET.toISOString()),
      log: noop,
      warn: noop,
      agent: (role) => {
        rolesRun.push(role);
        return fakeAgent("true", "claude-code", (p) => prompts.push(p));
      },
      sandbox: noSandbox(),
      publisher,
    });

    expect(rolesRun).toEqual(["reviewer"]);
    expect(prompts[0]).toContain("# Role: reviewer");
    expect(continued.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(requests.map((r) => r.branch)).toEqual([B1]);
    expect(runRecords().at(-1)).toMatchObject({ role: "reviewer", start: "new" });
  });
});

function reviewerWithReport(provider = "claude-code", waitsForCheck = false): AgentProvider {
  const report: ReviewReport = {
    verdict: "ready",
    requirements: [
      waitsForCheck
        ? {
            criterion: 1,
            text: "Project checks pass",
            checked: false,
            waitsForCheck: true,
            how: "left for the configured check",
          }
        : { criterion: 1, text: "First", checked: true, how: "read the code" },
    ],
    triedOn: "a throwaway project",
    fixed: [],
    privateDetails: "none",
  };
  return {
    ...fakeAgent(
      `printf '%s\\n' '<review-report>${JSON.stringify(report)}</review-report>'`,
      provider,
    ),
    parseStreamLine: (line) => [{ type: "text", text: line }],
  };
}

function checkedTicket(publisher: Publisher) {
  return { cwd: dir, dryRun: false, log: noop, warn: noop, sandbox: noSandbox(), publisher };
}

async function pauseBeforeCheckFixUp(publisher: Publisher, reviewer: AgentProvider) {
  let low = false;
  const result = await run({
    ...checkedTicket(publisher),
    now: () => NOW,
    readQuota: () => claudeQuota(low ? 0.05 : 0.8),
    agent: (role) => {
      if (role === "implementer") return fakeAgent(markDone(T1));
      low = true;
      return reviewer;
    },
  });
  expect(result.results.map((r) => r.outcome)).toEqual(["paused"]);
  expect(ticketRecords().at(-1)?.pause).toMatchObject({ role: "reviewer", checkFixUp: true });
}

async function continueCheckFixUp(publisher: Publisher) {
  const result = await run({
    ...checkedTicket(publisher),
    now: () => AFTER_RESET,
    ignoreQuota: true,
    agent: (role) => {
      expect(role).toBe("reviewer");
      return fakeAgent(
        "touch checked.txt && git add checked.txt && git commit -qm 'fix the check'",
      );
    },
  });
  expect(result.results.map((r) => r.outcome)).toEqual(["done"]);
  expect(runRecords().at(-1)).toMatchObject({ checkFixUp: true, report: null });
}

describe("the reviewer's report across a pause before the check fix-up", () => {
  it.each([
    {
      waitsForCheck: true,
      requirement:
        "- ✅ Project checks pass: *left for the configured check* (Isengard's check passed)",
    },
    { waitsForCheck: false, requirement: "- ✅ First: *read the code*" },
  ])(
    "uses the stored report when the check fix-up gives none (waitsForCheck: $waitsForCheck)",
    async ({ waitsForCheck, requirement }) => {
      writeConfig({ check: ["test -f checked.txt"], retro: false });
      const { requests, publisher } = fakePublisher();
      await pauseBeforeCheckFixUp(publisher, reviewerWithReport("claude-code", waitsForCheck));
      expect(requests).toEqual([]);
      const reviewed = git(dir, "rev-parse", B1);
      const shortReviewed = git(dir, "rev-parse", "--short", reviewed);
      expect(runRecords().at(-1)?.report?.commit).toBe(reviewed);
      expect(runRecords().at(-1)?.report?.requirements.at(0)?.waitsForCheck).toBe(
        waitsForCheck ? true : undefined,
      );

      await continueCheckFixUp(publisher);
      const fixed = git(dir, "rev-parse", "--short", B1);
      const body = requests.at(0)?.body;
      expect(body).toMatch(/^\*\*Ready for you\*\*/);
      expect(body).toContain(requirement);
      expect(body).toContain(`*Written by the reviewer at \`${shortReviewed}\`.*`);
      expect(body).toContain(`Commits after the review: \`${fixed}\` fix the check.`);
    },
  );

  it.each(["finished pipeline", "retry of a kept branch"])(
    "ignores an earlier report after a %s",
    async (ending) => {
      writeConfig({ retro: false });
      const { requests, publisher } = fakePublisher();
      const publishFails = ending === "retry of a kept branch";
      const first = await run({
        ...checkedTicket(
          publishFails
            ? {
                ...publisher,
                openPullRequest: () => Promise.reject(new Error("could not open pull request")),
              }
            : publisher,
        ),
        ignoreQuota: true,
        agent: (role) => (role === "implementer" ? fakeAgent(markDone(T1)) : reviewerWithReport()),
      });
      expect(first.results.map((r) => r.outcome)).toEqual([publishFails ? "failed" : "done"]);
      const old = git(dir, "rev-parse", B1);
      expect(runRecords().at(-1)?.report?.commit).toBe(old);
      if (publishFails) {
        retry({ cwd: dir, ticket: "f/01", log: noop });
        expect(branchList()).not.toContain(B1);
      } else {
        git(dir, "push", "-q", "origin", "--delete", B1);
        git(dir, "branch", "-D", B1);
      }

      // Keep the old reviewed commit in the new branch's ancestry to exercise the record boundary.
      git(dir, "merge", "--ff-only", old);
      writeFileSync(join(dir, T1), ticketText("First"));
      writeFileSync(
        join(dir, ".isengard/config.json"),
        JSON.stringify({
          check: ["test -f checked.txt"],
          retro: false,
        }),
      );
      git(dir, "add", "--", T1, ".isengard/config.json");
      git(dir, "commit", "-qm", "start a new attempt");
      git(dir, "push", "-q", "origin", "main");
      await pauseBeforeCheckFixUp(publisher, fakeAgent("true"));
      await continueCheckFixUp(publisher);
      expect(requests.at(-1)?.body.split("\n").at(0)).toBe(NO_REVIEW_REPORT);
    },
  );
});

describe("the reviewer's report when the check fix-up hits a limit", () => {
  it("keeps the previous report when the fix-up committed enough for the recheck to pass", async () => {
    writeConfig({
      check: ["test -f checked.txt"],
      retro: false,
      providers: [{ name: "antigravity", agents: { reviewer: { secondModel: false } } }],
    });
    const { requests, publisher } = fakePublisher();
    const options = {
      ...checkedTicket(publisher),
      providerRefusal: () => undefined,
      ignoreQuota: true,
    };
    const reviewers = [
      reviewerWithReport("antigravity"),
      scriptedAgyAgent(
        "claude-sonnet-5-5-medium",
        "touch checked.txt && git add checked.txt && git commit -qm 'fix the check'",
        [AGY_LIMIT_EVENT],
      ),
    ];
    const paused = await run({
      ...options,
      now: () => NOW,
      agent: (role) => {
        if (role === "implementer") return fakeAgent(markDone(T1), "antigravity");
        const reviewer = reviewers.shift();
        if (!reviewer) throw new Error("unexpected reviewer run");
        return reviewer;
      },
    });
    expect(paused.results.map((r) => r.outcome)).toEqual(["paused"]);
    expect(ticketRecords().at(-1)?.pause).toMatchObject({ role: "reviewer", checkFixUp: true });
    expect(runRecords().at(-1)).toMatchObject({ outcome: "failed", report: null });
    const runsBeforeContinuation = runRecords();
    expect(requests).toEqual([]);
    const reviewed = git(dir, "rev-parse", "--short", `${B1}^`);
    const fixed = git(dir, "rev-parse", "--short", B1);

    const continued = await run({
      ...options,
      now: () => AFTER_RESET,
      agent: () => {
        throw new Error("the passing recheck should finish without running a role");
      },
    });
    expect(continued.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(runRecords()).toEqual(runsBeforeContinuation);
    expect(requests.at(0)?.body).toContain(`*Written by the reviewer at \`${reviewed}\`.*`);
    expect(requests.at(0)?.body).toContain(`Commits after the review: \`${fixed}\` fix the check.`);
  });
});

describe("continuing a paused ticket with --ignore-quota and single-ticket run", () => {
  it("continues a paused ticket before the reset when --ignore-quota is passed", async () => {
    const { requests, publisher } = fakePublisher();
    let reads = 0;

    await run({
      cwd: dir,
      dryRun: false,
      now: () => NOW,
      readQuota: () => {
        reads++;
        return reads <= 2 ? claudeQuota(0.8) : claudeQuota(0.03);
      },
      log: noop,
      warn: noop,
      agent: () => fakeAgent(markDone(T1)),
      sandbox: noSandbox(),
      publisher,
    });

    const rolesRun: string[] = [];
    await runCommand(["--ignore-quota"], dir, undefined, {
      now: () => new Date("2026-12-15T16:00:00.000Z"),
      readQuota: () => claudeQuota(0.03),
      log: noop,
      warn: noop,
      agent: (role) => {
        rolesRun.push(role);
        return fakeAgent("true");
      },
      sandbox: noSandbox(),
      publisher,
    });

    expect(rolesRun).toEqual(["reviewer"]);
    expect(requests.map((r) => r.branch)).toEqual([B1]);
  });
});

describe("continuing a paused ticket with `isengard run <ticket>`", () => {
  it("refuses `isengard run <ticket>` on a paused ticket before reset and continues it after reset", async () => {
    writeConfig({
      providers: [{ name: "antigravity", agents: { reviewer: { secondModel: false } } }],
    });
    const { requests, publisher } = fakePublisher();

    // Implementer finishes; reviewer hits a limit -> paused.
    await run({
      cwd: dir,
      dryRun: false,
      providerRefusal: () => undefined,
      now: () => NOW,
      readQuota: () => agyQuota(0.9, 0.9),
      log: noop,
      warn: noop,
      agent: (role) =>
        role === "implementer"
          ? fakeAgent(markDone(T1), "antigravity")
          : scriptedAgyAgent("claude-sonnet-5-5-medium", "", [AGY_LIMIT_EVENT]),
      sandbox: noSandbox(),
      publisher,
    });

    // Even when the quota reading is unknown before reset, the recorded limit hit holds it back.
    await expect(
      runCommand(["f/01"], dir, undefined, {
        providerRefusal: () => undefined,
        now: () => new Date(NOW.getTime() + 60_000),
        readQuota: () => ({ provider: "antigravity", limits: [], unknown: "offline" }),
        log: noop,
        warn: noop,
        agent: () => fakeAgent("exit 1", "antigravity"),
        sandbox: noSandbox(),
        publisher,
      }),
    ).rejects.toThrow(/antigravity's 5-hour third-party is at 0%/);

    // After reset, `isengard run f/01` continues from the reviewer.
    const rolesRun: string[] = [];
    await runCommand(["f/01"], dir, undefined, {
      providerRefusal: () => undefined,
      now: () => AFTER_RESET,
      readQuota: () => agyQuota(0.9, 0.9, "2026-12-16T00:00:00.000Z", AFTER_RESET.toISOString()),
      log: noop,
      warn: noop,
      agent: (role) => {
        rolesRun.push(role);
        return fakeAgent("true", "antigravity");
      },
      sandbox: noSandbox(),
      publisher,
    });

    expect(rolesRun).toEqual(["reviewer"]);
    expect(requests.map((r) => r.branch)).toEqual([B1]);
  });
});

describe("continuing a paused ticket: provider choice and human commits", () => {
  it("stays on the paused provider without asking, or falls back to the primary when unlisted", async () => {
    writeConfig({
      providers: [
        { name: "claude-code" },
        { name: "antigravity", agents: { reviewer: { secondModel: false } } },
      ],
    });
    const { requests, publisher } = fakePublisher();
    let reads = 0;

    await run({
      cwd: dir,
      dryRun: false,
      providerFor: { "f/01": "antigravity" },
      providerRefusal: () => undefined,
      now: () => NOW,
      readQuota: () => {
        reads++;
        return reads <= 2 ? agyQuota(0.9, 0.9) : agyQuota(0.04, 0.04);
      },
      log: noop,
      warn: noop,
      agent: () => fakeAgent(markDone(T1), "antigravity"),
      sandbox: noSandbox(),
      publisher,
    });

    const unaskedTerminal: Terminal = {
      print: noop,
      ask: () => Promise.reject(new Error("should not ask for a paused ticket's provider")),
    };
    const seenProviders: string[] = [];

    // First: still listed -> stays on antigravity without asking, hits limit again to pause a second time.
    const secondPause = await run({
      cwd: dir,
      dryRun: false,
      terminal: unaskedTerminal,
      providerRefusal: () => undefined,
      now: () => AFTER_RESET,
      readQuota: () => agyQuota(0.9, 0.9, "2026-12-16T00:00:00.000Z", AFTER_RESET.toISOString()),
      log: noop,
      warn: noop,
      agent: (_role, settings) => {
        seenProviders.push(settings.provider);
        return scriptedAgyAgent("claude-sonnet-5-5-medium", "", [AGY_LIMIT_EVENT]);
      },
      sandbox: noSandbox(),
      publisher,
    });
    expect(seenProviders).toEqual(["antigravity"]);
    expect(secondPause.results.map((r) => r.outcome)).toEqual(["paused"]);

    // Now remove antigravity from the project's listed providers -> falls back to primary (claude-code).
    writeConfig({ providers: [{ name: "claude-code" }] });
    const later = new Date("2026-12-15T22:00:00.000Z");
    const continued = await run({
      cwd: dir,
      dryRun: false,
      now: () => later,
      readQuota: () => claudeQuota(0.9, "2026-12-16T05:00:00.000Z", later.toISOString()),
      log: noop,
      warn: noop,
      agent: (_role, settings) => {
        seenProviders.push(settings.provider);
        return fakeAgent("true", settings.provider);
      },
      sandbox: noSandbox(),
      publisher,
    });
    expect(seenProviders).toEqual(["antigravity", "claude-code"]);
    expect(continued.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(requests.map((r) => r.branch)).toEqual([B1]);
  });
});

describe("continuing a paused ticket with human commits", () => {
  it("keeps commits added by a human to the paused branch and includes them in the pull request", async () => {
    const { requests, publisher } = fakePublisher();
    let reads = 0;

    await run({
      cwd: dir,
      dryRun: false,
      now: () => NOW,
      readQuota: () => {
        reads++;
        return reads <= 2 ? claudeQuota(0.8) : claudeQuota(0.05);
      },
      log: noop,
      warn: noop,
      agent: () => fakeAgent(markDone(T1)),
      sandbox: noSandbox(),
      publisher,
    });

    // Human adds a commit on the paused branch.
    git(dir, "checkout", "-q", B1);
    writeFileSync(join(dir, "human.txt"), "added by human\n");
    git(dir, "add", "human.txt");
    git(dir, "commit", "-qm", "human tweak");
    const humanSha = git(dir, "rev-parse", "HEAD");
    git(dir, "checkout", "-q", "main");

    const continued = await run({
      cwd: dir,
      dryRun: false,
      now: () => AFTER_RESET,
      readQuota: () => claudeQuota(0.9, "2026-12-16T00:00:00.000Z", AFTER_RESET.toISOString()),
      log: noop,
      warn: noop,
      agent: () => fakeAgent("test -f human.txt"),
      sandbox: noSandbox(),
      publisher,
    });

    expect(continued.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(requests.map((r) => r.branch)).toEqual([B1]);
    expect(git(dir, "rev-list", `origin/${B1}`)).toContain(humanSha);
  });
});

describe("paused tickets with answered Questions", () => {
  it("pauses when a run resuming after an answer hits a limit and continues as a resume after that answer", async () => {
    writeConfig({ providers: [{ name: "antigravity" }] });
    const { requests, publisher } = fakePublisher();

    // Implementer asks Question 1.
    const asked = await run({
      cwd: dir,
      dryRun: false,
      providerRefusal: () => undefined,
      now: () => NOW,
      readQuota: () => agyQuota(0.9, 0.9),
      log: noop,
      warn: noop,
      agent: () => fakeAgent(askQuestion(T1), "antigravity"),
      sandbox: noSandbox(),
      publisher,
    });
    expect(asked.results.map((r) => r.outcome)).toEqual(["asked"]);

    await answer({ cwd: dir, ticket: "f/01", text: "Pick A.", noResume: true, log: noop });

    // Resumed implementer hits a limit -> paused at implementer (preserving Question 1).
    const pausedResume = await run({
      cwd: dir,
      dryRun: false,
      providerRefusal: () => undefined,
      now: () => NOW,
      readQuota: () => agyQuota(0.9, 0.9),
      log: noop,
      warn: noop,
      agent: () => scriptedAgyAgent("claude-sonnet-5-5-medium", "", [AGY_LIMIT_EVENT]),
      sandbox: noSandbox(),
      publisher,
    });
    expect(pausedResume.results.map((r) => r.outcome)).toEqual(["paused"]);
    expect(ticketRecords().at(-1)?.pause).toEqual({
      role: "implementer",
      provider: "antigravity",
      question: 1,
    });
    expect(branchList()).toContain(B1);

    // After reset: continues at implementer as a resume after Question 1 (receives answer prompt), then reviewer.
    const rolesRun: string[] = [];
    const prompts: string[] = [];
    const resumed = await run({
      cwd: dir,
      dryRun: false,
      providerRefusal: () => undefined,
      now: () => AFTER_RESET,
      readQuota: () => agyQuota(0.9, 0.9, "2026-12-16T00:00:00.000Z", AFTER_RESET.toISOString()),
      log: noop,
      warn: noop,
      agent: (role) => {
        rolesRun.push(role);
        return fakeAgent(role === "implementer" ? markDone(T1) : "true", "antigravity", (p) =>
          prompts.push(p),
        );
      },
      sandbox: noSandbox(),
      publisher,
    });

    expect(rolesRun).toEqual(["implementer", "reviewer"]);
    expect(prompts[0]).toContain("Question 1");
    expect(resumed.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(requests.map((r) => r.branch)).toEqual([B1]);
  });
});

describe("pause precedence over an older answered Question", () => {
  it("gives a pause precedence over an older answered Question on the same branch", async () => {
    const { requests, publisher } = fakePublisher();

    // Implementer asks Question 1.
    await run({
      cwd: dir,
      dryRun: false,
      now: () => NOW,
      readQuota: () => claudeQuota(0.9),
      log: noop,
      warn: noop,
      agent: () => fakeAgent(askQuestion(T1)),
      sandbox: noSandbox(),
      publisher,
    });
    await answer({ cwd: dir, ticket: "f/01", text: "Use B.", noResume: true, log: noop });

    // Resumed implementer commits work WITHOUT changing status (so the answered Question still looks ready on branch),
    // then reviewer pauses due to low quota.
    let reads = 0;
    const pausedAtReviewer = await run({
      cwd: dir,
      dryRun: false,
      now: () => NOW,
      readQuota: () => {
        reads++;
        return reads === 1 ? claudeQuota(0.9) : claudeQuota(0.02);
      },
      log: noop,
      warn: noop,
      agent: () => fakeAgent("echo impl > impl.txt && git add impl.txt && git commit -qm impl"),
      sandbox: noSandbox(),
      publisher,
    });
    expect(pausedAtReviewer.results.map((r) => r.outcome)).toEqual(["paused"]);
    expect(ticketRecords().at(-1)?.pause).toEqual({ role: "reviewer", provider: "claude-code" });

    // Next run after reset continues at reviewer with normal instructions, NOT back to implementer.
    const rolesRun: string[] = [];
    const prompts: string[] = [];
    const continued = await run({
      cwd: dir,
      dryRun: false,
      now: () => AFTER_RESET,
      readQuota: () => claudeQuota(0.9, "2026-12-16T00:00:00.000Z", AFTER_RESET.toISOString()),
      log: noop,
      warn: noop,
      agent: (role) => {
        rolesRun.push(role);
        return fakeAgent(markDone(T1), "claude-code", (p) => prompts.push(p));
      },
      sandbox: noSandbox(),
      publisher,
    });

    expect(rolesRun).toEqual(["reviewer"]);
    expect(prompts[0]).toContain("# Role: reviewer");
    expect(prompts[0]).not.toContain("Question 1");
    expect(continued.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(requests.map((r) => r.branch)).toEqual([B1]);
  });
});

describe("paused tickets with open pull requests, deleted branches, and watch", () => {
  it("leaves a paused ticket alone as awaiting review when an open pull request exists, and skips when lookup fails", async () => {
    let reads = 0;
    await run({
      cwd: dir,
      dryRun: false,
      now: () => NOW,
      readQuota: () => {
        reads++;
        return reads <= 2 ? claudeQuota(0.8) : claudeQuota(0.05);
      },
      log: noop,
      warn: noop,
      agent: () => fakeAgent(markDone(T1)),
      sandbox: noSandbox(),
      publisher: fakePublisher().publisher,
    });

    // Open PR exists on the paused branch -> left alone as awaiting review.
    let agentCalls = 0;
    const withPr = fakePublisher(() =>
      Promise.resolve({
        number: 42,
        url: "https://example.test/pull/42",
        head: git(dir, "rev-parse", B1),
        draft: false,
        checks: [],
      }),
    );
    const skippedPr = await run({
      cwd: dir,
      dryRun: false,
      now: () => AFTER_RESET,
      readQuota: () => claudeQuota(0.9, "2026-12-16T00:00:00.000Z", AFTER_RESET.toISOString()),
      log: noop,
      warn: noop,
      agent: () => {
        agentCalls++;
        return fakeAgent("true");
      },
      sandbox: noSandbox(),
      publisher: withPr.publisher,
    });
    expect(agentCalls).toBe(0);
    expect(withPr.lookups()).toBe(1);
    expect(skippedPr.results).toEqual([]);
    expect(skippedPr.skipped[0]?.reason).toContain("open pull request");
    expect(skippedPr.skipped[0]?.reason).toContain("awaiting review");

    // PR lookup fails -> skipped with that reason.
    const failingPr = fakePublisher(() => Promise.reject(new Error("gh auth required")));
    const skippedErr = await run({
      cwd: dir,
      dryRun: false,
      now: () => AFTER_RESET,
      readQuota: () => claudeQuota(0.9, "2026-12-16T00:00:00.000Z", AFTER_RESET.toISOString()),
      log: noop,
      warn: noop,
      agent: () => {
        agentCalls++;
        return fakeAgent("true");
      },
      sandbox: noSandbox(),
      publisher: failingPr.publisher,
    });
    expect(agentCalls).toBe(0);
    expect(skippedErr.results).toEqual([]);
    expect(skippedErr.skipped[0]?.reason).toContain("gh auth required");
  });
});

describe("paused tickets with a deleted branch or under a watch", () => {
  it("starts from the first role when the paused branch is gone", async () => {
    const { requests, publisher } = fakePublisher();
    let reads = 0;

    await run({
      cwd: dir,
      dryRun: false,
      now: () => NOW,
      readQuota: () => {
        reads++;
        return reads <= 2 ? claudeQuota(0.8) : claudeQuota(0.05);
      },
      log: noop,
      warn: noop,
      agent: () => fakeAgent(markDone(T1)),
      sandbox: noSandbox(),
      publisher,
    });

    git(dir, "branch", "-D", B1);

    const rolesRun: string[] = [];
    const fresh = await run({
      cwd: dir,
      dryRun: false,
      now: () => AFTER_RESET,
      readQuota: () => claudeQuota(0.9, "2026-12-16T00:00:00.000Z", AFTER_RESET.toISOString()),
      log: noop,
      warn: noop,
      agent: (role) => {
        rolesRun.push(role);
        return fakeAgent(role === "implementer" ? markDone(T1) : "true");
      },
      sandbox: noSandbox(),
      publisher,
    });

    expect(rolesRun).toEqual(["implementer", "reviewer"]);
    expect(fresh.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(requests.map((r) => r.branch)).toEqual([B1]);
  });
});

describe("paused tickets under a watch: known reset time", () => {
  it("waits before the recorded reset time and continues from the paused role after the reset", async () => {
    const { requests, publisher } = fakePublisher();
    let reads = 0;

    await run({
      cwd: dir,
      dryRun: false,
      now: () => NOW,
      readQuota: () => {
        reads++;
        return reads <= 2 ? claudeQuota(0.8) : claudeQuota(0.05);
      },
      log: noop,
      warn: noop,
      agent: () => fakeAgent(markDone(T1)),
      sandbox: noSandbox(),
      publisher,
    });

    let watchRuns = 0;
    const beforeReset = await watch({
      cwd: dir,
      maxChecks: 1,
      now: () => NOW,
      readQuota: () => claudeQuota(0.9, "2026-12-16T00:00:00.000Z", NOW.toISOString()),
      log: noop,
      warn: noop,
      agent: () => {
        watchRuns++;
        return fakeAgent("true");
      },
      sandbox: noSandbox(),
      publisher,
    });
    expect(watchRuns).toBe(0);
    expect(beforeReset.sessions).toEqual([]);

    const rolesRun: string[] = [];
    const afterReset = await watch({
      cwd: dir,
      maxChecks: 1,
      now: () => AFTER_RESET,
      readQuota: () => claudeQuota(0.9, "2026-12-16T00:00:00.000Z", AFTER_RESET.toISOString()),
      log: noop,
      warn: noop,
      agent: (role) => {
        rolesRun.push(role);
        return fakeAgent("true");
      },
      sandbox: noSandbox(),
      publisher,
    });
    expect(rolesRun).toEqual(["reviewer"]);
    expect(afterReset.sessions[0]?.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(requests.map((r) => r.branch)).toEqual([B1]);
  });
});

describe("paused tickets under a watch: unknown reset time", () => {
  it("leaves a paused ticket with no known reset time alone until `isengard retry` is run", async () => {
    const { requests, publisher } = fakePublisher();
    let reads = 0;

    await run({
      cwd: dir,
      dryRun: false,
      now: () => NOW,
      readQuota: () => {
        reads++;
        return reads <= 2 ? claudeQuota(0.8) : claudeQuota(0.05, null);
      },
      log: noop,
      warn: noop,
      agent: () => fakeAgent(markDone(T1)),
      sandbox: noSandbox(),
      publisher,
    });

    let watchRuns = 0;
    const firstWatch = await watch({
      cwd: dir,
      maxChecks: 1,
      now: () => AFTER_RESET,
      readQuota: () => claudeQuota(0.9, "2026-12-16T00:00:00.000Z", AFTER_RESET.toISOString()),
      log: noop,
      warn: noop,
      agent: () => {
        watchRuns++;
        return fakeAgent("true");
      },
      sandbox: noSandbox(),
      publisher,
    });
    expect(watchRuns).toBe(0);
    expect(firstWatch.sessions).toEqual([]);

    retry({ cwd: dir, ticket: "f/01", log: noop });

    const rolesRun: string[] = [];
    const afterRetry = await watch({
      cwd: dir,
      maxChecks: 1,
      now: () => AFTER_RESET,
      readQuota: () => claudeQuota(0.9, "2026-12-16T00:00:00.000Z", AFTER_RESET.toISOString()),
      log: noop,
      warn: noop,
      agent: (role) => {
        rolesRun.push(role);
        return fakeAgent("true");
      },
      sandbox: noSandbox(),
      publisher,
    });
    expect(rolesRun).toEqual(["reviewer"]);
    expect(afterRetry.sessions[0]?.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(requests.map((r) => r.branch)).toEqual([B1]);
  });
});
