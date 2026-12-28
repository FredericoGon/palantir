import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { AgentProvider } from "@ai-hero/sandcastle";
import { defaultImageName } from "@ai-hero/sandcastle/sandboxes/docker";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  checkDocker,
  dockerProblem,
  type DockerResult,
  type DockerRunner,
} from "../src/adapters/docker-ready.ts";
import { fix } from "../src/adapters/fix.ts";
import {
  buildCommand,
  hasClaudeToken,
  otherImageUid,
  parseEnvFile,
} from "../src/core/docker-ready.ts";
import { PACKAGE_CACHE_PATH } from "../src/core/package-cache.ts";
import { merge } from "../src/merge.ts";
import { plan } from "../src/plan.ts";
import type { OpenPullRequest, Publisher } from "../src/publisher.ts";
import { RECORDS_DIR, RECORDS_FILE } from "../src/records.ts";
import { run } from "../src/session.ts";

let dir: string;
let remote: string;
let home: string;

const SECRET = "sk-secret-value-1234";
const UID = 1000;
const T1 = ".scratch/f/issues/01-a.md";
const B1 = "sandcastle/f/01-a";
const PLAN_BRANCH = "sandcastle/f/plan";
const quiet = (): void => undefined;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const OK: DockerResult = { ok: true, timedOut: false, stdout: "" };
const FAILED: DockerResult = { ok: false, timedOut: false, stdout: "" };
const TIMED_OUT: DockerResult = { ok: false, timedOut: true, stdout: "" };
const user = (configUser: string): DockerResult => ({
  ok: true,
  timedOut: false,
  stdout: `${configUser}\n`,
});

/** A fake `docker` that records its calls and answers `info` and `image inspect` as told. */
function fakeDocker(
  info: DockerResult = OK,
  inspect: DockerResult = user(String(process.getuid?.() ?? UID)),
) {
  const calls: string[][] = [];
  const runner: DockerRunner = (args) => {
    calls.push([...args]);
    return Promise.resolve(args[0] === "info" ? info : inspect);
  };
  return { calls, runner };
}

const writeEnvFile = (text: string): void => {
  mkdirSync(join(dir, ".sandcastle"), { recursive: true });
  writeFileSync(join(dir, ".sandcastle/.env"), text);
};

const problem = (
  runner: DockerRunner,
  env: Record<string, string> = {},
  providers = ["claude-code" as const],
) => dockerProblem({ cwd: dir, providers, run: runner, env, uid: UID });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-docker-"));
  remote = mkdtempSync(join(tmpdir(), "isengard-docker-remote-"));
  home = mkdtempSync(join(tmpdir(), "isengard-docker-home-"));
  process.env.ISENGARD_HOME = home;
});

afterEach(() => {
  for (const d of [dir, remote, home]) rmSync(d, { recursive: true, force: true });
});

