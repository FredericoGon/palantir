import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeCode, codex, type AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chooseModelBeforeRun } from "../src/adapters/quota-check.ts";
import { CLAIM_FILE } from "../src/adapters/claim-files.ts";
import { codexHoldHolder } from "../src/adapters/codex-hold.ts";
import type { QuotaReader } from "../src/adapters/run-failure.ts";
import { answer } from "../src/answer.ts";
import { antigravity } from "../src/antigravity.ts";
import { CODEX_DEFAULT_MODEL } from "../src/core/codex.ts";
import { formatLocalDateTime } from "../src/core/quota.ts";
import type { PullRequestOpener, PullRequestRequest } from "../src/publisher.ts";
import type { ProviderQuota } from "../src/quota.ts";
import {
  appendRecord,
  RECORD_SCHEMA_VERSION,
  RECORDS_DIR,
  RECORDS_FILE,
  UNKNOWN_TOKENS,
} from "../src/records.ts";
import { RunCommandError, runCommand } from "../src/run-command.ts";
import { run, type RunOptions } from "../src/session.ts";
import { readStatus } from "../src/status.ts";
import { watch } from "../src/watch.ts";
import { restoreCodexPath, signInCodexForTest } from "./codex-hold-fixture.ts";
import { fakeCodexAppServer, trialReadAt, trialReply } from "./codex-quota-fixture.ts";

let dir: string;
let remote: string;
let scratch: string;
let streamSeq = 0;

const T1 = ".scratch/f/issues/01-a.md";
const T2 = ".scratch/f/issues/02-b.md";
const B1 = "sandcastle/f/01-a";
const B2 = "sandcastle/f/02-b";
const NOW = new Date("2026-12-15T15:00:00.000Z");
const RESET_EARLY = "2026-12-15T18:30:00.000Z";
const RESET_LATE = "2026-12-20T21:00:00.000Z";
const noop = (): void => undefined;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const ticketText = (title: string, blockedBy = "None", status = "ready-for-agent") =>
  `# ${title}\n\n**Blocked by:** ${blockedBy}\n\n**Status:** ${status}\n`;

const markDone = (path: string) =>
  `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** done/' ${path} && git add -A && git commit -qm work`;

const writeConfig = (config: unknown) => {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify(config));
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "config");
  git(dir, "push", "-q", "origin", "main");
};

const addTicket = (path: string, title: string, blockedBy = "None") => {
  writeFileSync(join(dir, path), ticketText(title, blockedBy));
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", `add ${title}`);
  git(dir, "push", "-q", "origin", "main");
};

function fakeAgent(script: string, name = "claude-code"): AgentProvider {
  return {
    name,
    env: {},
    captureSessions: false,
    buildPrintCommand: () => ({ command: `sh -c '${script.replaceAll("'", "'\\''")}'` }),
    parseStreamLine: () => [],
  };
}

function failingStreamAgent(base: AgentProvider, lines: readonly string[]): AgentProvider {
  const file = join(scratch, `stream-${String(streamSeq++)}`);
  writeFileSync(file, `${lines.join("\n")}\n`);
  return {
    ...base,
    env: {},
    captureSessions: false,
    buildPrintCommand: () => ({ command: `sh -c 'cat "${file}"'` }),
  };
}

function fakePublisher() {
  const requests: PullRequestRequest[] = [];
  const publisher: PullRequestOpener = {
    openPullRequest(request) {
      requests.push(request);
      git(request.cwd, "push", "-u", "origin", request.branch);
      return Promise.resolve(`https://example.test/pull/${String(requests.length)}`);
    },
  };
  return { requests, publisher };
}

const claudeQuota = (
  remaining: number | null,
  resetsAt: string | null = RESET_EARLY,
  readAt = "2026-12-15T14:50:00.000Z",
): ProviderQuota => ({
  provider: "claude-code",
  limits: [{ label: "5-hour", remaining, resetsAt, readAt }],
});

const agyQuota = (
  geminiRemaining: number,
  claudeRemaining: number,
  resetsAt: string | null = RESET_EARLY,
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

const recordsExist = () => existsSync(join(dir, RECORDS_DIR, RECORDS_FILE));

const branchList = () =>
  git(dir, "branch", "--format=%(refname:short)").split("\n").filter(Boolean);

const worktreeList = () =>
  git(dir, "worktree", "list", "--porcelain")
    .split("\n")
    .filter((l) => l.startsWith("worktree "));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-qchk-"));
  remote = mkdtempSync(join(tmpdir(), "isengard-qchk-remote-"));
  scratch = mkdtempSync(join(tmpdir(), "isengard-qchk-scratch-"));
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
  restoreCodexPath();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
  rmSync(remote, { recursive: true, force: true });
  rmSync(scratch, { recursive: true, force: true });
});

