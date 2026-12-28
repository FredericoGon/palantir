import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  claudeCode,
  createBindMountSandboxProvider,
  type AgentProvider,
} from "@ai-hero/sandcastle";
import { defaultImageName } from "@ai-hero/sandcastle/sandboxes/docker";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { removeBranchWorktrees } from "../src/adapters/branches.ts";
import type { DockerResult, DockerRunner } from "../src/adapters/docker-ready.ts";
import { DockerNotReadyError } from "../src/adapters/docker-ready.ts";
import { fix } from "../src/adapters/fix.ts";
import {
  checkDockerGlossary,
  dockerGlossaryProblem,
  GlossaryNotReadyError,
} from "../src/adapters/glossary.ts";
import { readPackageCacheState } from "../src/adapters/package-cache.ts";
import { createReadySandbox } from "../src/adapters/ready-sandbox.ts";
import { buildSandboxWithoutAgent, type SandboxOptions } from "../src/agents.ts";
import { answer } from "../src/answer.ts";
import { CONTAINER_GLOSSARY_PATH, dockerGlossaryCheckArgs } from "../src/core/glossary.ts";
import { PACKAGE_CACHE_PATH, packageCacheUnpackWarning } from "../src/core/package-cache.ts";
import { merge } from "../src/merge.ts";
import { plan } from "../src/plan.ts";
import type { OpenPullRequest, Publisher } from "../src/publisher.ts";
import { RECORDS_DIR, RECORDS_FILE, watchStartsOnDay } from "../src/records.ts";
import { run } from "../src/session.ts";
import { watch } from "../src/watch.ts";
import { runShell } from "./package-cache-command-fixture.ts";

let root: string;
let project: string;
let remote: string;
let refRepo: string;
let home: string;

const T1 = ".scratch/f/issues/01-a.md";
const B1 = "sandcastle/f/01-a";
const PLAN_BRANCH = "sandcastle/f/plan";
const SESSION = "6f1c0d0e-52d1-4a4e-9a57-3c2f4c1d9b10";
const RESULT = JSON.stringify({
  type: "result",
  subtype: "success",
  is_error: false,
  session_id: SESSION,
  result: "ok",
});
const quiet = (): void => undefined;
const cacheTarget = "/home/agent/.isengard-package-cache";
const absent = 'test ! -e "$HOME/.npm/_cacache/download"';
const downloaded = 'test "$(cat "$HOME/.npm/_cacache/download")" = downloaded';
const cacheSetup = `case "$(git branch --show-current)" in
  isengard/package-cache-*) ${absent} && mkdir -p ~/.npm/_cacache && echo downloaded > ~/.npm/_cacache/download ;;
  *) ${downloaded} ;;
esac`;

const dockerOptions: (SandboxOptions | undefined)[] = [];
let beforeDockerStart: (() => void) | undefined;
let missingTar = false;

vi.mock("@ai-hero/sandcastle/sandboxes/docker", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ai-hero/sandcastle/sandboxes/docker")>()),
  docker(options?: SandboxOptions) {
    dockerOptions.push(options);
    const cache = options?.mounts?.find((mount) => mount.sandboxPath === cacheTarget);
    return createBindMountSandboxProvider({
      name: "docker",
      env: {},
      create({ worktreePath }) {
        beforeDockerStart?.();
        if (cache !== undefined && !existsSync(cache.hostPath)) {
          throw new Error("Cannot start the container with a missing mount");
        }
        const privateHome = mkdtempSync(join(root, "container-home-"));
        return Promise.resolve({
          worktreePath,
          exec(command, execOptions) {
            const script =
              cache === undefined ? command : command.replaceAll(cacheTarget, cache.hostPath);
            return runShell(
              missingTar ? `tar() { return 127; }\n${script}` : script,
              execOptions?.cwd ?? worktreePath,
              privateHome,
              execOptions,
            );
          },
          copyFileIn: () => Promise.reject(new Error("Unexpected copy in")),
          copyFileOut: () => Promise.reject(new Error("Unexpected copy out")),
          close() {
            rmSync(privateHome, { recursive: true, force: true });
            return Promise.resolve();
          },
        });
      },
    });
  },
}));

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const OK: DockerResult = {
  ok: true,
  timedOut: false,
  stdout: `${String(process.getuid?.() ?? 1000)}\n`,
};
const FAILED: DockerResult = { ok: false, timedOut: false, stdout: "" };
const TIMED_OUT: DockerResult = { ok: false, timedOut: true, stdout: "" };

