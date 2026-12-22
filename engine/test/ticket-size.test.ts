import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";
import type { PullRequestOpener } from "../src/publisher.ts";
import { ROLES_DIR, RoleFileError, loadRoles } from "../src/roles.ts";
import { run, modelForRole } from "../src/session.ts";
import { parseSmall } from "../src/tickets.ts";

let dir: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const TICKET = ".scratch/f/issues/01-a.md";
const markDone = `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** done/' ${TICKET} && git add -A && git commit -qm work`;
const publisher: PullRequestOpener = {
  openPullRequest: () => Promise.resolve("https://example.test/pull/1"),
};

const fakeAgent = (script: string, name = "fake"): AgentProvider => ({
  name,
  env: {},
  captureSessions: false,
  buildPrintCommand: () => ({ command: `sh -c '${script.replaceAll("'", "'\\''")}'` }),
  parseStreamLine: () => [],
});

const ticketText = (sizeLine: string) =>
  `# Add the thing\n\n**Blocked by:** None\n\n**Status:** ready-for-agent\n${sizeLine}`;

function setup(sizeLine: string, config?: unknown): void {
  writeFileSync(join(dir, TICKET), ticketText(sizeLine));
  if (config !== undefined) {
    mkdirSync(join(dir, ".isengard"), { recursive: true });
    writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify(config));
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "tickets");
}

/** What `run` gave each role: the settings the agent was built with, and the model in each run record. */
async function modelsOf(): Promise<{ agents: string[]; records: string[] }> {
  const agents: string[] = [];
  await run({
    cwd: dir,
    dryRun: false,
    log: () => undefined,
    warn: () => undefined,
    agent: (role, settings) => {
      agents.push(`${role}:${settings.model}`);
      return fakeAgent(role === "reviewer" ? "true" : markDone, settings.provider);
    },
    sandbox: noSandbox(),
    publisher,
    providerRefusal: () => undefined,
  });
  const lines = readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8").trim().split("\n");
  const records = lines
    .map((l) => JSON.parse(l) as { kind: string; role: string; model: string })
    .filter((r) => r.kind === "run");
  return { agents, records: records.map((r) => `${r.role}:${r.model}`) };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-size-"));
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "Test");
  mkdirSync(join(dir, ".scratch/f/issues"), { recursive: true });
  writeFileSync(join(dir, ".gitignore"), ".sandcastle/\n.isengard/\n");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const roleOf = (rolesDir: string, name: string) => {
  const role = new Map(Object.entries(loadRoles(rolesDir))).get(name);
  if (!role) throw new Error(`no role ${name}`);
  return role;
};

describe("the Size line", () => {
  it.each([
    ["**Size:** small", true],
    ["Size: small", true],
    ["**Size**: SMALL", true],
    ["**Size:** medium", false],
    ["**Size:**", false],
    ["", false],
  ])("reads %j as small: %s", (line, small) => {
    expect(parseSmall(ticketText(line))).toBe(small);
  });
});

describe("the implementer's model", () => {
  it.each(["**Size:** small\n", "Size: SMALL\n"])(
    "is Haiku, for the agent and the run record, on a ticket with %j",
    async (line) => {
      setup(line);
      expect(await modelsOf()).toEqual({
        agents: ["implementer:haiku", "reviewer:sonnet"],
        records: ["implementer:haiku", "reviewer:sonnet"],
      });
    },
  );

  it.each(["", "**Size:** medium\n"])("is Opus on a ticket with %j", async (line) => {
    setup(line);
    expect((await modelsOf()).records).toEqual(["implementer:opus", "reviewer:sonnet"]);
  });

  it("is the model set in agents, on a small ticket too", async () => {
    setup("**Size:** small\n", { agents: { implementer: { model: "sonnet" } } });
    expect(await modelsOf()).toEqual({
      agents: ["implementer:sonnet", "reviewer:sonnet"],
      records: ["implementer:sonnet", "reviewer:sonnet"],
    });
  });

  it("is the model set in a provider's entry, on a small ticket too", async () => {
    setup("**Size:** small\n", {
      providers: [{ name: "claude-code", agents: { implementer: { model: "sonnet" } } }],
    });
    expect((await modelsOf()).records).toEqual(["implementer:sonnet", "reviewer:sonnet"]);
  });

  it("is the provider's own on Antigravity, small or not", async () => {
    setup("**Size:** small\n", { sandbox: "bwrap", providers: [{ name: "antigravity" }] });
    expect((await modelsOf()).records[0]).toBe("implementer:claude-sonnet-5-5-medium");
  });

  it("keeps Haiku for the quota reading of a small ticket and Opus for the others", () => {
    setup("");
    const config = loadConfig(dir);
    expect(modelForRole(config, "claude-code", "implementer", undefined, true)).toBe("haiku");
    expect(modelForRole(config, "claude-code", "implementer")).toBe("opus");
    expect(modelForRole(config, "claude-code", "reviewer", undefined, true)).toBe("sonnet");
    expect(modelForRole(config, "claude-code", "planner", undefined, true)).toBe("opus");
  });

  it("is not changed by a small ticket for the other roles", () => {
    setup("");
    const config = loadConfig(dir);
    expect(
      ["reviewer", "planner", "merger", "fixer"].map(
        (r) => new Map(Object.entries(config.agents)).get(r)?.smallModel,
      ),
    ).toEqual([undefined, undefined, undefined, undefined]);
  });
});

describe("a role file's small-model", () => {
  let roles: string;
  beforeEach(() => {
    roles = join(dir, "roles");
    cpSync(ROLES_DIR, roles, { recursive: true });
  });

  it("is read from the front matter", () => {
    expect(roleOf(roles, "implementer").defaults).toEqual({
      provider: "claude-code",
      model: "opus",
      smallModel: "haiku",
    });
  });

  it("is accepted in any role file", () => {
    const file = join(roles, "reviewer.md");
    writeFileSync(
      file,
      readFileSync(file, "utf8").replace("model: sonnet", "model: sonnet\nsmall-model: haiku"),
    );
    expect(roleOf(roles, "reviewer").defaults.smallModel).toBe("haiku");
  });

  it("is refused when empty", () => {
    const file = join(roles, "implementer.md");
    writeFileSync(file, readFileSync(file, "utf8").replace("small-model: haiku", "small-model:"));
    expect(() => loadRoles(roles)).toThrow(RoleFileError);
    expect(() => loadRoles(roles)).toThrow(/implementer\.md: front matter "small-model" is empty/);
  });
});
