import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeCode, type AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DockerResult, DockerRunner } from "../src/adapters/docker-ready.ts";
import { answer } from "../src/answer.ts";
import type { PullRequestOpener } from "../src/publisher.ts";
import { RECORDS_DIR, RECORDS_FILE, watchStartsOnDay } from "../src/records.ts";
import { run } from "../src/session.ts";
import { watch } from "../src/watch.ts";

let dir: string;
let remote: string;
let home: string;

const TICKET = ".scratch/f/issues/01-a.md";
const BRANCH = "sandcastle/f/01-a";
const SECRET = "sk-secret-value-1234";
const SESSION = "6f1c0d0e-52d1-4a4e-9a57-3c2f4c1d9b10";
const quiet = (): void => undefined;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const ASK = `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** needs-info/' ${TICKET} && printf '\\n## Questions\\n\\n### Question 1\\n\\n**What:** Which storage?\\n' >> ${TICKET} && git add -A && git commit -qm "Ask question 1"`;
const DONE = `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** done/' ${TICKET} && git add -A && git commit -qm work`;
const RESULT = JSON.stringify({
  type: "result",
  subtype: "success",
  is_error: false,
  session_id: SESSION,
  result: "ok",
});

/** A fake agent that runs `shell` and reports a session, so that an answered Question can resume it. */
function fakeAgent(started: string[], role: string, shell: string): AgentProvider {
  started.push(role);
  const command = `${shell}; printf '%s\\n' '${RESULT}'`;
  return {
    ...claudeCode("sonnet"),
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
    buildPrintCommand: () => ({ command: `sh -c '${command.replaceAll("'", "'\\''")}'` }),
  };
}

const OK: DockerResult = {
  ok: true,
  timedOut: false,
  stdout: `${String(process.getuid?.() ?? 1000)}\n`,
};
const FAILED: DockerResult = { ok: false, timedOut: false, stdout: "" };

/** A fake `docker` whose engine answers once `ready.now` is true; it records every call. */
function changingDocker() {
  const ready = { now: false };
  const calls: string[][] = [];
  const runner: DockerRunner = (args) => {
    calls.push([...args]);
    return Promise.resolve(ready.now ? OK : FAILED);
  };
  return { ready, calls, runner };
}

const publisher: PullRequestOpener = {
  openPullRequest: (request) => {
    git(request.cwd, "push", "-q", "-u", "origin", request.branch);
    return Promise.resolve("https://example.test/pull/1");
  },
};

const recordsPath = (): string => join(dir, RECORDS_DIR, RECORDS_FILE);
const records = (): { kind: string; resumed?: boolean }[] =>
  existsSync(recordsPath())
    ? readFileSync(recordsPath(), "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as { kind: string; resumed?: boolean })
    : [];

function useSandbox(sandbox: string): void {
  writeFileSync(
    join(dir, ".isengard/config.json"),
    JSON.stringify({ sandbox, providers: [{ name: "claude-code" }] }),
  );
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-dock-"));
  remote = mkdtempSync(join(tmpdir(), "isengard-dock-remote-"));
  home = mkdtempSync(join(tmpdir(), "isengard-dock-home-"));
  process.env.ISENGARD_HOME = home;
  git(remote, "init", "-q", "--bare", "-b", "main");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "Test");
  git(dir, "remote", "add", "origin", remote);
  mkdirSync(join(dir, ".scratch/f/issues"), { recursive: true });
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  mkdirSync(join(dir, ".sandcastle"), { recursive: true });
  writeFileSync(join(dir, ".scratch/f/spec.md"), "# Spec for f\n");
  writeFileSync(
    join(dir, TICKET),
    "# 01: A\n\n**Blocked by:** None\n\n**Status:** ready-for-agent\n",
  );
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "tickets");
  git(dir, "push", "-q", "-u", "origin", "main");
  writeFileSync(join(dir, ".sandcastle/.env"), `CLAUDE_CODE_OAUTH_TOKEN=${SECRET}\n`);
});

afterEach(() => {
  for (const d of [dir, remote, home]) rmSync(d, { recursive: true, force: true });
});

/** Leaves the ticket at an open Question, asked in a project without Docker, then switches to `sandbox`. */
async function askThenUse(sandbox: string): Promise<void> {
  useSandbox("bwrap");
  const started: string[] = [];
  await run({
    cwd: dir,
    dryRun: false,
    log: quiet,
    warn: quiet,
    agent: (role) => fakeAgent(started, role, role === "implementer" ? ASK : "true"),
    sandbox: noSandbox(),
    publisher,
  });
  useSandbox(sandbox);
}

