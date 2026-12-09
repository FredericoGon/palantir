import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeCode, type AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Publisher, PullRequestRequest } from "../src/publisher.ts";
import { QUESTION, ROLES } from "../src/roles.ts";
import { run } from "../src/session.ts";

let dir: string;
let scratch: string;
let home: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const TICKET = ".scratch/f/issues/01-a.md";
const BRANCH = "sandcastle/f/01-a";

// Lines shaped like the real `claude -p --output-format stream-json --verbose` output (Claude Code 2.1.330).
const SESSION = "6f1c0d0e-52d1-4a4e-9a57-3c2f4c1d9b10";
const LINES = [
  JSON.stringify({ type: "system", subtype: "init", cwd: "/work", session_id: SESSION, model: "claude-sonnet-5-5", permissionMode: "default" }),
  JSON.stringify({
    type: "assistant",
    message: { role: "assistant", type: "message", content: [{ type: "text", text: "I need a decision." }], usage: { input_tokens: 1, output_tokens: 1 } },
    parent_tool_use_id: null,
    session_id: SESSION,
  }),
  JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    session_id: SESSION,
    usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 30, cache_creation_input_tokens: 40 },
    result: "I need a decision.",
  }),
];

const QUESTION_TEXT = [
  "**What:** Which storage should the cache use?",
  "",
  "**Why:** The spec does not say.",
  "",
  "**Options:**",
  "1. Memory: simple (recommended)",
  "2. Disk: survives restarts",
].join("\n");

const askShell = (number = 1) =>
  `sed -i 's/^\\*\\*Status:\\*\\* .*/**Status:** needs-info/' ${TICKET} && printf '\\n## Questions\\n\\n### Question ${number}\\n\\n%s\\n' '${QUESTION_TEXT}' >> ${TICKET} && git add -A && git commit -qm "Ask question ${number}"`;
const doneShell = `sed -i 's/^\\*\\*Status:\\*\\* .*/**Status:** done/' ${TICKET} && git add -A && git commit -qm work`;

function fakeAgent(shell: string): AgentProvider {
  const stream = join(scratch, "stream");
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

async function runWith(implementer: string) {
  const requests: PullRequestRequest[] = [];
  const publisher: Publisher = {
    async openPullRequest(request) {
      requests.push(request);
      return "https://example.test/pull/1";
    },
  };
  const logs: string[] = [];
  const result = await run({
    cwd: dir,
    dryRun: false,
    log: (l) => logs.push(l),
    warn: (l) => logs.push(l),
    agent: (role) => {
      return fakeAgent(role === "implementer" ? implementer : "true");
    },
    sandbox: noSandbox(),
    publisher,
  });
  return { requests, result, logs };
}

const records = () =>
  readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-q-"));
  scratch = mkdtempSync(join(tmpdir(), "isengard-q-scratch-"));
  home = mkdtempSync(join(tmpdir(), "isengard-q-home-"));
  process.env.ISENGARD_HOME = home;
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "Test");
  mkdirSync(join(dir, ".scratch/f/issues"), { recursive: true });
  writeFileSync(join(dir, TICKET), "# Add the thing\n\n**Blocked by:** None\n\n**Status:** ready-for-agent\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-m", "tickets");
});

afterEach(() => {
  for (const d of [dir, scratch, home]) rmSync(d, { recursive: true, force: true });
});

