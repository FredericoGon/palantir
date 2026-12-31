import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeCode, type AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { antigravity } from "../src/antigravity.ts";
import { merge } from "../src/merge.ts";
import { plan } from "../src/plan.ts";
import type { Publisher, PullRequestOpener } from "../src/publisher.ts";
import {
  lastAskedRun,
  lastTicketOutcomes,
  latestAttempts,
  latestTicketProvider,
  openQuestionRecords,
  RECORD_SCHEMA_VERSION,
  type RunRecord,
  type TicketRecord,
} from "../src/records.ts";
import { failedBranchRef } from "../src/adapters/branches.ts";
import { run, type RunOptions } from "../src/session.ts";

const FIXTURES = join(import.meta.dirname, "fixtures/antigravity");
const TICKET = ".scratch/f/issues/01-a.md";
const BRANCH = "sandcastle/f/01-a";
const FIXED_END = new Date("2026-12-15T14:00:00.000Z");

let dir: string;
let remote: string;
let scratch: string;
let fileSeq = 0;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const writeStream = (lines: string[]): string => {
  const file = join(scratch, `stream-${String(fileSeq++)}`);
  writeFileSync(file, lines.map((l) => `${l}\n`).join(""));
  return file;
};

type StoredRecord = RunRecord | TicketRecord;

const readRecords = (): StoredRecord[] =>
  readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as StoredRecord);

const readPair = (): [RunRecord, TicketRecord] => {
  const all = readRecords();
  const runRec = all.find((r): r is RunRecord => r.kind === "run");
  const ticketRec = all.find((r): r is TicketRecord => r.kind === "ticket");
  if (!runRec || !ticketRec) throw new Error("expected a run record and a ticket record");
  return [runRec, ticketRec];
};

const stubSessionStorage = (): NonNullable<AgentProvider["sessionStorage"]> => ({
  canFork: false,
  hostSessionFilePath: () => undefined,
  existsOnHost: () => Promise.resolve(true),
  findByIdOnHost: () => Promise.resolve({ path: "/fake", searchedRoot: "/fake" }),
  readHostSession: () => Promise.resolve(undefined),
  captureToHost: () => Promise.resolve(),
  resumeIntoSandbox: () => Promise.resolve(),
});

interface ScriptedStep {
  readonly stdout?: string[];
  readonly stderr?: string[];
  readonly exitCode?: number;
  readonly shell?: string;
}

function scriptedAgent(base: AgentProvider, steps: ScriptedStep[]): AgentProvider {
  let index = 0;
  return {
    ...base,
    env: {},
    captureSessions: false,
    sessionStorage: stubSessionStorage(),
    buildPrintCommand: () => {
      const step = steps[index++] ?? {};
      const parts: string[] = [];
      if (step.shell) parts.push(step.shell);
      if (step.stdout && step.stdout.length > 0) parts.push(`cat '${writeStream(step.stdout)}'`);
      if (step.stderr && step.stderr.length > 0) {
        parts.push(`cat '${writeStream(step.stderr)}' >&2`);
      }
      if (step.exitCode !== undefined) parts.push(`exit ${String(step.exitCode)}`);
      return { command: `sh -c '${(parts.join("; ") || "true").replaceAll("'", "'\\''")}'` };
    },
  };
}

const noopPublisher: PullRequestOpener = {
  openPullRequest: () => Promise.resolve("https://example.test/pull/1"),
};

const sink = (): ((line: string) => void) => {
  const lines: string[] = [];
  return (line) => {
    lines.push(line);
  };
};

const runTicketWith = (agent: AgentProvider, extra: Partial<RunOptions> = {}) => {
  const quiet = sink();
  return run({
    cwd: dir,
    dryRun: false,
    log: quiet,
    warn: quiet,
    sandbox: noSandbox(),
    publisher: noopPublisher,
    agent: () => agent,
    ...extra,
  });
};

