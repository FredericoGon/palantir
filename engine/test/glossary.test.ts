import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AgentProvider, SandboxProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkGlossary, GlossaryNotReadyError, glossaryProblem } from "../src/adapters/glossary.ts";
import {
  buildSandbox,
  buildSandboxWithoutAgent,
  type SandboxFactories,
  type SandboxOptions,
} from "../src/agents.ts";
import { loadConfig, type SandboxName } from "../src/config.ts";
import {
  CONTAINER_GLOSSARY_PATH,
  glossaryContext,
  glossarySandboxPath,
} from "../src/core/glossary.ts";
import { antigravityTokenFile } from "../src/home.ts";
import { tickets } from "../src/overview.ts";
import type { Publisher } from "../src/publisher.ts";
import { RECORDS_DIR, RECORDS_FILE } from "../src/records.ts";
import { buildPrompt } from "../src/roles.ts";
import { run } from "../src/session.ts";
import type { Ticket } from "../src/tickets.ts";

let root: string;
let project: string;
let remote: string;
let refRepo: string;
let home: string;

const T1 = ".scratch/f/issues/01-a.md";
const B1 = "sandcastle/f/01-a";
const quiet = (): void => undefined;

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const writeConfig = (file: string, content: unknown): void => {
  mkdirSync(join(project, ".isengard"), { recursive: true });
  writeFileSync(join(project, ".isengard", file), JSON.stringify(content));
};

const fakeSandbox = (name: string): SandboxProvider => ({ name }) as unknown as SandboxProvider;

function fakePublisher(): Publisher {
  return {
    openPullRequest: () => Promise.resolve("https://example.test/pull/1"),
    findOpenPullRequest: () => Promise.resolve(null),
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

function setUpGitProject(config: Record<string, unknown>): void {
  git(remote, "init", "-q", "--bare", "-b", "main");
  git(project, "init", "-q", "-b", "main");
  git(project, "config", "user.email", "t@example.com");
  git(project, "config", "user.name", "Test");
  git(project, "remote", "add", "origin", remote);
  mkdirSync(join(project, ".scratch/f"), { recursive: true });
  writeFileSync(join(project, ".scratch/f/spec.md"), "# Spec\n\n**Status:** planned\n");
  writeConfig("config.json", config);
  git(project, "add", "-A");
  git(project, "commit", "-qm", "init");
  git(project, "push", "-q", "-u", "origin", "main");
}

function addTicket(status = "ready-for-agent"): void {
  mkdirSync(join(project, ".scratch/f/issues"), { recursive: true });
  writeFileSync(join(project, T1), `# 01: A\n\n**Blocked by:** None\n\n**Status:** ${status}\n`);
  git(project, "add", "-A");
  git(project, "commit", "-qm", "add ticket");
  git(project, "push", "-q", "origin", "main");
}

function capturingAgent(
  prompts: Map<string, string>,
  role: string,
  command = "true",
): AgentProvider {
  return {
    name: "claude-code",
    env: {},
    captureSessions: false,
    buildPrintCommand: (options) => {
      prompts.set(role, options.prompt);
      return { command };
    },
    parseStreamLine: () => [],
  };
}

const hasRecords = (): boolean => existsSync(join(project, RECORDS_DIR, RECORDS_FILE));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "isengard-glossary-"));
  project = join(root, "project");
  remote = join(root, "remote");
  refRepo = join(root, "reference-repo");
  home = join(root, "home");
  for (const dir of [project, remote, refRepo, home]) mkdirSync(dir, { recursive: true });
  process.env.ISENGARD_HOME = home;
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("project config: glossary", () => {
  it("has no glossary by default and accepts a missing path at config load time", () => {
    expect(loadConfig(project).glossary).toBeUndefined();
    writeConfig("config.json", { glossary: "../reference-repo/missing.md" });
    expect(loadConfig(project).glossary).toBe("../reference-repo/missing.md");
  });

  it.each([
    ["an empty string", ""],
    ["a number", 42],
    ["a boolean", true],
    ["null", null],
    ["a list", ["../glossary.md"]],
    ["an object", { path: "../glossary.md" }],
  ])("refuses %s when the config loads", (_label, value) => {
    writeConfig("config.json", { glossary: value });
    expect(() => loadConfig(project)).toThrow(/"glossary" must be a non-empty string/);
  });

  it("lets config.local.json replace the committed value and validates the replacement", () => {
    writeConfig("config.json", { glossary: "../reference-repo/glossary.md" });
    writeConfig("config.local.json", { glossary: "/opt/shared/glossary.md" });
    expect(loadConfig(project).glossary).toBe("/opt/shared/glossary.md");
    writeConfig("config.local.json", { glossary: "" });
    expect(() => loadConfig(project)).toThrow(/"glossary" must be a non-empty string/);
  });
});

