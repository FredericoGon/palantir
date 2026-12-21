import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeCode, type AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { answer } from "../src/answer.ts";
import type { PullRequestOpener } from "../src/publisher.ts";
import { run } from "../src/session.ts";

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

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-sz-"));
  scratch = mkdtempSync(join(tmpdir(), "isengard-sz-scratch-"));
  home = mkdtempSync(join(tmpdir(), "isengard-sz-home-"));
  process.env.ISENGARD_HOME = home;
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "Test");
  mkdirSync(join(dir, ".scratch/f/issues"), { recursive: true });
  writeFileSync(
    join(dir, TICKET),
    "# Add the thing\n\n**Blocked by:** None\n\n**Status:** ready-for-agent\n**Size:** small\n",
  );
  git(dir, "add", "-A");
  git(dir, "commit", "-m", "tickets");
});

afterEach(() => {
  for (const d of [dir, scratch, home]) rmSync(d, { recursive: true, force: true });
});

describe("a small ticket that asked a Question", () => {
  it("runs on the same model, for the agent and the run records, after the answer", async () => {
    const models: string[] = [];
    const agent =
      (script: (role: string) => string) => (role: string, settings: { model: string }) => {
        models.push(`${role}:${settings.model}`);
        return fakeAgent(script(role));
      };
    await run({
      cwd: dir,
      dryRun: false,
      log: quiet,
      warn: quiet,
      agent: agent((role) => (role === "implementer" ? ask : "true")),
      sandbox: noSandbox(),
      publisher,
    });
    await answer({
      cwd: dir,
      ticket: "f/01",
      text: "Memory.",
      log: quiet,
      warn: quiet,
      agent: agent((role) => (role === "implementer" ? finish : "true")),
      sandbox: noSandbox(),
      publisher,
    });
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
  });
});