const claudeInit = JSON.stringify({
  type: "system",
  subtype: "init",
  cwd: "/work",
  session_id: "s-1",
  model: "claude-sonnet-5-5",
  permissionMode: "default",
});

const claudeRetroOk = JSON.stringify({
  type: "result",
  subtype: "success",
  is_error: false,
  session_id: "s-1",
  result: '<retro>{"findings":[],"failedCommands":[]}</retro>',
});

const agyInit = JSON.stringify({ event: "init", conversation_id: "conv-1" });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-fail-"));
  remote = mkdtempSync(join(tmpdir(), "isengard-fail-remote-"));
  scratch = mkdtempSync(join(tmpdir(), "isengard-fail-scratch-"));
  git(remote, "init", "--bare", "-b", "main");
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "Test");
  git(dir, "remote", "add", "origin", remote);
  mkdirSync(join(dir, ".scratch/f/issues"), { recursive: true });
  writeFileSync(join(dir, ".scratch/f/spec.md"), "# Spec for f\n\n**Status:** ready-for-planner\n");
  writeFileSync(
    join(dir, TICKET),
    "# Ticket\n\n**Blocked by:** None\n\n**Status:** ready-for-agent\n",
  );
  git(dir, "add", "-A");
  git(dir, "commit", "-m", "init");
  git(dir, "push", "-u", "origin", "main");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(remote, { recursive: true, force: true });
  rmSync(scratch, { recursive: true, force: true });
});

describe("recording failure kinds for tickets", () => {
  it("records did-not-start when a setup command fails", async () => {
    mkdirSync(join(dir, ".isengard"), { recursive: true });
    writeFileSync(
      join(dir, ".isengard/config.json"),
      JSON.stringify({ sandbox: "no-sandbox", setup: ["echo setup-boom >&2; exit 42"] }),
    );
    await runTicketWith(scriptedAgent(claudeCode("sonnet"), [{ exitCode: 0 }]));
    const [runRec, ticketRec] = readPair();
    expect(runRec.schemaVersion).toBe(RECORD_SCHEMA_VERSION);
    expect(runRec.failure?.kind).toBe("did-not-start");
    expect(runRec.failure?.message).toContain("setup-boom");
    expect(runRec.retro).toMatchObject({ outcome: "skipped", reason: "the run did not start" });
    expect(ticketRec).toMatchObject({
      schemaVersion: RECORD_SCHEMA_VERSION,
      outcome: "failed",
      failure: runRec.failure,
    });
  });

  it("records went-silent when Sandcastle ends a silent agent", async () => {
    await runTicketWith(
      scriptedAgent(claudeCode("sonnet"), [{ shell: "sleep 3" }, { stdout: [claudeRetroOk] }]),
      { idleTimeoutSeconds: 0.1 },
    );
    const [runRec, ticketRec] = readPair();
    expect(runRec.failure?.kind).toBe("went-silent");
    expect(runRec.failure?.message).toMatch(/^Agent idle for /);
    expect(ticketRec).toMatchObject({ outcome: "failed", failure: runRec.failure });
  });

  it("records stopped when the run is aborted at once", async () => {
    const abort = new AbortController();
    setTimeout(() => {
      abort.abort(new Error("The session was stopped at once."));
    }, 150);
    await runTicketWith(scriptedAgent(claudeCode("sonnet"), [{ shell: "sleep 5" }]), {
      signal: abort.signal,
    });
    const [runRec, ticketRec] = readPair();
    expect(runRec.failure).toEqual({
      kind: "stopped",
      message: "The session was stopped at once.",
    });
    expect(runRec.retro).toMatchObject({ outcome: "skipped", reason: "the session was stopped" });
    expect(ticketRec).toMatchObject({ outcome: "failed", failure: runRec.failure });
  });

  it("records other, keeps the first lines up to 500 characters, and still runs the retro", async () => {
    const longLines = Array.from(
      { length: 20 },
      (_, i) => `err-${String(i + 1)}: ${"z".repeat(40)}`,
    );
    await runTicketWith(
      scriptedAgent(claudeCode("sonnet"), [
        { stdout: [claudeInit], stderr: longLines, exitCode: 1 },
        { stdout: [claudeRetroOk] },
      ]),
    );
    const [runRec, ticketRec] = readPair();
    expect(runRec.failure?.kind).toBe("other");
    expect((runRec.failure?.message ?? "").length).toBeLessThanOrEqual(500);
    expect(runRec.failure?.message).toContain("err-1:");
    expect(runRec.retro).toMatchObject({ outcome: "done" });
    expect(ticketRec).toMatchObject({ outcome: "failed", failure: runRec.failure });
  });
});

