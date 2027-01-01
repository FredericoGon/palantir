import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { antigravity } from "../src/antigravity.ts";
import { formatLocalDateTime } from "../src/core/quota.ts";
import type { OpenPullRequest, Publisher, PullRequestRequest } from "../src/publisher.ts";
import type { ProviderQuota } from "../src/quota.ts";
import {
  RECORD_SCHEMA_VERSION,
  RECORDS_DIR,
  RECORDS_FILE,
  appendRecord,
  type RunRecord,
  type TicketRecord,
} from "../src/records.ts";
import { retry } from "../src/retry.ts";
import { readStatus } from "../src/status.ts";
import { watch, type WatchOptions } from "../src/watch.ts";

let dir: string;
let remote: string;
let scratch: string;
let streamSeq = 0;

const T1 = ".scratch/f/issues/01-a.md";
const T2 = ".scratch/f/issues/02-b.md";
const B1 = "sandcastle/f/01-a";
const B2 = "sandcastle/f/02-b";
const DAY_START = new Date(2026, 11, 15, 10, 0, 0);
const RESET_1 = new Date(2026, 11, 15, 13, 0, 0).toISOString();
const BEFORE_RESET_1 = new Date(2026, 11, 15, 12, 0, 0);
const AFTER_RESET_1 = new Date(2026, 11, 15, 13, 5, 0);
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

function mergeOnRemote(change: (clone: string) => void): void {
  const clone = mkdtempSync(join(tmpdir(), "isengard-wreset-clone-"));
  try {
    git(clone, "clone", "-q", remote, ".");
    git(clone, "config", "user.email", "t@example.com");
    git(clone, "config", "user.name", "Test");
    change(clone);
    git(clone, "add", "-A");
    git(clone, "commit", "-qm", "remote change");
    git(clone, "push", "-q", "origin", "main");
  } finally {
    rmSync(clone, { recursive: true, force: true });
  }
}

function fakeAgent(script: string, name = "claude-code"): AgentProvider {
  return {
    name,
    env: {},
    captureSessions: false,
    buildPrintCommand: () => ({ command: `sh -c '${script.replaceAll("'", "'\\''")}'` }),
    parseStreamLine: () => [],
  };
}