function dockerWith(runResult: DockerResult, infoResult: DockerResult = OK) {
  const calls: string[][] = [];
  const state = { run: runResult, info: infoResult };
  const runner: DockerRunner = (args) => {
    calls.push([...args]);
    if (args[0] === "info") return Promise.resolve(state.info);
    if (args[0] === "image") return Promise.resolve(OK);
    return Promise.resolve(state.run);
  };
  return { calls, state, runner };
}

function fakePublisher(pr: OpenPullRequest | null = null) {
  const calls: string[] = [];
  const publisher: Publisher = {
    openPullRequest: (req) => {
      calls.push("open");
      git(req.cwd, "push", "-q", "-u", "origin", req.branch);
      return Promise.resolve("https://example.test/pull/1");
    },
    findOpenPullRequest: ({ cwd, branch }) =>
      Promise.resolve(
        pr === null ? null : { ...pr, head: git(cwd, "rev-parse", `origin/${branch}`) },
      ),
    mergePullRequest: () => {
      calls.push("merge");
      return Promise.resolve();
    },
    commentOnPullRequest: () => Promise.resolve("https://example.test/pull/7#issuecomment-1"),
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

function setUpProject(config: Record<string, unknown>, specStatus = "ready-for-planner"): string {
  const glossary = join(refRepo, "glossary.md");
  writeFileSync(glossary, "# Shared Glossary\n");
  git(remote, "init", "-q", "--bare", "-b", "main");
  git(project, "init", "-q", "-b", "main");
  git(project, "config", "user.email", "t@example.com");
  git(project, "config", "user.name", "Test");
  git(project, "remote", "add", "origin", remote);
  mkdirSync(join(project, ".scratch/f"), { recursive: true });
  mkdirSync(join(project, ".isengard"), { recursive: true });
  mkdirSync(join(project, ".sandcastle"), { recursive: true });
  writeFileSync(join(project, ".scratch/f/spec.md"), `# Spec\n\n**Status:** ${specStatus}\n`);
  writeFileSync(join(project, ".isengard/config.json"), JSON.stringify(config));
  writeFileSync(join(project, ".sandcastle/.env"), "CLAUDE_CODE_OAUTH_TOKEN=test\n");
  git(project, "add", ".scratch", ".isengard");
  git(project, "commit", "-qm", "init");
  git(project, "push", "-q", "-u", "origin", "main");
  return realpathSync(glossary);
}

function addTicket(): void {
  mkdirSync(join(project, ".scratch/f/issues"), { recursive: true });
  writeFileSync(
    join(project, T1),
    "# 01: A\n\n**Blocked by:** None\n\n**Status:** ready-for-agent\n",
  );
  git(project, "add", "-A");
  git(project, "commit", "-qm", "add ticket");
  git(project, "push", "-q", "origin", "main");
}

function pushTicketBranch(behind: boolean): OpenPullRequest {
  if (!existsSync(join(project, T1))) addTicket();
  git(project, "checkout", "-q", "-B", B1);
  writeFileSync(join(project, T1), "# 01: A\n\n**Blocked by:** None\n\n**Status:** done\n");
  writeFileSync(join(project, "work.txt"), "work\n");
  git(project, "add", "-A");
  git(project, "commit", "-qm", "work");
  git(project, "push", "-q", "-f", "origin", B1);
  const head = git(project, "rev-parse", "HEAD");
  git(project, "checkout", "-q", "main");
  git(project, "branch", "-q", "-D", B1);
  if (behind) {
    writeFileSync(join(project, "base.txt"), `base-${String(Date.now())}\n`);
    git(project, "add", "-A");
    git(project, "commit", "-qm", "advance main");
    git(project, "push", "-q", "origin", "main");
  }
  return { number: 7, url: "https://example.test/pull/7", head, draft: false, checks: [] };
}

function fakeAgent(started: string[], role: string, shell = "true"): AgentProvider {
  started.push(role);
  const command = `${shell}; printf '%s\\n' '${RESULT}'`;
  return {
    ...claudeCode("sonnet"),
    name: "claude-code",
    env: {},
    captureSessions: false,
    buildPrintCommand: () => ({ command: `sh -c '${command.replaceAll("'", "'\\''")}'` }),
  };
}

const hasRecords = (): boolean => existsSync(join(project, RECORDS_DIR, RECORDS_FILE));
const records = (): { kind: string; resumed?: boolean }[] => {
  const file = join(project, RECORDS_DIR, RECORDS_FILE);
  return existsSync(file)
    ? readFileSync(file, "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as { kind: string; resumed?: boolean })
    : [];
};

const ASK = `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** needs-info/' ${T1} && printf '\\n## Questions\\n\\n### Question 1\\n\\n**What:** Term?\\n' >> ${T1} && git add -A && git commit -qm "Ask question 1"`;
const DONE = `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** done/' ${T1} && git add -A && git commit -qm done`;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "isengard-glossary-docker-"));
  project = join(root, "project");
  remote = join(root, "remote");
  refRepo = join(root, "reference-repo");
  home = join(root, "home");
  for (const dir of [project, remote, refRepo, home]) mkdirSync(dir, { recursive: true });
  process.env.ISENGARD_HOME = home;
});