describe("Antigravity limit failures", () => {
  it("records the real 5-hour third-party limit with reset time from endedAt and skips retro", async () => {
    const errEvent = JSON.stringify({
      event: "result",
      result: {
        status: "ERROR",
        error: "5-hour third-party usage limit reached. Please wait. Resets in 43m33s.",
      },
    });
    await runTicketWith(
      scriptedAgent(antigravity("claude-sonnet-5-5-medium"), [
        { stdout: [agyInit, errEvent], exitCode: 0 },
      ]),
      { now: () => FIXED_END },
    );
    const [runRec, ticketRec] = readPair();
    const expectedReset = new Date(FIXED_END.getTime() + (43 * 60 + 33) * 1000).toISOString();
    expect(runRec.endedAt).toBe(FIXED_END.toISOString());
    expect(runRec.failure?.kind).toBe("limit-reached");
    expect(runRec.failure?.limit).toBe("5-hour third-party");
    expect(runRec.failure?.resetsAt).toBe(expectedReset);
    expect(runRec.failure?.message).toContain("5-hour third-party usage limit reached");
    expect(runRec.retro).toMatchObject({ outcome: "skipped", reason: "limit reached" });
    expect(ticketRec).toMatchObject({ outcome: "failed", failure: runRec.failure });
  });

  it("records the real exit-3 Individual quota + AGY_ERROR message and skips retro", async () => {
    await runTicketWith(
      scriptedAgent(antigravity("gemini-4-neon"), [
        {
          stdout: [agyInit],
          stderr: [
            "error: Individual quota reached. You have exhausted your quota for this model. Resets in 4h3m32s.",
            'AGY_ERROR:{"status":"RESOURCE_EXHAUSTED","error_code":429}',
          ],
          exitCode: 3,
        },
      ]),
      { now: () => FIXED_END },
    );
    const [runRec, ticketRec] = readPair();
    const expectedReset = new Date(
      FIXED_END.getTime() + (4 * 3600 + 3 * 60 + 32) * 1000,
    ).toISOString();
    expect(runRec.failure?.kind).toBe("limit-reached");
    expect(runRec.failure?.resetsAt).toBe(expectedReset);
    expect(runRec.retro).toMatchObject({ outcome: "skipped", reason: "limit reached" });
    expect(ticketRec).toMatchObject({ outcome: "failed", failure: runRec.failure });
  });
});

