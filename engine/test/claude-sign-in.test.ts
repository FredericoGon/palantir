import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listFix } from "../src/adapters/fix-list.ts";
import { fix } from "../src/adapters/fix.ts";
import { chooseMergerProvider } from "../src/adapters/merger-provider.ts";
import { resolveProviderSuggestion } from "../src/adapters/provider-suggestion.ts";
import { refusalCheck, signInRefusal } from "../src/agents.ts";
import { loadConfig, type SandboxName } from "../src/config.ts";
import type { ReviewComments } from "../src/core/fix-comments.ts";
import { merge } from "../src/merge.ts";
import { plan } from "../src/plan.ts";
import type { OpenPullRequest, Publisher } from "../src/publisher.ts";
import { RECORDS_DIR, RECORDS_FILE } from "../src/records.ts";
import { run } from "../src/session.ts";

let dir: string;
let remote: string;
let home: string;

const SECRET = "sk-secret-value-1234";
const T1 = ".scratch/f/issues/01-a.md";
const B1 = "sandcastle/f/01-a";
const MISSING = /No Claude Code token is set for the bwrap sandbox.*\.sandcastle\/\.env/;
const CLAUDE = { name: "claude-code" };
/** A listed provider that needs no sign-in of Isengard's own, so nothing on this computer decides if it can run. */
const OTHER = { name: "opencode", agents: agentsOn("some/model") };
const quiet = (): void => undefined;

function agentsOn(model: string) {
  const roles = ["planner", "implementer", "reviewer", "merger", "fixer"];
  return Object.fromEntries(roles.map((role) => [role, { model }]));
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const writeEnvFile = (text: string): void => {
  mkdirSync(join(dir, ".sandcastle"), { recursive: true });
  writeFileSync(join(dir, ".sandcastle/.env"), text);
};

const writeConfig = (config: Record<string, unknown>): void => {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify(config));
};

const refusalIn = (sandbox: SandboxName) => signInRefusal("claude-code", { cwd: dir, sandbox });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-claude-"));
  remote = mkdtempSync(join(tmpdir(), "isengard-claude-remote-"));
  home = mkdtempSync(join(tmpdir(), "isengard-claude-home-"));
  vi.stubEnv("ISENGARD_HOME", home);
  vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "");
  vi.stubEnv("ANTHROPIC_API_KEY", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
  for (const d of [dir, remote, home]) rmSync(d, { recursive: true, force: true });
});