afterEach(() => {
  dockerOptions.length = 0;
  beforeDockerStart = undefined;
  missingTar = false;
  rmSync(root, { recursive: true, force: true });
});

describe("docker glossary visibility check", () => {
  it("runs a short-lived container with --mount type=bind readonly checking test -f", async () => {
    const file = join(refRepo, "glossary.md");
    writeFileSync(file, "# Glossary\n");
    const real = realpathSync(file);
    const { calls, runner } = dockerWith(OK);

    expect(
      await dockerGlossaryProblem({ cwd: project, glossary: real, run: runner }),
    ).toBeUndefined();
    expect(calls).toEqual([dockerGlossaryCheckArgs(defaultImageName(project), real)]);
    const args = calls.at(0) ?? [];
    expect(args).toContain("--rm");
    expect(args).toContain("--mount");
    expect(args).toContain(`type=bind,source=${real},target=${CONTAINER_GLOSSARY_PATH},readonly`);
    expect(args.join(" ")).toContain(`test -f ${CONTAINER_GLOSSARY_PATH}`);
  });

  it("reports the full path and both fixes on failure, and DockerNotReadyError on timeout", async () => {
    const file = join(refRepo, "glossary.md");
    writeFileSync(file, "# Glossary\n");
    const real = realpathSync(file);

    const problem = await dockerGlossaryProblem({
      cwd: project,
      glossary: real,
      run: dockerWith(FAILED).runner,
    });
    expect(problem?.kind).toBe("glossary");
    expect(problem?.message).toContain(real);
    expect(problem?.message).toMatch(/share its folder with Docker/i);
    expect(problem?.message).toMatch(/move the file/i);

    await expect(
      checkDockerGlossary(
        { cwd: project, dockerRunner: dockerWith(TIMED_OUT).runner },
        { sandbox: "docker" },
        real,
      ),
    ).rejects.toThrow(DockerNotReadyError);
  });
});

describe("docker glossary visibility skips other sandboxes and missing setting", () => {
  it("starts no container for other sandboxes or when no glossary is configured", async () => {
    const { calls, runner } = dockerWith(FAILED);
    await checkDockerGlossary(
      { cwd: project, dockerRunner: runner },
      { sandbox: "bwrap" },
      "/tmp/g.md",
    );
    await checkDockerGlossary(
      { cwd: project, dockerRunner: runner },
      { sandbox: "podman" },
      "/tmp/g.md",
    );
    await checkDockerGlossary(
      { cwd: project, dockerRunner: runner },
      { sandbox: "docker" },
      undefined,
    );
    expect(calls).toEqual([]);
    expect(dockerGlossaryCheckArgs("sandcastle:p", "/tmp/a,b/g.md")).toContain(
      `type=bind,"source=/tmp/a,b/g.md",target=${CONTAINER_GLOSSARY_PATH},readonly`,
    );

    setUpProject(
      {
        sandbox: "bwrap",
        pipeline: ["implementer"],
        retro: false,
        glossary: "../reference-repo/glossary.md",
      },
      "planned",
    );
    addTicket();
    await run({
      cwd: project,
      dryRun: false,
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher: fakePublisher().publisher,
      dockerRunner: runner,
      agent: (role) => fakeAgent([], role, DONE),
    });
    expect(calls).toEqual([]);
  });
});

