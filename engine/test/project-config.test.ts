import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildAgent, hasAttributionPreference } from "../src/agents.ts";
import { ConfigError, loadConfig, type Config } from "../src/config.ts";
import type { PullRequestOpener } from "../src/publisher.ts";
import { loadRoles, type AgentSettings } from "../src/roles.ts";
import { settingsForTicket } from "../src/core/model.ts";
import { RECORDS_DIR, RECORDS_FILE } from "../src/records.ts";
import { run } from "../src/session.ts";
import { answer } from "../src/answer.ts";
import { resolveAnalysisEnv } from "../src/adapters/analysis-env.ts";
import { fix } from "../src/adapters/fix.ts";
import { finish } from "../src/adapters/finish.ts";
import { merge } from "../src/merge.ts";
import { ghPublisher } from "../src/publisher.ts";
import { watch } from "../src/watch.ts";

let dir: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const TICKET = ".scratch/f/issues/01-a.md";
const BRANCH = "sandcastle/f/01-a";
const CODEX_MODELS = { implementer: { model: "m" }, reviewer: { model: "m" }, planner: { model: "m" }, merger: { model: "m" } };

const fakeAgent = (script: string): AgentProvider => ({
  name: "fake",
  env: {},
  captureSessions: false,
  buildPrintCommand: () => ({ command: `sh -c '${script.replaceAll("'", "'\\''")}'` }),
  parseStreamLine: () => [],
});

const markDone = `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** done/' ${TICKET} && git add -A && git commit -qm work`;

