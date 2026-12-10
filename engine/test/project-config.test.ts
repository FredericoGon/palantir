import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildAgent } from "../src/agents.ts";
import type { Publisher } from "../src/publisher.ts";
import { loadRoles, type AgentSettings } from "../src/roles.ts";
import { RECORDS_DIR, RECORDS_FILE } from "../src/records.ts";
import { run } from "../src/session.ts";

let dir: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const TICKET = ".scratch/f/issues/01-a.md";
const BRANCH = "sandcastle/f/01-a";

const fakeAgent = (script: string): AgentProvider => ({
  name: "fake",
  env: {},
  captureSessions: false,
  buildPrintCommand: () => ({ command: `sh -c '${script.replaceAll("'", "'\\''")}'` }),
  parseStreamLine: () => [],
});

const markDone = `sed -i 's/^\\*\\*Status:\\*\\* .*/**Status:** done/' ${TICKET} && git add -A && git commit -qm work`;

const publisher: Publisher = { openPullRequest: async () => "https://example.test/pull/1" };

const writeConfig = (config: unknown) => {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify(config));
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "config");
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-cfg-"));
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "Test");
  mkdirSync(join(dir, ".scratch/f/issues"), { recursive: true });
  writeFileSync(join(dir, TICKET), "# Add the thing\n\n**Blocked by:** None\n\n**Status:** ready-for-agent\n");
  writeFileSync(join(dir, ".gitignore"), ".sandcastle/\n.isengard/records/\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-m", "tickets");
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function runWith(config: unknown, agent: (role: string, s: AgentSettings) => AgentProvider, dryRun = false) {
  writeConfig(config);
  return run({
    cwd: dir,
    dryRun,
    log: () => {},
    warn: () => {},
    agent,
    sandbox: noSandbox(),
    publisher,
  });
}

describe("project config: agent settings", () => {
  it("uses a project's provider, model, effort, tools and MCP servers, and keeps defaults for the rest", async () => {
    const seen: Record<string, AgentSettings> = {};
    await runWith(
      {
        agents: {
          implementer: {
            provider: "claude-code",
            model: "opus",
            effort: "high",
            tools: ["Read", "Edit"],
            mcpServers: { docs: { command: "docs-server" } },
          },
        },
      },
      (role, settings) => {
        seen[role] = settings;
        return fakeAgent(role === "implementer" ? markDone : "true");
      },
    );
    expect(seen.implementer).toEqual({
      provider: "claude-code",
      model: "opus",
      effort: "high",
      tools: ["Read", "Edit"],
      mcpServers: { docs: { command: "docs-server" } },
    });
    expect(seen.reviewer).toEqual({ provider: "claude-code", model: "sonnet" });
    const records = readFileSync(join(dir, RECORDS_DIR, RECORDS_FILE), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((r) => r.kind === "run");
    expect(records.map((r) => [r.role, r.model])).toEqual([
      ["implementer", "opus"],
      ["reviewer", "sonnet"],
    ]);
  });

  it("passes tools and MCP servers to a real Claude Code agent's command", () => {
    const agent = buildAgent("implementer", {
      provider: "claude-code",
      model: "opus",
      tools: ["Read", "Edit"],
      mcpServers: { docs: { command: "docs-server" } },
    });
    const { command } = agent.buildPrintCommand({ prompt: "hi", dangerouslySkipPermissions: true });
    expect(command).toContain("--allowedTools 'Read,Edit'");
    expect(command).toContain(`--mcp-config '{"mcpServers":{"docs":{"command":"docs-server"}}}'`);
    expect(command).toContain("opus");
  });

  it("offers no setting that replaces a role's instructions", async () => {
    await expect(
      runWith({ agents: { implementer: { instructions: "do something else" } } }, () => fakeAgent("true"), true),
    ).rejects.toThrow(/unknown key "agents.implementer.instructions"/);
    await expect(
      runWith({ instructions: "x" }, () => fakeAgent("true"), true),
    ).rejects.toThrow(/unknown key "instructions"/);
  });
});

describe("project config: sandbox, setup, copy and branch pattern", () => {
  it("runs setup commands and copies files into the sandbox, on a branch named by the pattern", async () => {
    writeFileSync(join(dir, "local.txt"), "copied");
    const script = `test -f setup-ran && test "$(cat local.txt)" = copied && ${markDone}`;
    const result = await runWith(
      {
        pipeline: ["implementer"],
        sandbox: "no-sandbox",
        setup: ["touch setup-ran"],
        copyToWorktree: ["local.txt"],
        branchPattern: "work/{feature}/{name}",
      },
      () => fakeAgent(script),
    );
    expect(result.results.map((r) => [r.ticket.branch, r.outcome])).toEqual([["work/f/01-a", "done"]]);
    expect(git(dir, "branch", "--list", "work/f/01-a")).toContain("work/f/01-a");
    expect(git(dir, "branch", "--list", BRANCH)).toBe("");
  });

  it("rejects a sandbox Sandcastle does not offer", async () => {
    await expect(runWith({ sandbox: "lxc" }, () => fakeAgent("true"), true)).rejects.toThrow(
      /"sandbox" must be one of: bwrap, docker, podman, seatbelt, no-sandbox/,
    );
  });
});

describe("project config: mistakes are caught before anything runs", () => {
  const cases: [string, unknown, RegExp][] = [
    ["a pipeline naming an unknown role", { pipeline: ["implementer", "wizard"] }, new RegExp(`unknown role "wizard". Available roles: ${Object.keys(loadRoles()).join(", ")}`)],
    ["agent settings for an unknown role", { agents: { wizard: { model: "x" } } }, /unknown role "wizard"/],
    ["an unknown top-level key", { colour: "red" }, /unknown key "colour"/],
    ["an unknown agent key", { agents: { reviewer: { temperature: 1 } } }, /unknown key "agents.reviewer.temperature"/],
    ["a wrong type for the model", { agents: { reviewer: { model: 3 } } }, /"agents.reviewer.model" must be a non-empty string/],
    ["a wrong type for tools", { agents: { reviewer: { tools: "Read" } } }, /"agents.reviewer.tools" must be a list/],
    ["a wrong type for MCP servers", { agents: { reviewer: { mcpServers: [] } } }, /"agents.reviewer.mcpServers" must be an object/],
    ["an unknown provider", { agents: { reviewer: { provider: "gpt" } } }, /"agents.reviewer.provider" must be one of/],
    ["tools on a provider that cannot take them", { agents: { reviewer: { provider: "codex", tools: ["x"] } } }, /only supported with the claude-code provider/],
    ["setup that is not a list", { setup: "npm i" }, /"setup" must be a list/],
    ["copyToWorktree that is not a list", { copyToWorktree: [1] }, /"copyToWorktree" must be a list/],
    ["a wrong type for the branch pattern", { branchPattern: 1 }, /"branchPattern" must be a non-empty string/],
  ];
  for (const [name, config, message] of cases) {
    it(`rejects ${name}, even on a dry run, before any agent is built`, async () => {
      let built = 0;
      await expect(
        runWith(config, () => {
          built++;
          return fakeAgent("true");
        }, true),
      ).rejects.toThrow(message);
      expect(built).toBe(0);
      expect(git(dir, "branch", "--list", BRANCH)).toBe("");
    });
  }
});