describe("run, plan, merge and fix when Docker cannot see the glossary", () => {
  it("stop before agents, branches or records and say to share the folder or move the file", async () => {
    const real = setUpProject({
      sandbox: "docker",
      glossary: "../reference-repo/glossary.md",
      packageCache: true,
      setup: ["true"],
    });
    const started: string[] = [];
    const { calls, runner } = dockerWith(FAILED);
    const { publisher, calls: published } = fakePublisher();
    const common = {
      cwd: project,
      log: quiet,
      warn: quiet,
      publisher,
      dockerRunner: runner,
      agent: (role: string) => fakeAgent(started, role),
    };

    const assertBlocked = async (op: Promise<unknown>): Promise<void> => {
      let err: Error | undefined;
      try {
        await op;
      } catch (e) {
        err = e as Error;
      }
      expect(err).toBeInstanceOf(GlossaryNotReadyError);
      expect(err?.message).toContain(real);
      expect(err?.message).toMatch(/share its folder with Docker/i);
      expect(err?.message).toMatch(/move the file/i);
    };

    await assertBlocked(plan({ ...common, feature: "f" }));
    expect(git(project, "branch", "--list", PLAN_BRANCH)).toBe("");

    addTicket();
    await assertBlocked(run({ ...common, dryRun: false }));
    expect(git(project, "branch", "--list", B1)).toBe("");

    const pr = pushTicketBranch(true);
    const prPub = fakePublisher(pr).publisher;
    await assertBlocked(merge({ ...common, publisher: prPub, ticket: "f/01" }));
    await assertBlocked(fix({ ...common, publisher: prPub, ticket: "f/01", note: "Rename" }));

    expect(started).toEqual([]);
    expect(published).toEqual([]);
    expect(hasRecords()).toBe(false);
    expect(dockerOptions).toEqual([]);
    expect(existsSync(join(project, PACKAGE_CACHE_PATH))).toBe(false);
    expect(calls.some((c) => c[0] === "run")).toBe(true);
  });
});

describe("Docker readiness and glossary check order", () => {
  it("checks Docker engine before container visibility and starts no extra container without glossary", async () => {
    setUpProject({ sandbox: "docker", glossary: "../reference-repo/glossary.md" }, "planned");
    addTicket();
    const stopped = dockerWith(FAILED, FAILED);
    await expect(
      run({
        cwd: project,
        dryRun: false,
        log: quiet,
        warn: quiet,
        sandbox: noSandbox(),
        publisher: fakePublisher().publisher,
        dockerRunner: stopped.runner,
        agent: (role) => fakeAgent([], role),
      }),
    ).rejects.toThrow(/Start Docker/);
    expect(stopped.calls.map((c) => c[0])).toEqual(["info"]);

    writeFileSync(
      join(project, ".isengard/config.json"),
      JSON.stringify({ sandbox: "docker", retro: false }),
    );
    git(project, "add", "-f", ".isengard/config.json");
    git(project, "commit", "-qm", "drop glossary");
    git(project, "push", "-q", "origin", "main");
    const ready = dockerWith(FAILED, OK);
    await run({
      cwd: project,
      dryRun: false,
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher: fakePublisher().publisher,
      dockerRunner: ready.runner,
      agent: (role) => fakeAgent([], role),
    });
    expect(ready.calls.map((c) => c[0])).toEqual(["info", "image"]);
  });
});

describe("answer when Docker cannot see the glossary", () => {
  it("answer keeps the answer and says to share the folder or move the file", async () => {
    const real = setUpProject(
      {
        sandbox: "docker",
        pipeline: ["implementer"],
        retro: false,
        glossary: "../reference-repo/glossary.md",
      },
      "planned",
    );
    addTicket();
    const { publisher } = fakePublisher();
    await run({
      cwd: project,
      dryRun: false,
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher,
      dockerRunner: dockerWith(OK).runner,
      agent: (role) => fakeAgent([], role, ASK),
    });

    const before = records().length;
    const started: string[] = [];
    const lines: string[] = [];
    const res = await answer({
      cwd: project,
      ticket: "f/01",
      text: "Use it.",
      log: (line) => lines.push(line),
      warn: quiet,
      sandbox: noSandbox(),
      publisher,
      dockerRunner: dockerWith(FAILED).runner,
      agent: (role) => fakeAgent(started, role, DONE),
    });

    expect(res.resumed).toBe(false);
    expect(records().slice(before)).toMatchObject([{ kind: "answer", resumed: false }]);
    expect(started).toEqual([]);
    const hold = lines.find((l) => l.startsWith("The answer is recorded but nothing was started:"));
    expect(hold).toContain(real);
    expect(hold).toMatch(/share its folder with Docker/i);
    expect(hold).toMatch(/move the file/i);
  });
});

