import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeCode, type AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chooseModelBeforeRun } from "../src/adapters/quota-check.ts";
import { answer } from "../src/answer.ts";
import type { PullRequestOpener } from "../src/publisher.ts";
import { run } from "../src/session.ts";

// The real check runs; the spy only shows which model each check was asked about.
vi.mock(import("../src/adapters/quota-check.ts"), { spy: true });

let dir: string;
let scratch: string;
let home: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const TICKET = ".scratch/f/issues/01-a.md";
const SESSION = "6f1c0d0e-52d1-4a4e-9a57-3c2f4c1d9b10";
const LINES = [
  JSON.stringify({
    type: "system",
    subtype: "init",
    cwd: "/work",
    session_id: SESSION,
    model: "claude-haiku-5-5",
    permissionMode: "default",
  }),
  JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    session_id: SESSION,
    usage: {
      input_tokens: 10,
      output_tokens: 20,
      cache_read_input_tokens: 30,
      cache_creation_input_tokens: 40,
    },
    result: "I need a decision.",
  }),
];
const ask = `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** needs-info/' ${TICKET} && printf '\\n## Questions\\n\\n### Question 1\\n\\n**What:** Which?\\n' >> ${TICKET} && git add -A && git commit -qm "Ask question 1"`;
const finish = `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** done/' ${TICKET} && git add -A && git commit -qm finish`;
const publisher: PullRequestOpener = {
  openPullRequest: () => Promise.resolve("https://example.test/pull/1"),
};

function fakeAgent(shell: string): AgentProvider {
  const stream = join(scratch, "stream");
  writeFileSync(stream, LINES.map((l) => `${l}\n`).join(""));
  return {
    ...claudeCode("haiku"),
    name: "claude-code",
    env: {},
    captureSessions: false,
    sessionStorage: {
      captureToHost: () => Promise.resolve(),
      resumeIntoSandbox: () => Promise.resolve(),
      readHostSession: () => Promise.resolve(undefined),
      existsOnHost: () => Promise.resolve(true),
      hostSessionFilePath: () => undefined,
      findByIdOnHost: () => Promise.resolve({ path: "/fake", searchedRoot: "/fake" }),
    },
    buildPrintCommand: () => ({
      command: `sh -c '${`${shell}; cat '${stream}'`.replaceAll("'", "'\\''")}'`,
    }),
  };
}

const quiet = (): void => undefined;

function writeTicket(sizeLine: string): void {
  writeFileSync(
    join(dir, TICKET),
    `# Add the thing\n\n**Blocked by:** None\n\n**Status:** ready-for-agent\n${sizeLine}\n`,
  );
  git(dir, "add", "-A");
  git(dir, "commit", "-m", "tickets");
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-sz-"));
  scratch = mkdtempSync(join(tmpdir(), "isengard-sz-scratch-"));
  home = mkdtempSync(join(tmpdir(), "isengard-sz-home-"));
  process.env.ISENGARD_HOME = home;
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "Test");
  mkdirSync(join(dir, ".scratch/f/issues"), { recursive: true });
});

afterEach(() => {
  for (const d of [dir, scratch, home]) rmSync(d, { recursive: true, force: true });
});

const models: string[] = [];
const agent =
  (script: string) =>
  (role: string, settings: { model: string }): AgentProvider => {
    models.push(`${role}:${settings.model}`);
    return fakeAgent(role === "implementer" ? script : "true");
  };
const options = () => ({ cwd: dir, log: quiet, warn: quiet, sandbox: noSandbox(), publisher });
const runTicket = () => run({ ...options(), dryRun: false, agent: agent(ask) });
const answerTicket = () =>
  answer({ ...options(), ticket: "f/01", text: "Memory.", agent: agent(finish) });

/** The model named in each quota check since the last clear, in order. */
const checkedModels = () => vi.mocked(chooseModelBeforeRun).mock.calls.map(([p]) => p.model);

const SMALL_RESUME_LINES = [
  "**Size:** small",
  "**Size:** small (~80 lines)",
  "**Size:** small (~300 lines)",
  "**Size:** ~120 lines",
] as const;

it("appends the ticket size after an answer while preserving the previous session's records", async () => {
  writeTicket("**Size:** small (~80 lines)");
  await runTicket();
  const path = join(dir, ".isengard/runs.jsonl");
  const before = readFileSync(path, "utf8");

  await answerTicket();

  const after = readFileSync(path, "utf8");
  expect(after.startsWith(before)).toBe(true);
  const line = after.slice(before.length).trimEnd().split("\n").at(-1);
  if (!line) throw new Error("Expected the answer to append a ticket record");
  const record: unknown = JSON.parse(line);
  expect(record).toMatchObject({
    schemaVersion: 13,
    kind: "ticket",
    startedBy: "answer",
    outcome: "done",
    size: { label: "small", estimatedLines: 80 },
  });
});

describe("a small ticket that asked a Question", () => {
  beforeEach(() => {
    models.length = 0;
    vi.mocked(chooseModelBeforeRun).mockClear();
  });

  it.each(SMALL_RESUME_LINES)(
    "runs %j on the same model, for the agent and the run records, after the answer",
    async (sizeLine) => {
      writeTicket(sizeLine);
      await runTicket();
      await answerTicket();
      const runs = readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as { kind: string; role: string; model: string });
      const implementers = runs.filter((r) => r.kind === "run" && r.role === "implementer");
      expect(models.filter((m) => m.startsWith("implementer"))).toEqual([
        "implementer:haiku",
        "implementer:haiku",
      ]);
      expect(implementers.map((r) => r.model)).toEqual(["haiku", "haiku"]);
    },
  );

  it.each(SMALL_RESUME_LINES)(
    "has its quota checked for the small model before the run for %j",
    async (sizeLine) => {
      writeTicket(sizeLine);
      await runTicket();
      expect(checkedModels()).toEqual(["haiku"]);
    },
  );

  it.each(SMALL_RESUME_LINES)(
    "has its quota checked for the small model before it resumes for %j",
    async (sizeLine) => {
      writeTicket(sizeLine);
      await runTicket();
      vi.mocked(chooseModelBeforeRun).mockClear();
      await answerTicket();
      expect(checkedModels().at(0)).toBe("haiku");
    },
  );
});