describe("Claude Code's sign-in in a project", () => {
  it.each(["bwrap", "podman", "seatbelt"] as const)(
    "is refused without a token in %s",
    (sandbox) => {
      const why = refusalIn(sandbox);
      expect(why).toContain(`the ${sandbox} sandbox`);
      for (const part of [".sandcastle/.env", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY"])
        expect(why).toContain(part);
    },
  );

  it("passes with either token in .sandcastle/.env, or left empty there and set in the environment", () => {
    writeEnvFile(`CLAUDE_CODE_OAUTH_TOKEN=${SECRET}\n`);
    expect(refusalIn("bwrap")).toBeUndefined();
    writeEnvFile("ANTHROPIC_API_KEY=\n");
    expect(refusalIn("bwrap")).toMatch(MISSING);
    vi.stubEnv("ANTHROPIC_API_KEY", SECRET);
    expect(refusalIn("bwrap")).toBeUndefined();
  });

  it("is refused, without the value, when the token is only in the environment", () => {
    vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", SECRET);
    writeEnvFile("OTHER=x\n");
    expect(refusalIn("bwrap")).toMatch(MISSING);
    expect(refusalIn("bwrap")).not.toContain(SECRET);
  });

  it.each([
    "ANTHROPIC_AUTH_TOKEN",
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
    "CLAUDE_CODE_USE_FOUNDRY",
  ])("passes with Claude Code's other sign-in %s declared", (name) => {
    writeEnvFile(`${name}=1\n`);
    expect(refusalIn("bwrap")).toBeUndefined();
  });

  it("is left to the developer's own sign-in with no sandbox, and to the Docker checks with docker", () => {
    expect(refusalIn("no-sandbox")).toBeUndefined();
    expect(refusalIn("docker")).toBeUndefined();
  });

  it("is not checked in a stand-in sandbox, which has its own environment", () => {
    const config = { sandbox: "bwrap" } as const;
    expect(refusalCheck({ cwd: dir }, config)("claude-code")).toMatch(MISSING);
    expect(refusalCheck({ cwd: dir, sandbox: noSandbox() }, config)("claude-code")).toBeUndefined();
  });
});

describe("the provider suggestion and the merger's choice without a Claude Code token", () => {
  const suggest = () =>
    resolveProviderSuggestion({ cwd: dir, config: loadConfig(dir), quotas: [], now: new Date() });
  const choose = () =>
    chooseMergerProvider({
      cwd: dir,
      config: loadConfig(dir),
      now: new Date(),
      ignoreQuota: true,
    });

  it("pass over Claude Code until it has a token", async () => {
    writeConfig({ providers: [CLAUDE, { ...OTHER, reserve: true }] });
    const suggested = suggest();
    expect(suggested.providers).toEqual(["opencode"]);
    expect(suggested.reason).toMatch(MISSING);
    expect((await choose()).provider).toBe("opencode");

    writeEnvFile(`CLAUDE_CODE_OAUTH_TOKEN=${SECRET}\n`);
    expect(suggest()).toEqual({ providers: ["claude-code"] });
    expect((await choose()).provider).toBe("claude-code");
  });

  it("do not fall back to Claude Code in reserve", () => {
    writeConfig({ providers: [OTHER, { ...CLAUDE, reserve: true }] });
    const suggested = resolveProviderSuggestion({
      cwd: dir,
      config: loadConfig(dir),
      quotas: [
        {
          provider: "opencode",
          limits: [{ label: "week", remaining: 0, resetsAt: null, readAt: null }],
        },
      ],
      now: new Date(),
    });
    expect(suggested.noneAvailable).toBe(true);
    expect(suggested.reason).toMatch(MISSING);
  });
});

function commitAll(message: string): void {
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", message);
}

function setUpProject(config: Record<string, unknown> = {}): void {
  git(remote, "init", "-q", "--bare", "-b", "main");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "Test");
  git(dir, "remote", "add", "origin", remote);
  mkdirSync(join(dir, ".scratch/f"), { recursive: true });
  writeFileSync(join(dir, ".gitignore"), ".sandcastle/.env\n");
  writeFileSync(join(dir, ".scratch/f/spec.md"), "# Spec for f\n\n**Status:** ready-for-planner\n");
  writeConfig({ sandbox: "bwrap", providers: [CLAUDE], ...config });
  commitAll("spec");
  git(dir, "push", "-q", "-u", "origin", "main");
}

function writeTicket(status: string): void {
  mkdirSync(join(dir, ".scratch/f/issues"), { recursive: true });
  writeFileSync(join(dir, T1), `# 01: A\n\n**Blocked by:** None\n\n**Status:** ${status}\n`);
  commitAll(status);
}

/** Puts a finished ticket's branch on origin, with main moved on so that a merge needs the merger. */
function pushTicketBranch(): OpenPullRequest {
  writeTicket("ready-for-agent");
  git(dir, "checkout", "-q", "-b", B1);
  writeTicket("done");
  git(dir, "push", "-q", "origin", B1);
  const head = git(dir, "rev-parse", "HEAD");
  git(dir, "checkout", "-q", "main");
  git(dir, "branch", "-q", "-D", B1);
  writeFileSync(join(dir, "base.txt"), "base\n");
  commitAll("advance main");
  git(dir, "push", "-q", "origin", "main");
  return { number: 7, url: "https://example.test/pull/7", head, draft: false, checks: [] };
}

/** A publisher that finds `pr`; nothing here may change a pull request, so every change fails the test. */
function finding(pr: OpenPullRequest | null, comments: ReviewComments["comments"] = []): Publisher {
  const unused = () => Promise.reject(new Error("the pull request was changed"));
  return {
    openPullRequest: unused,
    findOpenPullRequest: () => Promise.resolve(pr),
    mergePullRequest: unused,
    commentOnPullRequest: unused,
    markPullRequestReady: unused,
    readReviewComments: () =>
      Promise.resolve({ account: "dev", threads: [], reviews: [], comments }),
    convertToDraft: unused,
    readPullRequestBody: () => Promise.resolve(""),
    updatePullRequestBody: unused,
    readEarlierChecks: () => Promise.resolve([]),
    readVisibility: () => Promise.resolve("public"),
  };
}

const started: string[] = [];

/** What every command gets: no stand-in sandbox, so that the project's own one decides, and an agent that never runs. */
const common = (pr: OpenPullRequest | null = null) => ({
  cwd: dir,
  log: quiet,
  warn: quiet,
  publisher: finding(pr),
  agent: (role: string): AgentProvider => {
    started.push(role);
    throw new Error("an agent was started");
  },
});

const COMMANDS: { name: string; start: () => Promise<unknown> }[] = [
  { name: "plan", start: () => plan({ ...common(), feature: "f" }) },
  {
    name: "run",
    start: () => {
      writeTicket("ready-for-agent");
      git(dir, "push", "-q", "origin", "main");
      return run({ ...common(), dryRun: false });
    },
  },
  { name: "merge", start: () => merge({ ...common(pushTicketBranch()), ticket: "f/01" }) },
  {
    name: "fix",
    start: () => fix({ ...common(pushTicketBranch()), ticket: "f/01", note: "Rename the helper" }),
  },
];

/** Nothing started: no agent, no branch but main and no record. */
function expectNothingStarted(): void {
  expect(started).toEqual([]);
  expect(git(dir, "branch", "--format=%(refname:short)")).toBe("main");
  expect(existsSync(join(dir, RECORDS_DIR, RECORDS_FILE))).toBe(false);
}

describe("run, plan, merge and fix without a Claude Code token", () => {
  beforeEach(() => {
    started.length = 0;
  });

  it.each(COMMANDS)("$name is refused before anything starts", async ({ start }) => {
    setUpProject();
    await expect(start()).rejects.toThrow(MISSING);
    expectNothingStarted();
  });

  // The next check after the token's is the shared glossary's, so its refusal shows that the token's let the command
  // through, with no real sandbox needed.
  it.each(COMMANDS)("$name goes on to the next check with a token", async ({ start }) => {
    setUpProject({ glossary: "/nowhere/glossary.md" });
    writeEnvFile("CLAUDE_CODE_OAUTH_TOKEN=\n");
    vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", SECRET);
    await expect(start()).rejects.toThrow(/glossary/);
    expectNothingStarted();
  });

  it("the list of a fix's comments gives the same refusal", async () => {
    setUpProject();
    const comment = {
      id: "c1",
      author: "dev",
      body: "Rename the helper",
      url: "https://example.test/pull/7#1",
      createdAt: "2026-01-01T00:00:00Z",
      viewerDidAuthor: true,
    };
    const publisher = finding(pushTicketBranch(), [comment]);
    const list = await listFix({ cwd: dir, ticket: "f/01", publisher });
    expect(list.refusal).toMatch(MISSING);
  });
});