const answerWith = (
  started: string[],
  lines: string[],
  runner: DockerRunner,
  sandbox: { sandbox?: ReturnType<typeof noSandbox> } = { sandbox: noSandbox() },
) =>
  answer({
    cwd: dir,
    ticket: "f/01",
    text: "Use memory.",
    log: (line) => lines.push(line),
    warn: quiet,
    agent: (role) => fakeAgent(started, role, role === "implementer" ? DONE : "true"),
    ...sandbox,
    publisher,
    dockerRunner: runner,
  });

describe("answer without a Claude Code token", () => {
  it("records the answer, starts no agent and says why nothing started", async () => {
    await askThenUse("bwrap");
    rmSync(join(dir, ".sandcastle/.env"));
    const before = records().length;
    const started: string[] = [];
    const lines: string[] = [];
    const result = await answerWith(started, lines, changingDocker().runner, {});
    expect(result.resumed).toBe(false);
    expect(records().slice(before)).toMatchObject([{ kind: "answer", resumed: false }]);
    expect(started).toEqual([]);
    const hold = lines.find((l) => l.startsWith("The answer is recorded but nothing was started"));
    expect(hold).toMatch(/No Claude Code token .*\.sandcastle\/\.env/);
  });
});

describe("answer when Docker is not ready", () => {
  it("records the answer, starts no agent and says why nothing started", async () => {
    await askThenUse("docker");
    const before = records().length;
    const { calls, runner } = changingDocker();
    const started: string[] = [];
    const lines: string[] = [];

    const result = await answerWith(started, lines, runner);

    expect(result.resumed).toBe(false);
    expect(git(dir, "log", "-1", "--format=%s", BRANCH)).toBe("Answer question 1 on f/01");
    expect(records().slice(before)).toMatchObject([{ kind: "answer", resumed: false }]);
    expect(started).toEqual([]);
    const hold = lines.find((l) => l.startsWith("The answer is recorded but nothing was started"));
    expect(hold).toMatch(/Start Docker/);
    expect(lines.join("\n")).not.toContain(SECRET);
    expect(calls.length).toBeGreaterThan(0);
  });

  it("resumes the ticket when Docker is ready", async () => {
    await askThenUse("docker");
    const { ready, runner } = changingDocker();
    ready.now = true;
    const started: string[] = [];
    const result = await answerWith(started, [], runner);
    expect(result.resumed).toBe(true);
    expect(started).toContain("implementer");
  });

  it("runs no Docker command with another sandbox", async () => {
    await askThenUse("bwrap");
    const { calls, runner } = changingDocker();
    const started: string[] = [];
    const result = await answerWith(started, [], runner);
    expect(result.resumed).toBe(true);
    expect(started).toContain("implementer");
    expect(calls).toEqual([]);
  });
});

function watchWith(started: string[], lines: string[], runner: DockerRunner, onSleep: () => void) {
  return watch({
    cwd: dir,
    maxChecks: 2,
    sleep: () => {
      onSleep();
      return Promise.resolve();
    },
    log: (line) => lines.push(line),
    warn: (line) => lines.push(line),
    agent: (role) => fakeAgent(started, role, role === "implementer" ? DONE : "true"),
    sandbox: noSandbox(),
    publisher,
    dockerRunner: runner,
  });
}

describe("watch when Docker is not ready", () => {
  it("starts nothing and counts nothing, then starts the ticket once Docker is ready", async () => {
    useSandbox("docker");
    const { ready, calls, runner } = changingDocker();
    const started: string[] = [];
    const lines: string[] = [];
    const atFirstSleep = { started: -1, records: -1, today: -1, calls: 0, branch: "x" };
    const onSleep = (): void => {
      Object.assign(atFirstSleep, {
        started: started.length,
        records: records().filter((r) => r.kind !== "answer").length,
        today: watchStartsOnDay(dir, new Date()),
        calls: calls.length,
        branch: git(dir, "branch", "--list", BRANCH),
      });
      ready.now = true;
    };

    const result = await watchWith(started, lines, runner, onSleep);

    expect(atFirstSleep).toMatchObject({ started: 0, records: 0, today: 0, branch: "" });
    expect(atFirstSleep.calls).toBeGreaterThan(0);
    const refusal = lines.find((l) =>
      l.startsWith("Docker is not ready, nothing started until the next check"),
    );
    expect(refusal).toMatch(/Start Docker/);
    expect(lines.some((l) => l.startsWith("The check failed"))).toBe(false);
    expect(result.checks).toBe(2);
    expect(result.sessions.at(-1)?.results.map((r) => [r.ticket.id, r.outcome])).toEqual([
      ["f/01", "done"],
    ]);
    expect(watchStartsOnDay(dir, new Date())).toBe(1);
    expect(lines.join("\n")).not.toContain(SECRET);
  });

  it("runs no Docker command with another sandbox", async () => {
    useSandbox("bwrap");
    const { calls, runner } = changingDocker();
    const started: string[] = [];
    const result = await watchWith(started, [], runner, quiet);
    expect(result.sessions.at(0)?.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(calls).toEqual([]);
  });
});