const publisher: PullRequestOpener = { openPullRequest: async () => "https://example.test/pull/1" };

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

  it("adds the commit line setting by default, together with tools and MCP servers", () => {
    const { command } = buildAgent("implementer", {
      provider: "claude-code",
      model: "opus",
      tools: ["Read"],
      mcpServers: { docs: { command: "d" } },
    }).buildPrintCommand({ prompt: "hi", dangerouslySkipPermissions: true });
    expect(command).toContain(`--settings '{"attribution":{"commit":"Co-Authored-By: Claude <noreply@anthropic.com>"}}'`);
    expect(command).toContain("--allowedTools 'Read'");
    expect(command).toContain("--mcp-config");
  });

  it("leaves the commit line setting out of other providers' commands", () => {
    const { command } = buildAgent("implementer", { provider: "codex", model: "gpt-5" }).buildPrintCommand({
      prompt: "hi",
      dangerouslySkipPermissions: true,
    });
    expect(command).not.toContain("--settings");
  });

  describe("a project's commit line preference", () => {
    const preferences: [string, string][] = [
      ["attribution false", '{"attribution":false}'],
      ["a commit string", '{"attribution":{"commit":"x"}}'],
      ["an empty commit string", '{"attribution":{"commit":""}}'],
      ["includeCoAuthoredBy true", '{"includeCoAuthoredBy":true}'],
      ["includeCoAuthoredBy false", '{"includeCoAuthoredBy":false}'],
    ];
    const none: [string, string | undefined][] = [
      ["a missing file", undefined],
      ["invalid JSON", "{nope"],
      ["attribution without commit", '{"attribution":{"pr":"x"}}'],
      ["a non-string commit", '{"attribution":{"commit":1}}'],
      ["attribution true", '{"attribution":true}'],
      ["a non-boolean includeCoAuthoredBy", '{"includeCoAuthoredBy":"no"}'],
      ["a JSON null", "null"],
    ];
    for (const [name, text] of preferences) it(`counts ${name}`, () => expect(hasAttributionPreference(text)).toBe(true));
    for (const [name, text] of none) it(`does not count ${name}`, () => expect(hasAttributionPreference(text)).toBe(false));

    it("omits the flag from the command when the project has a preference", () => {
      const { command } = buildAgent("implementer", { provider: "claude-code", model: "opus" }, true).buildPrintCommand({
        prompt: "hi",
        dangerouslySkipPermissions: true,
      });
      expect(command).not.toContain("--settings");
    });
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
    ["a pipeline naming the merger", { pipeline: ["implementer", "merger"] }, /merger cannot be part of "pipeline".*isengard merge/],
    ["a pipeline naming the fixer", { pipeline: ["implementer", "fixer"] }, /fixer cannot be part of "pipeline".*isengard fix/],
    ["an unknown top-level key", { colour: "red" }, /unknown key "colour"/],
    ["an unknown agent key", { agents: { reviewer: { temperature: 1 } } }, /unknown key "agents.reviewer.temperature"/],
    ["a wrong type for the model", { agents: { reviewer: { model: 3 } } }, /"agents.reviewer.model" must be a non-empty string/],
    ["a wrong type for tools", { agents: { reviewer: { tools: "Read" } } }, /"agents.reviewer.tools" must be a list/],
    ["a wrong type for MCP servers", { agents: { reviewer: { mcpServers: [] } } }, /"agents.reviewer.mcpServers" must be an object/],
    ["an unknown provider", { agents: { reviewer: { provider: "gpt" } } }, /"agents.reviewer.provider" must be one of/],
    ["antigravity as a role's own provider", { agents: { reviewer: { provider: "antigravity", model: "m" } } }, /"agents.reviewer.provider" cannot be "antigravity".*"providers"/],
    ["codex as a role's own provider", { agents: { reviewer: { provider: "codex", model: "m" } } }, /"agents.reviewer.provider" cannot be "codex".*"providers"/],
    ["tools on a provider that cannot take them", { agents: { reviewer: { provider: "copilot", tools: ["x"] } } }, /only supported with the claude-code provider/],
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

const fixerOf = (config: Config, provider: string): AgentSettings | undefined => new Map(Object.entries(config.providerAgents)).get(provider)?.fixer;

describe("project config: providers", () => {
  const load = (config: unknown) => {
    mkdirSync(join(dir, ".isengard"), { recursive: true });
    writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify(config));
    return loadConfig(dir);
  };

  it("lists the one provider the roles use when there is no providers key", () => {
    const config = load({});
    expect(config.providers).toEqual(["claude-code"]);
    expect(config.providerAgents["claude-code"]!.implementer).toEqual(config.agents.implementer);
    expect(config.providerAgents["claude-code"]!.planner!.provider).toBe("claude-code");
    expect(config.providerAgents["claude-code"]!.merger!.provider).toBe("claude-code");
  });

  it("puts the primary first and merges each provider's settings by role", () => {
    const config = load({
      agents: { reviewer: { model: "opus" } },
      providers: [
        { name: "claude-code", agents: { implementer: { model: "haiku" } } },
        { name: "antigravity", agents: { reviewer: { model: "gemini-4-carbon-high" } } },
      ],
    });
    expect(config.providers).toEqual(["claude-code", "antigravity"]);
    const claude = config.providerAgents["claude-code"]!;
    expect(claude.reviewer!.model).toBe("opus");
    expect(claude.implementer!.model).toBe("haiku");
    expect(config.agents.reviewer).toEqual(claude.reviewer);
    const agy = config.providerAgents["antigravity"]!;
    expect(agy.reviewer).toEqual({ provider: "antigravity", model: "gemini-4-carbon-high", secondModel: "claude-sonnet-5-5-medium" });
    expect(agy.implementer).toEqual({ provider: "antigravity", model: "claude-sonnet-5-5-medium", secondModel: "gemini-4-neon-high" });
    expect(agy.planner).toEqual({ provider: "antigravity", model: "claude-opus-5-5-medium", secondModel: "gemini-4-neon-high" });
    const primary = load({ providers: [{ name: "antigravity" }] }).providerAgents["antigravity"]!;
    expect(primary.planner!.model).toBe("claude-opus-5-5-medium");
    expect(primary.merger!.model).toBe("claude-opus-5-5-medium");
    expect(agy.merger).toEqual({ provider: "antigravity", model: "claude-opus-5-5-medium", secondModel: "gemini-4-neon-high" });
  });

  it("lets an entry's agents win over the top-level ones for the primary", () => {
    const config = load({
      agents: { reviewer: { model: "opus", effort: "high" } },
      providers: [{ name: "claude-code", agents: { reviewer: { model: "haiku" } } }],
    });
    expect(config.agents.reviewer).toMatchObject({ model: "haiku", effort: "high" });
  });

  it("applies the top-level agents to an Antigravity primary, and never to the second provider", () => {
    const config = load({
      agents: { reviewer: { model: "gemini-x" } },
      providers: [{ name: "antigravity" }, { name: "claude-code" }],
    });
    expect(config.agents.reviewer).toEqual({ provider: "antigravity", model: "gemini-x", secondModel: "claude-sonnet-5-5-medium" });
    expect(config.providerAgents["claude-code"]!.reviewer!.model).toBe("sonnet");
  });

  it("takes a model for another provider from its entry", () => {
    const config = load({ providers: [{ name: "claude-code" }, { name: "copilot", agents: { implementer: { model: "gpt-5" }, reviewer: { model: "gpt-5" } } }] });
    expect(config.providerAgents["copilot"]!.implementer).toEqual({ provider: "copilot", model: "gpt-5" });
    expect(config.providerAgents["copilot"]!.planner).toBeUndefined();
    expect(config.providerAgents["claude-code"]!.planner!.model).toBe("opus");
  });

  it("resolves the fixer's settings for every listed provider, which a project can override", () => {
    const config = load({
      providers: [
        { name: "claude-code", agents: { fixer: { effort: "high" } } },
        { name: "antigravity", agents: { fixer: { model: "gemini-x" } } },
        { name: "copilot", agents: { implementer: { model: "m" }, reviewer: { model: "m" }, fixer: { model: "gpt-5" } } },
      ],
    });
    expect(fixerOf(config, "claude-code")).toEqual({ provider: "claude-code", model: "opus", effort: "high" });
    expect(fixerOf(config, "antigravity")).toEqual({ provider: "antigravity", model: "gemini-x", secondModel: "claude-opus-5-5-medium" });
    expect(fixerOf(config, "copilot")).toEqual({ provider: "copilot", model: "gpt-5" });
    const defaults = load({ providers: [{ name: "claude-code" }, { name: "antigravity" }] });
    expect(fixerOf(defaults, "claude-code")).toEqual({ provider: "claude-code", model: "opus", effort: "medium" });
    expect(fixerOf(defaults, "antigravity")).toEqual({ provider: "antigravity", model: "claude-opus-5-5-medium", secondModel: "gemini-4-neon-high" });
  });

  it("still loads a provider with no default fixer model, leaving its fixer settings absent", () => {
    const config = load({ providers: [{ name: "claude-code" }, { name: "copilot", agents: { implementer: { model: "m" }, reviewer: { model: "m" } } }] });
    expect(fixerOf(config, "copilot")).toBeUndefined();
    expect(fixerOf(config, "claude-code")).toBeDefined();
    const everyRole = { implementer: { model: "m" }, reviewer: { model: "m" }, planner: { model: "m" }, merger: { model: "m" } };
    expect(fixerOf(load({ providers: [{ name: "copilot", agents: everyRole }] }), "copilot")).toBeUndefined();
  });

  it("keeps no settings from an earlier load", () => {
    load({ providers: [{ name: "claude-code" }, { name: "antigravity" }] });
    expect(Object.keys(load({}).providerAgents)).toEqual(["claude-code"]);
  });

  it("needs planner and merger models only from the primary", () => {
    expect(() => load({ providers: [{ name: "copilot", agents: { implementer: { model: "m" }, reviewer: { model: "m" } } }] })).toThrow(/role "planner"/);
    expect(() =>
      load({ providers: [{ name: "copilot", agents: { implementer: { model: "m" }, reviewer: { model: "m" }, planner: { model: "m" } } }] }),
    ).toThrow(/role "merger"/);
  });

  const cases: [string, unknown, RegExp][] = [
    ["an empty list", { providers: [] }, /"providers" must be a non-empty list/],
    ["an unknown name", { providers: [{ name: "gpt" }] }, /providers\[0\].name" must be one of/],
    ["a repeated name", { providers: [{ name: "claude-code" }, { name: "claude-code" }] }, /repeats "claude-code"/],
    ["an unknown entry key", { providers: [{ name: "claude-code", model: "x" }] }, /unknown key "providers\[0\].model"/],
    ["an unknown setting in an entry", { providers: [{ name: "claude-code", agents: { reviewer: { tools: ["Read"] } } }] }, /unknown key "providers\[0\].agents.reviewer.tools"/],
    ["a role's provider next to providers", { providers: [{ name: "claude-code" }], agents: { reviewer: { provider: "claude-code" } } }, /"agents.reviewer.provider" cannot be set together with "providers"/],
    ["effort for antigravity", { providers: [{ name: "antigravity", agents: { reviewer: { effort: "high" } } }] }, /effort" is not available for antigravity.*model names/],
    ["effort at the top level for an antigravity primary", { providers: [{ name: "antigravity" }], agents: { reviewer: { effort: "high" } } }, /not available for antigravity/],
    ["a role with no model for copilot", { providers: [{ name: "copilot", agents: { implementer: { model: "m" } } }] }, /role "reviewer".*providers\[0\].agents.reviewer/],
    ["antigravity with another sandbox", { sandbox: "docker", providers: [{ name: "claude-code" }, { name: "antigravity" }] }, /antigravity requires "sandbox": "bwrap".*whole machine/],
    ["codex with another sandbox", { sandbox: "docker", providers: [{ name: "claude-code" }, { name: "codex", agents: CODEX_MODELS }] }, /codex requires "sandbox": "bwrap" \(it is "docker"\).*whole machine/],
    ["codex as the primary with no sandbox", { sandbox: "no-sandbox", providers: [{ name: "codex", agents: CODEX_MODELS }] }, /codex requires "sandbox": "bwrap" \(it is "no-sandbox"\)/],
  ];
  for (const [name, config, message] of cases) {
    it(`rejects ${name}`, () => expect(() => load(config)).toThrow(message));
  }

  it("accepts codex with bwrap, the default sandbox, and with it set", () => {
    expect(() => load({ providers: [{ name: "claude-code" }, { name: "codex", agents: CODEX_MODELS }] })).not.toThrow();
    expect(() => load({ sandbox: "bwrap", providers: [{ name: "codex", agents: CODEX_MODELS }] })).not.toThrow();
  });

  it("accepts antigravity with bwrap, the default sandbox, and with it set", () => {
    expect(() => load({ providers: [{ name: "antigravity" }] })).not.toThrow();
    expect(() => load({ sandbox: "bwrap", providers: [{ name: "antigravity" }] })).not.toThrow();
  });
});

describe("project config: per-machine local file", () => {
  const write = (name: string, content: string) => {
    mkdirSync(join(dir, ".isengard"), { recursive: true });
    writeFileSync(join(dir, ".isengard", name), content);
  };

  it("lets each top-level key of the local file replace the committed one", () => {
    write("config.json", JSON.stringify({ baseBranch: "trunk", setup: ["npm install"], sandbox: "bwrap", providers: [{ name: "claude-code" }, { name: "antigravity" }] }));
    write("config.local.json", JSON.stringify({ sandbox: "seatbelt", providers: [{ name: "claude-code" }] }));
    const config = loadConfig(dir);
    expect(config.sandbox).toBe("seatbelt");
    expect(config.providers).toEqual(["claude-code"]);
    expect(config.baseBranch).toBe("trunk");
    expect(config.setup).toEqual(["npm install"]);
  });

  it("works with no committed file, and with no local file", () => {
    write("config.local.json", JSON.stringify({ sandbox: "seatbelt" }));
    expect(loadConfig(dir).sandbox).toBe("seatbelt");
    rmSync(join(dir, ".isengard/config.local.json"));
    expect(loadConfig(dir).sandbox).toBe("bwrap");
  });

  it("checks the merged result: codex still needs bwrap", () => {
    write("config.json", JSON.stringify({ providers: [{ name: "claude-code" }, { name: "codex", agents: CODEX_MODELS }] }));
    write("config.local.json", JSON.stringify({ sandbox: "seatbelt" }));
    expect(() => loadConfig(dir)).toThrow(/codex requires "sandbox": "bwrap"/);
  });

  it("checks the merged result: antigravity still needs bwrap", () => {
    write("config.json", JSON.stringify({ providers: [{ name: "antigravity" }] }));
    write("config.local.json", JSON.stringify({ sandbox: "seatbelt" }));
    expect(() => loadConfig(dir)).toThrow(/antigravity requires/);
  });

  it("names the local file when it is not valid", () => {
    write("config.local.json", "{");
    expect(() => loadConfig(dir)).toThrow(/config\.local\.json: not valid JSON/);
    write("config.local.json", "[]");
    expect(() => loadConfig(dir)).toThrow(/config\.local\.json: expected a JSON object/);
  });
});

describe("project config: check", () => {
  const write = (name: string, content: unknown) => {
    mkdirSync(join(dir, ".isengard"), { recursive: true });
    writeFileSync(join(dir, ".isengard", name), JSON.stringify(content));
  };

  it("has no check by default", () => {
    expect(loadConfig(dir).check).toBeUndefined();
    write("config.json", {});
    expect("check" in loadConfig(dir)).toBe(false);
  });

  it("loads a list of commands in order", () => {
    write("config.json", { check: ["npm run check"] });
    expect(loadConfig(dir).check).toEqual(["npm run check"]);
    write("config.json", { check: ["cd engine && npm run check", "npm test"] });
    expect(loadConfig(dir).check).toEqual(["cd engine && npm run check", "npm test"]);
  });

  it.each([[[]], ["npm test"], [["npm test", 3]], [["npm test", ""]], [[null]]])("refuses %j, naming check", (value) => {
    write("config.json", { check: value });
    expect(() => loadConfig(dir)).toThrow(/"check" must be a non-empty list of non-empty command strings/);
  });

  it("lets the local file replace it, or set it", () => {
    write("config.json", { check: ["a"] });
    write("config.local.json", { check: ["b", "c"] });
    expect(loadConfig(dir).check).toEqual(["b", "c"]);
    write("config.json", {});
    expect(loadConfig(dir).check).toEqual(["b", "c"]);
    write("config.local.json", { check: [] });
    expect(() => loadConfig(dir)).toThrow(/"check"/);
  });
});

const ANALYZER_ENV = ".isengard/analysis.env";
const ANALYSIS = { commands: ["true"], env: ["TEST_ANALYZER_TOKEN"] };

describe("project config: analysis", () => {
  it("loads the setting independently of check and feature branches", () => {
    expect(loadConfig(dir)).not.toHaveProperty("analysis");
    writeConfig({ analysis: { ...ANALYSIS, unreachableExitCode: 125 } });
    expect(loadConfig(dir).analysis).toEqual({ ...ANALYSIS, unreachableExitCode: 125 });
  });

  it("replaces the whole object with the local setting", () => {
    writeConfig({ analysis: { ...ANALYSIS, unreachableExitCode: 75 } });
    writeFileSync(join(dir, ".isengard/config.local.json"), JSON.stringify({ analysis: { commands: ["local"] } }));
    expect(loadConfig(dir).analysis).toEqual({ commands: ["local"] });
  });

  it.each([
    null,
    {},
    { commands: [] },
    { commands: [""] },
    { commands: [42] },
    { commands: "true" },
    { ...ANALYSIS, env: "TEST_ANALYZER_TOKEN" },
    { ...ANALYSIS, env: [null] },
    { ...ANALYSIS, unreachableExitCode: 0 },
    { ...ANALYSIS, unreachableExitCode: 126 },
    { ...ANALYSIS, unreachableExitCode: 1.5 },
    { ...ANALYSIS, unreachableExitCode: "75" },
    { ...ANALYSIS, extra: true },
  ])("rejects invalid analysis settings %j", (analysis) => {
    writeConfig({ analysis });
    expect(() => loadConfig(dir)).toThrow(/"analysis/);
  });

  it.each(["pasted-test=value", "4INVALID", "TEST_TOKEN\n", ""])("refuses an invalid variable name without repeating it", (entry) => {
    writeConfig({ analysis: { ...ANALYSIS, env: [entry] } });
    expect(() => loadConfig(dir)).toThrow(/^\.isengard\/config\.json: "analysis\.env" must be a list of environment variable names$/);
  });

  it("omits source text from malformed JSON diagnostics", () => {
    writeConfig({});
    writeFileSync(join(dir, ".isengard/config.local.json"), '{"analysis":{"env":[pasted-test=value]}}');
    expect(() => loadConfig(dir)).toThrow(/^\.isengard\/config\.local\.json: not valid JSON$/);
  });
});

describe("resolving Analysis credentials", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("takes only configured names and prefers a value from the environment", () => {
    const analysis = { commands: ["true"], env: ["TEST_ANALYZER_TOKEN", "TEST_ANALYZER_FILE_ONLY", "TEST_ANALYZER_HOST_ONLY"] };
    writeConfig({ analysis, copyToWorktree: [".isengard/config.json"] });
    appendFileSync(join(dir, ".gitignore"), `/${ANALYZER_ENV}\n`);
    writeFileSync(join(dir, ANALYZER_ENV), "TEST_ANALYZER_TOKEN=file-value\r\nTEST_ANALYZER_FILE_ONLY=file=value\r\nUNLISTED=extra\r\n");
    vi.stubEnv("TEST_ANALYZER_TOKEN", "environment-value");
    vi.stubEnv("TEST_ANALYZER_FILE_ONLY", "");
    vi.stubEnv("TEST_ANALYZER_HOST_ONLY", "host-only");
    const config = loadConfig(dir);
    expect(resolveAnalysisEnv(dir, config)).toEqual({
      TEST_ANALYZER_TOKEN: "environment-value",
      TEST_ANALYZER_FILE_ONLY: "file=value",
      TEST_ANALYZER_HOST_ONLY: "host-only",
    });
    expect(config.analysis).toEqual(analysis);
  });
});

describe("analysis credential preflight", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("refuses a credential with a null byte before starting an agent and keeps its value out of the error", async () => {
    appendFileSync(join(dir, ".gitignore"), `/${ANALYZER_ENV}\n`);
    writeConfig({ analysis: ANALYSIS });
    writeFileSync(join(dir, ANALYZER_ENV), "TEST_ANALYZER_TOKEN=fixture\0value\n");
    vi.stubEnv("TEST_ANALYZER_TOKEN", undefined);
    const agent = vi.fn(() => fakeAgent("true"));
    await expect(run({ cwd: dir, dryRun: false, agent, sandbox: noSandbox(), publisher })).rejects.toThrow(
      /^Analysis credential TEST_ANALYZER_TOKEN in \.isengard\/analysis\.env contains a null byte\.$/,
    );
    expect(agent).not.toHaveBeenCalled();
  });

  it.each(["run", "watch", "answer", "fix", "merge", "finish"] as const)("%s refuses missing credentials before any agent or remote operation", async (command) => {
    writeConfig({ analysis: ANALYSIS, featureBranch: "feature/{feature}" });
    git(dir, "switch", "-c", "feature/f");
    git(dir, "remote", "add", "origin", ".");
    const trace = join(dir, "git-trace");
    writeFileSync(trace, "");
    vi.stubEnv("GIT_TRACE", trace);
    vi.stubEnv("TEST_ANALYZER_TOKEN", undefined);
    const agent = vi.fn(() => fakeAgent("true"));
    const findOpenPullRequest = vi.fn(() => Promise.resolve(null));
    const options = { cwd: dir, agent, ticket: "f/01", publisher: { ...ghPublisher, findOpenPullRequest } };
    const commands = {
      run: () => run({ ...options, dryRun: false }),
      watch: () => watch({ ...options, maxChecks: 1 }),
      answer: () => answer({ ...options, text: "answer" }),
      fix: () => fix(options),
      merge: () => merge(options),
      finish: () => finish(options),
    };
    await expect(commands[command]()).rejects.toThrow(/TEST_ANALYZER_TOKEN.*environment.*\.isengard\/analysis\.env/);
    expect(agent).not.toHaveBeenCalled();
    expect(findOpenPullRequest).not.toHaveBeenCalled();
    const gitCalls = readFileSync(trace, "utf8");
    expect(gitCalls).toContain("git ls-files");
    expect(gitCalls).not.toMatch(/git (ls-remote|fetch|push)/);
  });

  it.each([
    { tracked: true, ignore: true, copy: [], reason: /tracked.*\.gitignore/ },
    { tracked: false, ignore: false, copy: [], reason: /ignored.*\.gitignore/ },
    { tracked: false, ignore: true, copy: [ANALYZER_ENV], reason: /copyToWorktree/ },
    { tracked: false, ignore: true, copy: ["./.isengard/"], reason: /copyToWorktree/ },
    { tracked: false, ignore: true, copy: ["."], reason: /copyToWorktree/ },
  ])("refuses unsafe placement ($reason, $copy)", async ({ tracked, ignore, copy, reason }) => {
    writeConfig({ analysis: ANALYSIS, copyToWorktree: copy });
    if (ignore) appendFileSync(join(dir, ".gitignore"), `/${ANALYZER_ENV}\n`);
    writeFileSync(join(dir, ANALYZER_ENV), "TEST_ANALYZER_TOKEN=file-value\n");
    if (tracked) git(dir, "add", "-f", ANALYZER_ENV);
    vi.stubEnv("TEST_ANALYZER_TOKEN", "environment-value");
    const attempt = run({ cwd: dir, dryRun: false });
    await expect(attempt).rejects.toThrow(reason);
    await expect(attempt).rejects.not.toThrow(/file-value|environment-value/);
    if (!tracked && !ignore) await expect(attempt).rejects.toThrow(ANALYZER_ENV);
  });
});

describe("project config: packageCache", () => {
  const write = (name: string, packageCache: unknown) => {
    mkdirSync(join(dir, ".isengard"), { recursive: true });
    writeFileSync(join(dir, ".isengard", name), JSON.stringify({ packageCache }));
  };

  it("defaults to disabled and reads either boolean", () => {
    expect(loadConfig(dir).packageCache).toBe(false);
    write("config.json", false);
    expect(loadConfig(dir).packageCache).toBe(false);
    write("config.json", true);
    expect(loadConfig(dir).packageCache).toBe(true);
  });

  it.each([false, true])("lets local %j replace the committed value", (value) => {
    write("config.json", !value);
    write("config.local.json", value);
    expect(loadConfig(dir).packageCache).toBe(value);
  });

  it("validates the effective value after merging", () => {
    write("config.json", "true");
    write("config.local.json", false);
    expect(loadConfig(dir).packageCache).toBe(false);
    write("config.json", true);
    write("config.local.json", "false");
    expect(() => loadConfig(dir)).toThrow(ConfigError);
    expect(() => loadConfig(dir)).toThrow('.isengard/config.json: "packageCache" must be a boolean');
  });

  it.each([["true"], [1], [null], [[]], [{}]])("refuses committed %j", (value) => {
    write("config.json", value);
    expect(() => loadConfig(dir)).toThrow('.isengard/config.json: "packageCache" must be a boolean');
  });
});

describe("project config: minQuotaPercent", () => {
  const write = (content: unknown) => {
    mkdirSync(join(dir, ".isengard"), { recursive: true });
    writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify(content));
  };

  it("defaults to 10 and accepts 0, 100 and values in between", () => {
    expect(loadConfig(dir).minQuotaPercent).toBe(10);
    for (const value of [0, 1, 10, 25.5, 100]) {
      write({ minQuotaPercent: value });
      expect(loadConfig(dir).minQuotaPercent).toBe(value);
    }
  });

  it.each([-1, -0.1, 100.1, 101, "10", true, null, {}])("refuses %j with a clear message", (value) => {
    write({ minQuotaPercent: value });
    expect(() => loadConfig(dir)).toThrow(/"minQuotaPercent" must be a number from 0 to 100/);
  });
});

describe("project config: projectLessons", () => {
  const write = (content: unknown) => {
    mkdirSync(join(dir, ".isengard"), { recursive: true });
    writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify(content));
  };

  it('defaults to "commit" and accepts "commit" and "inbox"', () => {
    expect(loadConfig(dir).projectLessons).toBe("commit");
    for (const value of ["commit", "inbox"]) {
      write({ projectLessons: value });
      expect(loadConfig(dir).projectLessons).toBe(value);
    }
  });

  it.each(["Inbox", "", "keep", true, null, ["inbox"]])("refuses %j, naming the key and both values", (value) => {
    write({ projectLessons: value });
    expect(() => loadConfig(dir)).toThrow(/"projectLessons" must be one of: "commit", "inbox"/);
  });
});

