import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeCode, type AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { answer } from "../src/answer.ts";
import type { PullRequestRequest } from "../src/publisher.ts";
import type { RunRecord, TicketRecord } from "../src/records.ts";
import { run } from "../src/session.ts";

let dir: string;
let remote: string;
let home: string;

const TICKET = ".scratch/f/issues/01-a.md";
const BRANCH = "sandcastle/f/01-a";
const SESSION = "6f1c0d0e-52d1-4a4e-9a57-3c2f4c1d9b10";
const MARKER = "Isengard ran the project's check";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const setStatus = (status: string) =>
  `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** ${status}/' ${TICKET} && git add -A && git commit -qm "work"`;
const FIX = "echo fixed > fixed.flag && git add -A && git commit -qm fix";
const ASK =
  `printf '\\n## Questions\\n\\n### Question 1\\n\\n- **What:** Which way?\\n' >> ${TICKET} && ` +
  setStatus("needs-info");
const CHECK = ["echo boom-output >&2; test -f fixed.flag"];

const RESULT_LINES = [
  JSON.stringify({
    type: "system",
    subtype: "init",
    cwd: "/work",
    session_id: SESSION,
    model: "m",
    permissionMode: "default",
  }),
  JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    session_id: SESSION,
    usage: {
      input_tokens: 1,
      output_tokens: 1,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
    },
    result: "ok",
  }),
];

interface Call {
  role: string;
  prompt: string;
  resumeSession: string | undefined;
}

interface Scripts {
  implementer: string;
  fixUp: string;
  /** The reviewer's ordinary runs; `true` when absent. */
  reviewer?: string;
  /** Provider cannot resume. */
  noResume?: boolean;
  /** Provider reports no session id. */
  noSession?: boolean;
}

const calls: Call[] = [];

const STORAGE: NonNullable<AgentProvider["sessionStorage"]> = {
  captureToHost: () => Promise.resolve(),
  resumeIntoSandbox: () => Promise.resolve(),
  readHostSession: () => Promise.resolve(undefined),
  existsOnHost: () => Promise.resolve(true),
  hostSessionFilePath: () => undefined,
  findByIdOnHost: () => Promise.resolve({ path: "/fake", searchedRoot: "/fake" }),
};

function agentFor(role: string, scripts: Scripts, stream: string): AgentProvider {
  const agent: AgentProvider = {
    ...claudeCode("sonnet"),
    name: "claude-code",
    env: {},
    captureSessions: false,
    sessionStorage: STORAGE,
    buildPrintCommand: ({ prompt, resumeSession }) => {
      calls.push({ role, prompt, resumeSession });
      const script =
        role === "implementer"
          ? scripts.implementer
          : prompt.includes(MARKER)
            ? scripts.fixUp
            : (scripts.reviewer ?? "true");
      const tail = scripts.noSession ? "" : `; cat '${stream}'`;
      return { command: `sh -c '${`${script}${tail}`.replaceAll("'", "'\\''")}'` };
    },
  };
  const mutable: { sessionStorage?: AgentProvider["sessionStorage"] | undefined } = agent;
  if (scripts.noResume) mutable.sessionStorage = undefined;
  return agent;
}

async function runOnce(scripts: Scripts, extra: Record<string, unknown> = {}) {
  const stream = join(home, "stream");
  writeFileSync(stream, RESULT_LINES.map((l) => `${l}\n`).join(""));
  const requests: PullRequestRequest[] = [];
  const logs: string[] = [];
  const result = await run({
    cwd: dir,
    dryRun: false,
    log: (line) => void logs.push(line),
    warn: (line) => void logs.push(line),
    agent: (role: string) => agentFor(role, scripts, stream),
    sandbox: noSandbox(),
    publisher: {
      openPullRequest(request) {
        requests.push(request);
        git(request.cwd, "push", "-u", "origin", request.branch);
        return Promise.resolve(`https://example.test/pull/${String(requests.length)}`);
      },
    },
    ...extra,
  });
  return { requests, result, logs };
}

function records(): Record<string, unknown>[] {
  return readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

function ticketRecord(): TicketRecord {
  const found = records()
    .filter((r) => r.kind === "ticket")
    .at(-1);
  if (!found) throw new Error("expected a ticket record");
  return found as unknown as TicketRecord;
}

function fixUpRuns(): RunRecord[] {
  return records().filter(
    (r) => r.kind === "run" && r.checkFixUp === true,
  ) as unknown as RunRecord[];
}

function fixUpCall(): Call {
  const found = calls.find((c) => c.prompt.includes(MARKER));
  if (!found) throw new Error("expected a fix-up call");
  return found;
}

function onlyFixUpRun(): RunRecord {
  const found = fixUpRuns();
  const first = found.at(0);
  if (found.length !== 1 || !first)
    throw new Error(`expected one fix-up run, got ${String(found.length)}`);
  return first;
}

function writeConfig(config: Record<string, unknown>): void {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify(config));
}