describe("watch when Docker cannot see the glossary", () => {
  it("watch starts nothing until Docker can see the glossary, then starts at the next check", async () => {
    const real = setUpProject(
      {
        sandbox: "docker",
        pipeline: ["implementer"],
        retro: false,
        glossary: "../reference-repo/glossary.md",
      },
      "planned",
    );
    addTicket();
    const { state, runner } = dockerWith(FAILED);
    const started: string[] = [];
    const lines: string[] = [];
    const { publisher } = fakePublisher();
    const atFirstSleep = { started: -1, records: -1, today: -1, branch: "x" };

    const res = await watch({
      cwd: project,
      maxChecks: 2,
      sleep: () => {
        Object.assign(atFirstSleep, {
          started: started.length,
          records: records().length,
          today: watchStartsOnDay(project, new Date()),
          branch: git(project, "branch", "--list", B1),
        });
        state.run = OK;
        return Promise.resolve();
      },
      log: (line) => lines.push(line),
      warn: (line) => lines.push(line),
      sandbox: noSandbox(),
      publisher,
      dockerRunner: runner,
      agent: (role) => fakeAgent(started, role, DONE),
    });

    expect(atFirstSleep).toEqual({ started: 0, records: 0, today: 0, branch: "" });
    expect(lines.some((l) => l.startsWith("The check failed"))).toBe(false);
    expect(lines.some((l) => l.includes(real) && /share its folder with Docker/i.test(l))).toBe(
      true,
    );
    expect(res.sessions.at(-1)?.results.map((r) => [r.ticket.id, r.outcome])).toEqual([
      ["f/01", "done"],
    ]);
    expect(watchStartsOnDay(project, new Date())).toBe(1);
  });
});

function configureCache(setup: string, check?: readonly string[]): string {
  const glossary = setUpProject(
    {
      sandbox: "docker",
      packageCache: true,
      glossary: "../reference-repo/glossary.md",
      pipeline: ["implementer"],
      retro: false,
      setup: [setup],
      check,
    },
    "planned",
  );
  addTicket();
  return glossary;
}

function runCached(log: (line: string) => void = quiet, command = DONE) {
  return run({
    cwd: project,
    dryRun: false,
    log,
    warn: quiet,
    dockerRunner: dockerWith(OK).runner,
    providerRefusal: () => undefined,
    publisher: fakePublisher().publisher,
    agent: (role) => fakeAgent([], role, command),
  });
}

function removePublishedTicket(): void {
  removeBranchWorktrees(project, B1);
  git(project, "branch", "-D", B1);
  git(project, "push", "origin", "--delete", B1);
}

function activeCopy() {
  const active = readPackageCacheState(project).active;
  if (active === undefined) throw new Error("Expected an active package cache fill");
  const directory = join(realpathSync(project), PACKAGE_CACHE_PATH, active.directory);
  return { ...active, directory, archives: active.archives.map((name) => join(directory, name)) };
}