const CODEX_DEFAULT = { provider: "codex", model: "gpt-6.2-sol", effort: "medium" };
const FIVE_ROLES = ["implementer", "reviewer", "planner", "merger", "fixer"];

/** Loads a configuration and returns one provider's settings by role, empty when the provider is not listed. */
const codexSettingsOf = (config: unknown, provider = "codex"): Map<string, AgentSettings> => {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify(config));
  return new Map(Object.entries(new Map(Object.entries(loadConfig(dir).providerAgents)).get(provider) ?? {}));
};

describe("project config: Codex's defaults", () => {
  it("gives a single Codex entry gpt-6.2-sol with effort medium for each of the five roles", () => {
    const settings = codexSettingsOf({ providers: [{ name: "codex" }] });
    for (const role of FIVE_ROLES) expect(settings.get(role)).toEqual(CODEX_DEFAULT);
    expect(loadConfig(dir).agents.implementer).toEqual(CODEX_DEFAULT);
  });

  it("has no smaller model for small tickets", () => {
    const implementer = codexSettingsOf({ providers: [{ name: "codex" }] }).get("implementer");
    expect(implementer?.smallModel).toBeUndefined();
    if (!implementer) throw new Error("no implementer settings");
    expect(settingsForTicket(implementer, true).model).toBe("gpt-6.2-sol");
  });

  it("gives a second Codex entry the defaults for all five roles, including the merger", () => {
    const settings = codexSettingsOf({ providers: [{ name: "claude-code" }, { name: "codex" }] });
    expect([...settings.keys()].sort()).toEqual(["fixer", "implementer", "merger", "planner", "reviewer"]);
    for (const value of settings.values()) expect(value).toEqual(CODEX_DEFAULT);
  });
});