describe("the Docker checks", () => {
  it("says to start Docker when the engine does not answer or a command times out", async () => {
    for (const runner of [
      fakeDocker(FAILED).runner,
      fakeDocker(TIMED_OUT).runner,
      fakeDocker(OK, TIMED_OUT).runner,
    ]) {
      expect(await problem(runner)).toMatch(/Docker is not answering .*Start Docker/);
    }
  });

  it("gives the build command with the real image name when the image is missing", async () => {
    const image = defaultImageName(dir);
    expect(image).toBe(`sandcastle:${basename(dir).toLowerCase()}`);
    const why = await problem(fakeDocker(OK, FAILED).runner);
    expect(why).toContain(`The Docker image ${image} does not exist`);
    expect(why).toContain(
      `docker build --build-arg AGENT_UID=$(id -u) --build-arg AGENT_GID=$(id -g) -t ${image} .sandcastle`,
    );
  });

  it("gives the build command when the image was built for another user ID, and lets Sandcastle's passes through", async () => {
    const image = defaultImageName(dir);
    const why = await problem(fakeDocker(OK, user("1001:1001")).runner);
    expect(why).toContain(`built for user ID 1001, not yours (${String(UID)})`);
    expect(why).toContain(buildCommand(image));
    writeEnvFile(`CLAUDE_CODE_OAUTH_TOKEN=${SECRET}\n`);
    for (const passing of ["1000", "1000:1000", "", "agent"]) {
      expect(await problem(fakeDocker(OK, user(passing)).runner)).toBeUndefined();
    }
  });

  it("names the file and both variables, never a value, when no token is set", async () => {
    const runner = fakeDocker(OK, user(String(UID))).runner;
    const why = await problem(runner, { CLAUDE_CODE_OAUTH_TOKEN: SECRET });
    for (const part of [".sandcastle/.env", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY"])
      expect(why).toContain(part);
    expect(why).not.toContain(SECRET);
    writeEnvFile("CLAUDE_CODE_OAUTH_TOKEN=\n");
    expect(await problem(runner)).toContain(".sandcastle/.env");
    expect(await problem(runner, { CLAUDE_CODE_OAUTH_TOKEN: SECRET })).toBeUndefined();
    writeEnvFile(`ANTHROPIC_API_KEY="${SECRET}"\n`);
    expect(await problem(runner)).toBeUndefined();
    writeEnvFile("");
    expect(await problem(runner, {}, ["codex" as never])).toBeUndefined();
  });

  it("reads .sandcastle/.env as Sandcastle does", () => {
    const parsed = parseEnvFile(`# a comment\n\n A = 'x' \nB="y\\n"\nno-equals\nA=z\r\n`);
    expect([...parsed]).toEqual([
      ["A", "z"],
      ["B", "y\n"],
    ]);
    expect(hasClaudeToken(undefined, { CLAUDE_CODE_OAUTH_TOKEN: SECRET })).toBe(false);
    expect(hasClaudeToken("ANTHROPIC_API_KEY=", { ANTHROPIC_API_KEY: "" })).toBe(false);
    expect(otherImageUid("1001", 1000)).toBe(1001);
  });

  it("runs no Docker command for another sandbox or when nothing is about to run", async () => {
    const { calls, runner } = fakeDocker(FAILED);
    await checkDocker({ cwd: dir, dockerRunner: runner }, { sandbox: "bwrap" }, ["claude-code"]);
    await checkDocker({ cwd: dir, dockerRunner: runner }, { sandbox: "docker" }, []);
    expect(calls).toEqual([]);
    await expect(
      checkDocker({ cwd: dir, dockerRunner: runner }, { sandbox: "docker" }, ["claude-code"]),
    ).rejects.toThrow(/Start Docker/);
  });
});

function fakeAgent(started: string[], role: string): AgentProvider {
  started.push(role);
  return {
    name: "claude-code",
    env: {},
    captureSessions: false,
    buildPrintCommand: () => ({ command: "true" }),
    parseStreamLine: () => [],
  };
}

function fakePublisher(pr: OpenPullRequest | null = null) {
  const calls: string[] = [];
  const publisher: Publisher = {
    openPullRequest: () => {
      calls.push("open");
      return Promise.resolve("https://example.test/pull/1");
    },
    findOpenPullRequest: () => Promise.resolve(pr),
    mergePullRequest: () => {
      calls.push("merge");
      return Promise.resolve();
    },
    commentOnPullRequest: () => {
      calls.push("comment");
      return Promise.resolve();
    },
    markPullRequestReady: () => Promise.resolve(),
    readReviewComments: () =>
      Promise.resolve({ account: "dev", threads: [], reviews: [], comments: [] }),
    convertToDraft: () => Promise.resolve(),
    readPullRequestBody: () => Promise.resolve(""),
    updatePullRequestBody: () => Promise.resolve(),
    readEarlierChecks: () => Promise.resolve([]),
    readVisibility: () => Promise.resolve("public"),
  };
  return { calls, publisher };
}

function commitAll(message: string): void {
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", message);
  git(dir, "push", "-q", "origin", "main");
}

function setUpProject(sandbox: string, spec = "ready-for-planner"): void {
  git(remote, "init", "-q", "--bare", "-b", "main");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "Test");
  git(dir, "remote", "add", "origin", remote);
  mkdirSync(join(dir, ".scratch/f"), { recursive: true });
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(join(dir, ".scratch/f/spec.md"), `# Spec for f\n\n**Status:** ${spec}\n`);
  writeFileSync(
    join(dir, ".isengard/config.json"),
    JSON.stringify({ sandbox, providers: [{ name: "claude-code" }] }),
  );
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "spec");
  git(dir, "push", "-q", "-u", "origin", "main");
}