describe("isengard run: skipping when quota is low", () => {
  it("skips a ticket with low quota using the spec wording, leaving no branch, worktree or record, and shows it in summary and live status", async () => {
    const { requests, publisher } = fakePublisher();
    const logs: string[] = [];
    let agentCalls = 0;

    const result = await run({
      cwd: dir,
      dryRun: false,
      now: () => NOW,
      readQuota: () => claudeQuota(0.05),
      log: (l) => logs.push(l),
      warn: (l) => logs.push(l),
      agent: () => {
        agentCalls++;
        return fakeAgent(markDone(T1));
      },
      sandbox: noSandbox(),
      publisher,
    });

    const expectedReason = `claude-code's 5-hour is at 5% (minimum 10%), resets ${formatLocalDateTime(RESET_EARLY)}`;
    expect(agentCalls).toBe(0);
    expect(requests).toHaveLength(0);
    expect(result.results).toEqual([]);
    expect(result.skipped).toEqual([expect.objectContaining({ reason: expectedReason })]);
    expect(branchList()).toEqual(["main"]);
    expect(worktreeList()).toHaveLength(1);
    expect(recordsExist()).toBe(false);
    expect(logs.join("\n")).toContain(`Skipping ${T1}: ${expectedReason}`);
    expect(logs.join("\n")).toContain(`Skipped:\n  ${T1}: ${expectedReason}`);
    expect(readStatus(dir)).toMatchObject({
      state: "ended",
      queue: [],
      finished: [],
      skipped: [{ ticket: "f/01", path: T1, title: "First", reason: expectedReason }],
    });
  });

  it("checks each remaining ticket and runs one whose provider has enough left", async () => {
    addTicket(T2, "Second");
    writeConfig({ providers: [{ name: "claude-code" }, { name: "antigravity" }] });
    const { requests, publisher } = fakePublisher();
    const checked: string[] = [];

    const result = await run({
      cwd: dir,
      dryRun: false,
      providerFor: { "f/01": "claude-code", "f/02": "antigravity" },
      providerRefusal: () => undefined,
      now: () => NOW,
      readQuota: (provider) => {
        checked.push(provider);
        return provider === "claude-code" ? claudeQuota(0.04) : agyQuota(0.8, 0.8);
      },
      log: noop,
      warn: noop,
      agent: (role, settings) =>
        fakeAgent(role === "implementer" ? markDone(T2) : "true", settings.provider),
      sandbox: noSandbox(),
      publisher,
    });

    expect(checked).toEqual([
      "claude-code",
      "antigravity",
      "claude-code",
      "antigravity",
      "antigravity",
    ]);
    expect(result.skipped.map((s) => s.ticket.id)).toEqual(["f/01"]);
    expect(result.results.map((r) => [r.ticket.id, r.outcome])).toEqual([["f/02", "done"]]);
    expect(requests.map((r) => r.branch)).toEqual([B2]);
    expect(branchList()).not.toContain(B1);
    expect(readStatus(dir)?.skipped.map((s) => s.ticket)).toEqual(["f/01"]);
    expect(readStatus(dir)?.finished.map((f) => f.ticket)).toEqual(["f/02"]);
  });
});