describe("Claude Code refusal and agent-written text", () => {
  it("records a Claude Code limit refusal built in the shape of the captured event (not real output)", async () => {
    // Built in the shape of fixtures/antigravity/claude-code-limit-event.jsonl — not real refusal output.
    const captured = JSON.parse(
      readFileSync(join(FIXTURES, "claude-code-limit-event.jsonl"), "utf8").trim(),
    ) as { type: string; rate_limit_info: Record<string, unknown> };
    const syntheticRefusal = JSON.stringify({
      ...captured,
      rate_limit_info: {
        ...captured.rate_limit_info,
        status: "rejected",
        rateLimitType: "five_hour",
        resetsAt: 1797031800,
        utilization: 1,
        unifiedWindows: {
          five_hour: { utilization: 1, resetsAt: 1797031800, status: "rejected" },
          seven_day: { utilization: 0.28, resetsAt: 1797544800, status: "allowed" },
        },
      },
    });
    await runTicketWith(
      scriptedAgent(claudeCode("sonnet"), [
        { stdout: [claudeInit, syntheticRefusal], stderr: ["usage limit reached"], exitCode: 1 },
      ]),
      { now: () => FIXED_END },
    );
    const [runRec, ticketRec] = readPair();
    expect(runRec.failure).toMatchObject({
      kind: "limit-reached",
      limit: "5-hour",
      resetsAt: new Date(1797031800 * 1000).toISOString(),
    });
    expect(runRec.retro).toMatchObject({ outcome: "skipped", reason: "limit reached" });
    expect(ticketRec).toMatchObject({ outcome: "failed", failure: runRec.failure });
  });

  it("gives other when an agent writes about a usage limit and then fails for another reason", async () => {
    const assistantMsg = JSON.stringify({
      type: "assistant",
      message: {
        role: "assistant",
        type: "message",
        content: [
          { type: "text", text: "5-hour third-party usage limit reached. Resets in 43m33s." },
        ],
      },
      session_id: "s-1",
    });
    const resultMsg = JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      session_id: "s-1",
      result: "5-hour third-party usage limit reached. Resets in 43m33s.",
    });
    await runTicketWith(
      scriptedAgent(claudeCode("sonnet"), [
        { stdout: [claudeInit, assistantMsg, resultMsg], exitCode: 1 },
        { stdout: [claudeRetroOk] },
      ]),
    );
    const [runRec, ticketRec] = readPair();
    expect(runRec.failure?.kind).toBe("other");
    expect(runRec.retro).toMatchObject({ outcome: "done" });
    expect(ticketRec.failure?.kind).toBe("other");
  });
});

describe("tool calls and tool results that mention a limit", () => {
  // With nothing on stderr and no result, Sandcastle's error holds the last raw lines of the stream.
  const LIMIT_TEXT = "5-hour third-party usage limit reached. Resets in 43m33s.";
  it.each<[string, () => AgentProvider, Record<string, unknown>]>([
    [
      "a Claude Code tool result",
      () => claudeCode("sonnet"),
      {
        type: "user",
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "t-1", content: LIMIT_TEXT }],
        },
        session_id: "s-1",
      },
    ],
    [
      "a Claude Code tool call",
      () => claudeCode("sonnet"),
      {
        type: "assistant",
        message: {
          role: "assistant",
          type: "message",
          content: [
            { type: "tool_use", id: "t-1", name: "Bash", input: { command: `echo ${LIMIT_TEXT}` } },
          ],
        },
        session_id: "s-1",
      },
    ],
    [
      "an Antigravity tool call",
      () => antigravity("gemini-4-neon"),
      {
        event: "step_update",
        tool_name: "run_command",
        tool_info: { parameters: { CommandLine: `echo ${LIMIT_TEXT}` } },
      },
    ],
  ])("gives other when an agent dies silently after %s about a limit", async (_, agent, event) => {
    const init = agent().name === "antigravity" ? agyInit : claudeInit;
    await runTicketWith(
      scriptedAgent(agent(), [
        { stdout: [init, JSON.stringify(event)], exitCode: 1 },
        { stdout: [claudeRetroOk] },
      ]),
      { readQuota: () => undefined },
    );
    const [runRec] = readPair();
    expect(runRec.failure?.message).toContain("usage limit reached");
    expect(runRec.failure?.kind).toBe("other");
    expect(runRec.retro.reason).not.toBe("limit reached");
  });
});