describe("glossary path resolution and check", () => {
  it("resolves a relative path, an absolute path and a path through a symlink to the real file", () => {
    const file = join(refRepo, "glossary.md");
    writeFileSync(file, "# Glossary\n");
    const real = realpathSync(file);
    const link = join(root, "glossary-link.md");
    symlinkSync(file, link);

    expect(checkGlossary(project, "../reference-repo/glossary.md")).toBe(real);
    expect(checkGlossary(project, file)).toBe(real);
    expect(checkGlossary(project, "../glossary-link.md")).toBe(real);
    expect(checkGlossary(project, undefined)).toBeUndefined();
  });

  it("does not expand ~ and reports both paths and both fixes when missing or a folder", () => {
    const missing = glossaryProblem(project, "~/glossary.md");
    expect(missing).toContain("~/glossary.md");
    expect(missing).toContain(resolve(project, "~/glossary.md"));
    expect(missing).toContain("config.local.json");

    const folder = glossaryProblem(project, "../reference-repo");
    expect(folder).toContain("../reference-repo");
    expect(folder).toContain(realpathSync(refRepo));
    expect(folder).toMatch(/regular file/);
    expect(folder).toContain("config.local.json");
  });

  it("rejects an unreadable file with GlossaryNotReadyError", () => {
    if (process.getuid?.() === 0) return;
    const file = join(refRepo, "locked.md");
    writeFileSync(file, "secret\n");
    chmodSync(file, 0o000);
    try {
      expect(() => checkGlossary(project, "../reference-repo/locked.md")).toThrow(
        GlossaryNotReadyError,
      );
      const why = glossaryProblem(project, "../reference-repo/locked.md");
      expect(why).toContain("../reference-repo/locked.md");
      expect(why).toContain(realpathSync(file));
      expect(why).toContain("config.local.json");
    } finally {
      chmodSync(file, 0o644);
    }
  });
});

function recordingFactories() {
  const seen = new Map<string, SandboxOptions | undefined>();
  const record =
    (name: string) =>
    (options?: SandboxOptions): SandboxProvider => {
      seen.set(name, options);
      return fakeSandbox(name);
    };
  const factories: SandboxFactories = {
    bwrap: record("bwrap"),
    docker: record("docker"),
    podman: record("podman"),
    seatbelt: record("seatbelt"),
    "no-sandbox": record("no-sandbox"),
  };
  return { seen, factories };
}

const GRADLE_ENV = { GRADLE_USER_HOME: "/home/agent/.gradle" };
const CLAUDE_BWRAP_ENV = { CLAUDE_CODE_SHELL: "/bin/bash", ...GRADLE_ENV };

describe("buildSandboxWithoutAgent", () => {
  it("gives bwrap only the Gradle home", async () => {
    const { seen, factories } = recordingFactories();
    await buildSandboxWithoutAgent("bwrap", factories);
    expect([...seen]).toEqual([["bwrap", { env: GRADLE_ENV }]]);
  });

  it.each(["docker", "podman", "seatbelt", "no-sandbox"] as const)(
    "gives %s no sign-in, no environment and no glossary",
    async (name) => {
      const { seen, factories } = recordingFactories();
      await buildSandboxWithoutAgent(name, factories);
      expect([...seen]).toEqual([[name, undefined]]);
    },
  );

  it.each(["bwrap", "docker", "podman", "seatbelt", "no-sandbox"] as const)(
    "passes Analysis credentials and commit metadata through the %s env option",
    async (name) => {
      const { seen, factories } = recordingFactories();
      const env = {
        ANALYZER_TOKEN: "dummy",
        ISENGARD_BRANCH: "feature/ticket",
        ISENGARD_BASE: "main",
        ISENGARD_COMMIT: "test-commit",
      };
      await buildSandboxWithoutAgent(name, factories, undefined, env);
      expect(seen.get(name)).toEqual({ env: name === "bwrap" ? { ...GRADLE_ENV, ...env } : env });
      await buildSandbox(name, "claude-code", undefined, factories);
      expect(seen.get(name)).toEqual(
        name === "bwrap" ? { env: CLAUDE_BWRAP_ENV, mounts: [] } : undefined,
      );
    },
  );
});