describe("isengard run: re-reading quota, single ticket, and multiple low limits", () => {
  it("reads the quota again before each ticket and does not replace a skipped ticket when maxTickets is set", async () => {
    addTicket(T2, "Second");
    addTicket(".scratch/f/issues/03-c.md", "Third");
    const { requests, publisher } = fakePublisher();
    let reads = 0;

    const result = await run({
      cwd: dir,
      dryRun: false,
      maxTickets: 2,
      now: () => NOW,
      readQuota: () => {
        reads++;
        return reads <= 3 ? claudeQuota(0.5) : claudeQuota(0.03);
      },
      log: noop,
      warn: noop,
      agent: (role) => fakeAgent(role === "implementer" ? markDone(T1) : "true"),
      sandbox: noSandbox(),
      publisher,
    });

    expect(reads).toBe(4);
    expect(result.results.map((r) => r.ticket.id)).toEqual(["f/01"]);
    expect(requests.map((r) => r.branch)).toEqual([B1]);
    expect(result.skipped.map((s) => [s.ticket.id, s.reason])).toEqual([
      ["f/03", "maximum of 2 tickets per session reached"],
      ["f/02", expect.stringContaining("claude-code's 5-hour is at 3%")],
    ]);
  });

  it("refuses `isengard run <ticket>` with the reason and exits 1, leaving no branch, worktree or record", async () => {
    const expectedReason = `claude-code's 5-hour is at 2% (minimum 10%), resets ${formatLocalDateTime(RESET_EARLY)}`;
    let caught: unknown;
    try {
      await runCommand(["f/01"], dir, undefined, {
        now: () => NOW,
        readQuota: () => claudeQuota(0.02),
        log: noop,
        warn: noop,
        agent: () => fakeAgent(markDone(T1)),
        sandbox: noSandbox(),
        publisher: fakePublisher().publisher,
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(RunCommandError);
    expect(caught).toMatchObject({ code: 1, message: expectedReason });
    expect(branchList()).toEqual(["main"]);
    expect(worktreeList()).toHaveLength(1);
    expect(recordsExist()).toBe(false);
  });

  it("reports the latest-resetting low limit, or reset time unknown if any low limit has none", async () => {
    const runWithLimits = (limits: ProviderQuota["limits"]) =>
      run({
        cwd: dir,
        dryRun: false,
        now: () => NOW,
        readQuota: () => ({ provider: "claude-code", limits }),
        log: noop,
        warn: noop,
        agent: () => fakeAgent(markDone(T1)),
        sandbox: noSandbox(),
        publisher: fakePublisher().publisher,
      });

    const r1 = await runWithLimits([
      { label: "5-hour", remaining: 0.01, resetsAt: RESET_EARLY, readAt: NOW.toISOString() },
      { label: "7-day", remaining: 0.08, resetsAt: RESET_LATE, readAt: NOW.toISOString() },
    ]);
    expect(r1.skipped[0]?.reason).toBe(
      `claude-code's 7-day is at 8% (minimum 10%), resets ${formatLocalDateTime(RESET_LATE)}`,
    );

    const r2 = await runWithLimits([
      { label: "5-hour", remaining: 0.01, resetsAt: RESET_LATE, readAt: NOW.toISOString() },
      { label: "7-day", remaining: 0.08, resetsAt: null, readAt: NOW.toISOString() },
    ]);
    expect(r2.skipped[0]?.reason).toBe(
      "claude-code's 7-day is at 8% (minimum 10%), reset time unknown",
    );
  });
});

describe("isengard run: Codex quota", () => {
  it("skips before starting, pauses before the reviewer, and continues on Codex after reset", async () => {
    configureCodex(90);
    const trace = fakeCodexAppServer(trialReply);
    const { requests, publisher } = fakePublisher();
    const roles: string[] = [];
    const options: RunOptions = {
      ...codexRunOptions(publisher),
      provider: "codex",
      agent: (role, settings) => {
        roles.push(`${settings.provider}/${role}`);
        if (role === "implementer") fakeCodexAppServer(trialReply);
        return fakeAgent(role === "implementer" ? markDone(T1) : "true", settings.provider);
      },
    };

    const skipped = await run(options);
    expect(skipped.results).toEqual([]);
    expect(skipped.skipped.at(0)?.reason).toContain("codex's 5-hour is at 83% (minimum 90%)");
    expect(roles).toEqual([]);
    expect(branchList()).not.toContain(B1);
    expect(codexHoldHolder()).toBeUndefined();

    fakeCodexAppServer(trialReply, "unusable");
    const paused = await run(options);
    const result = paused.results.at(0);
    const reset = "2026-12-24T18:50:32.000Z";
    expect(result).toMatchObject({
      outcome: "paused",
      pause: { role: "reviewer", provider: "codex" },
      lowLimit: { limit: "5-hour", resetsAt: reset },
    });
    expect(roles).toEqual(["codex/implementer"]);
    expect(requests).toEqual([]);
    expect(codexHoldHolder()).toBeUndefined();
    expect(worktreeList()).toHaveLength(1);
    const pausedHead = git(dir, "rev-parse", B1);

    const stillLow = await run(options);
    expect(stillLow.skipped.at(0)?.reason).toContain("codex's 5-hour is at 83%");
    expect(git(dir, "rev-parse", B1)).toBe(pausedHead);

    const retryOptions: RunOptions = {
      ...options,
      provider: "claude-code",
      now: () => new Date(reset),
    };
    const nextReset = Date.parse(reset) / 1000 + 5 * 60 * 60;
    fakeCodexAppServer(codexWindowReply(12, nextReset));
    const belowMinimumAfterReset = await run(retryOptions);
    expect(belowMinimumAfterReset.skipped.at(0)?.reason).toContain("codex's 5-hour is at 88%");
    expect(roles).toEqual(["codex/implementer"]);
    expect(git(dir, "rev-parse", B1)).toBe(pausedHead);
    expect(codexHoldHolder()).toBeUndefined();

    fakeCodexAppServer(codexWindowReply(5, nextReset));
    const continued = await run(retryOptions);
    expect(continued.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(roles).toEqual(["codex/implementer", "codex/reviewer"]);
    expect(requests.map((r) => r.branch)).toEqual([B1]);
    expect(git(dir, "rev-parse", B1)).toBe(pausedHead);
    expect(readFileSync(trace, "utf8").match(/account\/rateLimits\/read/g)).toHaveLength(8);
    expect(codexHoldHolder()).toBeUndefined();
  });

  it.each(["--ignore-quota", "minQuotaPercent: 0"])(
    "does not read Codex quota with %s",
    async (override) => {
      const disabled = override === "minQuotaPercent: 0";
      configureCodex(disabled ? 0 : 90);
      const trace = fakeCodexAppServer(trialReply);
      const { requests, publisher } = fakePublisher();
      const args = disabled ? [] : ["--ignore-quota"];

      await runCommand(["f/01", "--provider", "codex", ...args], dir, undefined, {
        ...codexRunOptions(publisher),
        agent: (role, settings) =>
          fakeAgent(role === "implementer" ? markDone(T1) : "true", settings.provider),
      });

      expect(requests.map((r) => r.branch)).toEqual([B1]);
      expect(existsSync(trace)).toBe(false);
    },
  );
});

function codexWindowReply(usedPercent: number, resetsAt: number): string {
  return JSON.stringify({
    result: { rateLimits: { primary: { usedPercent, resetsAt, windowDurationMins: 300 } } },
  });
}

function configureCodex(minQuotaPercent: number): void {
  vi.stubEnv("ISENGARD_HOME", scratch);
  signInCodexForTest();
  writeConfig({
    sandbox: "bwrap",
    retro: false,
    providers: [{ name: "claude-code" }, { name: "codex" }],
    minQuotaPercent,
  });
}

function codexRunOptions(publisher: PullRequestOpener) {
  return {
    cwd: dir,
    dryRun: false,
    now: () => trialReadAt,
    log: noop,
    warn: noop,
    sandbox: noSandbox(),
    publisher,
  };
}

describe("isengard run: Codex failures", () => {
  it("keeps the provider's error when it contains another provider's limit wording", async () => {
    configureCodex(10);
    const { requests, publisher } = fakePublisher();
    const trace = fakeCodexAppServer(trialReply);
    // Sandcastle parses the generic turn failure. The message exercises the limit classifier.
    const message = "5-hour third-party usage limit reached. Resets in 43m33s.";
    const failedTurn = JSON.stringify({ type: "turn.failed", error: { message } });
    const result = await run({
      ...codexRunOptions(publisher),
      provider: "codex",
      agent: (role) =>
        role === "implementer"
          ? fakeAgent(markDone(T1), "codex")
          : failingStreamAgent(codex(CODEX_DEFAULT_MODEL), [failedTurn]),
    });

    const error = `codex reported an error:\n${message}`;
    expect(result.results.at(0)).toMatchObject({ outcome: "failed", error });
    const failure = { kind: "other", message: error };
    const records = readFileSync(join(dir, RECORDS_DIR, RECORDS_FILE), "utf8")
      .trim()
      .split("\n")
      .map((line): unknown => JSON.parse(line));
    expect(records).toMatchObject([
      { kind: "run", role: "implementer", outcome: "committed" },
      { kind: "run", role: "reviewer", outcome: "failed", failure },
      { kind: "ticket", outcome: "failed", failure },
    ]);
    expect(requests).toEqual([]);
    expect(readFileSync(trace, "utf8").match(/account\/rateLimits\/read/g)).toHaveLength(3);
    expect(codexHoldHolder()).toBeUndefined();
  });
});

describe("isengard run: Antigravity groups, settings, dry-run, and --ignore-quota", () => {
  it("checks only the model's group on Antigravity", async () => {
    writeConfig({
      providers: [
        {
          name: "antigravity",
          agents: {
            implementer: { model: "gemini-4-neon-high" },
            reviewer: { model: "gemini-4-neon-high" },
          },
        },
      ],
    });
    const { requests, publisher } = fakePublisher();

    const result = await run({
      cwd: dir,
      dryRun: false,
      providerRefusal: () => undefined,
      now: () => NOW,
      readQuota: () => agyQuota(0.5, 0),
      log: noop,
      warn: noop,
      agent: (role) => fakeAgent(role === "implementer" ? markDone(T1) : "true", "antigravity"),
      sandbox: noSandbox(),
      publisher,
    });

    expect(result.results.map((r) => [r.ticket.id, r.outcome])).toEqual([["f/01", "done"]]);
    expect(requests.map((r) => r.branch)).toEqual([B1]);
  });

  it("honours minQuotaPercent (0 turns the check off without reading quota)", async () => {
    writeConfig({ minQuotaPercent: 0 });
    const { requests, publisher } = fakePublisher();

    const result = await run({
      cwd: dir,
      dryRun: false,
      now: () => NOW,
      readQuota: () => {
        throw new Error("readQuota should not be called when minQuotaPercent is 0");
      },
      log: noop,
      warn: noop,
      agent: (role) => fakeAgent(role === "implementer" ? markDone(T1) : "true"),
      sandbox: noSandbox(),
      publisher,
    });

    expect(result.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(requests).toHaveLength(1);
  });

  it("does not read the quota on `isengard run --dry-run`", async () => {
    const result = await run({
      cwd: dir,
      dryRun: true,
      now: () => NOW,
      readQuota: () => {
        throw new Error("readQuota should not be called on --dry-run");
      },
      log: noop,
      warn: noop,
    });
    expect(result.ready.map((t) => t.id)).toEqual(["f/01"]);
  });
});

describe("isengard run: --ignore-quota after a limit hit", () => {
  it("starts anyway with `isengard run --ignore-quota`, even when a run has just hit the limit", async () => {
    const agyErr = JSON.stringify({
      event: "result",
      result: { status: "ERROR", error: "5-hour third-party usage limit reached. Resets in 3h." },
    });
    writeConfig({
      providers: [{ name: "antigravity", agents: { implementer: { secondModel: false } } }],
    });
    const { requests, publisher } = fakePublisher();

    await run({
      cwd: dir,
      dryRun: false,
      providerRefusal: () => undefined,
      now: () => NOW,
      readQuota: () => agyQuota(0.9, 0.5),
      log: noop,
      warn: noop,
      agent: () => failingStreamAgent(antigravity("claude-sonnet-5-5-medium"), [agyErr]),
      sandbox: noSandbox(),
      publisher,
    });

    const blocked = await run({
      cwd: dir,
      dryRun: false,
      providerRefusal: () => undefined,
      now: () => new Date(NOW.getTime() + 60_000),
      readQuota: () => ({ provider: "antigravity", limits: [], unknown: "offline" }),
      log: noop,
      warn: noop,
      agent: (role) => fakeAgent(role === "implementer" ? markDone(T1) : "true", "antigravity"),
      sandbox: noSandbox(),
      publisher,
    });
    expect(blocked.results).toEqual([]);
    expect(blocked.skipped[0]?.reason).toContain("antigravity's 5-hour third-party is at 0%");

    await runCommand(["f/01", "--ignore-quota"], dir, undefined, {
      providerRefusal: () => undefined,
      now: () => new Date(NOW.getTime() + 120_000),
      readQuota: () => agyQuota(0, 0),
      log: noop,
      warn: noop,
      agent: (role) => fakeAgent(role === "implementer" ? markDone(T1) : "true", "antigravity"),
      sandbox: noSandbox(),
      publisher,
    });
    expect(requests.map((r) => r.branch)).toEqual([B1]);
  });
});

describe("isengard run: hit limits with a reset time", () => {
  it("counts a hit limit as used up in the same session and later runs until reset, unless a newer reading overrides it", async () => {
    addTicket(T2, "Second");
    const { requests, publisher } = fakePublisher();
    // Built in the shape of fixtures/antigravity/claude-code-limit-event.jsonl — not real refusal output.
    const resetUnix = Math.floor(Date.parse(RESET_EARLY) / 1000);
    const rejectedLine = JSON.stringify({
      type: "rate_limit_event",
      rate_limit_info: { status: "rejected", rateLimitType: "five_hour", resetsAt: resetUnix },
    });
    const errorLine = JSON.stringify({
      type: "result",
      subtype: "error",
      is_error: true,
      result: "rate limited",
    });

    let clock = new Date("2026-12-15T15:00:00.000Z");
    const staleReading: QuotaReader = () =>
      claudeQuota(0.4, RESET_EARLY, "2026-12-15T14:50:00.000Z");
    const base = {
      cwd: dir,
      dryRun: false,
      now: () => clock,
      log: noop,
      warn: noop,
      sandbox: noSandbox(),
      publisher,
    };

    const first = await run({
      ...base,
      readQuota: staleReading,
      agent: () => failingStreamAgent(claudeCode("opus"), [rejectedLine, errorLine]),
    });
    expect(first.results.map((r) => [r.ticket.id, r.outcome])).toEqual([["f/01", "failed"]]);
    expect(first.skipped[0]?.reason).toBe(
      `claude-code's 5-hour is at 0% (minimum 10%), resets ${formatLocalDateTime(RESET_EARLY)}`,
    );

    clock = new Date("2026-12-15T16:00:00.000Z");
    const stillBlocked = await run({
      ...base,
      only: "f/02",
      readQuota: staleReading,
      agent: (role) => fakeAgent(role === "implementer" ? markDone(T2) : "true"),
    });
    expect(stillBlocked.results).toEqual([]);
    expect(stillBlocked.skipped[0]?.reason).toContain("is at 0%");

    clock = new Date("2026-12-15T16:05:00.000Z");
    const newerOverrides = await run({
      ...base,
      only: "f/02",
      readQuota: () => claudeQuota(0.5, RESET_EARLY, "2026-12-15T16:04:00.000Z"),
      agent: (role) => fakeAgent(role === "implementer" ? markDone(T2) : "true"),
    });
    expect(newerOverrides.results.map((r) => [r.ticket.id, r.outcome])).toEqual([["f/02", "done"]]);

    clock = new Date(RESET_EARLY);
    const afterReset = await run({
      ...base,
      only: "f/01",
      readQuota: staleReading,
      agent: (role) => fakeAgent(role === "implementer" ? markDone(T1) : "true"),
    });
    expect(afterReset.results.map((r) => [r.ticket.id, r.outcome])).toEqual([["f/01", "done"]]);
    expect(requests.map((r) => r.branch)).toEqual([B2, B1]);
  });
});

describe("isengard run: hit limits without a reset time", () => {
  it("counts a hit limit without a reset time only until the session ends", async () => {
    addTicket(T2, "Second");
    const { publisher } = fakePublisher();
    // Built in the shape of fixtures/antigravity/claude-code-limit-event.jsonl — not real refusal output.
    const rejectedNoReset = JSON.stringify({
      type: "rate_limit_event",
      rate_limit_info: { status: "rejected", rateLimitType: "five_hour" },
    });
    const errorLine = JSON.stringify({
      type: "result",
      subtype: "error",
      is_error: true,
      result: "rate limited",
    });
    const unknownQuota: QuotaReader = () => ({
      provider: "claude-code",
      limits: [],
      unknown: "none",
    });

    const first = await run({
      cwd: dir,
      dryRun: false,
      now: () => NOW,
      readQuota: unknownQuota,
      log: noop,
      warn: noop,
      agent: () => failingStreamAgent(claudeCode("opus"), [rejectedNoReset, errorLine]),
      sandbox: noSandbox(),
      publisher,
    });
    expect(first.results.map((r) => [r.ticket.id, r.outcome])).toEqual([["f/01", "failed"]]);
    expect(first.skipped[0]?.reason).toBe(
      "claude-code's 5-hour is at 0% (minimum 10%), reset time unknown",
    );

    const next = await run({
      cwd: dir,
      dryRun: false,
      only: "f/02",
      now: () => new Date(NOW.getTime() + 60_000),
      readQuota: unknownQuota,
      log: noop,
      warn: noop,
      agent: (role) => fakeAgent(role === "implementer" ? markDone(T2) : "true"),
      sandbox: noSandbox(),
      publisher,
    });
    expect(next.results.map((r) => [r.ticket.id, r.outcome])).toEqual([["f/02", "done"]]);
  });
});

describe("isengard run: ticket resumed after an answer", () => {
  it("checks with the model of the role that asked, keeps the answer when skipped, and runs another ticket whose model has enough left", async () => {
    addTicket(T2, "Second");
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
    const askQuestion = [
      `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** needs-info/' ${T1}`,
      `printf '\\n## Questions\\n\\n### Question 1\\n\\n- **What**: Pick A or B.\\n- **Why**: Ambiguous.\\n- **Options**: A or B.\\n' >> ${T1}`,
      `git add -A && git commit -qm "ask question"`,
    ].join(" && ");
    const base = {
      cwd: dir,
      dryRun: false,
      providerRefusal: () => undefined,
      now: () => NOW,
      log: noop,
      warn: noop,
      sandbox: noSandbox(),
      publisher,
    };

    const asked = await run({
      ...base,
      only: "f/01",
      readQuota: () => agyQuota(0.9, 0.9),
      agent: (role) =>
        fakeAgent(role === "implementer" ? markDone(T1) : askQuestion, "antigravity"),
    });
    expect(asked.results.map((r) => r.outcome)).toEqual(["asked"]);

    await answer({ cwd: dir, ticket: "f/01", text: "Pick A.", noResume: true, log: noop });
    const headWithAnswer = git(dir, "rev-parse", B1);
    const recordsBefore = readFileSync(join(dir, RECORDS_DIR, RECORDS_FILE), "utf8");

    const skippedResume = await run({
      ...base,
      readQuota: () => agyQuota(0.04, 0.8),
      agent: (role) => fakeAgent(role === "implementer" ? markDone(T2) : "true", "antigravity"),
    });
    expect(skippedResume.skipped.map((s) => [s.ticket.id, s.reason])).toEqual([
      ["f/01", expect.stringContaining("Gemini Models: Five Hour Limit Remaining is at 4%")],
    ]);
    expect(skippedResume.results.map((r) => [r.ticket.id, r.outcome])).toEqual([
      ["f/02", "paused"],
    ]);
    expect(git(dir, "rev-parse", B1)).toBe(headWithAnswer);
    expect(git(dir, "show", `${B1}:${T1}`)).toContain("Pick A.");
    const addedRecords = readFileSync(join(dir, RECORDS_DIR, RECORDS_FILE), "utf8").slice(
      recordsBefore.length,
    );
    expect(addedRecords).not.toContain('"f/01"');

    const rolesRun: string[] = [];
    const resumed = await run({
      ...base,
      only: "f/01",
      readQuota: () => agyQuota(0.7, 0.02),
      agent: (role) => {
        rolesRun.push(role);
        return fakeAgent(markDone(T1), "antigravity");
      },
    });
    expect(rolesRun).toEqual(["reviewer"]);
    expect(resumed.results.map((r) => [r.ticket.id, r.outcome])).toEqual([["f/01", "done"]]);
    expect(requests.map((r) => r.branch)).toEqual([B1]);
  });
});

describe("isengard watch: quota check", () => {
  it("does not count a quota-skipped ticket towards the daily maximum and starts it at the first check where quota is no longer low", async () => {
    const { requests, publisher } = fakePublisher();
    let clock = new Date(2026, 11, 15, 10, 0);
    let quotaRemaining = 0.04;
    const watchSnapshots: {
      startedToday: number;
      skipped: { ticket: string; reason: string }[];
    }[] = [];

    const result = await watch({
      cwd: dir,
      maxChecks: 2,
      maxTicketsPerDay: 1,
      now: () => clock,
      readQuota: () => claudeQuota(quotaRemaining, RESET_EARLY, clock.toISOString()),
      sleep: () => {
        const snap = readStatus(dir)?.watch;
        if (snap)
          watchSnapshots.push({ startedToday: snap.startedToday, skipped: [...snap.skipped] });
        clock = new Date(2026, 11, 15, 10, 10);
        quotaRemaining = 0.8;
        return Promise.resolve();
      },
      log: noop,
      warn: noop,
      agent: (role) => fakeAgent(role === "implementer" ? markDone(T1) : "true"),
      sandbox: noSandbox(),
      publisher,
    });

    expect(result.checks).toBe(2);
    expect(watchSnapshots).toEqual([
      {
        startedToday: 0,
        skipped: [
          {
            ticket: "f/01",
            reason: `claude-code's 5-hour is at 4% (minimum 10%), resets ${formatLocalDateTime(RESET_EARLY)}`,
          },
        ],
      },
    ]);
    expect(result.sessions.map((s) => s.results.map((r) => [r.ticket.id, r.outcome]))).toEqual([
      [],
      [["f/01", "done"]],
    ]);
    expect(requests.map((r) => r.branch)).toEqual([B1]);
    expect(readStatus(dir)?.finished.map((f) => f.ticket)).toEqual(["f/01"]);
  });
});

describe("isengard watch: daily cap with quota-skipped ticket", () => {
  it("lets another ready ticket use the daily cap slot in the same watch check when an earlier ticket is skipped for quota", async () => {
    addTicket(T2, "Second");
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
    const askQuestion = [
      `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** needs-info/' ${T1}`,
      `printf '\\n## Questions\\n\\n### Question 1\\n\\n- **What**: Pick A or B.\\n- **Why**: Ambiguous.\\n- **Options**: A or B.\\n' >> ${T1}`,
      `git add -A && git commit -qm "ask question"`,
    ].join(" && ");

    await run({
      cwd: dir,
      dryRun: false,
      only: "f/01",
      providerRefusal: () => undefined,
      now: () => NOW,
      readQuota: () => agyQuota(0.9, 0.9),
      log: noop,
      warn: noop,
      agent: (role) =>
        fakeAgent(role === "implementer" ? markDone(T1) : askQuestion, "antigravity"),
      sandbox: noSandbox(),
      publisher,
    });
    await answer({ cwd: dir, ticket: "f/01", text: "Pick A.", noResume: true, log: noop });

    let snap: { startedToday: number; skipped: { ticket: string; reason: string }[] } | undefined;
    const result = await watch({
      cwd: dir,
      maxChecks: 2,
      maxTicketsPerDay: 1,
      providerRefusal: () => undefined,
      now: () => new Date(2026, 11, 15, 10, 0),
      // Gemini (f/01's reviewer resume) is low; Claude (f/02's implementer) has enough left.
      readQuota: () => agyQuota(0.03, 0.8),
      sleep: () => {
        const w = readStatus(dir)?.watch;
        if (w) snap = { startedToday: w.startedToday, skipped: [...w.skipped] };
        return Promise.resolve();
      },
      log: noop,
      warn: noop,
      agent: (role) => fakeAgent(role === "implementer" ? markDone(T2) : "true", "antigravity"),
      sandbox: noSandbox(),
      publisher,
    });

    expect(result.sessions[0]?.results.map((r) => [r.ticket.id, r.outcome])).toEqual([
      ["f/02", "paused"],
    ]);
    expect(snap).toEqual({
      startedToday: 1,
      skipped: [
        {
          ticket: "f/01",
          reason: `antigravity's Gemini Models: Five Hour Limit Remaining is at 3% (minimum 10%), resets ${formatLocalDateTime(RESET_EARLY)}`,
        },
      ],
    });
    expect(requests).toEqual([]);
  });
});

function configureSingleProviderLowFixer(): void {
  writeConfig({
    providers: [
      {
        name: "antigravity",
        agents: {
          implementer: { model: "gemini-4-neon-high" },
          reviewer: { model: "gemini-4-neon-high" },
          fixer: { secondModel: false },
        },
      },
    ],
  });
}

describe("isengard run and watch: implied single-provider fixer advisory", () => {
  it("warns once before the first new ticket starts on an implied single provider and runs all taken tickets", async () => {
    addTicket(T2, "Second");
    configureSingleProviderLowFixer();
    const { requests, publisher } = fakePublisher();
    const events: string[] = [];
    const logs: string[] = [];
    let reads = 0;

    const result = await run({
      cwd: dir,
      dryRun: false,
      providerRefusal: () => undefined,
      now: () => NOW,
      readQuota: () => {
        reads++;
        return agyQuota(0.9, 0.08);
      },
      log: (line) => {
        logs.push(line);
        events.push(`log:${line}`);
      },
      warn: noop,
      agent: (role) => {
        events.push(`agent:${role}`);
        return fakeAgent(
          role === "implementer" ? markDone(requests.length === 0 ? T1 : T2) : "true",
          "antigravity",
        );
      },
      sandbox: noSandbox(),
      publisher,
    });

    const warning =
      "Low fixer quota for antigravity (claude-opus-5-5-medium). Claude and GPT models: Five Hour Limit Remaining had 8% remaining when read.";
    expect(logs.filter((line) => line === warning)).toHaveLength(1);
    expect(events.indexOf(`log:${warning}`)).toBeLessThan(
      events.findIndex((entry) => entry.startsWith("agent:")),
    );
    expect(result.results.map((r) => [r.ticket.id, r.outcome])).toEqual([
      ["f/01", "done"],
      ["f/02", "done"],
    ]);
    expect(requests.map((r) => r.branch)).toEqual([B1, B2]);
    // 1 advisory read + 2 fresh role preflight reads per ticket.
    expect(reads).toBe(5);
  });
});

describe("isengard watch and stop: fixer advisory guards", () => {
  it("emits no fixer warning and performs no advisory-only quota read in an unattended watch", async () => {
    configureSingleProviderLowFixer();
    const { requests, publisher } = fakePublisher();
    const logs: string[] = [];
    const warns: string[] = [];
    let reads = 0;

    const result = await watch({
      cwd: dir,
      maxChecks: 1,
      providerRefusal: () => undefined,
      now: () => NOW,
      readQuota: () => {
        reads++;
        return agyQuota(0.9, 0.08);
      },
      log: (line) => logs.push(line),
      warn: (line) => warns.push(line),
      agent: (role) => fakeAgent(role === "implementer" ? markDone(T1) : "true", "antigravity"),
      sandbox: noSandbox(),
      publisher,
    });

    expect(result.sessions.map((s) => s.results.map((r) => [r.ticket.id, r.outcome]))).toEqual([
      [["f/01", "done"]],
    ]);
    expect(requests.map((r) => r.branch)).toEqual([B1]);
    expect([...logs, ...warns].join("\n")).not.toMatch(/Low fixer quota/i);
    // Only the implementer and reviewer preflight checks ran; no advisory-only read.
    expect(reads).toBe(2);
  });

  it("prevents a queued ticket from starting and releases the claim when aborted during an advisory read", async () => {
    configureSingleProviderLowFixer();
    const claimPath = join(dir, ".isengard", CLAIM_FILE);
    const abort = new AbortController();
    const logs: string[] = [];
    let claimHeldDuringRead = false;
    let agentCalls = 0;

    const result = await run({
      cwd: dir,
      dryRun: false,
      providerRefusal: () => undefined,
      signal: abort.signal,
      now: () => NOW,
      readQuota: () => {
        claimHeldDuringRead = existsSync(claimPath);
        abort.abort();
        return agyQuota(0.9, 0.08);
      },
      log: (line) => logs.push(line),
      warn: noop,
      agent: () => {
        agentCalls++;
        return fakeAgent(markDone(T1), "antigravity");
      },
      sandbox: noSandbox(),
      publisher: fakePublisher().publisher,
    });

    expect(claimHeldDuringRead).toBe(true);
    expect(result.results).toEqual([]);
    expect(agentCalls).toBe(0);
    expect(logs.join("\n")).not.toMatch(/Low fixer quota/i);
    expect(existsSync(claimPath)).toBe(false);
    expect(branchList()).toEqual(["main"]);
  });
});

function recordLimitHit(model: string, limitLabel: string, resetsAt: string): void {
  appendRecord(dir, {
    schemaVersion: RECORD_SCHEMA_VERSION,
    kind: "run",
    session: "s-1",
    project: "p",
    ticket: "f/01",
    ticketPath: T1,
    role: "implementer",
    roleHash: "abc123456789",
    provider: "antigravity",
    model,
    startedAt: "2026-12-15T14:55:00.000Z",
    endedAt: "2026-12-15T14:58:00.000Z",
    outcome: "failed",
    failure: { kind: "limit-reached", message: "limit reached", limit: limitLabel, resetsAt },
    start: "new",
    tokens: UNKNOWN_TOKENS,
    branch: B1,
    commits: [],
    retro: { outcome: "skipped", tokens: UNKNOWN_TOKENS, commits: [], findings: [] },
  });
}

describe("chooseModelBeforeRun: reading quota and hits", () => {
  it("reads quota and recorded limit hits, switching to secondModel when only usual is low", async () => {
    const switched = await chooseModelBeforeRun({
      cwd: dir,
      provider: "antigravity",
      model: "claude-sonnet-5-5-medium",
      secondModel: "gemini-4-neon-high",
      minQuotaPercent: 10,
      now: NOW,
      readQuota: () => agyQuota(0.6, 0.04),
    });
    expect(switched).toEqual({
      ok: true,
      model: "gemini-4-neon-high",
      switchedFrom: {
        model: "claude-sonnet-5-5-medium",
        reason: `antigravity's Claude and GPT models: Five Hour Limit Remaining is at 4% (minimum 10%), resets ${formatLocalDateTime(RESET_EARLY)}`,
      },
    });

    recordLimitHit("gemini-4-neon-high", "5-hour gemini", RESET_EARLY);
    const bothLow = await chooseModelBeforeRun({
      cwd: dir,
      provider: "antigravity",
      model: "claude-sonnet-5-5-medium",
      secondModel: "gemini-4-neon-high",
      minQuotaPercent: 10,
      now: NOW,
      readQuota: () => agyQuota(0.6, 0.04, RESET_LATE, "2026-12-15T14:50:00.000Z"),
    });
    expect(bothLow.ok).toBe(false);
    if (!bothLow.ok) {
      expect(bothLow.low.resetsAt).toBe(RESET_EARLY);
      expect(bothLow.low.reason).toContain("Gemini Models: Five Hour Limit Remaining is at 0%");
    }
  });
});

describe("chooseModelBeforeRun: skipping quota reads", () => {
  it("skips reading quota and returns usual model when ignoreQuota is true or minQuotaPercent is 0", async () => {
    const failRead: QuotaReader = () => {
      throw new Error("readQuota should not be called");
    };
    expect(
      await chooseModelBeforeRun({
        cwd: dir,
        provider: "antigravity",
        model: "claude-sonnet-5-5-medium",
        secondModel: "gemini-4-neon-high",
        minQuotaPercent: 10,
        ignoreQuota: true,
        now: NOW,
        readQuota: failRead,
      }),
    ).toEqual({ ok: true, model: "claude-sonnet-5-5-medium" });

    expect(
      await chooseModelBeforeRun({
        cwd: dir,
        provider: "antigravity",
        model: "claude-sonnet-5-5-medium",
        secondModel: "gemini-4-neon-high",
        minQuotaPercent: 0,
        now: NOW,
        readQuota: failRead,
      }),
    ).toEqual({ ok: true, model: "claude-sonnet-5-5-medium" });
  });
});