describe("quota fallback for reset time", () => {
  const agyErr = JSON.stringify({
    event: "result",
    result: { status: "ERROR", error: "5-hour third-party usage limit reached." },
  });

  it("reads reset time from the quota reading when the message omits one, or leaves it unknown", async () => {
    await runTicketWith(
      scriptedAgent(antigravity("claude-sonnet-5-5-medium"), [{ stdout: [agyErr] }]),
      {
        now: () => FIXED_END,
        readQuota: () => ({
          provider: "antigravity",
          limits: [
            {
              label: "Claude and GPT models: Five Hour Limit Remaining",
              remaining: 0,
              resetsAt: "2026-12-15T18:30:00.000Z",
              readAt: FIXED_END.toISOString(),
            },
          ],
        }),
      },
    );
    const [firstRun] = readPair();
    expect(firstRun.failure).toMatchObject({
      kind: "limit-reached",
      limit: "5-hour third-party",
      resetsAt: "2026-12-15T18:30:00.000Z",
    });

    await runTicketWith(
      scriptedAgent(antigravity("claude-sonnet-5-5-medium"), [{ stdout: [agyErr] }]),
      {
        now: () => FIXED_END,
        readQuota: () => ({ provider: "antigravity", limits: [], unknown: "offline" }),
      },
    );
    const secondRun = readRecords()
      .filter((r): r is RunRecord => r.kind === "run")
      .at(-1);
    expect(secondRun?.failure?.kind).toBe("limit-reached");
    expect(secondRun?.failure?.resetsAt).toBeUndefined();
  });
});

function setupBehindBranch(): Publisher {
  git(dir, "checkout", "-b", BRANCH);
  writeFileSync(join(dir, TICKET), "# Ticket\n\n**Blocked by:** None\n\n**Status:** done\n");
  writeFileSync(join(dir, "feature.txt"), "work\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-m", "done");
  const head = git(dir, "rev-parse", "HEAD");
  git(dir, "push", "-u", "origin", BRANCH);
  git(dir, "checkout", "main");
  writeFileSync(join(dir, "base.txt"), "ahead\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-m", "base ahead");
  git(dir, "push", "origin", "main");
  return {
    openPullRequest: () => Promise.resolve("https://example.test/pull/9"),
    findOpenPullRequest: () =>
      Promise.resolve({
        number: 9,
        url: "https://example.test/pull/9",
        head,
        draft: false,
        checks: [],
      }),
    mergePullRequest: () => Promise.resolve(),
    commentOnPullRequest: () => Promise.resolve(),
    markPullRequestReady: () => Promise.resolve(),
    readReviewComments: () =>
      Promise.resolve({ account: "dev", threads: [], reviews: [], comments: [] }),
    convertToDraft: () => Promise.resolve(),
    readPullRequestBody: () => Promise.resolve(""),
    updatePullRequestBody: () => Promise.resolve(),
    readEarlierChecks: () => Promise.resolve([]),
    readVisibility: () => Promise.resolve("public"),
  };
}

const V7_TOKENS = { input: null, output: null, cacheRead: null, cacheWrite: null };
const V7_RECORDS = [
  {
    schemaVersion: 7,
    kind: "run",
    session: "s1",
    project: "p",
    ticket: "f/01",
    ticketPath: TICKET,
    branch: BRANCH,
    role: "implementer",
    roleHash: "abc123456789",
    provider: "claude-code",
    model: "sonnet",
    startedAt: "2026-12-10T10:00:00.000Z",
    endedAt: "2026-12-10T10:01:00.000Z",
    outcome: "failed",
    start: "new",
    tokens: V7_TOKENS,
    commits: [],
    retro: { outcome: "skipped", reason: "off", tokens: V7_TOKENS, commits: [], findings: [] },
  },
  {
    schemaVersion: 7,
    kind: "ticket",
    session: "s1",
    project: "p",
    ticket: "f/01",
    ticketPath: TICKET,
    branch: BRANCH,
    startedAt: "2026-12-10T10:00:00.000Z",
    ticketBlob: "blob1",
    startedBy: "run",
    endedAt: "2026-12-10T10:01:00.000Z",
    outcome: "failed",
    pullRequest: null,
  },
  {
    schemaVersion: 7,
    kind: "run",
    session: "s2",
    project: "p",
    ticket: "f/02",
    ticketPath: ".scratch/f/issues/02-b.md",
    branch: "sandcastle/f/02-b",
    role: "implementer",
    roleHash: "abc123456789",
    provider: "antigravity",
    model: "claude-sonnet-5-5-medium",
    startedAt: "2026-12-10T10:02:00.000Z",
    endedAt: "2026-12-10T10:03:00.000Z",
    outcome: "asked",
    question: 1,
    start: "new",
    agentSession: "conv-old",
    tokens: V7_TOKENS,
    commits: [],
    retro: { outcome: "skipped", reason: "asked", tokens: V7_TOKENS, commits: [], findings: [] },
  },
  {
    schemaVersion: 7,
    kind: "ticket",
    session: "s2",
    project: "p",
    ticket: "f/02",
    ticketPath: ".scratch/f/issues/02-b.md",
    branch: "sandcastle/f/02-b",
    startedAt: "2026-12-10T10:02:00.000Z",
    ticketBlob: "blob2",
    startedBy: "run",
    endedAt: "2026-12-10T10:03:00.000Z",
    outcome: "asked",
    pullRequest: null,
    question: { number: 1, text: "Which?", role: "implementer" },
  },
];