describe("buildSandbox glossary mounts", () => {
  it.each([
    { name: "bwrap", base: { env: CLAUDE_BWRAP_ENV }, bare: { env: CLAUDE_BWRAP_ENV, mounts: [] } },
    { name: "seatbelt", base: {}, bare: undefined },
  ] as const)(
    "adds one read-only mount at the resolved host path for $name, and none without a glossary",
    async ({ name, base, bare }) => {
      const file = join(refRepo, "glossary.md");
      writeFileSync(file, "# Glossary\n");
      const link = join(root, "link.md");
      symlinkSync(file, link);
      const real = realpathSync(file);
      const { seen, factories } = recordingFactories();

      await buildSandbox(name, "claude-code", link, factories);
      expect(seen.get(name)).toEqual({
        ...base,
        mounts: [{ hostPath: real, sandboxPath: real, readonly: true }],
      });

      seen.clear();
      await buildSandbox(name, "claude-code", undefined, factories);
      expect(seen.get(name)).toEqual(bare);
    },
  );

  it.each(["docker", "podman"] as const satisfies readonly SandboxName[])(
    "mounts the resolved file read-only at the fixed container path for %s, and none without a glossary",
    async (name) => {
      const file = join(refRepo, "domain-terms.txt");
      writeFileSync(file, "# Terms\n");
      const link = join(root, "link.txt");
      symlinkSync(file, link);
      const real = realpathSync(file);
      const { seen, factories } = recordingFactories();

      await buildSandbox(name, "claude-code", link, factories);
      expect(seen.get(name)).toEqual({
        mounts: [{ hostPath: real, sandboxPath: CONTAINER_GLOSSARY_PATH, readonly: true }],
      });

      seen.clear();
      await buildSandbox(name, "claude-code", undefined, factories);
      expect(seen.get(name)).toBeUndefined();
    },
  );

  it.each(["docker", "podman"] as const satisfies readonly SandboxName[])(
    "passes Sandcastle's real %s constructor without a running engine",
    async (name) => {
      const file = join(refRepo, "domain-terms.txt");
      writeFileSync(file, "# Terms\n");
      const link = join(root, "link.txt");
      symlinkSync(file, link);

      const provider = await buildSandbox(name, "claude-code", link);
      expect(provider.name).toBe(name);
    },
  );
});

describe("buildSandbox shell", () => {
  it("names bash only for Claude Code in bwrap", async () => {
    const { seen, factories } = recordingFactories();
    await buildSandbox("bwrap", "copilot", undefined, factories);
    expect(seen.get("bwrap")).toEqual({ env: GRADLE_ENV });
    await buildSandbox("bwrap", "claude-code", undefined, factories);
    expect(seen.get("bwrap")?.env).toEqual(CLAUDE_BWRAP_ENV);
  });
});

describe("buildSandbox glossary mounts: Antigravity and no-sandbox", () => {
  const savedPath = process.env.PATH;

  afterEach(() => {
    process.env.PATH = savedPath;
  });

  it("keeps both Antigravity mounts in bwrap alongside the glossary mount", async () => {
    const bin = join(root, "bin");
    mkdirSync(bin);
    const agy = join(bin, "agy");
    writeFileSync(agy, "#!/bin/sh\n");
    chmodSync(agy, 0o755);
    process.env.PATH = bin;

    const file = join(refRepo, "glossary.md");
    writeFileSync(file, "# Glossary\n");
    const real = realpathSync(file);
    const realAgy = realpathSync(agy);
    const token = antigravityTokenFile();
    const { seen, factories } = recordingFactories();

    await buildSandbox("bwrap", "antigravity", file, factories);
    expect(seen.get("bwrap")).toEqual({
      env: { CLAUDE_CODE_OAUTH_TOKEN: "", ANTHROPIC_API_KEY: "", ...GRADLE_ENV },
      mounts: [
        { hostPath: token, sandboxPath: token, readonly: true },
        { hostPath: realAgy, sandboxPath: realAgy, readonly: true },
        { hostPath: real, sandboxPath: real, readonly: true },
      ],
    });
  });

  it("adds no mount for no-sandbox even when a glossary is given", async () => {
    const file = join(refRepo, "glossary.md");
    writeFileSync(file, "# Glossary\n");
    const { seen, factories } = recordingFactories();

    await buildSandbox("no-sandbox", "claude-code", file, factories);
    expect(seen.has("no-sandbox")).toBe(true);
    expect(seen.get("no-sandbox")).toBeUndefined();
  });
});