describe("project config: Codex's overrides", () => {
  const withOverrides = { providers: [{ name: "claude-code" }, { name: "codex", agents: { reviewer: { model: "gpt-x" }, implementer: { effort: "high" } } }] };

  it("applies a per-role model or effort to that role on Codex only", () => {
    const settings = codexSettingsOf(withOverrides);
    expect(settings.get("reviewer")).toEqual({ ...CODEX_DEFAULT, model: "gpt-x" });
    expect(settings.get("implementer")).toEqual({ ...CODEX_DEFAULT, effort: "high" });
    expect(settings.get("fixer")).toEqual(CODEX_DEFAULT);
    expect(codexSettingsOf(withOverrides, "claude-code")).toEqual(codexSettingsOf({ providers: [{ name: "claude-code" }] }, "claude-code"));
  });

  it("applies the top-level agents to a Codex primary", () => {
    const settings = codexSettingsOf({ agents: { planner: { model: "gpt-y", effort: "low" } }, providers: [{ name: "codex" }] });
    expect(settings.get("planner")).toEqual({ provider: "codex", model: "gpt-y", effort: "low" });
    expect(settings.get("merger")).toEqual(CODEX_DEFAULT);
  });

  it("leaves a configuration without Codex as it was", () => {
    expect(codexSettingsOf({}, "claude-code").get("implementer")).toEqual({ provider: "claude-code", model: "opus", smallModel: "haiku" });
    expect(codexSettingsOf({ providers: [{ name: "claude-code" }, { name: "antigravity" }] }).size).toBe(0);
  });
});