describe("failed plans", () => {
  it("records failure on a failed plan and skips its retro on a limit", async () => {
    rmSync(join(dir, ".scratch/f/issues"), { recursive: true, force: true });
    git(dir, "add", "-A");
    git(dir, "commit", "-m", "spec only");
    const agyErr = JSON.stringify({
      event: "result",
      result: { status: "ERROR", error: "5-hour third-party usage limit reached. Resets in 10m." },
    });
    const quiet = sink();
    const res = await plan({
      cwd: dir,
      feature: "f",
      now: () => FIXED_END,
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher: noopPublisher,
      agent: () => scriptedAgent(antigravity("claude-opus-5-5-medium"), [{ stdout: [agyErr] }]),
    });
    expect(res.outcome).toBe("failed");
    const [runRec, ticketRec] = readPair();
    expect(runRec).toMatchObject({
      ticket: "f/plan",
      role: "planner",
      outcome: "failed",
      failure: {
        kind: "limit-reached",
        limit: "5-hour third-party",
        resetsAt: new Date(FIXED_END.getTime() + 10 * 60 * 1000).toISOString(),
      },
      retro: { outcome: "skipped", reason: "limit reached" },
    });
    expect(ticketRec).toMatchObject({
      ticket: "f/plan",
      outcome: "failed",
      failure: runRec.failure,
    });
  });
});

describe("failed merges", () => {
  it("records failure in a failed merger run record and skips its retro with limit reached", async () => {
    const publisher = setupBehindBranch();
    const quiet = sink();
    const agyErr = JSON.stringify({
      event: "result",
      result: { status: "ERROR", error: "5-hour third-party usage limit reached. Resets in 20m." },
    });
    const limitMerge = await merge({
      cwd: dir,
      ticket: "f/01",
      now: () => FIXED_END,
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher,
      agent: () => scriptedAgent(antigravity("claude-opus-5-5-medium"), [{ stdout: [agyErr] }]),
    });
    expect(limitMerge.outcome).toBe("not-merged");
    const limitRun = readRecords().find(
      (r): r is RunRecord => r.kind === "run" && r.role === "merger",
    );
    expect(limitRun).toMatchObject({
      schemaVersion: RECORD_SCHEMA_VERSION,
      outcome: "failed",
      failure: {
        kind: "limit-reached",
        limit: "5-hour third-party",
        resetsAt: new Date(FIXED_END.getTime() + 20 * 60 * 1000).toISOString(),
      },
      retro: { outcome: "skipped", reason: "limit reached" },
    });

    const otherMerge = await merge({
      cwd: dir,
      ticket: "f/01",
      now: () => FIXED_END,
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher,
      agent: () =>
        scriptedAgent(claudeCode("opus"), [{ stderr: ["merge tool crashed"], exitCode: 1 }]),
    });
    expect(otherMerge.outcome).toBe("not-merged");
    const otherRun = readRecords()
      .filter((r): r is RunRecord => r.kind === "run" && r.role === "merger")
      .at(-1);
    expect(otherRun?.failure?.kind).toBe("other");
    expect(otherRun?.failure?.message).toContain("merge tool crashed");
    expect(otherRun?.retro).toMatchObject({ outcome: "skipped", reason: "the run failed" });
  });

  it("records did-not-start when a merger setup command fails", async () => {
    const publisher = setupBehindBranch();
    mkdirSync(join(dir, ".isengard"), { recursive: true });
    writeFileSync(
      join(dir, ".isengard/config.json"),
      JSON.stringify({ sandbox: "no-sandbox", setup: ["echo merger-setup-boom >&2; exit 7"] }),
    );
    const quiet = sink();
    const res = await merge({
      cwd: dir,
      ticket: "f/01",
      now: () => FIXED_END,
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher,
      agent: () => scriptedAgent(claudeCode("opus"), [{ exitCode: 0 }]),
    });
    expect(res.outcome).toBe("not-merged");
    const runRec = readRecords().find(
      (r): r is RunRecord => r.kind === "run" && r.role === "merger",
    );
    expect(runRec?.failure?.kind).toBe("did-not-start");
    expect(runRec?.failure?.message).toContain("merger-setup-boom");
    expect(runRec?.retro).toMatchObject({ outcome: "skipped", reason: "the run did not start" });
  });
});

