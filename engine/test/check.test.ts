import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { plan } from "../src/plan.ts";
import type { PullRequestOpener, PullRequestRequest } from "../src/publisher.ts";
import {
  appendRecord,
  lastAskedRun,
  lastRoleSession,
  lastTicketOutcomes,
  lastTicketRecords,
  latestAttempts,
  openQuestionRecords,
  pausedTicketRecords,
  RECORD_SCHEMA_VERSION,
  UNKNOWN_TOKENS,
  type RunRecord,
  type TicketRecord,
} from "../src/records.ts";
import { run, type RunOptions } from "../src/session.ts";
import { readStatus, type LiveStatus } from "../src/status.ts";

let dir: string;
let remote: string;

const TICKET = ".scratch/f/issues/01-a.md";
const BRANCH = "sandcastle/f/01-a";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function fakeAgent(script: string, name = "fake"): AgentProvider {
  return {
    name,
    env: {},
    captureSessions: false,
    buildPrintCommand: () => ({ command: `sh -c '${script.replaceAll("'", "'\\''")}'` }),
    parseStreamLine: () => [],
  };
}

const setStatus = (status: string) =>
  `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** ${status}/' ${TICKET} && git add -A && git commit -qm "work"`;

const askQuestion =
  `printf '\\n## Questions\\n\\n### Question 1\\n\\n- **What:** Which way?\\n' >> ${TICKET} && ` +
  setStatus("needs-info");

function writeConfig(config: Record<string, unknown>): void {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(join(dir, ".isengard/config.json"), `${JSON.stringify(config, null, 2)}\n`);
}

function readRecords(): Record<string, unknown>[] {
  const file = join(dir, ".isengard/runs.jsonl");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

function latestTicketRecord(): TicketRecord | undefined {
  const found = readRecords().filter((record) => record.kind === "ticket");
  return found.at(-1) as TicketRecord | undefined;
}

function fakePublisher(onOpen?: () => void) {
  const requests: PullRequestRequest[] = [];
  const publisher: PullRequestOpener = {
    openPullRequest(request) {
      onOpen?.();
      requests.push(request);
      git(request.cwd, "push", "-u", "origin", request.branch);
      return Promise.resolve(`https://example.test/pull/${String(requests.length)}`);
    },
  };
  return { requests, publisher };
}

async function runTicketOnce(script: string, extra: Partial<RunOptions> = {}, onOpen?: () => void) {
  const { requests, publisher } = fakePublisher(onOpen);
  const logs: string[] = [];
  const result = await run({
    cwd: dir,
    dryRun: false,
    log: (line) => {
      logs.push(line);
    },
    warn: (line) => {
      logs.push(line);
    },
    agent: (role) => fakeAgent(role === "reviewer" ? "true" : script),
    sandbox: noSandbox(),
    publisher,
    ...extra,
  });
  return { requests, result, logs };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-check-"));
  remote = mkdtempSync(join(tmpdir(), "isengard-check-remote-"));
  git(remote, "init", "--bare", "-b", "main");
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "t@example.test");
  git(dir, "config", "user.name", "Test");
  git(dir, "remote", "add", "origin", remote);
  mkdirSync(join(dir, ".scratch/f/issues"), { recursive: true });
  writeFileSync(join(dir, ".scratch/f/spec.md"), "# Spec for f\n");
  writeFileSync(
    join(dir, TICKET),
    "# Add the thing\n\n**Blocked by:** None\n\n**Status:** ready-for-agent\n",
  );
  git(dir, "add", "-A");
  git(dir, "commit", "-m", "tickets");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(remote, { recursive: true, force: true });
});