function loadProvidersConfig(config: unknown): Config {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify(config));
  return loadConfig(dir);
}

describe("project config: reserve providers", () => {
  it("defaults reserveProviders to empty without reserve flags", () => {
    expect(loadProvidersConfig({}).reserveProviders).toEqual([]);
    expect(loadProvidersConfig({ providers: [{ name: "claude-code" }, { name: "antigravity", reserve: false }] }).reserveProviders).toEqual([]);
  });

  it("preserves provider order and primary even when the primary is marked reserve", () => {
    const config = loadProvidersConfig({
      agents: { planner: { effort: "high" } },
      providers: [
        { name: "claude-code", reserve: true },
        { name: "antigravity" },
        { name: "codex", reserve: true },
      ],
    });
    expect(config.providers).toEqual(["claude-code", "antigravity", "codex"]);
    expect(config.reserveProviders).toEqual(["claude-code", "codex"]);
    const claude = new Map(Object.entries(new Map(Object.entries(config.providerAgents)).get("claude-code") ?? {}));
    const agy = new Map(Object.entries(new Map(Object.entries(config.providerAgents)).get("antigravity") ?? {}));
    expect(claude.get("planner")).toMatchObject({ provider: "claude-code", effort: "high" });
    expect(claude.get("merger")?.provider).toBe("claude-code");
    expect(agy.get("planner")).toEqual({ provider: "antigravity", model: "claude-opus-5-5-medium", secondModel: "gemini-4-neon-high" });
    expect(agy.get("merger")).toEqual({ provider: "antigravity", model: "claude-opus-5-5-medium", secondModel: "gemini-4-neon-high" });
    expect(new Map(Object.entries(config.agents)).get("implementer")?.provider).toBe("claude-code");
  });

  it("rejects an all-reserve providers list", () => {
    expect(() => loadProvidersConfig({ providers: [{ name: "claude-code", reserve: true }] })).toThrow(
      /cannot mark every provider as reserve/,
    );
    expect(() =>
      loadProvidersConfig({
        providers: [
          { name: "claude-code", reserve: true },
          { name: "antigravity", reserve: true },
        ],
      }),
    ).toThrow(/cannot mark every provider as reserve/);
  });

  it.each([["yes"], [1], [null], [[]]])("rejects non-boolean reserve value %j", (reserve) => {
    expect(() =>
      loadProvidersConfig({ providers: [{ name: "claude-code", reserve }, { name: "antigravity" }] }),
    ).toThrow(/"providers\[0\]\.reserve" must be a boolean/);
  });

  it("does not keep reserveProviders from an earlier load", () => {
    loadProvidersConfig({ providers: [{ name: "claude-code", reserve: true }, { name: "antigravity" }] });
    expect(loadProvidersConfig({ providers: [{ name: "claude-code" }, { name: "antigravity" }] }).reserveProviders).toEqual([]);
  });
});