describe("the branch of a run that crashed", () => {
  const failedRefs = () => git(dir, "for-each-ref", "--format=%(refname)", "refs/isengard/failed/");

  it("is removed so the ticket starts over, with the commits kept in a failed-branch ref", async () => {
    const commit = "echo work > work.txt && git add work.txt && git commit -q -m work";
    const result = await runTicketWith(
      scriptedAgent(claudeCode("sonnet"), [
        { shell: commit, stdout: [claudeInit], stderr: ["boom"], exitCode: 1 },
        { stdout: [claudeRetroOk] },
      ]),
      { now: () => FIXED_END },
    );
    expect(result.results.at(0)?.outcome).toBe("failed");
    expect(git(dir, "branch", "--list", BRANCH)).toBe("");
    const ref = failedBranchRef(BRANCH, FIXED_END);
    expect(ref).toBe(`refs/isengard/failed/${BRANCH}/2026-12-15T140000Z`);
    expect(failedRefs()).toBe(ref);
    expect(git(dir, "log", "--format=%s", `main..${ref}`)).toBe("work");
  });

  it("is removed without a failed-branch ref when the agent committed nothing", async () => {
    await runTicketWith(
      scriptedAgent(claudeCode("sonnet"), [
        { stdout: [claudeInit], stderr: ["boom"], exitCode: 1 },
        { stdout: [claudeRetroOk] },
      ]),
    );
    expect(git(dir, "branch", "--list", BRANCH)).toBe("");
    expect(failedRefs()).toBe("");
  });
});

describe("reading older schema version 7 records", () => {
  it("still reads version 7 records that have no failure field", () => {
    mkdirSync(join(dir, ".isengard"), { recursive: true });
    const lines = V7_RECORDS.map((r) => JSON.stringify(r)).join("\n");
    writeFileSync(join(dir, ".isengard/runs.jsonl"), `${lines}\n`);
    expect(lastTicketOutcomes(dir).get("f/01")).toBe("failed");
    expect(latestAttempts(dir).get("f/01")).toEqual({
      outcome: "failed",
      ticketBlob: "blob1",
      retried: false,
    });
    expect(openQuestionRecords(dir).get("f/02")).toEqual({
      number: 1,
      text: "Which?",
      role: "implementer",
    });
    expect(lastAskedRun(dir, "f/02")).toEqual({
      role: "implementer",
      question: 1,
      agentSession: "conv-old",
      provider: "antigravity",
      model: "claude-sonnet-5-5-medium",
    });
    expect(latestTicketProvider(dir)).toBe("antigravity");
  });
});