describe("without check configured", () => {
  it("leaves pull request, records, live status, summary and console output unchanged", async () => {
    const { requests, result, logs } = await runTicketOnce(setStatus("done"));
    expect(result.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(requests).toHaveLength(1);
    expect(requests.at(0)?.draft).toBeUndefined();

    const record = latestTicketRecord();
    expect(record?.schemaVersion).toBe(RECORD_SCHEMA_VERSION);
    expect(record?.outcome).toBe("done");
    expect(record ? "check" in record : true).toBe(false);

    const joined = logs.join("\n");
    expect(joined).not.toContain("Running check");
    expect(joined).not.toContain("check failed");
    const status = readStatus(dir);
    expect(status?.finished.at(0) ? "check" in (status.finished.at(0) ?? {}) : true).toBe(false);
  });
});

function requireRecord(): TicketRecord {
  const record = latestTicketRecord();
  if (!record) throw new Error("expected a ticket record");
  return record;
}

function requirePr(requests: PullRequestRequest[]): PullRequestRequest {
  const pr = requests.at(0);
  if (!pr) throw new Error("expected an opened pull request");
  return pr;
}

describe("passing check", () => {
  it("opens the pull request as before and records check.outcome passed without output", async () => {
    const statusPath = join(dir, ".isengard/status.json");
    const duringPath = join(dir, "during-check.json");
    let statusAtPr: LiveStatus | undefined;
    writeConfig({
      check: [`echo secret-pass-output && cp '${statusPath}' '${duringPath}'`, "echo second-ok"],
    });

    const { requests, result, logs } = await runTicketOnce(setStatus("done"), {}, () => {
      statusAtPr = readStatus(dir);
    });

    expect(result.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(requests).toHaveLength(1);
    expect(requirePr(requests).draft).toBeUndefined();

    const record = requireRecord();
    expect(record.schemaVersion).toBe(13);
    expect(record.outcome).toBe("done");
    expect(record.check?.outcome).toBe("passed");
    const cmds = record.check?.attempts.at(0)?.commands ?? [];
    expect(cmds).toHaveLength(2);
    for (const cmd of cmds) {
      expect(cmd).toMatchObject({ exitCode: 0, timedOut: false });
      expect(cmd.durationMs).toBeGreaterThanOrEqual(0);
      expect("output" in cmd).toBe(false);
    }

    const during = JSON.parse(readFileSync(duringPath, "utf8")) as LiveStatus;
    expect(during.current).toMatchObject({ role: "check", check: { state: "running" } });
    expect(statusAtPr?.current?.check).toEqual({ state: "passed" });
    expect(readStatus(dir)?.finished.at(0)?.check).toEqual({ state: "passed" });
    expect(readFileSync(statusPath, "utf8")).not.toContain("secret-pass-output");
    expect(logs.join("\n")).toContain(`Running check for ${TICKET}`);
    expect(logs.join("\n")).toContain(`Check passed for ${TICKET}`);
  });

  it("runs from the sandbox repository root after setup and copyToWorktree", async () => {
    writeFileSync(join(dir, ".env.example"), "FROM_COPY=1\n");
    writeConfig({
      setup: ["echo setup-ran > .setup-marker"],
      copyToWorktree: [".env.example"],
      check: [
        `test "$(pwd)" != '${dir}' && test -f .setup-marker && test -f .env.example && test -f ${TICKET}`,
      ],
    });

    const { result } = await runTicketOnce(setStatus("done"));
    expect(result.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(latestTicketRecord()?.check?.outcome).toBe("passed");
  });

  it("opens a draft pull request as before for a ready-for-human ticket", async () => {
    writeConfig({ check: ["true"] });
    const { requests, result } = await runTicketOnce(setStatus("ready-for-human"));
    expect(result.results.map((r) => r.outcome)).toEqual(["ready-for-human"]);
    expect(requests.at(0)?.draft).toBe(true);
    expect(latestTicketRecord()?.check?.outcome).toBe("passed");
  });
});

describe("failing check: draft PR, output tail, status and summary", () => {
  it("opens a draft PR naming failing commands with no output and records the last 4,000 chars", async () => {
    const bigStdout = `head-marker-${"x".repeat(4500)}-tail-stdout-secret`;
    const bigStderr = "tail-stderr-secret";
    writeFileSync(
      join(dir, "fail-check.sh"),
      `#!/bin/sh\nprintf '%s\\n' '${bigStdout}'\nprintf '%s\\n' '${bigStderr}' >&2\nexit 2\n`,
    );
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "add failing check script");
    const failCmd = "sh fail-check.sh";
    let statusAtPr: LiveStatus | undefined;
    writeConfig({ check: [failCmd] });

    const { requests, result, logs } = await runTicketOnce(setStatus("done"), {}, () => {
      statusAtPr = readStatus(dir);
    });

    expect(result.results.map((r) => r.outcome)).toEqual(["check-failed"]);
    const pr = requirePr(requests);
    expect(pr.draft).toBe(true);
    expect(pr.body).toMatch(/check failed/i);
    expect(pr.body).toContain(failCmd);
    expect(pr.body).toContain(".isengard/runs.jsonl");
    expect(pr.body).not.toContain("tail-stdout-secret");
    expect(pr.body).not.toContain("tail-stderr-secret");

    const record = requireRecord();
    expect(record).toMatchObject({
      outcome: "check-failed",
      pullRequest: "https://example.test/pull/1",
      check: { outcome: "failed" },
    });
    const cmdRec = record.check?.attempts.at(0)?.commands.at(0);
    expect(cmdRec).toMatchObject({ exitCode: 2, timedOut: false });
    expect(cmdRec?.output?.length).toBe(4000);
    expect(cmdRec?.output).toContain("tail-stdout-secret");
    expect(cmdRec?.output).toContain("tail-stderr-secret");
    expect(cmdRec?.output).not.toContain("head-marker-");

    expect(statusAtPr?.current?.check).toEqual({ state: "failed", failedCommands: [failCmd] });
    expect(readStatus(dir)?.finished.at(0)).toMatchObject({
      ticket: "f/01",
      outcome: "check-failed",
      pullRequest: "https://example.test/pull/1",
      check: { state: "failed", failedCommands: [failCmd] },
    });
    const rawStatus = readFileSync(join(dir, ".isengard/status.json"), "utf8");
    expect(rawStatus).not.toContain("tail-stdout-secret");
    expect(rawStatus).not.toContain("tail-stderr-secret");

    expect(logs.join("\n")).toContain(`Check failed for ${TICKET}: ${failCmd}`);
    const summaryText = logs.find((line) => line.includes("=== Summary")) ?? "";
    expect(summaryText).toContain(
      `Draft pull requests opened (check failed):\n  ${TICKET}: https://example.test/pull/1`,
    );
  });
});

describe("failing check: multiple commands and timeouts", () => {
  it("runs every command in order even after the first fails", async () => {
    const orderFile = join(dir, "check-order.txt");
    writeFileSync(
      join(dir, "step1.sh"),
      `#!/bin/sh\necho first >> '${orderFile}'\necho first-err >&2\nexit 1\n`,
    );
    writeFileSync(join(dir, "step2.sh"), `#!/bin/sh\necho second >> '${orderFile}'\n`);
    writeFileSync(
      join(dir, "step3.sh"),
      `#!/bin/sh\necho third >> '${orderFile}'\necho third-err >&2\nexit 3\n`,
    );
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "add step scripts");
    writeConfig({ check: ["sh step1.sh", "sh step2.sh", "sh step3.sh"] });

    const { requests } = await runTicketOnce(setStatus("done"));
    expect(readFileSync(orderFile, "utf8").trim().split("\n")).toEqual([
      "first",
      "second",
      "third",
      "first",
      "second",
      "third",
    ]);

    const commands = latestTicketRecord()?.check?.attempts.at(0)?.commands ?? [];
    expect(commands.map((c) => c.exitCode)).toEqual([1, 0, 3]);
    expect(commands.at(0)?.output).toContain("first-err");
    expect("output" in (commands.at(1) ?? {})).toBe(false);
    expect(commands.at(2)?.output).toContain("third-err");

    const body = requests.at(0)?.body ?? "";
    expect(body).toContain("- `sh step1.sh`: failed");
    expect(body).toContain("- `sh step2.sh`: passed");
    expect(body).toContain("- `sh step3.sh`: failed");
    expect(body).not.toContain("first-err");
    expect(body).not.toContain("third-err");
  });

  it("fails a command that runs past the timeout with exitCode null, timedOut true, and timeout output", async () => {
    writeConfig({ check: ["echo started; sleep 10", "echo after-timeout"] });
    const { requests, result } = await runTicketOnce(setStatus("done"), {
      checkTimeoutSeconds: 0.15,
    });

    expect(result.results.map((r) => r.outcome)).toEqual(["check-failed"]);
    expect(requests.at(0)?.draft).toBe(true);
    expect(requests.at(0)?.body).toContain("echo started; sleep 10");

    const commands = latestTicketRecord()?.check?.attempts.at(0)?.commands ?? [];
    expect(commands).toHaveLength(2);
    expect(commands.at(0)).toMatchObject({
      command: "echo started; sleep 10",
      exitCode: null,
      timedOut: true,
    });
    expect(commands.at(0)?.output).toMatch(/timed out/i);
    expect(commands.at(1)).toMatchObject({
      command: "echo after-timeout",
      exitCode: 0,
      timedOut: false,
    });
  });
});

const HOST_NOTE =
  "Isengard ran the check on the host before this pull request opened, separately from the project's CI.";

/** The opened pull request's body, checked to hold no command output. */
function bodyWithoutOutput(requests: PullRequestRequest[], secret: string): string {
  const body = requirePr(requests).body;
  expect(body).not.toContain(secret);
  return body;
}

describe("check results in the pull request body", () => {
  it("lists each passed command and says the check ran on the host with no-sandbox", async () => {
    writeConfig({
      sandbox: "no-sandbox",
      check: ["printf 'pass%s' -secret", "printf 'pass%s' -secret >&2"],
    });
    const { requests } = await runTicketOnce(setStatus("done"), { sandbox: undefined });
    const body = bodyWithoutOutput(requests, "pass-secret");
    expect(body).toContain("The agent marked the ticket done.");
    expect(body).toContain("- `printf 'pass%s' -secret`: passed");
    expect(body).toContain("- `printf 'pass%s' -secret >&2`: passed");
    expect(body).toContain(HOST_NOTE);
    expect(body).not.toContain("fix-up");
  });

  it("lists a ready-for-human ticket's check under its draft body", async () => {
    writeConfig({ check: ["true"] });
    const { requests } = await runTicketOnce(setStatus("ready-for-human"));
    const body = requirePr(requests).body;
    expect(body).toContain("a check only a human can do");
    expect(body).toContain("- `true`: passed");
    expect(body).toContain(HOST_NOTE);
  });

  it("lists the last attempt as passed and says a fixed check passed only after a fix-up", async () => {
    const flag = join(dir, ".git", "check-ran-once");
    const command = `test -f '${flag}' || { touch '${flag}'; printf 'fix%s' ed-secret >&2; exit 1; }`;
    writeConfig({ check: [command] });
    const { requests, result } = await runTicketOnce(setStatus("done"));
    expect(result.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(requireRecord().check?.outcome).toBe("fixed");
    expect(requireRecord().check?.attempts.at(0)?.commands.at(0)?.output).toContain("fixed-secret");
    const body = bodyWithoutOutput(requests, "fixed-secret");
    expect(body).toContain(`- \`${command}\`: passed`);
    expect(body).not.toContain(": failed");
    expect(body).toContain("The check passed only after a fix-up.");
    expect(body).toContain(HOST_NOTE);
  });

  it("lists failed, passed and timed out commands in a check-failed draft body", async () => {
    const failing = "printf 'fail%s' -secret >&2; exit 1";
    const slow = "printf 'slow%s' -secret; sleep 10";
    writeConfig({ check: [failing, "true", slow] });
    const { requests, result } = await runTicketOnce(setStatus("done"), {
      checkTimeoutSeconds: 0.15,
    });
    expect(result.results.map((r) => r.outcome)).toEqual(["check-failed"]);
    const body = bodyWithoutOutput(requests, "fail-secret");
    expect(body).not.toContain("slow-secret");
    expect(body).not.toMatch(/timed out after/i);
    const output = requireRecord().check?.attempts.at(-1)?.commands.at(0)?.output;
    expect(output).toContain("fail-secret");
    expect(body).toMatch(/check failed after one fix-up/i);
    expect(body).toContain(`- \`${failing}\`: failed`);
    expect(body).toContain("- `true`: passed");
    expect(body).toContain(`- \`${slow}\`: timed out`);
    expect(body).toContain(HOST_NOTE);
    expect(body).toContain(".isengard/runs.jsonl");
  });

  it("leaves the body unchanged without a check or reviewer", async () => {
    writeConfig({ pipeline: ["implementer"] });
    const { requests } = await runTicketOnce(`printf 'no-check%s' -secret && ${setStatus("done")}`);
    expect(bodyWithoutOutput(requests, "no-check-secret")).toBe(
      [
        `Implements \`${TICKET}\`.`,
        "",
        "The agent marked the ticket done. Review the code and the ticket's ticked acceptance criteria.",
      ].join("\n"),
    );
  });
});

describe("when the check never runs", () => {
  const sentinel = () => join(dir, "check-ran-sentinel");
  const configureSentinelCheck = () => {
    writeConfig({ check: [`touch '${sentinel()}'`] });
  };

  it("skips the check for asked, blocked, no-commits, and failed tickets", async () => {
    configureSentinelCheck();

    await runTicketOnce(askQuestion);
    expect(existsSync(sentinel())).toBe(false);
    expect(latestTicketRecord()?.outcome).toBe("asked");
    expect("check" in (latestTicketRecord() ?? {})).toBe(false);

    git(dir, "branch", "-D", BRANCH);
    await runTicketOnce("echo x > file.txt && git add -A && git commit -qm wip");
    expect(existsSync(sentinel())).toBe(false);
    expect(latestTicketRecord()?.outcome).toBe("blocked");
    expect("check" in (latestTicketRecord() ?? {})).toBe(false);

    git(dir, "branch", "-D", BRANCH);
    await runTicketOnce("true");
    expect(existsSync(sentinel())).toBe(false);
    expect(latestTicketRecord()?.outcome).toBe("no-commits");
    expect("check" in (latestTicketRecord() ?? {})).toBe(false);

    await runTicketOnce("exit 1");
    expect(existsSync(sentinel())).toBe(false);
    expect(latestTicketRecord()?.outcome).toBe("failed");
    expect("check" in (latestTicketRecord() ?? {})).toBe(false);
  });

  it("skips the check for a paused ticket", async () => {
    configureSentinelCheck();
    const { result } = await runTicketOnce(setStatus("done"), {
      firstRoleModel: { role: "implementer", provider: "claude-code", model: "opus" },
      now: () => new Date("2026-12-18T12:00:00.000Z"),
      readQuota: () => ({
        provider: "claude-code",
        limits: [
          {
            label: "5-hour",
            remaining: 0.02,
            resetsAt: "2027-01-01T00:00:00.000Z",
            readAt: "2026-12-18T00:00:00.000Z",
          },
        ],
      }),
    });

    expect(result.results.map((r) => r.outcome)).toEqual(["paused"]);
    expect(existsSync(sentinel())).toBe(false);
    expect("check" in (latestTicketRecord() ?? {})).toBe(false);
  });

  it("skips the check for a plan", async () => {
    rmSync(join(dir, ".scratch/f/issues"), { recursive: true, force: true });
    writeFileSync(join(dir, ".scratch/f/spec.md"), "# Spec\n\n**Status:** ready-for-planner\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "plan ready");
    configureSentinelCheck();

    const { publisher, requests } = fakePublisher();
    const planScript =
      "mkdir -p .scratch/f/issues && " +
      "printf '# One\\n\\n**Status:** ready-for-agent\\n' > .scratch/f/issues/01-one.md && " +
      "perl -pi -e 's/ready-for-planner/planned/' .scratch/f/spec.md && " +
      "git add -A && git commit -qm plan";

    const result = await plan({
      cwd: dir,
      feature: "f",
      log: () => undefined,
      warn: () => undefined,
      agent: (role) => fakeAgent(role === "reviewer" ? "true" : planScript),
      sandbox: noSandbox(),
      publisher,
    });

    expect(result.outcome).toBe("done");
    expect(existsSync(sentinel())).toBe(false);
    expect("check" in (latestTicketRecord() ?? {})).toBe(false);
    expect(requirePr(requests).body).not.toContain("Check commands");
  });
});

const LEGACY_RECORDS = [
  {
    schemaVersion: 1,
    kind: "ticket",
    ticket: "a/01",
    outcome: "done",
    pullRequest: "https://example.test/pull/1",
  },
  { schemaVersion: 2, kind: "ticket", ticket: "a/02", outcome: "blocked", pullRequest: null },
  { schemaVersion: 3, kind: "ticket", ticket: "a/03", outcome: "no-commits", pullRequest: null },
  {
    schemaVersion: 4,
    kind: "run",
    ticket: "a/04",
    role: "implementer",
    outcome: "asked",
    question: 1,
    agentSession: "s-4",
    provider: "claude-code",
  },
  {
    schemaVersion: 4,
    kind: "ticket",
    ticket: "a/04",
    outcome: "asked",
    pullRequest: null,
    question: { number: 1, text: "Which?", role: "implementer" },
  },
  {
    schemaVersion: 5,
    kind: "ticket",
    ticket: "a/05",
    outcome: "failed",
    ticketBlob: "abc",
    pullRequest: null,
  },
  {
    schemaVersion: 6,
    kind: "ticket",
    ticket: "a/06",
    outcome: "ready-for-human",
    pullRequest: "https://example.test/pull/6",
  },
  {
    schemaVersion: 7,
    kind: "ticket",
    ticket: "a/07",
    outcome: "merged",
    pullRequest: "https://example.test/pull/7",
  },
  {
    schemaVersion: 8,
    kind: "ticket",
    ticket: "a/08",
    outcome: "paused",
    pullRequest: null,
    pause: { role: "reviewer", provider: "claude-code" },
  },
  { schemaVersion: 9, kind: "ticket", ticket: "a/09", outcome: "look-again", pullRequest: null },
  { schemaVersion: 10, kind: "ticket", ticket: "a/09", outcome: "not-fixed", pullRequest: null },
  {
    schemaVersion: 11,
    kind: "ticket",
    ticket: "a/11",
    outcome: "done",
    pullRequest: "https://example.test/pull/11",
  },
  {
    schemaVersion: 12,
    kind: "run",
    ticket: "a/12",
    role: "implementer",
    provider: "antigravity",
    model: "claude-sonnet-5-5-medium",
    outcome: "committed",
    agentSession: "s-12",
  },
  {
    schemaVersion: 12,
    kind: "ticket",
    ticket: "a/12",
    outcome: "done",
    pullRequest: "https://example.test/pull/12",
  },
];

describe("record schema version 13 compatibility", () => {
  it("reads records of versions 1 to 12 without rewriting them", () => {
    expect(RECORD_SCHEMA_VERSION).toBe(13);
    mkdirSync(join(dir, ".isengard"), { recursive: true });
    const path = join(dir, ".isengard/runs.jsonl");
    const original = `${LEGACY_RECORDS.map((entry) => JSON.stringify(entry)).join("\n")}\n`;
    writeFileSync(path, original);

    const outcomes = lastTicketOutcomes(dir);
    expect([
      outcomes.get("a/01"),
      outcomes.get("a/02"),
      outcomes.get("a/03"),
      outcomes.get("a/04"),
      outcomes.get("a/05"),
      outcomes.get("a/06"),
      outcomes.get("a/07"),
      outcomes.get("a/08"),
      outcomes.get("a/09"),
      outcomes.get("a/12"),
    ]).toEqual([
      "done",
      "blocked",
      "no-commits",
      "asked",
      "failed",
      "ready-for-human",
      "merged",
      "paused",
      "look-again",
      "done",
    ]);
    expect(openQuestionRecords(dir).get("a/04")).toEqual({
      number: 1,
      text: "Which?",
      role: "implementer",
    });
    expect(lastAskedRun(dir, "a/04")).toMatchObject({ role: "implementer", agentSession: "s-4" });
    expect(lastRoleSession(dir, "a/12", "implementer", "antigravity")).toEqual({
      sessionId: "s-12",
      model: "claude-sonnet-5-5-medium",
    });
    expect(latestAttempts(dir).get("a/05")).toEqual({
      outcome: "failed",
      ticketBlob: "abc",
      retried: false,
    });
    expect(pausedTicketRecords(dir).get("a/08")).toMatchObject({
      role: "reviewer",
      provider: "claude-code",
    });
    expect(lastTicketRecords(dir).get("a/11")).toMatchObject({
      outcome: "done",
      pullRequest: "https://example.test/pull/11",
    });
    expect(lastTicketRecords(dir).get("a/12")).toMatchObject({
      outcome: "done",
      pullRequest: "https://example.test/pull/12",
    });
    expect(readFileSync(path, "utf8")).toBe(original);
  });
});

describe("record schema version 13 switchedFrom", () => {
  it("writes and reads back a run record carrying optional switchedFrom", () => {
    const runRecord: RunRecord = {
      schemaVersion: RECORD_SCHEMA_VERSION,
      kind: "run",
      session: "s-13",
      project: "p",
      ticket: "f/01",
      ticketPath: TICKET,
      role: "planner",
      roleHash: "abc123456789",
      provider: "antigravity",
      model: "gemini-4-neon-high",
      switchedFrom: {
        model: "claude-opus-5-5-medium",
        reason: "antigravity's Weekly Limit is at 3% (minimum 10%), resets 2027-01-01 19:21",
      },
      startedAt: "2026-12-31T16:00:00.000Z",
      endedAt: "2026-12-31T16:05:00.000Z",
      outcome: "committed",
      start: "new",
      agentSession: "conv-13",
      tokens: UNKNOWN_TOKENS,
      branch: BRANCH,
      commits: ["deadbeef"],
      retro: { outcome: "skipped", tokens: UNKNOWN_TOKENS, commits: [], findings: [] },
    };
    appendRecord(dir, runRecord);
    const stored = JSON.parse(
      readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8").trim(),
    ) as RunRecord;
    expect(stored.schemaVersion).toBe(13);
    expect(stored.switchedFrom).toEqual(runRecord.switchedFrom);
    expect(lastRoleSession(dir, "f/01", "planner", "antigravity")).toEqual({
      sessionId: "conv-13",
      model: "gemini-4-neon-high",
    });
  });
});