const roleOf = (config: Config, provider: string, role: string): AgentSettings | undefined =>
  new Map(Object.entries(new Map(Object.entries(config.providerAgents)).get(provider) ?? {})).get(role);

describe("project config: planner settings on every provider", () => {
  it("builds planner defaults for every listed provider", () => {
    const config = loadProvidersConfig({
      providers: [{ name: "claude-code" }, { name: "antigravity" }, { name: "codex" }],
    });
    expect(roleOf(config, "claude-code", "planner")).toEqual({ provider: "claude-code", model: "opus", effort: "medium" });
    expect(roleOf(config, "antigravity", "planner")).toEqual({ provider: "antigravity", model: "claude-opus-5-5-medium", secondModel: "gemini-4-neon-high" });
    expect(roleOf(config, "codex", "planner")).toEqual(CODEX_DEFAULT);

    const agyFirst = loadProvidersConfig({ providers: [{ name: "antigravity" }, { name: "claude-code" }] });
    expect(roleOf(agyFirst, "claude-code", "planner")).toEqual({ provider: "claude-code", model: "opus", effort: "medium" });
  });

  it("overrides planner settings per provider and limits top-level agents.planner to the primary", () => {
    const overridden = loadProvidersConfig({
      agents: { planner: { model: "sonnet", effort: "high" } },
      providers: [
        { name: "claude-code" },
        { name: "antigravity", agents: { planner: { model: "gemini-plan" } } },
        { name: "codex", agents: { planner: { model: "gpt-plan", effort: "high" } } },
      ],
    });
    expect(roleOf(overridden, "claude-code", "planner")).toEqual({ provider: "claude-code", model: "sonnet", effort: "high" });
    expect(roleOf(overridden, "antigravity", "planner")).toEqual({ provider: "antigravity", model: "gemini-plan", secondModel: "claude-opus-5-5-medium" });
    expect(roleOf(overridden, "codex", "planner")).toEqual({ provider: "codex", model: "gpt-plan", effort: "high" });

    const topOnly = loadProvidersConfig({
      agents: { planner: { model: "sonnet", effort: "low" } },
      providers: [{ name: "claude-code" }, { name: "antigravity" }, { name: "codex" }],
    });
    expect(roleOf(topOnly, "claude-code", "planner")).toEqual({ provider: "claude-code", model: "sonnet", effort: "low" });
    expect(roleOf(topOnly, "antigravity", "planner")).toEqual({ provider: "antigravity", model: "claude-opus-5-5-medium", secondModel: "gemini-4-neon-high" });
    expect(roleOf(topOnly, "codex", "planner")).toEqual(CODEX_DEFAULT);
  });

  it("leaves planner absent for a non-primary copilot without one, honours one when set, and still requires one on a copilot primary", () => {
    const withoutPlanner = loadProvidersConfig({
      providers: [
        { name: "claude-code" },
        { name: "copilot", agents: { implementer: { model: "m" }, reviewer: { model: "m" } } },
      ],
    });
    expect(roleOf(withoutPlanner, "copilot", "planner")).toBeUndefined();
    expect(roleOf(withoutPlanner, "claude-code", "planner")).toEqual({ provider: "claude-code", model: "opus", effort: "medium" });

    const withPlanner = loadProvidersConfig({
      providers: [
        { name: "claude-code" },
        { name: "copilot", agents: { implementer: { model: "m" }, reviewer: { model: "m" }, planner: { model: "gpt-5", effort: "high" } } },
      ],
    });
    expect(roleOf(withPlanner, "copilot", "planner")).toEqual({ provider: "copilot", model: "gpt-5", effort: "high" });

    expect(() =>
      loadProvidersConfig({
        providers: [{ name: "copilot", agents: { implementer: { model: "m" }, reviewer: { model: "m" } } }],
      }),
    ).toThrow(/role "planner"/);
  });
});