function firstRequest(requests: PullRequestRequest[]): PullRequestRequest {
  const first = requests.at(0);
  if (!first) throw new Error("expected a pull request");
  return first;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-fix-"));
  remote = mkdtempSync(join(tmpdir(), "isengard-fix-remote-"));
  home = mkdtempSync(join(tmpdir(), "isengard-fix-home-"));
  process.env.ISENGARD_HOME = home;
  calls.length = 0;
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
  writeConfig({ check: CHECK });
});

afterEach(() => {
  for (const d of [dir, remote, home]) rmSync(d, { recursive: true, force: true });
});

describe("the fix-up after a failing check", () => {
  it("resumes the last role's session, then opens a normal pull request with outcome fixed", async () => {
    const { requests, result } = await runOnce({ implementer: setStatus("done"), fixUp: FIX });

    expect(result.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(firstRequest(requests).draft).toBeUndefined();
    const record = ticketRecord();
    expect(record.check?.outcome).toBe("fixed");
    expect(record.check?.attempts).toHaveLength(2);

    const call = fixUpCall();
    expect(call.role).toBe("reviewer");
    expect(call.resumeSession).toBe(SESSION);
    expect(call.prompt).toContain(CHECK[0]);
    expect(call.prompt).toContain("boom-output\n");
    expect(call.prompt).toMatch(/loosen/);

    const fixUp = onlyFixUpRun();
    expect(fixUp).toMatchObject({ role: "reviewer", start: "resumed", checkFixUp: true });
    expect(fixUp.retro).toBeDefined();
    expect(records().filter((r) => r.kind === "run" && r.role === "reviewer")).toHaveLength(2);
  });

  it("opens a draft pull request that names the failing commands, with no output, when it still fails", async () => {
    const { requests, result } = await runOnce({ implementer: setStatus("done"), fixUp: "true" });

    expect(result.results.map((r) => r.outcome)).toEqual(["check-failed"]);
    const pr = firstRequest(requests);
    expect(pr.draft).toBe(true);
    expect(pr.body).toContain("after one fix-up");
    expect(pr.body).toContain(CHECK[0]);
    expect(pr.body).not.toContain("boom-output\n");
    const record = ticketRecord();
    expect(record.outcome).toBe("check-failed");
    expect(record.check?.outcome).toBe("failed");
    expect(record.check?.attempts).toHaveLength(2);
    expect(calls.filter((c) => c.prompt.includes(MARKER))).toHaveLength(1);
  });

  it("opens a draft pull request when the fixed ticket is ready-for-human", async () => {
    const { requests, result } = await runOnce({
      implementer: setStatus("ready-for-human"),
      fixUp: FIX,
    });
    expect(result.results.map((r) => r.outcome)).toEqual(["ready-for-human"]);
    expect(firstRequest(requests).draft).toBe(true);
    expect(ticketRecord().check?.outcome).toBe("fixed");
  });

  it.each([
    ["the provider cannot resume", { noResume: true }],
    ["no session id was captured", { noSession: true }],
  ])("starts fresh with the role's prompt and the ticket text when %s", async (_name, flags) => {
    const { requests } = await runOnce({ implementer: setStatus("done"), fixUp: FIX, ...flags });

    expect(firstRequest(requests).draft).toBeUndefined();
    const call = fixUpCall();
    expect(call.resumeSession).toBeUndefined();
    expect(call.prompt).toContain("# Role: reviewer");
    expect(call.prompt).toContain("# Add the thing");
    const fixUp = onlyFixUpRun();
    expect(fixUp.start).toBe("fresh");
    expect(fixUp.startReason).toBeTruthy();
    expect(ticketRecord().check?.outcome).toBe("fixed");
  });
});

describe("where the fix-up leaves the ticket", () => {
  it("ends asked with no pull request when it asks a Question, and checks again once answered", async () => {
    const first = await runOnce({ implementer: setStatus("done"), fixUp: ASK });
    expect(first.result.results.map((r) => r.outcome)).toEqual(["asked"]);
    expect(first.requests).toHaveLength(0);
    expect(onlyFixUpRun().outcome).toBe("asked");

    await answer({ cwd: dir, ticket: "f/1", text: "This way.", log: () => undefined });
    const second = await runOnce({
      implementer: setStatus("done"),
      fixUp: "true",
      reviewer: `${FIX} && ${setStatus("done")}`,
    });
    expect(second.result.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(firstRequest(second.requests).draft).toBeUndefined();
    expect(ticketRecord().check?.outcome).toBe("passed");
  });

  it("ends blocked with no pull request when it leaves another status", async () => {
    const { requests, result } = await runOnce({
      implementer: setStatus("done"),
      fixUp: setStatus("wontfix"),
    });
    expect(result.results.map((r) => r.outcome)).toEqual(["blocked"]);
    expect(requests).toHaveLength(0);
    expect(existsSync(join(dir, "fixed.flag"))).toBe(false);
  });

  it("ends failed, keeping the branch, when the fix-up run fails", async () => {
    const { requests, result } = await runOnce({
      implementer: setStatus("done"),
      fixUp: "exit 1",
    }).catch((error: unknown) => ({
      requests: [],
      result: { results: [{ outcome: String(error) }] },
    }));
    expect(requests).toHaveLength(0);
    expect(result.results.at(0)?.outcome).not.toBe("done");
    expect(ticketRecord().outcome).toBe("failed");
    expect(git(dir, "branch", "--list", BRANCH)).toContain(BRANCH);
  });
});

const RESET = "2026-12-15T18:30:00.000Z";
const NOW = new Date("2026-12-15T15:00:00.000Z");
const AFTER_RESET = new Date("2026-12-15T19:00:00.000Z");
const REVIEW = "echo r > review.txt && git add -A && git commit -qm review";
const PAUSING: Scripts = { implementer: setStatus("done"), reviewer: REVIEW, fixUp: FIX };

/** Reads at the start and before the reviewer find the quota; the one before the fix-up finds it low. */
function lowBeforeFixUp(reads: { count: number }) {
  return () => {
    reads.count++;
    const remaining = reads.count >= 3 ? 0.04 : 0.8;
    return {
      provider: "claude-code",
      limits: [{ label: "5-hour", remaining, resetsAt: RESET, readAt: "2026-12-15T14:50:00.000Z" }],
    };
  };
}

const enoughQuota = () => ({
  provider: "claude-code",
  limits: [
    { label: "5-hour", remaining: 0.8, resetsAt: RESET, readAt: "2026-12-15T18:50:00.000Z" },
  ],
});

async function pauseBeforeFixUp() {
  const reads = { count: 0 };
  const paused = await runOnce(PAUSING, { now: () => NOW, readQuota: lowBeforeFixUp(reads) });
  return { paused, reads };
}

function fixTheBranch(): void {
  git(dir, "checkout", "-q", BRANCH);
  writeFileSync(join(dir, "fixed.flag"), "fixed\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "human fix");
  git(dir, "checkout", "-q", "main");
}

describe("a low quota before the fix-up", () => {
  it("pauses at the last role with the failed attempt recorded, no fix-up run and no pull request", async () => {
    const { paused } = await pauseBeforeFixUp();

    expect(paused.result.results.map((r) => r.outcome)).toEqual(["paused"]);
    expect(paused.requests).toHaveLength(0);
    expect(fixUpRuns()).toHaveLength(0);
    expect(git(dir, "branch", "--list", BRANCH)).toContain(BRANCH);
    const record = ticketRecord();
    expect(record).toMatchObject({
      outcome: "paused",
      pause: { role: "reviewer", provider: "claude-code", checkFixUp: true },
      lowLimit: { remainingPercent: 4 },
    });
    expect(record.check?.outcome).toBe("failed");
    expect(record.check?.attempts).toHaveLength(1);
  });

  it("runs the fix-up without reading the quota under --ignore-quota", async () => {
    const reads = { count: 0 };
    const { requests } = await runOnce(PAUSING, {
      now: () => NOW,
      ignoreQuota: true,
      readQuota: lowBeforeFixUp(reads),
    });

    expect(reads.count).toBe(0);
    expect(firstRequest(requests).draft).toBeUndefined();
    expect(onlyFixUpRun().start).toBe("resumed");
  });
});

describe("continuing a ticket paused at the fix-up", () => {
  it("runs the check first and opens the pull request without any agent run when it passes", async () => {
    await pauseBeforeFixUp();
    fixTheBranch();
    const before = calls.length;

    const { requests, result } = await runOnce(PAUSING, {
      now: () => AFTER_RESET,
      readQuota: enoughQuota,
    });

    expect(calls).toHaveLength(before);
    expect(result.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(firstRequest(requests).draft).toBeUndefined();
    const record = ticketRecord();
    expect(record.check?.outcome).toBe("passed");
    expect(record.check?.attempts).toHaveLength(1);
  });

  it("runs the fix-up resuming the last role's session, then checks again, when the check fails", async () => {
    await pauseBeforeFixUp();

    const { requests, result } = await runOnce(PAUSING, {
      now: () => AFTER_RESET,
      readQuota: enoughQuota,
    });

    expect(result.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(firstRequest(requests).draft).toBeUndefined();
    expect(fixUpCall().resumeSession).toBe(SESSION);
    expect(onlyFixUpRun()).toMatchObject({ role: "reviewer", start: "resumed" });
    const record = ticketRecord();
    expect(record.check?.outcome).toBe("fixed");
    expect(record.check?.attempts).toHaveLength(2);
  });

  it("opens a draft pull request when the check still fails after the continued fix-up", async () => {
    await pauseBeforeFixUp();

    const { requests, result } = await runOnce(
      { ...PAUSING, fixUp: "true" },
      { now: () => AFTER_RESET, readQuota: enoughQuota },
    );

    expect(result.results.map((r) => r.outcome)).toEqual(["check-failed"]);
    expect(firstRequest(requests).draft).toBe(true);
  });
});