function scriptedAgyAgent(model: string, streamLines: readonly string[]): AgentProvider {
  const file = join(scratch, `stream-${String(streamSeq++)}`);
  writeFileSync(file, `${streamLines.join("\n")}\n`);
  const base = antigravity(model);
  return {
    ...base,
    env: {},
    captureSessions: false,
    buildPrintCommand: () => ({ command: `sh -c 'cat "${file}"'` }),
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
  resetsAt: string | null = RESET_1,
  readAt = DAY_START.toISOString(),
): ProviderQuota => ({
  provider: "claude-code",
  limits: [{ label: "5-hour", remaining, resetsAt, readAt }],
});

const agyQuota = (
  geminiRemaining: number,
  claudeRemaining: number,
  resetsAt: string | null = RESET_1,
  readAt = DAY_START.toISOString(),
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

// Real Antigravity error message from the spec's "What was checked".
const AGY_LIMIT_WITH_RESET = JSON.stringify({
  event: "result",
  result: {
    status: "ERROR",
    error: "5-hour third-party usage limit reached. Resets in 43m33s.",
  },
});

const AGY_LIMIT_NO_RESET = JSON.stringify({
  event: "result",
  result: {
    status: "ERROR",
    error: "Individual quota reached.",
  },
});

type StoredRecord = RunRecord | TicketRecord;

const ticketRecords = (): TicketRecord[] =>
  readFileSync(join(dir, RECORDS_DIR, RECORDS_FILE), "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as StoredRecord)
    .filter((r): r is TicketRecord => r.kind === "ticket");

function requireString(value: string | undefined, label: string): string {
  if (value === undefined) throw new Error(`Expected ${label} to be defined`);
  return value;
}

function runWatch(extra: Partial<WatchOptions>): ReturnType<typeof watch> {
  return watch({
    cwd: dir,
    maxChecks: 1,
    log: noop,
    warn: noop,
    sandbox: noSandbox(),
    ...extra,
  });
}

async function failAgyLimitOnce(
  clock: () => Date,
  publisher: Publisher,
  onAttempt?: () => void,
): Promise<string> {
  await runWatch({
    providerRefusal: () => undefined,
    now: clock,
    readQuota: () => agyQuota(0.9, 0.9, null, clock().toISOString()),
    agent: () => {
      onAttempt?.();
      return scriptedAgyAgent("claude-sonnet-5-5-medium", [AGY_LIMIT_WITH_RESET]);
    },
    publisher,
  });
  return requireString(ticketRecords().at(-1)?.failure?.resetsAt, "failure.resetsAt");
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-wreset-"));
  remote = mkdtempSync(join(tmpdir(), "isengard-wreset-remote-"));
  scratch = mkdtempSync(join(tmpdir(), "isengard-wreset-scratch-"));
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

describe("watch: continuing a ticket paused before a later role", () => {
  it("waits before the recorded reset time, says what it waits for, and continues after reset across a restart", async () => {
    const { requests, publisher } = fakePublisher();
    let clock = DAY_START;
    let reads = 0;
    const rolesRun: string[] = [];
    const seenSkips: { ticket: string; reason: string }[][] = [];

    await runWatch({
      now: () => clock,
      readQuota: () => {
        reads++;
        return reads === 1 ? claudeQuota(0.8) : claudeQuota(0.04, RESET_1, clock.toISOString());
      },
      agent: (role) => {
        rolesRun.push(role);
        return fakeAgent(markDone(T1));
      },
      publisher,
    });
    expect(rolesRun).toEqual(["implementer"]);
    expect(ticketRecords().at(-1)?.outcome).toBe("paused");

    clock = BEFORE_RESET_1;
    const resumed = await runWatch({
      maxChecks: 2,
      now: () => clock,
      readQuota: () => claudeQuota(0.04, RESET_1, clock.toISOString()),
      sleep: () => {
        seenSkips.push([...(readStatus(dir)?.watch?.skipped ?? [])]);
        clock = AFTER_RESET_1;
        return Promise.resolve();
      },
      agent: (role) => {
        rolesRun.push(role);
        return fakeAgent("true");
      },
      publisher,
    });

    expect(seenSkips[0]).toEqual([
      {
        ticket: "f/01",
        reason: `paused at reviewer; waiting for reset at ${formatLocalDateTime(RESET_1)}`,
      },
    ]);
    expect(rolesRun).toEqual(["implementer", "reviewer"]);
    expect(resumed.sessions[0]?.results.map((r) => [r.ticket.id, r.outcome])).toEqual([
      ["f/01", "done"],
    ]);
    expect(requests.map((r) => r.branch)).toEqual([B1]);
  });
});

describe("watch: continuing a ticket paused by a limit-hitting later role", () => {
  it("continues a ticket paused when the reviewer hit a limit after its recorded reset time", async () => {
    writeConfig({
      providers: [{ name: "antigravity", agents: { reviewer: { secondModel: false } } }],
    });
    const { requests, publisher } = fakePublisher();
    let clock = DAY_START;
    const rolesRun: string[] = [];

    await runWatch({
      providerRefusal: () => undefined,
      now: () => clock,
      readQuota: () => agyQuota(0.9, 0.9, null, clock.toISOString()),
      agent: (role) => {
        rolesRun.push(role);
        return role === "implementer"
          ? fakeAgent(markDone(T1), "antigravity")
          : scriptedAgyAgent("claude-sonnet-5-5-medium", [AGY_LIMIT_WITH_RESET]);
      },
      publisher,
    });
    const resetAt = requireString(ticketRecords().at(-1)?.failure?.resetsAt, "failure.resetsAt");
    expect(ticketRecords().at(-1)?.outcome).toBe("paused");

    clock = new Date(DAY_START.getTime() + 10 * 60_000);
    const seenSkips: { ticket: string; reason: string }[][] = [];
    const resumed = await runWatch({
      maxChecks: 2,
      providerRefusal: () => undefined,
      now: () => clock,
      readQuota: () => agyQuota(0.9, 0.9, null, clock.toISOString()),
      sleep: () => {
        seenSkips.push([...(readStatus(dir)?.watch?.skipped ?? [])]);
        clock = new Date(Date.parse(resetAt) + 60_000);
        return Promise.resolve();
      },
      agent: (role) => {
        rolesRun.push(role);
        return fakeAgent("true", "antigravity");
      },
      publisher,
    });

    expect(seenSkips[0]).toEqual([
      {
        ticket: "f/01",
        reason: `paused at reviewer; waiting for reset at ${formatLocalDateTime(resetAt)}`,
      },
    ]);
    expect(rolesRun).toEqual(["implementer", "reviewer", "reviewer"]);
    expect(resumed.sessions[0]?.results.map((r) => [r.ticket.id, r.outcome])).toEqual([
      ["f/01", "done"],
    ]);
    expect(requests.map((r) => r.branch)).toEqual([B1]);
  });
});

describe("watch: paused ticket with unknown reset time", () => {
  it("leaves a paused ticket with no known reset time alone until `isengard retry`", async () => {
    const { requests, publisher } = fakePublisher();
    let clock = DAY_START;
    let reads = 0;
    const rolesRun: string[] = [];

    await runWatch({
      now: () => clock,
      readQuota: () => {
        reads++;
        return reads === 1 ? claudeQuota(0.8) : claudeQuota(0.03, null, clock.toISOString());
      },
      agent: (role) => {
        rolesRun.push(role);
        return fakeAgent(markDone(T1));
      },
      publisher,
    });

    clock = new Date(DAY_START.getTime() + 10 * 60 * 60_000);
    const seenSkips: { ticket: string; reason: string }[][] = [];
    await runWatch({
      maxChecks: 2,
      now: () => clock,
      readQuota: () => claudeQuota(0.9, null, clock.toISOString()),
      sleep: () => {
        seenSkips.push([...(readStatus(dir)?.watch?.skipped ?? [])]);
        return Promise.resolve();
      },
      agent: (role) => {
        rolesRun.push(role);
        return fakeAgent("true");
      },
      publisher,
    });

    expect(rolesRun).toEqual(["implementer"]);
    expect(seenSkips[0]).toEqual([
      {
        ticket: "f/01",
        reason: "needs a human after paused (reset time unknown); run `isengard retry f/01`",
      },
    ]);

    retry({ cwd: dir, ticket: "f/01", log: noop });
    const continued = await runWatch({
      now: () => clock,
      readQuota: () => claudeQuota(0.9, null, clock.toISOString()),
      agent: (role) => {
        rolesRun.push(role);
        return fakeAgent("true");
      },
      publisher,
    });

    expect(rolesRun).toEqual(["implementer", "reviewer"]);
    expect(continued.sessions[0]?.results.map((r) => [r.ticket.id, r.outcome])).toEqual([
      ["f/01", "done"],
    ]);
    expect(requests.map((r) => r.branch)).toEqual([B1]);
  });
});

describe("watch: paused ticket with an open pull request", () => {
  it("leaves a paused ticket with an open pull request alone after reset and does not count it towards the daily cap", async () => {
    let clock = DAY_START;
    let reads = 0;
    await runWatch({
      now: () => clock,
      readQuota: () => {
        reads++;
        return reads === 1 ? claudeQuota(0.8) : claudeQuota(0.04, RESET_1, clock.toISOString());
      },
      agent: () => fakeAgent(markDone(T1)),
      publisher: fakePublisher().publisher,
    });

    clock = AFTER_RESET_1;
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
    let snap: { startedToday: number; skipped: { ticket: string; reason: string }[] } | undefined;

    const afterReset = await runWatch({
      maxChecks: 2,
      maxTicketsPerDay: 5,
      now: () => clock,
      readQuota: () => claudeQuota(0.9, null, clock.toISOString()),
      sleep: () => {
        const w = readStatus(dir)?.watch;
        if (w) snap = { startedToday: w.startedToday, skipped: [...w.skipped] };
        return Promise.resolve();
      },
      agent: () => {
        agentCalls++;
        return fakeAgent("true");
      },
      publisher: withPr.publisher,
    });

    expect(agentCalls).toBe(0);
    expect(withPr.lookups()).toBeGreaterThanOrEqual(1);
    expect(afterReset.sessions).toEqual([]);
    expect(snap?.startedToday).toBe(1);
    expect(snap?.skipped[0]?.ticket).toBe("f/01");
    expect(snap?.skipped[0]?.reason).toContain("open pull request");
  });
});

describe("watch: paused plans", () => {
  it("leaves a paused plan alone even after its recorded reset time", async () => {
    mergeOnRemote((clone) => {
      mkdirSync(join(clone, ".scratch/p"), { recursive: true });
      writeFileSync(
        join(clone, ".scratch/p/spec.md"),
        "# Plan spec\n\n**Status:** ready-for-planner\n",
      );
      writeFileSync(join(clone, T1), ticketText("First", "None", "done"));
    });
    git(dir, "fetch", "-q", "origin", "main");
    git(dir, "branch", "sandcastle/p/plan", "origin/main");
    appendRecord(dir, {
      schemaVersion: RECORD_SCHEMA_VERSION,
      kind: "ticket",
      session: "plan-session",
      project: "proj",
      ticket: "p/plan",
      ticketPath: ".scratch/p/spec.md",
      branch: "sandcastle/p/plan",
      startedAt: DAY_START.toISOString(),
      ticketBlob: null,
      startedBy: "plan",
      endedAt: DAY_START.toISOString(),
      outcome: "paused",
      pause: { role: "reviewer", provider: "claude-code" },
      lowLimit: {
        limit: "5-hour",
        remaining: 0.03,
        remainingPercent: 3,
        minQuotaPercent: 10,
        resetsAt: RESET_1,
        reason: `claude-code's 5-hour is at 3% (minimum 10%), resets ${formatLocalDateTime(RESET_1)}`,
      },
      pullRequest: null,
    });

    let agentCalls = 0;
    const result = await runWatch({
      now: () => AFTER_RESET_1,
      readQuota: () => claudeQuota(0.9, null, AFTER_RESET_1.toISOString()),
      agent: () => {
        agentCalls++;
        return fakeAgent("true");
      },
      publisher: fakePublisher().publisher,
    });

    expect(agentCalls).toBe(0);
    expect(result.sessions).toEqual([]);
  });
});

describe("watch: retrying a first role that hit a limit once", () => {
  it("retries once after reset and waits for a human if that retry hits a limit too", async () => {
    writeConfig({
      providers: [{ name: "antigravity", agents: { implementer: { secondModel: false } } }],
    });
    const { publisher } = fakePublisher();
    let clock = DAY_START;
    let attempts = 0;
    const seenSkips: { ticket: string; reason: string }[][] = [];

    const firstReset = await failAgyLimitOnce(
      () => clock,
      publisher,
      () => {
        attempts++;
      },
    );

    clock = new Date(DAY_START.getTime() + 10 * 60_000);
    await runWatch({
      maxChecks: 2,
      providerRefusal: () => undefined,
      now: () => clock,
      readQuota: () => agyQuota(0.9, 0.9, null, clock.toISOString()),
      sleep: () => {
        seenSkips.push([...(readStatus(dir)?.watch?.skipped ?? [])]);
        clock = new Date(Date.parse(firstReset) + 60_000);
        return Promise.resolve();
      },
      agent: () => {
        attempts++;
        return scriptedAgyAgent("claude-sonnet-5-5-medium", [AGY_LIMIT_WITH_RESET]);
      },
      publisher,
    });
    expect(attempts).toBe(2);
    expect(seenSkips[0]).toEqual([
      {
        ticket: "f/01",
        reason: `limit reached; waiting for reset at ${formatLocalDateTime(firstReset)}`,
      },
    ]);

    const secondReset = requireString(ticketRecords().at(-1)?.failure?.resetsAt, "second resetsAt");
    clock = new Date(Date.parse(secondReset) + 60 * 60_000);
    await runWatch({
      maxChecks: 2,
      providerRefusal: () => undefined,
      now: () => clock,
      readQuota: () => agyQuota(0.9, 0.9, null, clock.toISOString()),
      sleep: () => {
        seenSkips.push([...(readStatus(dir)?.watch?.skipped ?? [])]);
        return Promise.resolve();
      },
      agent: () => {
        attempts++;
        return fakeAgent(markDone(T1), "antigravity");
      },
      publisher,
    });

    expect(attempts).toBe(2);
    expect(seenSkips[1]).toEqual([
      {
        ticket: "f/01",
        reason:
          "needs a human after limit reached again; change the ticket or run `isengard retry f/01`",
      },
    ]);
  });
});

describe("watch: restarting the limit-retry count", () => {
  it("restarts the retry count after `isengard retry` and after a change to the ticket on the remote", async () => {
    writeConfig({ providers: [{ name: "antigravity" }] });
    const { requests, publisher } = fakePublisher();
    let clock = DAY_START;

    const r1 = await failAgyLimitOnce(() => clock, publisher);
    clock = new Date(Date.parse(r1) + 60_000);
    const r2 = await failAgyLimitOnce(() => clock, publisher);
    clock = new Date(Date.parse(r2) + 60_000);

    // `isengard retry` starts the count again: 1st limit hit gets retried once.
    retry({ cwd: dir, ticket: "f/01", log: noop });
    const r3 = await failAgyLimitOnce(() => clock, publisher);
    clock = new Date(Date.parse(r3) + 60_000);
    const r4 = await failAgyLimitOnce(() => clock, publisher);
    clock = new Date(Date.parse(r4) + 60_000);

    // Count is back at 2 -> remote edit lifts it and starts the count again.
    mergeOnRemote((clone) => {
      writeFileSync(join(clone, T1), `${ticketText("First")}\nClarified on remote.\n`);
    });
    const r5 = await failAgyLimitOnce(() => clock, publisher);
    clock = new Date(Date.parse(r5) + 60_000);

    const finished = await runWatch({
      providerRefusal: () => undefined,
      now: () => clock,
      readQuota: () => agyQuota(0.9, 0.9, null, clock.toISOString()),
      agent: (role) => fakeAgent(role === "implementer" ? markDone(T1) : "true", "antigravity"),
      publisher,
    });

    expect(finished.sessions[0]?.results.map((r) => [r.ticket.id, r.outcome])).toEqual([
      ["f/01", "done"],
    ]);
    expect(requests.map((r) => r.branch)).toEqual([B1]);
  });
});

describe("watch: limit failure with unknown reset time", () => {
  it("leaves a first-role limit failure with no known reset time alone until `isengard retry`", async () => {
    writeConfig({
      providers: [{ name: "antigravity", agents: { implementer: { secondModel: false } } }],
    });
    const { requests, publisher } = fakePublisher();
    let clock = DAY_START;
    let attempts = 0;

    await runWatch({
      providerRefusal: () => undefined,
      now: () => clock,
      readQuota: () => agyQuota(0.9, 0.9, null, clock.toISOString()),
      agent: () => {
        attempts++;
        return scriptedAgyAgent("claude-sonnet-5-5-medium", [AGY_LIMIT_NO_RESET]);
      },
      publisher,
    });
    expect(ticketRecords().at(-1)?.failure?.resetsAt).toBeUndefined();

    clock = new Date(DAY_START.getTime() + 10 * 60 * 60_000);
    const seenSkips: { ticket: string; reason: string }[][] = [];
    await runWatch({
      maxChecks: 2,
      providerRefusal: () => undefined,
      now: () => clock,
      readQuota: () => agyQuota(0.9, 0.9, null, clock.toISOString()),
      sleep: () => {
        seenSkips.push([...(readStatus(dir)?.watch?.skipped ?? [])]);
        return Promise.resolve();
      },
      agent: () => {
        attempts++;
        return fakeAgent(markDone(T1), "antigravity");
      },
      publisher,
    });
    expect(attempts).toBe(1);
    expect(seenSkips[0]).toEqual([
      {
        ticket: "f/01",
        reason:
          "needs a human after limit reached (reset time unknown); change the ticket or run `isengard retry f/01`",
      },
    ]);

    retry({ cwd: dir, ticket: "f/01", log: noop });
    const recovered = await runWatch({
      providerRefusal: () => undefined,
      now: () => clock,
      readQuota: () => agyQuota(0.9, 0.9, null, clock.toISOString()),
      agent: (role) => {
        if (role === "implementer") attempts++;
        return fakeAgent(role === "implementer" ? markDone(T1) : "true", "antigravity");
      },
      publisher,
    });
    expect(attempts).toBe(2);
    expect(recovered.sessions[0]?.results.map((r) => [r.ticket.id, r.outcome])).toEqual([
      ["f/01", "done"],
    ]);
    expect(requests.map((r) => r.branch)).toEqual([B1]);
  });
});

describe("watch: daily cap for continued tickets", () => {
  it("counts a continued ticket when its run starts, ignores still-low skips, and keeps the count after restart", async () => {
    mergeOnRemote((clone) => {
      writeFileSync(join(clone, T2), ticketText("Second"));
    });
    const { requests, publisher } = fakePublisher();
    let clock = DAY_START;
    let reads = 0;

    // Start 1: f/01 pauses before reviewer; f/02 is skipped for low quota (not counted).
    await runWatch({
      maxTicketsPerDay: 2,
      now: () => clock,
      readQuota: () => {
        reads++;
        return reads === 1 ? claudeQuota(0.8) : claudeQuota(0.04, RESET_1, clock.toISOString());
      },
      agent: () => fakeAgent(markDone(T1)),
      publisher,
    });

    // After reset, quota is still low -> skipped without counting towards cap.
    clock = AFTER_RESET_1;
    let snap: { startedToday: number; skipped: { ticket: string; reason: string }[] } | undefined;
    const capture = () => {
      const w = readStatus(dir)?.watch;
      if (w) snap = { startedToday: w.startedToday, skipped: [...w.skipped] };
      return Promise.resolve();
    };
    const stillLowReset = new Date(2026, 11, 15, 14, 0, 0).toISOString();
    await runWatch({
      maxChecks: 2,
      maxTicketsPerDay: 2,
      now: () => clock,
      readQuota: () => claudeQuota(0.03, stillLowReset, clock.toISOString()),
      sleep: capture,
      agent: () => fakeAgent("true"),
      publisher,
    });
    expect(snap?.startedToday).toBe(1);

    // Quota recovers: f/01 continues (count -> 2), f/02 hits daily cap of 2.
    clock = new Date(2026, 11, 15, 14, 5, 0);
    await runWatch({
      maxChecks: 2,
      maxTicketsPerDay: 2,
      now: () => clock,
      readQuota: () => claudeQuota(0.9, null, clock.toISOString()),
      sleep: capture,
      agent: (role) => fakeAgent(role === "implementer" ? markDone(T2) : "true"),
      publisher,
    });
    expect(requests.map((r) => r.branch)).toEqual([B1]);
    expect(snap?.startedToday).toBe(2);
    expect(snap?.skipped).toContainEqual({ ticket: "f/02", reason: "daily cap of 2 reached" });

    // Watch restarts on the same day: count is still 2 from records, so f/02 stays capped.
    const restarted = await runWatch({
      maxChecks: 2,
      maxTicketsPerDay: 2,
      now: () => clock,
      readQuota: () => claudeQuota(0.9, null, clock.toISOString()),
      sleep: capture,
      agent: (role) => fakeAgent(role === "implementer" ? markDone(T2) : "true"),
      publisher,
    });
    expect(restarted.sessions.flatMap((s) => s.results)).toEqual([]);
    expect(snap?.startedToday).toBe(2);

    // Next local day: count resets and f/02 runs.
    clock = new Date(2026, 11, 16, 0, 5, 0);
    await runWatch({
      maxTicketsPerDay: 2,
      now: () => clock,
      readQuota: () => claudeQuota(0.9, null, clock.toISOString()),
      agent: (role) => fakeAgent(role === "implementer" ? markDone(T2) : "true"),
      publisher,
    });
    expect(requests.map((r) => r.branch)).toEqual([B1, B2]);
  });
});

describe("watch: daily cap for retried tickets", () => {
  it("counts a retried ticket when its run starts, preserves its retry if still quota-skipped, and keeps the count after restart", async () => {
    writeConfig({
      providers: [{ name: "antigravity", agents: { implementer: { secondModel: false } } }],
    });
    mergeOnRemote((clone) => {
      writeFileSync(join(clone, T2), ticketText("Second"));
    });
    const { requests, publisher } = fakePublisher();
    let clock = DAY_START;
    let snap: { startedToday: number; skipped: { ticket: string; reason: string }[] } | undefined;
    const capture = () => {
      const w = readStatus(dir)?.watch;
      if (w) snap = { startedToday: w.startedToday, skipped: [...w.skipped] };
      return Promise.resolve();
    };

    const firstReset = await failAgyLimitOnce(() => clock, publisher);

    // After reset, quota reading is still low -> skipped without counting or burning the single retry.
    clock = new Date(Date.parse(firstReset) + 60_000);
    const laterReset = new Date(clock.getTime() + 60 * 60_000).toISOString();
    await runWatch({
      maxChecks: 2,
      maxTicketsPerDay: 2,
      providerRefusal: () => undefined,
      now: () => clock,
      readQuota: () => agyQuota(0.9, 0.03, laterReset, clock.toISOString()),
      sleep: capture,
      agent: () => fakeAgent(markDone(T1), "antigravity"),
      publisher,
    });
    expect(snap?.startedToday).toBe(1);

    // Quota recovers -> f/01 is retried (count -> 2), f/02 is capped.
    clock = new Date(Date.parse(laterReset) + 60_000);
    await runWatch({
      maxChecks: 2,
      maxTicketsPerDay: 2,
      providerRefusal: () => undefined,
      now: () => clock,
      readQuota: () => agyQuota(0.9, 0.9, null, clock.toISOString()),
      sleep: capture,
      agent: (role) => fakeAgent(role === "implementer" ? markDone(T1) : "true", "antigravity"),
      publisher,
    });
    expect(requests.map((r) => r.branch)).toEqual([B1]);
    expect(snap?.startedToday).toBe(2);
    expect(snap?.skipped).toContainEqual({ ticket: "f/02", reason: "daily cap of 2 reached" });

    // Watch restarts on the same day -> count is still 2 from records.
    const restarted = await runWatch({
      maxChecks: 2,
      maxTicketsPerDay: 2,
      providerRefusal: () => undefined,
      now: () => clock,
      readQuota: () => agyQuota(0.9, 0.9, null, clock.toISOString()),
      sleep: capture,
      agent: (role) => fakeAgent(role === "implementer" ? markDone(T2) : "true", "antigravity"),
      publisher,
    });
    expect(restarted.sessions.flatMap((s) => s.results)).toEqual([]);
    expect(snap?.startedToday).toBe(2);
  });
});

describe("watch: non-limit failures still wait for a human", () => {
  it.each(["went-silent", "did-not-start", "stopped", "other"] as const)(
    "leaves a ticket that failed with %s waiting for a human across restarts",
    async (kind) => {
      const blob = git(dir, "rev-parse", `origin/main:${T1}`);
      appendRecord(dir, {
        schemaVersion: RECORD_SCHEMA_VERSION,
        kind: "ticket",
        session: "s-prev",
        project: "proj",
        ticket: "f/01",
        ticketPath: T1,
        branch: B1,
        startedAt: DAY_START.toISOString(),
        ticketBlob: blob,
        startedBy: "watch",
        endedAt: DAY_START.toISOString(),
        outcome: "failed",
        failure: { kind, message: `failed because ${kind}` },
        pullRequest: null,
      });

      let calls = 0;
      const seenSkips: { ticket: string; reason: string }[][] = [];
      const result = await runWatch({
        maxChecks: 2,
        now: () => AFTER_RESET_1,
        readQuota: () => claudeQuota(0.9, null, AFTER_RESET_1.toISOString()),
        sleep: () => {
          seenSkips.push([...(readStatus(dir)?.watch?.skipped ?? [])]);
          return Promise.resolve();
        },
        agent: () => {
          calls++;
          return fakeAgent(markDone(T1));
        },
        publisher: fakePublisher().publisher,
      });

      expect(calls).toBe(0);
      expect(result.sessions).toEqual([]);
      expect(seenSkips[0]).toEqual([
        {
          ticket: "f/01",
          reason: "needs a human after failed; change the ticket or run `isengard retry f/01`",
        },
      ]);
    },
  );
});

const GEMINI = "gemini-4-neon-high";
const CLAUDE = "claude-sonnet-5-5-medium";

/** Watches for one check per Antigravity reading, recording what each check skips and which model each role gets. */
async function watchAgy(
  readings: readonly (readonly [gemini: number, claude: number])[],
  agent: (role: string, model: string) => AgentProvider,
  extra: Partial<WatchOptions> = {},
) {
  let checkIndex = 0;
  const now = () => new Date(BEFORE_RESET_1.getTime() + checkIndex * 5 * 60_000);
  const skips: { ticket: string; reason: string }[][] = [];
  const started: string[] = [];
  const startedToday: (number | undefined)[] = [];
  let reads = 0;
  await runWatch({
    maxChecks: readings.length + 1,
    providerRefusal: () => undefined,
    now,
    readQuota: () => {
      reads++;
      const [gemini, claude] = readings.at(Math.min(checkIndex, readings.length - 1)) ?? [0, 0];
      return agyQuota(gemini, claude, RESET_1, now().toISOString());
    },
    sleep: () => {
      const section = readStatus(dir)?.watch;
      skips.push([...(section?.skipped ?? [])]);
      startedToday.push(section?.startedToday);
      checkIndex++;
      return Promise.resolve();
    },
    agent: (role, settings) => {
      started.push(`${String(checkIndex)} ${role} ${settings.model}`);
      return agent(role, settings.model);
    },
    publisher: fakePublisher().publisher,
    ...extra,
  });
  return { skips, started, startedToday, reads };
}

function seedPausedReviewer(resetsAt: string | undefined, ticket = "f/01"): void {
  appendRecord(dir, {
    schemaVersion: RECORD_SCHEMA_VERSION,
    kind: "ticket",
    session: "s-prev",
    project: "proj",
    ticket,
    ticketPath: T1,
    branch: B1,
    startedAt: DAY_START.toISOString(),
    ticketBlob: git(dir, "rev-parse", `origin/main:${T1}`),
    startedBy: "watch",
    endedAt: DAY_START.toISOString(),
    outcome: "paused",
    pause: { role: "reviewer", provider: "antigravity" },
    lowLimit: {
      limit: "Claude and GPT models: Five Hour Limit Remaining",
      remaining: 0.03,
      remainingPercent: 3,
      minQuotaPercent: 10,
      ...(resetsAt !== undefined ? { resetsAt } : {}),
      reason: "both models are low",
    },
    pullRequest: null,
  });
}

function commitWorkOnTicketBranch(): void {
  git(dir, "checkout", "-q", "-b", B1);
  writeFileSync(join(dir, T1), ticketText("First", "None", "done"));
  git(dir, "commit", "-qam", "work");
  git(dir, "checkout", "-q", "main");
}

describe("watch: continuing a paused Antigravity ticket on the other model", () => {
  it.each([
    [
      "a future",
      RESET_1,
      `paused at reviewer; waiting for reset at ${formatLocalDateTime(RESET_1)}`,
    ],
    [
      "an unknown",
      undefined,
      "needs a human after paused (reset time unknown); run `isengard retry f/01`",
    ],
  ])(
    "waits while both models are low, then continues before %s reset",
    async (_, resetsAt, reason) => {
      // The ticket paused on the second listed provider: its own quota counts, not the primary's.
      writeConfig({ providers: [{ name: "claude-code" }, { name: "antigravity" }] });
      commitWorkOnTicketBranch();
      seedPausedReviewer(resetsAt);

      const { skips, started } = await watchAgy(
        [
          [0.03, 0.03],
          [0.9, 0.03],
        ],
        () => fakeAgent("true", "antigravity"),
      );

      expect(skips[0]).toEqual([{ ticket: "f/01", reason }]);
      expect(started).toEqual([`1 reviewer ${GEMINI}`]);
      expect(ticketRecords().map((r) => r.outcome)).toEqual(["paused", "done"]);
    },
  );

  it("does not read the quota for a paused plan, or with minQuotaPercent 0", async () => {
    writeConfig({ providers: [{ name: "antigravity" }] });
    mergeOnRemote((clone) => {
      writeFileSync(join(clone, T1), ticketText("First", "None", "done"));
    });
    seedPausedReviewer(RESET_1, "f/plan");
    const agent = () => fakeAgent("true", "antigravity");
    expect((await watchAgy([[0.9, 0.9]], agent)).reads).toBe(0);

    seedPausedReviewer(RESET_1);
    expect((await watchAgy([[0.9, 0.9]], agent)).reads).toBeGreaterThan(0);
    writeFileSync(
      join(dir, ".isengard/config.json"),
      JSON.stringify({ providers: [{ name: "antigravity" }], minQuotaPercent: 0 }),
    );
    expect((await watchAgy([[0.9, 0.9]], agent)).reads).toBe(0);
  });
});

describe("watch: an Antigravity ticket that keeps pausing on a limit without a reset time", () => {
  it("continues it early once, then leaves it for a human, also after the watch restarts", async () => {
    writeConfig({ providers: [{ name: "antigravity" }] });
    const enough = [0.9, 0.9] as const;
    const agent = (role: string, model: string) =>
      role === "implementer"
        ? fakeAgent(markDone(T1), "antigravity")
        : scriptedAgyAgent(model, [AGY_LIMIT_NO_RESET]);
    const human = [
      {
        ticket: "f/01",
        reason:
          "needs a human after paused on a limit again (reset time unknown); run `isengard retry f/01`",
      },
    ];

    const first = await watchAgy([enough, enough, enough, enough], agent);

    expect(first.started).toEqual([
      `0 implementer ${CLAUDE}`,
      `0 reviewer ${CLAUDE}`,
      `0 reviewer ${GEMINI}`,
      `1 reviewer ${CLAUDE}`,
      `1 reviewer ${GEMINI}`,
    ]);
    expect(first.skips.slice(2)).toEqual([human, human]);
    expect(first.startedToday.at(-1)).toBe(2);
    expect(ticketRecords().map((r) => r.outcome)).toEqual(["paused", "paused"]);

    const restarted = await watchAgy([enough], agent);
    expect(restarted.started).toEqual([]);
    expect(restarted.skips).toEqual([human]);

    retry({ cwd: dir, ticket: "f/01", log: noop });
    expect((await watchAgy([enough], agent)).started).toContain(`0 reviewer ${CLAUDE}`);
  });
});

describe("watch: retrying a limit-failed Antigravity first role on the other model", () => {
  const limitOnClaude = () => scriptedAgyAgent(CLAUDE, [AGY_LIMIT_WITH_RESET]);

  it("waits while both models are low, then retries before the reset on the other model", async () => {
    writeConfig({ providers: [{ name: "antigravity" }] });
    await watchAgy([[0.03, 0.9]], limitOnClaude, { maxChecks: 1 });
    expect(ticketRecords().map((r) => r.outcome)).toEqual(["failed"]);

    const { skips, started } = await watchAgy(
      [
        [0.03, 0.03],
        [0.9, 0.03],
      ],
      (role) => fakeAgent(role === "implementer" ? markDone(T1) : "true", "antigravity"),
    );

    expect(skips[0]?.[0]?.reason).toMatch(/^limit reached; waiting for reset at /);
    expect(started).toEqual([`1 implementer ${GEMINI}`, `1 reviewer ${GEMINI}`]);
    expect(ticketRecords().map((r) => r.outcome)).toEqual(["failed", "done"]);
  });

  it("waits for a human after that retry hits a limit too, even with enough quota", async () => {
    writeConfig({ providers: [{ name: "antigravity" }] });
    await watchAgy([[0.03, 0.9]], limitOnClaude, { maxChecks: 1 });

    const { skips, started } = await watchAgy(
      [
        [0.9, 0.03],
        [0.9, 0.9],
      ],
      () => scriptedAgyAgent(GEMINI, [AGY_LIMIT_NO_RESET]),
    );

    expect(started).toEqual([`0 implementer ${GEMINI}`]);
    expect(skips[1]).toEqual([
      {
        ticket: "f/01",
        reason:
          "needs a human after limit reached again; change the ticket or run `isengard retry f/01`",
      },
    ]);
  });
});

describe("watch: daily cap and the automatic restart on the other model", () => {
  it("counts a ticket that restarted mid-run once, leaving room for the next ticket", async () => {
    writeConfig({ providers: [{ name: "antigravity" }], pipeline: ["implementer"] });
    mergeOnRemote((clone) => {
      writeFileSync(join(clone, T2), ticketText("Second"));
    });
    let attempts = 0;

    const { started, startedToday } = await watchAgy(
      [[0.9, 0.9]],
      () => {
        attempts++;
        if (attempts === 1) return scriptedAgyAgent(CLAUDE, [AGY_LIMIT_WITH_RESET]);
        return fakeAgent(markDone(attempts === 2 ? T1 : T2), "antigravity");
      },
      { maxTicketsPerDay: 2 },
    );

    expect(started.slice(0, 2)).toEqual([`0 implementer ${CLAUDE}`, `0 implementer ${GEMINI}`]);
    expect(started).toHaveLength(3);
    expect(ticketRecords().map((r) => [r.ticket, r.outcome])).toEqual([
      ["f/01", "done"],
      ["f/02", "done"],
    ]);
    expect(startedToday[0]).toBe(2);
  });

  it("continues a paused ticket that then restarts mid-run as one more ticket", async () => {
    writeConfig({ providers: [{ name: "antigravity" }] });
    commitWorkOnTicketBranch();
    seedPausedReviewer(RESET_1);

    const { started, startedToday } = await watchAgy([[0.9, 0.9]], (_, model) =>
      model === CLAUDE
        ? scriptedAgyAgent(CLAUDE, [AGY_LIMIT_WITH_RESET])
        : fakeAgent("true", "antigravity"),
    );

    expect(started).toEqual([`0 reviewer ${CLAUDE}`, `0 reviewer ${GEMINI}`]);
    expect(ticketRecords().map((r) => r.outcome)).toEqual(["paused", "done"]);
    expect(startedToday[0]).toBe(2);
  });
});