describe("project config: merger settings on every provider", () => {
  it("builds merger defaults for every listed provider", () => {
    const config = loadProvidersConfig({
      providers: [{ name: "claude-code" }, { name: "antigravity" }, { name: "codex" }],
    });
    expect(roleOf(config, "claude-code", "merger")).toEqual({ provider: "claude-code", model: "opus", effort: "medium" });
    expect(roleOf(config, "antigravity", "merger")).toEqual({ provider: "antigravity", model: "claude-opus-5-5-medium", secondModel: "gemini-4-neon-high" });
    expect(roleOf(config, "codex", "merger")).toEqual(CODEX_DEFAULT);

    const agyFirst = loadProvidersConfig({ providers: [{ name: "antigravity" }, { name: "claude-code" }] });
    expect(roleOf(agyFirst, "antigravity", "merger")).toEqual({ provider: "antigravity", model: "claude-opus-5-5-medium", secondModel: "gemini-4-neon-high" });
    expect(roleOf(agyFirst, "claude-code", "merger")).toEqual({ provider: "claude-code", model: "opus", effort: "medium" });
  });

  it("overrides merger settings per provider and limits top-level agents.merger to the primary", () => {
    const overridden = loadProvidersConfig({
      agents: { merger: { model: "sonnet", effort: "high" } },
      providers: [
        { name: "claude-code" },
        { name: "antigravity", agents: { merger: { model: "gemini-merge" } } },
        { name: "codex", agents: { merger: { model: "gpt-merge", effort: "high" } } },
      ],
    });
    expect(roleOf(overridden, "claude-code", "merger")).toEqual({ provider: "claude-code", model: "sonnet", effort: "high" });
    expect(roleOf(overridden, "antigravity", "merger")).toEqual({ provider: "antigravity", model: "gemini-merge", secondModel: "claude-opus-5-5-medium" });
    expect(roleOf(overridden, "codex", "merger")).toEqual({ provider: "codex", model: "gpt-merge", effort: "high" });

    const topOnly = loadProvidersConfig({
      agents: { merger: { model: "sonnet", effort: "low" } },
      providers: [{ name: "claude-code" }, { name: "antigravity" }, { name: "codex" }],
    });
    expect(roleOf(topOnly, "claude-code", "merger")).toEqual({ provider: "claude-code", model: "sonnet", effort: "low" });
    expect(roleOf(topOnly, "antigravity", "merger")).toEqual({ provider: "antigravity", model: "claude-opus-5-5-medium", secondModel: "gemini-4-neon-high" });
    expect(roleOf(topOnly, "codex", "merger")).toEqual(CODEX_DEFAULT);

    const entryOnly = loadProvidersConfig({
      providers: [
        { name: "claude-code" },
        { name: "antigravity" },
        { name: "codex", agents: { merger: { effort: "high" } } },
      ],
    });
    expect(roleOf(entryOnly, "claude-code", "merger")).toEqual({ provider: "claude-code", model: "opus", effort: "medium" });
    expect(roleOf(entryOnly, "antigravity", "merger")).toEqual({ provider: "antigravity", model: "claude-opus-5-5-medium", secondModel: "gemini-4-neon-high" });
    expect(roleOf(entryOnly, "codex", "merger")).toEqual({ ...CODEX_DEFAULT, effort: "high" });
  });

  it("leaves merger absent for a non-primary copilot without one, honours one when set, and still requires one on a copilot primary", () => {
    const withoutMerger = loadProvidersConfig({
      agents: { merger: { model: "sonnet" } },
      providers: [
        { name: "claude-code" },
        { name: "copilot", agents: { implementer: { model: "m" }, reviewer: { model: "m" } } },
      ],
    });
    expect(roleOf(withoutMerger, "copilot", "merger")).toBeUndefined();
    expect(roleOf(withoutMerger, "claude-code", "merger")).toEqual({ provider: "claude-code", model: "sonnet", effort: "medium" });

    const withMerger = loadProvidersConfig({
      providers: [
        { name: "claude-code" },
        { name: "copilot", agents: { implementer: { model: "m" }, reviewer: { model: "m" }, merger: { model: "gpt-5", effort: "high" } } },
      ],
    });
    expect(roleOf(withMerger, "copilot", "merger")).toEqual({ provider: "copilot", model: "gpt-5", effort: "high" });

    expect(() =>
      loadProvidersConfig({
        providers: [{ name: "copilot", agents: { implementer: { model: "m" }, reviewer: { model: "m" }, planner: { model: "m" } } }],
      }),
    ).toThrow(/role "merger"/);
  });
});

function writeCustomRolesDir(baseDir: string, roleName: string): string {
  const rolesDir = join(baseDir, "custom-roles");
  mkdirSync(join(rolesDir, "shared"), { recursive: true });
  writeFileSync(join(rolesDir, "shared", "retro.md"), "Retro prompt.\n");
  const sections = ["Purpose", "Inputs", "Steps", "Must never", "Done when", "When to ask a Question"]
    .map((s) => `## ${s}\n\nText.`)
    .join("\n\n");
  writeFileSync(
    join(rolesDir, `${roleName}.md`),
    `---\nprovider: claude-code\nmodel: sonnet\n---\n\n# Role: ${roleName}\n\n${sections}\n`,
  );
  return rolesDir;
}