describe("Docker package cache sessions", () => {
  it("fills with no mounts, reuses only the active copy before setup, and refills on sandbox changes", async () => {
    const glossary = configureCache(cacheSetup);
    const changeCopy = `${downloaded} && echo changed > ~/.npm/_cacache/download && ${DONE}`;
    expect((await runCached(quiet, changeCopy)).results.map((r) => r.outcome)).toEqual(["done"]);
    const first = activeCopy();
    const mounts = [
      { hostPath: glossary, sandboxPath: CONTAINER_GLOSSARY_PATH, readonly: true },
      { hostPath: first.directory, sandboxPath: cacheTarget, readonly: true },
    ];
    expect(dockerOptions).toEqual([undefined, { mounts }]);

    removePublishedTicket();
    expect((await runCached()).results.map((r) => r.outcome)).toEqual(["done"]);
    expect(activeCopy()).toEqual(first);
    expect(dockerOptions).toEqual([undefined, { mounts }, { mounts }]);

    removePublishedTicket();
    writeFileSync(
      join(project, ".isengard/config.local.json"),
      JSON.stringify({ sandbox: "bwrap" }),
    );
    expect((await runCached()).results.map((r) => r.outcome)).toEqual(["done"]);
    const bwrapCopy = activeCopy();
    expect(bwrapCopy.fingerprint).not.toBe(first.fingerprint);
    expect(existsSync(first.directory)).toBe(false);

    removePublishedTicket();
    rmSync(join(project, ".isengard/config.local.json"));
    expect((await runCached()).results.map((r) => r.outcome)).toEqual(["done"]);
    const dockerCopy = activeCopy();
    expect(dockerCopy.fingerprint).toBe(first.fingerprint);
    expect(existsSync(bwrapCopy.directory)).toBe(false);
    expect(dockerOptions.slice(3)).toEqual([
      undefined,
      {
        mounts: [
          { hostPath: glossary, sandboxPath: CONTAINER_GLOSSARY_PATH, readonly: true },
          { hostPath: dockerCopy.directory, sandboxPath: cacheTarget, readonly: true },
        ],
      },
    ]);
  });

  it("continues cold when startup of the fill sandbox fails after readiness", async () => {
    configureCache(absent);
    beforeDockerStart = () => {
      beforeDockerStart = undefined;
      throw new Error("Fill container could not start");
    };
    const logs: string[] = [];
    expect((await runCached((line) => logs.push(line))).results.map((r) => r.outcome)).toEqual([
      "done",
    ]);
    expect(readPackageCacheState(project).failed?.reason).toContain(
      "Fill container could not start",
    );
    expect(logs.join("\n")).toMatch(/Package cache fill failed.*going on without a package cache/);
    expect(
      dockerOptions.map((options) => options?.mounts?.map((mount) => mount.sandboxPath)),
    ).toEqual([undefined, [CONTAINER_GLOSSARY_PATH]]);
  });
});

describe("Docker package cache in no-agent sandboxes", () => {
  it("fills after readiness and mounts the copy before the merge check's setup", async () => {
    configureCache(cacheSetup, [downloaded]);
    const pr = pushTicketBranch(true);
    const { calls, runner } = dockerWith(OK);
    beforeDockerStart = () => {
      expect(calls.map((args) => args[0])).toEqual(["info", "image"]);
    };
    const started: string[] = [];
    const result = await merge({
      cwd: project,
      ticket: "f/01",
      dockerRunner: runner,
      publisher: fakePublisher(pr).publisher,
      log: quiet,
      warn: quiet,
      agent: (role) => fakeAgent(started, role),
    });
    expect(result.outcome, result.reason).toBe("merged");
    expect(started).toEqual([]);
    const copy = activeCopy();
    expect(dockerOptions).toEqual([
      undefined,
      { mounts: [{ hostPath: copy.directory, sandboxPath: cacheTarget, readonly: true }] },
    ]);
  });

  it.each(["broken archive", "missing tar"])("runs setup and warns on %s", async (failure) => {
    configureCache(cacheSetup);
    await runCached();
    const copy = activeCopy();
    if (failure === "broken archive") truncateSync(join(copy.directory, "npm.tar"), 4);
    else missingTar = true;
    const sandbox = await buildSandboxWithoutAgent("docker", undefined, copy);
    const warn = vi.fn();
    const ready = await createReadySandbox(
      { cwd: project, branch: "t/broken", sandbox },
      [absent],
      warn,
    );
    await ready.close();
    expect(warn).toHaveBeenCalledExactlyOnceWith(packageCacheUnpackWarning("npm"));
  });

  it.each(["before startup", "during startup"])(
    "runs setup cold when the fill is deleted %s",
    async (when) => {
      configureCache(cacheSetup);
      await runCached();
      const copy = activeCopy();
      const sandbox = await buildSandboxWithoutAgent("docker", undefined, copy);
      const removeFill = () => {
        rmSync(copy.directory, { recursive: true, force: true });
      };
      if (when === "before startup") removeFill();
      else beforeDockerStart = removeFill;
      const ready = await createReadySandbox({ cwd: project, branch: "t/deleted", sandbox }, [
        absent,
      ]);
      await ready.close();
      expect(dockerOptions.at(-1)).toBeUndefined();
    },
  );
});