describe("buildPrompt with a shared glossary", () => {
  const sampleTicket = (): Ticket => ({
    id: "f/01",
    feature: "f",
    number: "01",
    name: "01-a",
    path: T1,
    title: "A",
    branch: B1,
    status: "ready-for-agent",
    blockedBy: [],
  });

  it("adds the glossary lines for implementer and reviewer and leaves prompts identical without it", () => {
    const path = "/shared/glossary.md";
    const base = {
      projectDir: project,
      ticketsDir: ".scratch",
      ticket: sampleTicket(),
      baseBranch: "main",
      ticketText: "# 01: A\n",
    };
    for (const role of ["implementer", "reviewer"]) {
      const plain = buildPrompt(role, base);
      const withUndefined = buildPrompt(role, { ...base, glossary: undefined });
      expect(withUndefined).toBe(plain);

      const withGlossary = buildPrompt(role, { ...base, glossary: path });
      expect(withGlossary).toContain(path);
      expect(withGlossary).toContain("search it");
      expect(withGlossary).toContain("CONTEXT.md");
      expect(withGlossary).toContain("Never edit");
      expect(withGlossary).toContain("commit message or pull request");
      expect(withGlossary).toContain("Question");
      expect(withGlossary.replace(`\n\n${glossaryContext(path)}`, "")).toBe(plain);
    }
  });
});

async function catchRunError(runOptions: Parameters<typeof run>[0]): Promise<Error | undefined> {
  try {
    await run(runOptions);
    return undefined;
  } catch (error) {
    return error as Error;
  }
}

describe("run refuses when the shared glossary cannot be read", () => {
  it.each(["bwrap", "docker", "podman", "seatbelt", "no-sandbox"] as const)(
    "stops before agents, branches, records or Docker when the file is missing (%s)",
    async (sandbox) => {
      setUpGitProject({ sandbox, glossary: "../reference-repo/missing.md" });
      addTicket();
      const prompts = new Map<string, string>();
      const dockerCalls: string[][] = [];
      const expectedFull = resolve(project, "../reference-repo/missing.md");

      const caught = await catchRunError({
        cwd: project,
        dryRun: false,
        log: quiet,
        warn: quiet,
        sandbox: noSandbox(),
        publisher: fakePublisher(),
        dockerRunner: (args) => {
          dockerCalls.push([...args]);
          return Promise.resolve({ ok: false, timedOut: false, stdout: "" });
        },
        agent: (role) => capturingAgent(prompts, role),
      });

      expect(caught).toBeInstanceOf(GlossaryNotReadyError);
      expect(caught?.message).toContain("../reference-repo/missing.md");
      expect(caught?.message).toContain(expectedFull);
      expect(caught?.message).toContain("config.local.json");
      expect(prompts.size).toBe(0);
      expect(dockerCalls).toEqual([]);
      expect(git(project, "branch", "--list", B1)).toBe("");
      expect(hasRecords()).toBe(false);
    },
  );

  it("stops with both paths and fixes when the glossary path is a folder", async () => {
    setUpGitProject({ sandbox: "bwrap", glossary: "../reference-repo" });
    addTicket();
    const prompts = new Map<string, string>();

    const caught = await catchRunError({
      cwd: project,
      dryRun: false,
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher: fakePublisher(),
      agent: (role) => capturingAgent(prompts, role),
    });

    expect(caught).toBeInstanceOf(GlossaryNotReadyError);
    expect(caught?.message).toContain("../reference-repo");
    expect(caught?.message).toContain(realpathSync(refRepo));
    expect(caught?.message).toContain("config.local.json");
    expect(prompts.size).toBe(0);
    expect(git(project, "branch", "--list", B1)).toBe("");
    expect(hasRecords()).toBe(false);
  });
});