describe("project config: Antigravity secondModel defaults and overrides", () => {
  it("populates default second models in both directions for all five built-in roles", () => {
    const claudeDefaults = loadProvidersConfig({ providers: [{ name: "antigravity" }] });
    for (const role of ["implementer", "reviewer", "planner", "fixer", "merger"]) {
      expect(roleOf(claudeDefaults, "antigravity", role)?.secondModel).toBe("gemini-4-neon-high");
    }

    const geminiUsual = loadProvidersConfig({
      providers: [
        {
          name: "antigravity",
          agents: {
            implementer: { model: "gemini-4-neon-high" },
            reviewer: { model: "gemini-4-carbon-high" },
            planner: { model: "gemini-4-neon-high" },
            fixer: { model: "gemini-4-neon-high" },
            merger: { model: "gemini-4-carbon-high" },
          },
        },
      ],
    });
    expect(roleOf(geminiUsual, "antigravity", "implementer")?.secondModel).toBe("claude-sonnet-5-5-medium");
    expect(roleOf(geminiUsual, "antigravity", "reviewer")?.secondModel).toBe("claude-sonnet-5-5-medium");
    expect(roleOf(geminiUsual, "antigravity", "planner")?.secondModel).toBe("claude-opus-5-5-medium");
    expect(roleOf(geminiUsual, "antigravity", "fixer")?.secondModel).toBe("claude-opus-5-5-medium");
    expect(roleOf(geminiUsual, "antigravity", "merger")?.secondModel).toBe("claude-opus-5-5-medium");
  });

  it("leaves secondModel unset for unknown usual groups, custom roles without one, and secondModel: false", () => {
    const unknownGroup = loadProvidersConfig({
      providers: [{ name: "antigravity", agents: { reviewer: { model: "custom-model" }, implementer: { secondModel: false } } }],
    });
    expect(roleOf(unknownGroup, "antigravity", "reviewer")).toEqual({ provider: "antigravity", model: "custom-model" });
    expect(roleOf(unknownGroup, "antigravity", "implementer")).toEqual({ provider: "antigravity", model: "claude-sonnet-5-5-medium" });

    const rolesDir = writeCustomRolesDir(dir, "architect");
    writeFileSync(
      join(dir, ".isengard/config.json"),
      JSON.stringify({
        pipeline: ["architect"],
        providers: [{ name: "antigravity", agents: { architect: { model: "claude-sonnet-5-5-medium" } } }],
      }),
    );
    expect(roleOf(loadConfig(dir, rolesDir), "antigravity", "architect")).toEqual({
      provider: "antigravity",
      model: "claude-sonnet-5-5-medium",
    });

    writeFileSync(
      join(dir, ".isengard/config.json"),
      JSON.stringify({
        pipeline: ["architect"],
        providers: [{ name: "antigravity", agents: { architect: { model: "claude-sonnet-5-5-medium", secondModel: "gemini-4-carbon-high" } } }],
      }),
    );
    expect(roleOf(loadConfig(dir, rolesDir), "antigravity", "architect")).toEqual({
      provider: "antigravity",
      model: "claude-sonnet-5-5-medium",
      secondModel: "gemini-4-carbon-high",
    });
  });
});

describe("project config: Antigravity secondModel merging", () => {
  it("merges top-level and provider-entry secondModel cleanly for an Antigravity primary", () => {
    const config = loadProvidersConfig({
      agents: {
        implementer: { secondModel: "gemini-4-carbon-high" },
        reviewer: { model: "gemini-4-neon-high", secondModel: "claude-sonnet-5-5-medium" },
        planner: { secondModel: false },
        fixer: { secondModel: false },
      },
      providers: [
        {
          name: "antigravity",
          agents: {
            implementer: { secondModel: false },
            reviewer: { model: "claude-sonnet-5-5-medium", secondModel: "gemini-4-carbon-high" },
            planner: { model: "gemini-4-neon-high" },
            fixer: { secondModel: "gemini-4-carbon-high" },
          },
        },
      ],
    });
    expect(roleOf(config, "antigravity", "implementer")?.secondModel).toBeUndefined();
    expect(roleOf(config, "antigravity", "reviewer")).toEqual({
      provider: "antigravity",
      model: "claude-sonnet-5-5-medium",
      secondModel: "gemini-4-carbon-high",
    });
    expect(roleOf(config, "antigravity", "planner")?.secondModel).toBeUndefined();
    expect(roleOf(config, "antigravity", "fixer")?.secondModel).toBe("gemini-4-carbon-high");
  });
});

describe("project config: Antigravity secondModel validation", () => {
  const invalidCases: [string, unknown, RegExp][] = [
    ["secondModel without providers list", { agents: { reviewer: { secondModel: "gemini-4-neon-high" } } }, /only valid for antigravity/i],
    ["secondModel: false without providers list", { agents: { reviewer: { secondModel: false } } }, /only valid for antigravity/i],
    ["secondModel on a claude-code entry", { providers: [{ name: "claude-code", agents: { reviewer: { secondModel: "gemini-4-neon-high" } } }] }, /only valid for antigravity/i],
    ["secondModel: false on a codex entry", { providers: [{ name: "codex", agents: { ...CODEX_MODELS, reviewer: { model: "m", secondModel: false } } }] }, /only valid for antigravity/i],
    ["top-level secondModel when primary is claude-code", { agents: { reviewer: { secondModel: "gemini-4-neon-high" } }, providers: [{ name: "claude-code" }, { name: "antigravity" }] }, /only valid for antigravity/i],
    ["secondModel with no known group", { providers: [{ name: "antigravity", agents: { reviewer: { secondModel: "mystery-model" } } }] }, /no known antigravity model group/i],
    ["secondModel in same claude-and-gpt group", { providers: [{ name: "antigravity", agents: { reviewer: { model: "claude-sonnet-5-5-medium", secondModel: "gpt-5-high" } } }] }, /same antigravity model group/i],
    ["secondModel in same gemini group", { providers: [{ name: "antigravity", agents: { reviewer: { model: "gemini-4-neon-high", secondModel: "gemini-4-carbon-high" } } }] }, /same antigravity model group/i],
    ["secondModel: true", { providers: [{ name: "antigravity", agents: { reviewer: { secondModel: true } } }] }, /non-empty string or false/i],
    ["empty secondModel string", { providers: [{ name: "antigravity", agents: { reviewer: { secondModel: "" } } }] }, /non-empty string or false/i],
    ["numeric secondModel", { providers: [{ name: "antigravity", agents: { reviewer: { secondModel: 42 } } }] }, /non-empty string or false/i],
    ["top-level invalid secondModel", { agents: { reviewer: { secondModel: true } }, providers: [{ name: "antigravity" }] }, /non-empty string or false/i],
  ];

  for (const [name, config, message] of invalidCases) {
    it(`rejects ${name}`, () => {
      expect(() => loadProvidersConfig(config)).toThrow(ConfigError);
      expect(() => loadProvidersConfig(config)).toThrow(message);
    });
  }
});