describe("a Question", () => {
  it("is explained to every role, and the old ready-for-human instruction is gone", () => {
    for (const text of Object.values(ROLES)) {
      expect(text).toContain(QUESTION);
      expect(text).not.toContain("ready-for-human");
    }
    expect(QUESTION).toContain("needs-info");
    expect(QUESTION).toContain("### Question <n>");
    expect(QUESTION).toContain("## Comments");
  });

  it("ends the run asked: no retro, no later role, no pull request, branch kept", async () => {
    const { requests, result, logs } = await runWith(askShell());

    expect(result.results.map((r) => r.outcome)).toEqual(["asked"]);
    expect(records().filter((r) => r.kind === "run").map((r) => r.role)).toEqual(["implementer"]);
    expect(requests).toEqual([]);
    expect(git(dir, "branch", "--list", BRANCH)).toContain(BRANCH);
    expect(git(dir, "branch", "--show-current")).toBe("main");

    const [runRecord, ticketRecord] = records();
    expect(runRecord).toMatchObject({
      schemaVersion: 4,
      kind: "run",
      role: "implementer",
      outcome: "asked",
      question: 1,
      start: "new",
      agentSession: SESSION,
      retro: { outcome: "skipped", reason: "the run asked a Question; the retro runs when the work ends" },
    });
    expect(ticketRecord).toMatchObject({
      schemaVersion: 4,
      kind: "ticket",
      outcome: "asked",
      pullRequest: null,
      question: { number: 1, text: QUESTION_TEXT, role: "implementer" },
    });
    expect(records()).toHaveLength(2);

    const summary = logs.join("\n");
    expect(summary).toContain("Questions asked:\n  " + `${TICKET}: **What:** Which storage should the cache use?`);
    expect(summary).not.toContain("Draft pull requests");
  });

  it("keeps the branch when the Question is its only commit, and the next run skips the ticket", async () => {
    await runWith(askShell());
    expect(git(dir, "rev-list", "--count", `main..${BRANCH}`)).toBe("1");

    const again = await runWith("exit 1");
    expect(again.result.results).toEqual([]);
    expect(again.result.skipped.map((s) => s.reason)).toEqual(["waiting for an answer"]);
    expect(again.logs.join("\n")).toContain("waiting for an answer");
  });

  it("is not asked when the Question already has an answer", async () => {
    const answered = `${askShell()}; printf '\\n**Answer** (2026-12-09):\\nMemory.\\n' >> ${TICKET}; sed -i 's/^\\*\\*Status:\\*\\* .*/**Status:** done/' ${TICKET}; git add -A; git commit -qm answered`;
    const { result } = await runWith(answered);
    expect(result.results.map((r) => r.outcome)).toEqual(["done"]);
  });
});

describe("a pipeline that stops without finishing or asking", () => {
  it("is blocked with no pull request and its branch kept, and the next run says why it skips it", async () => {
    const stopped = `sed -i 's/^\\*\\*Status:\\*\\* .*/**Status:** ready-for-human/' ${TICKET} && git add -A && git commit -qm stopped`;
    const { requests, result } = await runWith(stopped);
    expect(result.results.map((r) => r.outcome)).toEqual(["blocked"]);
    expect(requests).toEqual([]);
    expect(git(dir, "branch", "--list", BRANCH)).toContain(BRANCH);

    const again = await runWith("exit 1");
    expect(again.result.results).toEqual([]);
    expect(again.result.skipped.map((s) => s.reason)).toEqual([
      `stopped without finishing or asking (status ready-for-human), no pull request; see branch ${BRANCH}`,
    ]);
  });

  it("is still skipped as awaiting review once its ticket is done on the branch", async () => {
    await runWith(doneShell);
    const again = await runWith("exit 1");
    expect(again.result.skipped.map((s) => s.reason)).toEqual([`branch ${BRANCH} already exists, awaiting review`]);
  });
});

describe("the run records", () => {
  it("are version 4 with start new, also for a run that finished", async () => {
    const { result } = await runWith(doneShell);
    expect(result.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(records().filter((r) => r.kind === "run")).toEqual([
      expect.objectContaining({ schemaVersion: 4, outcome: "committed", start: "new" }),
      expect.objectContaining({ schemaVersion: 4, outcome: "no-commits", start: "new" }),
    ]);
    expect(records().at(-1)).toMatchObject({ schemaVersion: 4, kind: "ticket", outcome: "done" });
  });
});