describe("run with a shared glossary: skips when idle and resolves from project folder", () => {
  it("allows a dry run, a run with nothing to do and tickets without the file", async () => {
    setUpGitProject({ sandbox: "bwrap", glossary: "../reference-repo/missing.md" });
    expect(tickets({ cwd: project }).features).toHaveLength(1);
    const empty = await run({
      cwd: project,
      dryRun: false,
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher: fakePublisher(),
    });
    expect(empty.results).toEqual([]);

    addTicket();
    const dry = await run({
      cwd: project,
      dryRun: true,
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher: fakePublisher(),
    });
    expect(dry.ready).toHaveLength(1);
    expect(tickets({ cwd: project }).features.at(0)?.tickets).toHaveLength(1);
  });

  it("passes the resolved glossary path to implementer and reviewer prompts during run", async () => {
    const file = join(refRepo, "glossary.md");
    writeFileSync(file, "# Shared Glossary\n");
    const link = join(root, "glossary-link.md");
    symlinkSync(file, link);
    const real = realpathSync(file);

    setUpGitProject({
      sandbox: "no-sandbox",
      retro: false,
      glossary: "../glossary-link.md",
    });
    addTicket();
    const prompts = new Map<string, string>();
    const commitStep = `echo work >> work.txt && git add work.txt && git commit -qm step`;

    await run({
      cwd: project,
      dryRun: false,
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher: fakePublisher(),
      agent: (role) => capturingAgent(prompts, role, role === "implementer" ? commitStep : "true"),
    });

    expect(prompts.get("implementer")).toContain(glossaryContext(real));
    expect(prompts.get("reviewer")).toContain(glossaryContext(real));
  });

  it("resolves a relative path from the project folder even when checkout is elsewhere", async () => {
    const file = join(refRepo, "glossary.md");
    writeFileSync(file, "# Shared Glossary\n");
    const real = realpathSync(file);
    setUpGitProject({
      sandbox: "no-sandbox",
      pipeline: ["implementer"],
      retro: false,
      glossary: "../reference-repo/glossary.md",
    });
    addTicket();
    const nestedCheckout = join(project, ".isengard", "base");
    git(project, "worktree", "add", "--detach", nestedCheckout, "main");
    const prompts = new Map<string, string>();

    await run({
      cwd: project,
      checkout: nestedCheckout,
      dryRun: false,
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher: fakePublisher(),
      agent: (role) => capturingAgent(prompts, role),
    });

    expect(prompts.get("implementer")).toContain(glossaryContext(real));
  });
});

describe("run names the sandbox's glossary path in prompts", () => {
  it("picks the container path for docker and podman and the host path for other sandboxes", () => {
    expect(glossarySandboxPath("docker", "/opt/ref/terms.txt")).toBe(CONTAINER_GLOSSARY_PATH);
    expect(glossarySandboxPath("podman", "/opt/ref/terms.txt")).toBe(CONTAINER_GLOSSARY_PATH);
    expect(glossarySandboxPath("bwrap", "/opt/ref/terms.txt")).toBe("/opt/ref/terms.txt");
    expect(glossarySandboxPath("seatbelt", "/opt/ref/terms.txt")).toBe("/opt/ref/terms.txt");
    expect(glossarySandboxPath("no-sandbox", "/opt/ref/terms.txt")).toBe("/opt/ref/terms.txt");
    expect(glossarySandboxPath("docker", undefined)).toBeUndefined();
  });

  it.each(["docker", "podman"] as const)(
    "tells implementer and reviewer %s agents to read /home/agent/shared-glossary.md",
    async (sandbox) => {
      const file = join(refRepo, "domain-terms.txt");
      writeFileSync(file, "# Shared Glossary\n");
      const real = realpathSync(file);

      setUpGitProject({
        sandbox,
        retro: false,
        glossary: "../reference-repo/domain-terms.txt",
      });
      mkdirSync(join(project, ".sandcastle"), { recursive: true });
      writeFileSync(join(project, ".sandcastle", ".env"), "CLAUDE_CODE_OAUTH_TOKEN=test\n");
      addTicket();
      const prompts = new Map<string, string>();
      const commitStep = `echo work >> work.txt && git add work.txt && git commit -qm step`;

      await run({
        cwd: project,
        dryRun: false,
        log: quiet,
        warn: quiet,
        sandbox: noSandbox(),
        publisher: fakePublisher(),
        dockerRunner: () => Promise.resolve({ ok: true, timedOut: false, stdout: "" }),
        agent: (role) =>
          capturingAgent(prompts, role, role === "implementer" ? commitStep : "true"),
      });

      expect(prompts.get("implementer")).toContain(glossaryContext(CONTAINER_GLOSSARY_PATH));
      expect(prompts.get("reviewer")).toContain(glossaryContext(CONTAINER_GLOSSARY_PATH));
      expect(prompts.get("implementer")).not.toContain(real);
      expect(prompts.get("reviewer")).not.toContain(real);
    },
  );
});