function addTicket(status = "ready-for-agent"): void {
  mkdirSync(join(dir, ".scratch/f/issues"), { recursive: true });
  writeFileSync(join(dir, T1), `# 01: A\n\n**Blocked by:** None\n\n**Status:** ${status}\n`);
  commitAll("add ticket");
}

/** Puts the ticket's finished branch on origin, with main moved on when `behind`; returns its pull request. */
function pushTicketBranch(behind: boolean): OpenPullRequest {
  addTicket();
  git(dir, "checkout", "-q", "-b", B1);
  writeFileSync(join(dir, T1), "# 01: A\n\n**Blocked by:** None\n\n**Status:** done\n");
  writeFileSync(join(dir, "work.txt"), "work\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "work");
  git(dir, "push", "-q", "origin", B1);
  const head = git(dir, "rev-parse", "HEAD");
  git(dir, "checkout", "-q", "main");
  git(dir, "branch", "-q", "-D", B1);
  if (behind) {
    writeFileSync(join(dir, "base.txt"), "base\n");
    commitAll("advance main");
  }
  return { number: 7, url: "https://example.test/pull/7", head, draft: false, checks: [] };
}

const hasRecords = (): boolean => existsSync(join(dir, RECORDS_DIR, RECORDS_FILE));

const common = (started: string[], runner: DockerRunner, publisher: Publisher) => ({
  cwd: dir,
  log: quiet,
  warn: quiet,
  sandbox: noSandbox(),
  publisher,
  dockerRunner: runner,
  agent: (role: string) => fakeAgent(started, role),
});

/** Every problem the checks find, as the fake `docker` and the project's files give it. */
const PROBLEMS: { name: string; docker: () => ReturnType<typeof fakeDocker>; message: RegExp }[] = [
  { name: "a stopped engine", docker: () => fakeDocker(FAILED), message: /Start Docker/ },
  { name: "a timed-out command", docker: () => fakeDocker(TIMED_OUT), message: /Start Docker/ },
  {
    name: "a missing image",
    docker: () => fakeDocker(OK, FAILED),
    message: /docker build .* -t sandcastle:/,
  },
  { name: "another user ID", docker: () => fakeDocker(OK, user("4242")), message: /user ID 4242/ },
  { name: "a missing token", docker: () => fakeDocker(), message: /\.sandcastle\/\.env/ },
];

describe("run, plan, merge and fix stop when Docker is not ready", () => {
  for (const { name, docker, message } of PROBLEMS) {
    it(`start nothing on ${name}`, async () => {
      setUpProject("docker");
      const started: string[] = [];
      const { runner, calls } = docker();
      const { publisher, calls: published } = fakePublisher();
      await expect(plan({ ...common(started, runner, publisher), feature: "f" })).rejects.toThrow(
        message,
      );
      expect(git(dir, "branch", "--list", PLAN_BRANCH)).toBe("");
      addTicket();
      await expect(run({ ...common(started, runner, publisher), dryRun: false })).rejects.toThrow(
        message,
      );
      expect(git(dir, "branch", "--list", B1)).toBe("");
      expect(started).toEqual([]);
      expect(published).toEqual([]);
      expect(hasRecords()).toBe(false);
      expect(calls.length).toBeGreaterThan(0);
    });
  }

  for (const { name, docker, message } of PROBLEMS) {
    it(`merge and fix start nothing on ${name}`, async () => {
      setUpProject("docker");
      const started: string[] = [];
      const { runner } = docker();
      const { publisher, calls: published } = fakePublisher(pushTicketBranch(true));
      const options = { ...common(started, runner, publisher), ticket: "f/01" };
      await expect(merge(options)).rejects.toThrow(message);
      await expect(fix({ ...options, note: "Rename the helper" })).rejects.toThrow(message);
      expect(started).toEqual([]);
      expect(published).toEqual([]);
      expect(hasRecords()).toBe(false);
    });
  }
});

describe("no Docker command runs when no agent is about to start", () => {
  it("skips the checks for a dry run and for a run with nothing to do", async () => {
    setUpProject("docker");
    const { calls, runner } = fakeDocker(FAILED);
    const started: string[] = [];
    const { publisher } = fakePublisher();
    expect((await run({ ...common(started, runner, publisher), dryRun: false })).results).toEqual(
      [],
    );
    addTicket();
    expect((await run({ ...common(started, runner, publisher), dryRun: true })).ready).toHaveLength(
      1,
    );
    expect(calls).toEqual([]);
    expect(started).toEqual([]);
  });

  it("skips the checks for a merge that needs no merger", async () => {
    setUpProject("docker");
    const { calls, runner } = fakeDocker(FAILED);
    const { publisher, calls: published } = fakePublisher(pushTicketBranch(false));
    const result = await merge({ ...common([], runner, publisher), ticket: "f/01" });
    expect(result.outcome).toBe("merged");
    expect(published).toEqual(["merge"]);
    expect(calls).toEqual([]);
  });

  it("runs no Docker command in a project with another sandbox", async () => {
    setUpProject("bwrap");
    addTicket();
    const { calls, runner } = fakeDocker(FAILED);
    const started: string[] = [];
    const { publisher } = fakePublisher();
    await run({ ...common(started, runner, publisher), dryRun: false });
    expect(started).toContain("implementer");
    expect(calls).toEqual([]);
  });

  it("starts the agents once Docker is ready", async () => {
    setUpProject("docker");
    addTicket();
    writeEnvFile(`CLAUDE_CODE_OAUTH_TOKEN=${SECRET}\n`);
    const { calls, runner } = fakeDocker();
    const started: string[] = [];
    const { publisher } = fakePublisher();
    await run({ ...common(started, runner, publisher), dryRun: false });
    expect(started).toContain("implementer");
    expect(calls.map((c) => c[0])).toEqual(["info", "image"]);
  });
});

/** A docker project with `check` set, and a ticket whose branch is behind and merges cleanly. */
function setUpCheckedMerge(): OpenPullRequest {
  setUpProject("docker");
  const pr = pushTicketBranch(true);
  writeFileSync(
    join(dir, ".isengard/config.json"),
    JSON.stringify({ sandbox: "docker", providers: [{ name: "claude-code" }], check: ["true"] }),
  );
  return pr;
}

describe("a merge's check with no agent on Docker", () => {
  it.each([
    {
      name: "the engine doesn't answer",
      docker: () => fakeDocker(FAILED),
      message: /Start Docker/,
    },
    { name: "the image is missing", docker: () => fakeDocker(OK, FAILED), message: /docker build/ },
  ])("is refused, starting nothing, when $name", async ({ docker, message }) => {
    const { publisher, calls: published } = fakePublisher(setUpCheckedMerge());
    writeFileSync(
      join(dir, ".isengard/config.local.json"),
      JSON.stringify({ packageCache: true, check: ["true"] }),
    );
    const options = { cwd: dir, dockerRunner: docker().runner, publisher, ticket: "f/01" };
    await expect(merge(options)).rejects.toThrow(message);
    expect(existsSync(join(dir, PACKAGE_CACHE_PATH))).toBe(false);
    expect(published).toEqual([]);
    expect(hasRecords()).toBe(false);
  });

  it("needs no sign-in token, and runs no agent", async () => {
    const pr = setUpCheckedMerge();
    const { calls, runner } = fakeDocker();
    const started: string[] = [];
    const { publisher, calls: published } = fakePublisher(pr);
    const result = await merge({ ...common(started, runner, publisher), ticket: "f/01" });
    expect(result.outcome).toBe("merged");
    expect(published).toEqual(["merge"]);
    expect(started).toEqual([]);
    expect(calls.map((c) => c[0])).toEqual(["info", "image"]);
  });
});
