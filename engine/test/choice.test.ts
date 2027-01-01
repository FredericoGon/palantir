import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  askProviders,
  assignFromCycle,
  nextProvider,
  parseAnswer,
  resumeProvider,
  suggest,
  suggestProviders,
  ticketsNeedingChoice,
  type Terminal,
} from "../src/choice.ts";
import { CLAIM_FILE } from "../src/adapters/claim-files.ts";
import { mergerOrder } from "../src/adapters/merger-provider.ts";
import { resolveProviderSuggestion } from "../src/adapters/provider-suggestion.ts";
import { loadConfig } from "../src/config.ts";
import { formatLocalDateTime } from "../src/core/quota.ts";
import type { ProviderQuota } from "../src/quota.ts";
import type { PullRequestOpener } from "../src/publisher.ts";
import { appendRecord, latestTicketProvider, RECORD_SCHEMA_VERSION, UNKNOWN_TOKENS } from "../src/records.ts";
import { runCommand } from "../src/run-command.ts";
import type { AgentSettings, ProviderName } from "../src/roles.ts";
import { run, type RunOptions } from "../src/session.ts";
import type { Ticket } from "../src/tickets.ts";
import { holdForOtherProject, OTHER_REFUSAL, restoreCodexPath, signInCodexForTest } from "./codex-hold-fixture.ts";
import { fakeCodexAppServer, trialReadAt, trialReply } from "./codex-quota-fixture.ts";

const BOTH = ["claude-code", "antigravity"] as const;
const stub = (id: string, resume?: Ticket["resume"]) => ({ id, path: `${id}.md`, title: id, resume }) as Ticket;

describe("choice rules", () => {
  it("alternates from the provider the latest ticket did not use, and from the primary with no records", () => {
    expect(suggest(BOTH, undefined, 3)).toEqual(["claude-code", "antigravity", "claude-code"]);
    expect(suggest(BOTH, "claude-code", 3)).toEqual(["antigravity", "claude-code", "antigravity"]);
    expect(suggest(BOTH, "antigravity", 1)).toEqual(["claude-code"]);
    expect(suggest(BOTH, "codex", 2)).toEqual(["claude-code", "antigravity"]);
    expect(suggest(["claude-code"], "claude-code", 2)).toEqual(["claude-code", "claude-code"]);
  });

  it("leaves resumed tickets out of the choice", () => {
    const resumed = stub("f/02", { role: "implementer", question: 1, answer: "a" });
    expect(ticketsNeedingChoice([stub("f/01"), resumed, stub("f/03")]).map((t) => t.id)).toEqual(["f/01", "f/03"]);
  });

  it("resumes on the provider that asked, else on the primary with the reason", () => {
    expect(resumeProvider(BOTH, { provider: "antigravity" })).toEqual({ provider: "antigravity" });
    expect(resumeProvider(BOTH, {})).toEqual({ provider: "claude-code" });
    expect(resumeProvider(BOTH, { provider: "codex" })).toMatchObject({ provider: "claude-code", staleReason: expect.stringContaining("no longer listed") });
  });

  it("reads the answer: Enter accepts, a ticket's number switches it, anything else is explained", () => {
    expect(parseAnswer("", 2)).toEqual({ kind: "accept" });
    expect(parseAnswer("  ", 2)).toEqual({ kind: "accept" });
    expect(parseAnswer("2", 2)).toEqual({ kind: "switch", index: 1 });
    expect(parseAnswer("3", 2)).toMatchObject({ kind: "invalid" });
    expect(parseAnswer("0", 2)).toMatchObject({ kind: "invalid" });
    expect(parseAnswer("yes", 2)).toMatchObject({ kind: "invalid", message: expect.stringContaining("Enter") });
    expect(nextProvider(BOTH, "claude-code")).toBe("antigravity");
    expect(nextProvider(BOTH, "antigravity")).toBe("claude-code");
  });

  it("shows the list again after a switch, asks again after nonsense, and returns on Enter", async () => {
    const lines: string[] = [];
    const answers = ["x", "2", ""];
    const terminal: Terminal = { print: (l) => lines.push(l), ask: async () => answers.shift()! };
    const chosen = await askProviders(terminal, BOTH, [stub("f/01"), stub("f/02")], ["claude-code", "antigravity"], "QUOTAS");
    expect(chosen).toEqual(["claude-code", "claude-code"]);
    expect(lines[0]).toBe("QUOTAS");
    expect(lines.filter((l) => l.includes("1. f/01  claude-code"))).toHaveLength(3);
    expect(lines.some((l) => l.includes("2. f/02  claude-code"))).toBe(true);
    expect(lines.some((l) => l.includes("type a ticket's number"))).toBe(true);
  });
});

let dir: string;
let remote: string;
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const T1 = ".scratch/f/issues/01-a.md";
const T2 = ".scratch/f/issues/02-b.md";
const BRANCH1 = "sandcastle/f/01-a";
const ticketText = "**Blocked by:** None\n\n**Status:** ready-for-agent\n";

/** A fake agent that runs a shell script in the sandbox's worktree; named after the provider it stands for. */
const fakeAgent = (script: string, name: string): AgentProvider => ({
  name,
  env: {},
  captureSessions: false,
  buildPrintCommand: () => ({ command: `sh -c '${script.replaceAll("'", "'\\''")}'` }),
  parseStreamLine: () => [],
});
const finish = (file: string) =>
  `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** done/' ${file} && git add -A && git commit -qm work`;
const ask = (file: string) =>
  `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** needs-info/' ${file} && printf '\\n## Questions\\n\\n### Question 1\\n\\n**What:** which?\\n' >> ${file} && git add -A && git commit -qm ask`;
const publisher: PullRequestOpener = {
  async openPullRequest(request) {
    git(request.cwd, "push", "-u", "origin", request.branch);
    return "https://example.test/pull/1";
  },
};
const config = (...names: string[]) => {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify({ sandbox: "bwrap", providers: names.map((name) => ({ name })) }));
};
const records = () => {
  const file = join(dir, ".isengard/runs.jsonl");
  return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
};
const runsOf = (ticket: string) => records().filter((r) => r.kind === "run" && r.ticket === ticket);
const base = () => ({
  cwd: dir,
  dryRun: false,
  log: () => {},
  warn: () => {},
  providerRefusal: () => undefined,
  agent: (role: string, settings: { provider: string }) => fakeAgent(role === "reviewer" ? "true" : "exit 0", settings.provider),
  sandbox: noSandbox(),
  publisher,
});
/** Agents that finish whatever ticket they are given. */
const finishing = (role: string, settings: { provider: string }) =>
  fakeAgent(role === "reviewer" ? "true" : finish(".scratch/f/issues/0*.md"), settings.provider);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-choice-"));
  vi.stubEnv("ISENGARD_HOME", `${dir}-home`);
  remote = mkdtempSync(join(tmpdir(), "isengard-choice-remote-"));
  git(remote, "init", "--bare", "-b", "main");
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "Test");
  git(dir, "remote", "add", "origin", remote);
  mkdirSync(join(dir, ".scratch/f/issues"), { recursive: true });
  writeFileSync(join(dir, T1), `# One\n\n${ticketText}`);
  writeFileSync(join(dir, T2), `# Two\n\n${ticketText}`);
  git(dir, "add", "-A");
  git(dir, "commit", "-m", "tickets");
  git(dir, "push", "-q", "-u", "origin", "main");
  config("claude-code", "antigravity");
});

afterEach(() => {
  restoreCodexPath();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
  rmSync(`${dir}-home`, { recursive: true, force: true });
  rmSync(remote, { recursive: true, force: true });
});

describe("run(): the chosen provider", () => {
  it("runs each ticket's implementer and reviewer on the provider chosen for it", async () => {
    await run({ ...base(), agent: finishing, providerFor: { "f/01": "antigravity", "f/02": "claude-code" } });
    expect(runsOf("f/01").map((r) => [r.role, r.provider])).toEqual([["implementer", "antigravity"], ["reviewer", "antigravity"]]);
    expect(runsOf("f/02").map((r) => [r.role, r.provider])).toEqual([["implementer", "claude-code"], ["reviewer", "claude-code"]]);
  });

  it("takes the suggestion with --provider alternate, starting from the provider the last ticket did not use", async () => {
    writeFileSync(join(dir, ".isengard/runs.jsonl"), `${JSON.stringify({ kind: "run", ticket: "f/00", role: "implementer", provider: "claude-code", outcome: "committed" })}\n`);
    await run({ ...base(), agent: finishing, provider: "alternate" });
    expect(runsOf("f/01")[0].provider).toBe("antigravity");
    expect(runsOf("f/02")[0].provider).toBe("claude-code");
  });

  it("puts every ticket on the provider named by --provider", async () => {
    await run({ ...base(), agent: finishing, provider: "antigravity" });
    expect(runsOf("f/01")[0].provider).toBe("antigravity");
    expect(runsOf("f/02")[0].provider).toBe("antigravity");
  });

  it("refuses a name that is not listed, naming the listed ones, starting nothing", async () => {
    await expect(run({ ...base(), provider: "codex" })).rejects.toThrow(/Unknown provider "codex".*claude-code, antigravity/);
    expect(records()).toEqual([]);
  });

  it("refuses with no terminal and no flag, naming --provider, starting nothing", async () => {
    await expect(run({ ...base(), requireChoice: true })).rejects.toThrow(/--provider/);
    expect(records()).toEqual([]);
    expect(git(dir, "branch", "--list", "sandcastle/*")).toBe("");
  });

  it("asks through the terminal and runs each ticket where it was sent", async () => {
    const lines: string[] = [];
    const answers = ["2", ""];
    const terminal: Terminal = { print: (l) => lines.push(l), ask: async () => answers.shift()! };
    await run({ ...base(), agent: finishing, terminal });
    expect(lines.join("\n")).toContain("claude-code");
    expect(runsOf("f/01")[0].provider).toBe("claude-code");
    expect(runsOf("f/02")[0].provider).toBe("claude-code");
  });

  it("asks nothing with one provider, and accepts --provider with its name or alternate", async () => {
    config("claude-code");
    const terminal: Terminal = { print: () => {}, ask: async () => { throw new Error("asked"); } };
    await run({ ...base(), agent: finishing, terminal, requireChoice: true, maxTickets: 1 });
    expect(runsOf("f/01")[0].provider).toBe("claude-code");
    await run({ ...base(), agent: finishing, provider: "claude-code", maxTickets: 1 });
    await run({ ...base(), agent: finishing, provider: "alternate" });
    expect(runsOf("f/02")[0].provider).toBe("claude-code");
  });

  it("uses the primary and asks nothing when nobody can be asked (the watch, answer)", async () => {
    const logs: string[] = [];
    await run({ ...base(), agent: finishing, log: (l) => logs.push(l) });
    expect(runsOf("f/01")[0].provider).toBe("claude-code");
    expect(runsOf("f/02")[0].provider).toBe("claude-code");
  });

  it("with --dry-run shows the suggestion, asks nothing and writes nothing", async () => {
    const logs: string[] = [];
    const terminal: Terminal = { print: () => {}, ask: async () => { throw new Error("asked"); } };
    await run({ ...base(), dryRun: true, terminal, log: (l) => logs.push(l) });
    expect(logs.join("\n")).toMatch(/01-a\.md -> claude-code\n.*02-b\.md -> antigravity/);
    expect(records()).toEqual([]);
  });

  it("takes only the tickets the session will take into the choice", async () => {
    const asked: string[] = [];
    const terminal: Terminal = { print: (l) => asked.push(l), ask: async () => "" };
    await run({ ...base(), agent: finishing, terminal, maxTickets: 1 });
    expect(asked.join("\n")).toContain("f/01");
    expect(asked.join("\n")).not.toContain("f/02");
  });
});

describe("run(): a ticket resumed after a Question", () => {
  const askOn = async (provider: "claude-code" | "antigravity") => {
    await run({
      ...base(),
      ticket: "f/01",
      providerFor: { "f/01": provider },
      agent: (role, settings) => fakeAgent(role === "reviewer" ? "true" : ask(T1), settings.provider),
    });
    const wt = mkdtempSync(join(tmpdir(), "isengard-choice-wt-"));
    git(dir, "worktree", "add", wt, BRANCH1);
    try {
      execFileSync("sh", ["-c", `printf '\\n**Answer** (2026-12-09):\\nThis one.\\n' >> ${T1}; perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** ready-for-agent/' ${T1}; git add -A; git commit -qm answer`], { cwd: wt });
    } finally {
      git(dir, "worktree", "remove", "--force", wt);
    }
  };

  it("keeps the provider that asked, and is not part of the choice", async () => {
    await askOn("antigravity");
    const terminal: Terminal = { print: () => {}, ask: async () => { throw new Error("asked"); } };
    await run({ ...base(), only: "f/01", terminal, requireChoice: true, agent: finishing });
    const resumed = runsOf("f/01").filter((r) => r.role === "implementer").at(-1);
    expect(resumed).toMatchObject({ role: "implementer", provider: "antigravity" });
    expect(resumed.startReason ?? "").not.toMatch(/no longer listed/);
  });

  it("warns for the new ticket's choice while the answered ticket resumes on its provider", async () => {
    configureFixerChoice();
    await askOn("claude-code");
    const built: string[] = [];
    const { terminal, atInputs } = terminalAtInputs("");
    await runCommand([], dir, terminal, reserveRunOverrides(built, { readQuota: fixerChoiceQuota }));

    expect(atInputs.at(0)).toContain("Low fixer quota for antigravity");
    expect(atInputs.at(0)).toContain("1. f/02  antigravity");
    expect(atInputs.at(0)).not.toMatch(/\d+\. f\/01 /);
    expect(implementerProviders(built)).toEqual(["claude-code", "antigravity"]);
    expect(latestTicketProvider(dir, "f/02")).toBe("antigravity");
  });

  it("starts fresh on the primary, saying why, when the provider that asked is no longer listed", async () => {
    await askOn("antigravity");
    config("claude-code");
    await run({ ...base(), only: "f/01", agent: finishing });
    expect(runsOf("f/01").filter((r) => r.role === "implementer").at(-1)).toMatchObject({
      role: "implementer",
      provider: "claude-code",
      start: "fresh",
      startReason: expect.stringMatching(/provider that asked \(antigravity\) is no longer listed/),
    });
  });

  it("is left out of the suggestion for the tickets that do need a choice", async () => {
    await askOn("antigravity");
    const logs: string[] = [];
    await run({ ...base(), dryRun: true, log: (l) => logs.push(l) });
    const suggested = logs.join("\n").split("Suggested providers:")[1];
    expect(suggested).toMatch(/02-b\.md -> claude-code/);
    expect(suggested).not.toContain("01-a");
  });
});

const writeRunLines = (lines: readonly Record<string, unknown>[]): void => {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(join(dir, ".isengard/runs.jsonl"), `${lines.map((l) => JSON.stringify(l)).join("\n")}\nnot json\n`);
};

describe("the latest ticket's provider", () => {
  it("counts ticket runs and a plan's planner or reviewer runs, excluding merges and fixes", () => {
    expect(latestTicketProvider(dir)).toBeUndefined();
    writeRunLines([
      { kind: "run", ticket: "f/01", role: "implementer", provider: "antigravity" },
      { kind: "run", ticket: "f/01", role: "merger", provider: "claude-code" },
      { kind: "run", ticket: "f/01", role: "fixer", provider: "codex" },
      { kind: "run", ticket: "f/plan", role: "planner", provider: "claude-code" },
      { kind: "ticket", ticket: "f/02", provider: "codex" },
    ]);
    expect(latestTicketProvider(dir)).toBe("claude-code");
    expect(latestTicketProvider(dir, "f/01")).toBe("antigravity");
    expect(latestTicketProvider(dir, "f/plan")).toBeUndefined();
    expect(latestTicketProvider(dir, "f/02")).toBeUndefined();
  });

  it("counts a plan's reviewer run and ignores plan merges and fixes", () => {
    writeRunLines([
      { kind: "run", ticket: "f/01", role: "implementer", provider: "claude-code" },
      { kind: "run", ticket: "f/plan", role: "planner", provider: "antigravity" },
      { kind: "run", ticket: "f/plan", role: "reviewer", provider: "codex" },
      { kind: "run", ticket: "f/plan", role: "merger", provider: "claude-code" },
      { kind: "run", ticket: "f/plan", role: "merge", provider: "claude-code" },
      { kind: "run", ticket: "f/plan", role: "fixer", provider: "claude-code" },
      { kind: "run", ticket: "f/01", role: "fixer", provider: "claude-code" },
    ]);
    expect(latestTicketProvider(dir)).toBe("codex");
    expect(latestTicketProvider(dir, "f/plan")).toBeUndefined();
    expect(latestTicketProvider(dir, "f/01")).toBe("claude-code");
  });

  it("lets a later ticket run supersede a plan run", () => {
    writeRunLines([
      { kind: "run", ticket: "f/plan", role: "planner", provider: "claude-code" },
      { kind: "run", ticket: "f/plan", role: "reviewer", provider: "claude-code" },
      { kind: "run", ticket: "f/01", role: "implementer", provider: "antigravity" },
    ]);
    expect(latestTicketProvider(dir)).toBe("antigravity");
    expect(latestTicketProvider(dir, "f/01")).toBe("antigravity");
    expect(latestTicketProvider(dir, "f/plan")).toBeUndefined();
  });
});

describe("isengard run, the command line", () => {
  const fakeTerminal = (answers: string[]) => {
    const printed: string[] = [];
    const terminal: Terminal = { print: (l) => printed.push(l), ask: async () => answers.shift() ?? "" };
    return { printed, terminal };
  };
  const overrides = () => ({ log: () => {}, warn: () => {}, providerRefusal: () => undefined, agent: finishing, sandbox: noSandbox(), publisher });

  it("shows the quotas and the suggestion on a terminal and runs the tickets as chosen", async () => {
    const { printed, terminal } = fakeTerminal(["1", ""]);
    await runCommand([], dir, terminal, overrides());
    expect(printed.join("\n")).toMatch(/antigravity[\s\S]*Providers for the tickets/);
    expect(runsOf("f/01")[0].provider).toBe("antigravity");
    expect(runsOf("f/02")[0].provider).toBe("antigravity");
  });

  it("skips the question with --provider", async () => {
    const { printed, terminal } = fakeTerminal([]);
    await runCommand(["--provider", "alternate"], dir, terminal, overrides());
    expect(printed).toEqual([]);
    expect(runsOf("f/02")[0].provider).toBe("antigravity");
  });

  it("exits 2 naming --provider with no terminal, and 2 for an unlisted name, starting nothing", async () => {
    await expect(runCommand([], dir, undefined, overrides())).rejects.toMatchObject({ code: 2, message: expect.stringContaining("--provider") });
    await expect(runCommand(["--provider", "codex"], dir, undefined, overrides())).rejects.toMatchObject({ code: 2, message: expect.stringContaining("claude-code, antigravity") });
    await expect(runCommand(["--provider"], dir, undefined, overrides())).rejects.toMatchObject({ code: 2 });
    expect(records()).toEqual([]);
  });

  it("keeps the other usage errors at exit 2 and other failures at exit 1", async () => {
    await expect(runCommand(["--max-tickets", "0"], dir, undefined, overrides())).rejects.toMatchObject({ code: 2 });
    await expect(runCommand(["f/01", "--max-tickets", "1"], dir, undefined, overrides())).rejects.toMatchObject({ code: 2 });
    await expect(runCommand(["f/77"], dir, undefined, overrides())).rejects.toMatchObject({ code: 1 });
  });

  it("asks nothing with one provider and no terminal", async () => {
    config("claude-code");
    await runCommand([], dir, undefined, overrides());
    expect(runsOf("f/01")[0].provider).toBe("claude-code");
  });
});

/** Writes a configuration with Claude Code first and Codex second, the given settings in Codex's entry. */
const withCodex = (codexAgents: Record<string, unknown> = {}) => {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify({ sandbox: "bwrap", providers: [{ name: "claude-code" }, { name: "codex", agents: codexAgents }] }));
};

/** Agents that finish their ticket, recording `ticket role provider model effort` for each role they are built for. */
const recordingAgents = (built: string[]) => (role: string, settings: AgentSettings) => {
  built.push(`${role} ${settings.provider} ${settings.model} ${settings.effort ?? "-"}`);
  return finishing(role, settings);
};

const CODEX_ROLES = ["implementer codex gpt-6.2-sol medium", "reviewer codex gpt-6.2-sol medium"];

describe("isengard run: choosing Codex", () => {
  const quietOverrides = (built: string[]) => ({ log: () => undefined, warn: () => undefined, providerRefusal: () => undefined, agent: recordingAgents(built), sandbox: noSandbox(), publisher });

  it("runs every ticket's roles on Codex with its defaults when --provider codex is passed", async () => {
    withCodex();
    const built: string[] = [];
    const printed: string[] = [];
    const terminal: Terminal = { print: (l) => printed.push(l), ask: () => Promise.reject(new Error("asked")) };
    await runCommand(["--provider", "codex"], dir, terminal, quietOverrides(built));
    expect(printed).toEqual([]);
    expect(built).toEqual([...CODEX_ROLES, ...CODEX_ROLES]);
  });

  it("moves a ticket to Codex at the terminal question, and keeps the suggestion's Codex ticket there", async () => {
    withCodex();
    signInCodexForTest();
    fakeCodexAppServer(trialReply);
    const built: string[] = [];
    const printed: string[] = [];
    const answers = ["1", ""];
    const terminal: Terminal = { print: (l) => printed.push(l), ask: () => Promise.resolve(answers.shift() ?? "") };
    await runCommand([], dir, terminal, { ...quietOverrides(built), now: () => trialReadAt });
    expect(printed.join("\n")).toContain(`5-hour: 83% left, resets ${formatLocalDateTime("2026-12-24T18:50:32.000Z")}`);
    expect(printed.join("\n")).toContain(`7-day: 97% left, resets ${formatLocalDateTime("2026-12-31T13:50:32.000Z")}`);
    expect(printed.join("\n")).toContain("Providers for the tickets (claude-code, codex)");
    expect(printed.join("\n")).toMatch(/1\. f\/01 {2}claude-code[\s\S]*2\. f\/02 {2}codex[\s\S]*1\. f\/01 {2}codex/);
    expect(built).toEqual([...CODEX_ROLES, ...CODEX_ROLES]);
  });

  it("accepts Codex where the terminal suggests it", async () => {
    withCodex();
    writeFileSync(join(dir, ".isengard/runs.jsonl"), `${JSON.stringify({ kind: "run", ticket: "f/00", role: "implementer", provider: "claude-code", outcome: "committed" })}\n`);
    const built: string[] = [];
    const terminal: Terminal = { print: () => undefined, ask: () => Promise.resolve("") };
    await runCommand(["--max-tickets", "1"], dir, terminal, quietOverrides(built));
    expect(built).toEqual(CODEX_ROLES);
  });
});

describe("run(): Codex's merged settings reach the ticket's roles", () => {
  it("gives Codex's per-role changes to its tickets only, and no smaller model to a small ticket", async () => {
    withCodex({ reviewer: { model: "gpt-x", effort: "high" } });
    for (const file of [T1, T2]) writeFileSync(join(dir, file), `# T\n\n${ticketText}**Size:** small\n`);
    git(dir, "commit", "-qam", "small");
    git(dir, "push", "-q");
    const built: string[] = [];
    await run({ ...base(), agent: recordingAgents(built), providerFor: { "f/01": "codex", "f/02": "claude-code" } });
    expect(built).toEqual([
      "implementer codex gpt-6.2-sol medium",
      "reviewer codex gpt-x high",
      "implementer claude-code haiku -",
      "reviewer claude-code sonnet -",
    ]);
  });
});

const RESERVE_NOW = new Date("2026-12-25T10:00:00.000Z");
const RESERVE_RESET = "2026-12-25T15:00:00.000Z";
const quiet = (): void => undefined;

const writeProviders = (
  providers: readonly { name: ProviderName; reserve?: boolean; agents?: Record<string, { model?: string; secondModel?: string | false }> }[],
  minQuotaPercent = 10,
): void => {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify({ sandbox: "bwrap", minQuotaPercent, providers }));
};

const quotaOf = (provider: ProviderName, remaining: number, group?: string): ProviderQuota => ({
  provider,
  limits: [
    {
      label: group ? `${group}: 5-hour` : "5-hour",
      ...(group !== undefined ? { group } : {}),
      remaining,
      resetsAt: RESERVE_RESET,
      readAt: RESERVE_NOW.toISOString(),
    },
  ],
});

const recordLastUsed = (provider: ProviderName): void => {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(
    join(dir, ".isengard/runs.jsonl"),
    `${JSON.stringify({ kind: "run", ticket: "f/00", role: "implementer", provider, outcome: "committed" })}\n`,
  );
};

const implementerProviders = (built: readonly string[]): string[] =>
  built.filter((line) => line.startsWith("implementer ")).map((line) => line.split(" ").at(1) ?? "");

const reserveRunOverrides = (built: string[], extra: Partial<RunOptions> = {}): Partial<RunOptions> => ({
  log: quiet,
  warn: quiet,
  providerRefusal: () => undefined,
  agent: recordingAgents(built),
  sandbox: noSandbox(),
  publisher,
  now: () => RESERVE_NOW,
  ...extra,
});

const FIXER_LIMIT = "Claude and GPT models: Weekly Limit Remaining";
const FIXER_MODEL = "claude-opus-5-5-medium";

function configureFixerChoice(minQuotaPercent = 10): void {
  const gemini = { model: "gemini-4-neon-high" };
  writeProviders([
    { name: "claude-code" },
    { name: "antigravity", agents: { implementer: gemini, reviewer: gemini, fixer: { secondModel: false } } },
  ], minQuotaPercent);
}

function fixerChoiceQuota(provider: string): ProviderQuota | undefined {
  if (provider === "claude-code") return quotaOf(provider, 0.9);
  if (provider !== "antigravity") return undefined;
  return {
    provider,
    limits: [
      {
        label: "Gemini Models: Weekly Limit Remaining",
        group: "Gemini Models",
        remaining: 0.94,
        resetsAt: RESERVE_RESET,
        readAt: RESERVE_NOW.toISOString(),
      },
      {
        label: FIXER_LIMIT,
        group: "Claude and GPT models",
        remaining: 0.08,
        resetsAt: RESERVE_RESET,
        readAt: RESERVE_NOW.toISOString(),
      },
    ],
  };
}

function terminalAtInputs(...answers: string[]) {
  const printed: string[] = [];
  const atInputs: string[] = [];
  const terminal: Terminal = {
    print: (line) => printed.push(line),
    ask: () => {
      atInputs.push(printed.join("\n"));
      return Promise.resolve(answers.shift() ?? "");
    },
  };
  return { terminal, printed, atInputs };
}

describe("isengard run: fixer quota in the provider picker", () => {
  it("warns beside the provider before input, once even when choosing again, and runs on the chosen providers", async () => {
    configureFixerChoice();
    const built: string[] = [];
    const { terminal, atInputs, printed } = terminalAtInputs("1", "");
    const readQuota = vi.fn<NonNullable<RunOptions["readQuota"]>>(fixerChoiceQuota);
    const answerInput = terminal.ask;
    terminal.ask = (prompt) => {
      expect(readQuota.mock.calls).toEqual([
        ["claude-code", RESERVE_NOW],
        ["antigravity", RESERVE_NOW],
      ]);
      return answerInput(prompt);
    };

    await runCommand([], dir, terminal, reserveRunOverrides(built, { readQuota }));

    expect(atInputs).toHaveLength(2);
    const first = atInputs.at(0) ?? "";
    expect(first).toContain(`  ${FIXER_LIMIT}: 8% left`);
    const warning = first.split("\n").find((line) => /fixer/i.test(line));
    if (warning === undefined) throw new Error("Missing fixer warning before the first input");
    for (const detail of ["antigravity", FIXER_MODEL, FIXER_LIMIT, "8%", "when read"]) {
      expect(warning).toContain(detail);
    }
    expect(first.indexOf("\nantigravity\n")).toBeLessThan(first.indexOf(warning));
    expect(first.indexOf(warning)).toBeLessThan(first.indexOf("Providers for the tickets"));
    expect(first).toContain("1. f/01  claude-code");
    expect(atInputs.at(1)).toContain("1. f/01  antigravity");
    expect(printed.join("\n").match(/fixer/gi)).toHaveLength(1);
    expect(latestTicketProvider(dir, "f/01")).toBe("antigravity");
    expect(latestTicketProvider(dir, "f/02")).toBe("antigravity");
  });

  it.each([
    { label: "--ignore-quota", args: ["--ignore-quota"], minimum: 10 },
    { label: "a zero minimum", args: [], minimum: 0 },
  ])("omits the warning with $label and still shows the quotas", async ({ args, minimum }) => {
    configureFixerChoice(minimum);
    const { terminal, atInputs, printed } = terminalAtInputs("");
    await runCommand([...args, "--max-tickets", "1"], dir, terminal, reserveRunOverrides([], {
      readQuota: fixerChoiceQuota,
    }));

    expect(atInputs.at(0)).toContain(`  ${FIXER_LIMIT}: 8% left`);
    expect(printed.join("\n")).not.toMatch(/fixer/i);
    expect(latestTicketProvider(dir, "f/01")).toBe("claude-code");
  });

  it("does not duplicate the picker warning in session run output when choosing a warned provider", async () => {
    configureFixerChoice();
    const logs: string[] = [];
    const built: string[] = [];
    const reads: string[] = [];
    const { terminal, printed } = terminalAtInputs("1", "");
    await runCommand(["--max-tickets", "1"], dir, terminal, reserveRunOverrides(built, {
      log: (line) => logs.push(line),
      readQuota: (provider) => {
        reads.push(provider);
        return fixerChoiceQuota(provider);
      },
    }));

    expect(implementerProviders(built)).toEqual(["antigravity"]);
    expect(printed.join("\n")).toContain("Low fixer quota for antigravity");
    expect(logs.join("\n")).not.toMatch(/Low fixer quota/i);
    // Picker reads both providers once, then role preflights read antigravity for implementer and reviewer.
    expect(reads).toEqual(["claude-code", "antigravity", "antigravity", "antigravity"]);
  });
});

function expectedFixerWarning(provider: ProviderName): string {
  return `Low fixer quota for ${provider} (${FIXER_MODEL}). ${FIXER_LIMIT} had 8% remaining when read.`;
}

function seedPausedOn(provider: ProviderName): void {
  git(dir, "branch", BRANCH1);
  appendRecord(dir, {
    schemaVersion: RECORD_SCHEMA_VERSION,
    kind: "run",
    session: "s-pause",
    project: "p",
    ticket: "f/01",
    ticketPath: T1,
    branch: BRANCH1,
    role: "implementer",
    roleHash: "h",
    provider,
    model: "opus",
    startedAt: RESERVE_NOW.toISOString(),
    endedAt: RESERVE_NOW.toISOString(),
    outcome: "committed",
    start: "new",
    tokens: UNKNOWN_TOKENS,
    commits: ["abc"],
    retro: { outcome: "skipped", reason: "test", tokens: UNKNOWN_TOKENS, commits: [], findings: [] },
  });
  appendRecord(dir, {
    schemaVersion: RECORD_SCHEMA_VERSION,
    kind: "ticket",
    session: "s-pause",
    project: "p",
    ticket: "f/01",
    ticketPath: T1,
    branch: BRANCH1,
    ticketBlob: null,
    startedAt: RESERVE_NOW.toISOString(),
    endedAt: RESERVE_NOW.toISOString(),
    startedBy: "run",
    outcome: "paused",
    pause: { role: "reviewer", provider },
    pullRequest: null,
  });
}

describe("isengard run: fixer advisories on assigned providers", () => {
  it("warns once before the first agent starts for --provider <name> across multiple new tickets", async () => {
    configureFixerChoice();
    const events: string[] = [];
    const logs: string[] = [];
    const built: string[] = [];
    const readQuota = vi.fn<NonNullable<RunOptions["readQuota"]>>(fixerChoiceQuota);

    await runCommand(["--provider", "antigravity"], dir, undefined, reserveRunOverrides(built, {
      log: (line) => {
        logs.push(line);
        events.push(`log:${line}`);
      },
      agent: (role, settings) => {
        events.push(`agent:${role}:${settings.provider}`);
        return recordingAgents(built)(role, settings);
      },
      readQuota,
    }));

    const warning = expectedFixerWarning("antigravity");
    expect(logs.filter((line) => line === warning)).toHaveLength(1);
    expect(events.indexOf(`log:${warning}`)).toBeLessThan(
      events.findIndex((entry) => entry.startsWith("agent:")),
    );
    expect(implementerProviders(built)).toEqual(["antigravity", "antigravity"]);
    // 1 advisory read + 2 fresh role preflight reads per ticket.
    expect(readQuota.mock.calls.map(([provider]) => provider)).toEqual([
      "antigravity",
      "antigravity",
      "antigravity",
      "antigravity",
      "antigravity",
    ]);
  });

  it("scopes --provider alternate advisories to the selected batch and warns before agent start", async () => {
    configureFixerChoice();
    const limitedLogs: string[] = [];
    const limitedReads: string[] = [];
    await runCommand(["--provider", "alternate", "--max-tickets", "1"], dir, undefined, reserveRunOverrides([], {
      log: (line) => limitedLogs.push(line),
      readQuota: (provider) => {
        limitedReads.push(provider);
        return fixerChoiceQuota(provider);
      },
    }));
    expect(limitedLogs.join("\n")).not.toMatch(/Low fixer quota/i);
    expect(limitedReads).toEqual(["claude-code", "claude-code", "claude-code"]);

    const events: string[] = [];
    const logs: string[] = [];
    const built: string[] = [];
    await runCommand(["--provider", "alternate"], dir, undefined, reserveRunOverrides(built, {
      log: (line) => {
        logs.push(line);
        events.push(`log:${line}`);
      },
      agent: (role, settings) => {
        events.push(`agent:${role}:${settings.provider}`);
        return recordingAgents(built)(role, settings);
      },
      readQuota: fixerChoiceQuota,
    }));
    const warning = expectedFixerWarning("antigravity");
    expect(logs.filter((line) => line === warning)).toHaveLength(1);
    expect(events.indexOf(`log:${warning}`)).toBeLessThan(
      events.findIndex((entry) => entry.startsWith("agent:")),
    );
    expect(implementerProviders(built)).toEqual(["antigravity"]);
  });
});

describe("isengard run: reusing alternate quota readings for fixer advisories", () => {
  it("reuses quota readings already taken for --provider alternate with reserves", async () => {
    const gemini = { model: "gemini-4-neon-high" };
    writeProviders([
      { name: "claude-code", reserve: true },
      { name: "antigravity", agents: { implementer: gemini, reviewer: gemini, fixer: { secondModel: false } } },
    ]);
    const events: string[] = [];
    const logs: string[] = [];
    const built: string[] = [];
    const readQuota = vi.fn<NonNullable<RunOptions["readQuota"]>>((provider) => {
      events.push(`quota:${provider}`);
      return fixerChoiceQuota(provider);
    });

    await runCommand(["--provider", "alternate"], dir, undefined, reserveRunOverrides(built, {
      log: (line) => {
        logs.push(line);
        events.push(`log:${line}`);
      },
      agent: (role, settings) => {
        events.push(`agent:${role}:${settings.provider}`);
        return recordingAgents(built)(role, settings);
      },
      readQuota,
    }));

    const warning = expectedFixerWarning("antigravity");
    expect(logs.filter((line) => line === warning)).toHaveLength(1);
    expect(events.indexOf(`log:${warning}`)).toBeLessThan(
      events.findIndex((entry) => entry.startsWith("agent:")),
    );
    const beforeWarning = events.slice(0, events.indexOf(`log:${warning}`));
    // Alternate reads both providers once; the advisory reuses antigravity's reading without re-reading.
    expect(beforeWarning.filter((entry) => entry.startsWith("quota:"))).toEqual([
      "quota:claude-code",
      "quota:antigravity",
    ]);
    expect(implementerProviders(built)).toEqual(["antigravity", "antigravity"]);
  });
});

describe("isengard run: assigned advisories in mixed and resume-only sessions", () => {
  it("warns for new tickets in a mixed session while paused tickets keep their provider", async () => {
    configureFixerChoice();
    seedPausedOn("claude-code");
    const events: string[] = [];
    const logs: string[] = [];
    const built: string[] = [];
    await runCommand(["--provider", "antigravity"], dir, undefined, reserveRunOverrides(built, {
      log: (line) => {
        logs.push(line);
        events.push(`log:${line}`);
      },
      agent: (role, settings) => {
        events.push(`agent:${role}:${settings.provider}`);
        return recordingAgents(built)(role, settings);
      },
      readQuota: fixerChoiceQuota,
    }));

    const warning = expectedFixerWarning("antigravity");
    expect(logs.filter((line) => line === warning)).toHaveLength(1);
    expect(events.indexOf(`log:${warning}`)).toBeLessThan(
      events.findIndex((entry) => entry.startsWith("agent:")),
    );
    expect(built).toContain("reviewer claude-code sonnet -");
    expect(implementerProviders(built)).toEqual(["antigravity"]);
  });

  it("ignores a paused ticket's low-fixer provider when new tickets use another provider", async () => {
    configureFixerChoice();
    seedPausedOn("antigravity");
    const logs: string[] = [];
    const built: string[] = [];
    const readsBeforeFirstAgent: string[] = [];
    await runCommand(["--provider", "claude-code"], dir, undefined, reserveRunOverrides(built, {
      log: (line) => logs.push(line),
      agent: recordingAgents(built),
      readQuota: (provider) => {
        if (built.length === 0) readsBeforeFirstAgent.push(provider);
        return fixerChoiceQuota(provider);
      },
    }));

    expect(logs.join("\n")).not.toMatch(/Low fixer quota/i);
    // Advisory reads only claude-code (new ticket), then f/01's reviewer preflight reads antigravity.
    expect(readsBeforeFirstAgent).toEqual(["claude-code", "antigravity"]);
    expect(built).toContain("reviewer antigravity gemini-4-neon-high -");
    expect(implementerProviders(built)).toEqual(["claude-code"]);
  });

  it("emits no warning and performs no advisory-only read in a resume-only session", async () => {
    configureFixerChoice();
    seedPausedOn("antigravity");
    const logs: string[] = [];
    const built: string[] = [];
    const reads: string[] = [];
    await runCommand(["f/01", "--provider", "antigravity"], dir, undefined, reserveRunOverrides(built, {
      log: (line) => logs.push(line),
      agent: recordingAgents(built),
      readQuota: (provider) => {
        reads.push(provider);
        return fixerChoiceQuota(provider);
      },
    }));

    expect(logs.join("\n")).not.toMatch(/Low fixer quota/i);
    expect(reads).toEqual(["antigravity"]);
    expect(built).toEqual(["reviewer antigravity gemini-4-neon-high -"]);
  });
});

describe("isengard run: assigned advisory guards, unknown readings and stops", () => {
  it.each([
    { label: "--ignore-quota", args: ["--provider", "antigravity", "--ignore-quota"], minimum: 10 },
    { label: "zero minimum", args: ["--provider", "antigravity"], minimum: 0 },
    { label: "--dry-run", args: ["--provider", "claude-code", "--dry-run"], minimum: 10 },
  ])("performs no advisory-only read or warning for $label", async ({ args, minimum }) => {
    configureFixerChoice(minimum);
    const logs: string[] = [];
    const built: string[] = [];
    await runCommand(args, dir, undefined, reserveRunOverrides(built, {
      log: (line) => logs.push(line),
      readQuota: () => {
        throw new Error("should not read quota");
      },
    }));

    expect(logs.join("\n")).not.toMatch(/Low fixer quota/i);
    expect(implementerProviders(built)).toEqual(args.includes("--dry-run") ? [] : ["antigravity", "antigravity"]);
  });

  it("continues cleanly into usual preflight when the advisory reading is unavailable", async () => {
    configureFixerChoice();
    const logs: string[] = [];
    const built: string[] = [];
    await runCommand(["--provider", "antigravity", "--max-tickets", "1"], dir, undefined, reserveRunOverrides(built, {
      log: (line) => logs.push(line),
      readQuota: () => ({ provider: "antigravity", limits: [], unknown: "offline" }),
    }));

    expect(logs.join("\n")).not.toMatch(/Low fixer quota/i);
    expect(implementerProviders(built)).toEqual(["antigravity"]);
  });

  it("stops before starting any ticket and releases the claim when interrupted during an advisory read", async () => {
    configureFixerChoice();
    const claimPath = join(dir, ".isengard", CLAIM_FILE);
    let markReading: () => void = quiet;
    const readingStarted = new Promise<void>((resolve) => {
      markReading = resolve;
    });
    const logs: string[] = [];
    const built: string[] = [];
    const pending = runCommand(["--provider", "antigravity"], dir, undefined, reserveRunOverrides(built, {
      log: (line) => logs.push(line),
      readQuota: () => {
        markReading();
        return new Promise<ProviderQuota | undefined>(() => undefined);
      },
    }));

    await readingStarted;
    expect(existsSync(claimPath)).toBe(true);
    process.emit("SIGINT");
    await pending;

    expect(built).toEqual([]);
    expect(logs.join("\n")).not.toMatch(/Low fixer quota/i);
    expect(existsSync(claimPath)).toBe(false);
    expect(git(dir, "branch", "--list", "sandcastle/*")).toBe("");
  });
});

const THREE: readonly ProviderName[] = ["claude-code", "antigravity", "codex"];

describe("reserve suggestion rules", () => {
  it("preserves suggest unchanged when no provider is marked reserve", () => {
    const unavailable = new Map<ProviderName, string>([["antigravity", "low quota"]]);
    for (const lastUsed of [undefined, "claude-code", "antigravity", "codex", "pi"]) {
      const result = suggestProviders({ providers: THREE, reserveProviders: [], lastUsed, unavailable });
      expect(result.reason).toBeUndefined();
      expect(assignFromCycle(result.providers, 4)).toEqual(suggest(THREE, lastUsed, 4));
    }
  });

  it("rotates in configured order after lastUsed and omits reserves and ineligible entries", () => {
    const reserves: readonly ProviderName[] = ["claude-code"];
    expect(suggestProviders({ providers: THREE, reserveProviders: reserves, lastUsed: undefined })).toEqual({
      providers: ["antigravity", "codex"],
    });
    expect(suggestProviders({ providers: THREE, reserveProviders: reserves, lastUsed: "antigravity" })).toEqual({
      providers: ["codex", "antigravity"],
    });
    expect(suggestProviders({ providers: THREE, reserveProviders: reserves, lastUsed: "claude-code" })).toEqual({
      providers: ["antigravity", "codex"],
    });
    const unavailable = new Map<ProviderName, string>([["antigravity", "low quota"]]);
    const single = suggestProviders({ providers: THREE, reserveProviders: reserves, lastUsed: "antigravity", unavailable });
    expect(single).toEqual({ providers: ["codex"] });
    expect(assignFromCycle(single.providers, 3)).toEqual(["codex", "codex", "codex"]);
  });

  it("rotates available reserve providers with a reason naming each non-reserve provider when none outside reserve can run", () => {
    const four: readonly ProviderName[] = ["claude-code", "antigravity", "codex", "pi"];
    const unavailable = new Map<ProviderName, string>([
      ["antigravity", "antigravity's Claude: 5-hour is at 4% (minimum 10%), resets 2026-12-25 15:00"],
      ["codex", "Codex is in use by project-b (ticket g/02)."],
    ]);
    const suggested = suggestProviders({ providers: four, reserveProviders: ["claude-code", "pi"], lastUsed: "claude-code", unavailable });
    expect(suggested.providers).toEqual(["pi", "claude-code"]);
    expect(suggested.reason).toContain("antigravity");
    expect(suggested.reason).toContain("at 4%");
    expect(suggested.reason).toContain("Codex is in use by project-b (ticket g/02)");
  });

  it("cycles non-reserve providers and says none is available when no provider can run", () => {
    const unavailable = new Map<ProviderName, string>([
      ["claude-code", "low quota"],
      ["antigravity", "not signed in"],
      ["codex", "in use"],
    ]);
    const suggested = suggestProviders({ providers: THREE, reserveProviders: ["claude-code"], lastUsed: "antigravity", unavailable });
    expect(suggested.providers).toEqual(["codex", "antigravity"]);
    expect(suggested.reason).toMatch(/No provider is available.*claude-code.*low quota.*antigravity.*not signed in.*codex.*in use/);
  });

  it("prints the reason above choices in askProviders while keeping every listed provider selectable", async () => {
    const lines: string[] = [];
    const answers = ["1", ""];
    const terminal: Terminal = { print: (l) => lines.push(l), ask: () => Promise.resolve(answers.shift() ?? "") };
    const chosen = await askProviders(terminal, THREE, [stub("f/01")], ["claude-code"], "QUOTAS", "Suggesting reserve: both low.");
    expect(chosen).toEqual(["antigravity"]);
    expect(lines.at(0)).toBe("QUOTAS");
    expect(lines.at(1)).toBe("\nSuggesting reserve: both low.");
    expect(lines.at(2)).toContain("Providers for the tickets (claude-code, antigravity, codex)");
  });
});

describe("run(): reserve suggestion with available non-reserve providers", () => {
  it("alternates non-reserve providers, treats unknown quota as enough, and saves the reserve", async () => {
    writeProviders([{ name: "claude-code", reserve: true }, { name: "antigravity" }, { name: "codex" }]);
    recordLastUsed("antigravity");
    const built: string[] = [];
    const logs: string[] = [];
    const readQuota = (p: string): ProviderQuota | undefined =>
      p === "codex" ? quotaOf("codex", 0.8) : undefined;
    await runCommand(["--provider", "alternate"], dir, undefined, reserveRunOverrides(built, { log: (l) => logs.push(l), readQuota }));
    expect(implementerProviders(built)).toEqual(["codex", "antigravity"]);
    expect(logs.join("\n")).toMatch(/01-a\.md -> codex\n.*02-b\.md -> antigravity/);
    expect(logs.join("\n")).not.toContain("Suggesting reserve");
  });

  it("suggests the single eligible non-reserve provider for every ticket when another non-reserve has low quota", async () => {
    writeProviders([
      { name: "claude-code", reserve: true },
      { name: "antigravity", agents: { implementer: { secondModel: false } } },
      { name: "codex" },
    ]);
    const built: string[] = [];
    const printed: string[] = [];
    const terminal: Terminal = { print: (l) => printed.push(l), ask: () => Promise.resolve("") };
    const readQuota = (p: string): ProviderQuota | undefined =>
      p === "antigravity" ? quotaOf("antigravity", 0.05, "Claude") : quotaOf("codex", 0.9);
    await runCommand([], dir, terminal, reserveRunOverrides(built, { readQuota }));
    expect(implementerProviders(built)).toEqual(["codex", "codex"]);
    expect(printed.join("\n")).not.toContain("Suggesting reserve");
    expect(printed.join("\n")).toContain("1. f/01  codex");
    expect(printed.join("\n")).toContain("2. f/02  codex");
  });

  it("leaves the suggestion unchanged without reserves even when a provider has low quota", async () => {
    writeProviders([
      { name: "claude-code" },
      { name: "antigravity", agents: { implementer: { secondModel: false } } },
    ]);
    const printed: string[] = [];
    const built: string[] = [];
    const terminal: Terminal = { print: (l) => printed.push(l), ask: () => Promise.resolve("") };
    const readQuota = (p: string): ProviderQuota | undefined =>
      p === "antigravity" ? quotaOf("antigravity", 0.05, "Claude") : quotaOf("claude-code", 0.9);
    await runCommand([], dir, terminal, reserveRunOverrides(built, { readQuota }));
    expect(printed.join("\n")).toContain("1. f/01  claude-code");
    expect(printed.join("\n")).toContain("2. f/02  antigravity");
    expect(printed.join("\n")).not.toContain("Suggesting reserve");
    expect(implementerProviders(built)).toEqual(["claude-code"]);
  });
});

describe("run(): reserve fallback, none available and per-provider checks", () => {
  it("suggests the reserve in terminal and --provider alternate when non-reserves are low or held by another project", async () => {
    writeProviders([
      { name: "claude-code", reserve: true },
      { name: "antigravity", agents: { implementer: { secondModel: false } } },
      { name: "codex" },
    ]);
    signInCodexForTest();
    const other = holdForOtherProject();
    try {
      const readQuota = (p: string): ProviderQuota | undefined => {
        if (p === "codex") return { provider: "codex", limits: [], unknown: OTHER_REFUSAL };
        return p === "antigravity" ? quotaOf("antigravity", 0.04, "Claude") : quotaOf("claude-code", 0.8);
      };
      const printed: string[] = [];
      const termBuilt: string[] = [];
      const terminal: Terminal = { print: (l) => printed.push(l), ask: () => Promise.resolve("") };
      await runCommand(["--max-tickets", "1"], dir, terminal, reserveRunOverrides(termBuilt, { readQuota }));
      expect(implementerProviders(termBuilt)).toEqual(["claude-code"]);
      expect(printed.join("\n")).toContain("Suggesting reserve:");
      expect(printed.join("\n")).toContain("antigravity");
      expect(printed.join("\n").split(OTHER_REFUSAL.replace(/\.$/, ""))).toHaveLength(2);
      expect(printed.at(0)).toContain("codex\n  unknown: see the reason below");

      const altLogs: string[] = [];
      const altBuilt: string[] = [];
      await runCommand(["--provider", "alternate"], dir, undefined, reserveRunOverrides(altBuilt, { log: (l) => altLogs.push(l), readQuota }));
      expect(implementerProviders(altBuilt)).toEqual(["claude-code"]);
      expect(altLogs.join("\n")).toContain("02-b.md -> claude-code");
      expect(altLogs.join("\n")).toContain("Suggesting reserve:");
      expect(altLogs.join("\n")).toContain("antigravity");
      expect(altLogs.join("\n")).toContain(OTHER_REFUSAL.replace(/\.$/, ""));
    } finally {
      other.release();
    }
  });

  it("excludes an unsigned-in primary from the suggestion and runs the selected reserve without blocking on the primary", async () => {
    writeProviders([{ name: "antigravity" }, { name: "claude-code", reserve: true }]);
    const built: string[] = [];
    const logs: string[] = [];
    const providerRefusal = (p: ProviderName): string | undefined =>
      p === "antigravity" ? "Antigravity has no sign-in for Isengard. Run `isengard login antigravity`." : undefined;
    await runCommand(["--provider", "alternate"], dir, undefined, reserveRunOverrides(built, {
      log: (l) => logs.push(l),
      providerRefusal,
      readQuota: () => undefined,
    }));
    expect(implementerProviders(built)).toEqual(["claude-code", "claude-code"]);
    expect(logs.join("\n")).toContain("Suggesting reserve:");
    expect(logs.join("\n")).toContain("isengard login antigravity");
  });

  it("cycles non-reserve providers when none is available, says so, and lets ordinary checks skip or refuse", async () => {
    writeProviders([
      { name: "claude-code", reserve: true },
      { name: "antigravity", agents: { implementer: { secondModel: false } } },
      { name: "codex" },
    ]);
    signInCodexForTest();
    const other = holdForOtherProject();
    try {
      const readQuota = (p: string): ProviderQuota | undefined =>
        p === "antigravity" ? quotaOf("antigravity", 0.03, "Claude") : quotaOf("claude-code", 0.02);
      const logs: string[] = [];
      const built: string[] = [];
      await runCommand(["--provider", "alternate"], dir, undefined, reserveRunOverrides(built, { log: (l) => logs.push(l), readQuota }));
      expect(built).toEqual([]);
      expect(logs.join("\n")).toContain("01-a.md -> antigravity");
      expect(logs.join("\n")).toContain("02-b.md -> codex");
      expect(logs.join("\n")).toContain("No provider is available:");
      await expect(
        runCommand(["f/01", "--provider", "alternate"], dir, undefined, reserveRunOverrides(built, { readQuota })),
      ).rejects.toThrow(/at 3% \(minimum 10%\)/);
    } finally {
      other.release();
    }
  });
});

function seedPausedReserveTicket(): void {
  git(dir, "branch", BRANCH1);
  appendRecord(dir, {
    schemaVersion: RECORD_SCHEMA_VERSION,
    kind: "run",
    session: "s-pause",
    project: "p",
    ticket: "f/01",
    ticketPath: T1,
    branch: BRANCH1,
    role: "implementer",
    roleHash: "h",
    provider: "claude-code",
    model: "opus",
    startedAt: RESERVE_NOW.toISOString(),
    endedAt: RESERVE_NOW.toISOString(),
    outcome: "committed",
    start: "new",
    tokens: UNKNOWN_TOKENS,
    commits: ["abc"],
    retro: { outcome: "skipped", reason: "test", tokens: UNKNOWN_TOKENS, commits: [], findings: [] },
  });
  appendRecord(dir, {
    schemaVersion: RECORD_SCHEMA_VERSION,
    kind: "ticket",
    session: "s-pause",
    project: "p",
    ticket: "f/01",
    ticketPath: T1,
    branch: BRANCH1,
    ticketBlob: null,
    startedAt: RESERVE_NOW.toISOString(),
    endedAt: RESERVE_NOW.toISOString(),
    startedBy: "run",
    outcome: "paused",
    pause: { role: "reviewer", provider: "claude-code" },
    pullRequest: null,
  });
}

describe("run(): manual selection and continuations with reserve providers", () => {
  it("still lets the human pick a reserve provider manually at the terminal or with --provider", async () => {
    writeProviders([{ name: "claude-code", reserve: true }, { name: "antigravity" }]);
    const readQuota = (): ProviderQuota | undefined => undefined;
    const built: string[] = [];
    const answers = ["1", ""];
    const terminal: Terminal = { print: quiet, ask: () => Promise.resolve(answers.shift() ?? "") };
    await runCommand(["--max-tickets", "1"], dir, terminal, reserveRunOverrides(built, { readQuota }));
    expect(implementerProviders(built)).toEqual(["claude-code"]);

    const directBuilt: string[] = [];
    await runCommand(["--provider", "claude-code"], dir, undefined, reserveRunOverrides(directBuilt, { readQuota }));
    expect(implementerProviders(directBuilt)).toEqual(["claude-code"]);
  });

  it("keeps a paused ticket's provider even when it is marked reserve", async () => {
    writeProviders([{ name: "claude-code", reserve: true }, { name: "antigravity" }]);
    seedPausedReserveTicket();
    const built: string[] = [];
    const terminal: Terminal = { print: quiet, ask: () => Promise.reject(new Error("asked")) };
    await runCommand(["f/01"], dir, terminal, reserveRunOverrides(built, { readQuota: () => undefined }));
    expect(built).toEqual(["reviewer claude-code sonnet -"]);
  });

  it("keeps the provider that asked a Question even when it is marked reserve", async () => {
    writeProviders([{ name: "claude-code", reserve: true }, { name: "antigravity" }]);
    await run({
      ...base(),
      ticket: "f/01",
      provider: "claude-code",
      agent: (role, settings) => fakeAgent(role === "reviewer" ? "true" : ask(T1), settings.provider),
    });
    const wt = mkdtempSync(join(tmpdir(), "isengard-choice-wt-"));
    git(dir, "worktree", "add", wt, BRANCH1);
    try {
      execFileSync(
        "sh",
        ["-c", `printf '\\n**Answer** (2026-12-25):\\nThis one.\\n' >> ${T1}; perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** ready-for-agent/' ${T1}; git add -A; git commit -qm answer`],
        { cwd: wt },
      );
    } finally {
      git(dir, "worktree", "remove", "--force", wt);
    }
    const built: string[] = [];
    const terminal: Terminal = { print: quiet, ask: () => Promise.reject(new Error("asked")) };
    await runCommand(["f/01"], dir, terminal, reserveRunOverrides(built, { readQuota: () => undefined }));
    expect(implementerProviders(built)).toEqual(["claude-code"]);
  });
});

describe("isengard run: fixer advisories with paused tickets", () => {
  it("warns for the new ticket's choice while the paused ticket keeps its provider", async () => {
    configureFixerChoice();
    seedPausedReserveTicket();
    const built: string[] = [];
    const { terminal, atInputs } = terminalAtInputs("");
    await runCommand([], dir, terminal, reserveRunOverrides(built, { readQuota: fixerChoiceQuota }));

    expect(atInputs.at(0)).toContain("Low fixer quota for antigravity");
    expect(atInputs.at(0)).toContain("1. f/02  antigravity");
    expect(atInputs.at(0)).not.toMatch(/\d+\. f\/01 /);
    expect(built).toContain("reviewer claude-code sonnet -");
    expect(latestTicketProvider(dir, "f/02")).toBe("antigravity");
  });

  it("shows no picker or fixer advisory when only the paused ticket continues", async () => {
    configureFixerChoice();
    seedPausedReserveTicket();
    const built: string[] = [];
    const { terminal, atInputs, printed } = terminalAtInputs();
    await runCommand(["f/01"], dir, terminal, reserveRunOverrides(built, { readQuota: fixerChoiceQuota }));

    expect(atInputs).toEqual([]);
    expect(printed).toEqual([]);
    expect(built).toEqual(["reviewer claude-code sonnet -"]);
  });
});

describe("run(): reserve suggestion with --ignore-quota and abort", () => {
  it("skips reading quotas on --provider alternate when --ignore-quota is set, while still checking sign-in", async () => {
    writeProviders([{ name: "antigravity" }, { name: "claude-code", reserve: true }]);
    const built: string[] = [];
    const readQuota = (): ProviderQuota | undefined => {
      throw new Error("should not read quota");
    };
    const providerRefusal = (p: ProviderName): string | undefined =>
      p === "antigravity" ? "Antigravity has no sign-in for Isengard. Run `isengard login antigravity`." : undefined;
    await runCommand(["--provider", "alternate", "--ignore-quota"], dir, undefined, reserveRunOverrides(built, {
      providerRefusal,
      readQuota,
    }));
    expect(implementerProviders(built)).toEqual(["claude-code", "claude-code"]);
  });

  it("stops before starting any ticket if aborted while resolving --provider alternate", async () => {
    writeProviders([{ name: "claude-code", reserve: true }, { name: "antigravity" }]);
    const abort = new AbortController();
    const built: string[] = [];
    const result = await run({
      ...base(),
      provider: "alternate",
      signal: abort.signal,
      now: () => RESERVE_NOW,
      agent: recordingAgents(built),
      readQuota: () => {
        abort.abort();
        return undefined;
      },
    });
    expect(result.results).toEqual([]);
    expect(built).toEqual([]);
  });
});

describe("plans and tickets taking turns in provider suggestions", () => {
  it("suggests the provider after a plan's planner or reviewer run for the next ticket", () => {
    writeProviders([{ name: "claude-code" }, { name: "antigravity" }, { name: "codex" }]);
    writeRunLines([{ kind: "run", ticket: "f/plan", role: "planner", provider: "claude-code" }]);
    expect(
      suggestProviders({ providers: THREE, reserveProviders: [], lastUsed: latestTicketProvider(dir) }).providers,
    ).toEqual(["antigravity", "codex", "claude-code"]);
    expect(
      resolveProviderSuggestion({ cwd: dir, config: loadConfig(dir), quotas: [], now: RESERVE_NOW }).providers,
    ).toEqual(["antigravity", "codex", "claude-code"]);

    writeRunLines([
      { kind: "run", ticket: "f/plan", role: "planner", provider: "claude-code" },
      { kind: "run", ticket: "f/plan", role: "reviewer", provider: "antigravity" },
    ]);
    expect(
      suggestProviders({ providers: THREE, reserveProviders: [], lastUsed: latestTicketProvider(dir) }).providers,
    ).toEqual(["codex", "claude-code", "antigravity"]);
    expect(
      resolveProviderSuggestion({ cwd: dir, config: loadConfig(dir), quotas: [], now: RESERVE_NOW }).providers,
    ).toEqual(["codex", "claude-code", "antigravity"]);
  });

  it("moves the turn on for the next plan after a ticket run, including with a reserve provider", () => {
    writeProviders([{ name: "claude-code" }, { name: "antigravity" }, { name: "codex" }]);
    writeRunLines([
      { kind: "run", ticket: "f/plan", role: "planner", provider: "claude-code" },
      { kind: "run", ticket: "f/01", role: "implementer", provider: "antigravity" },
    ]);
    expect(
      suggestProviders({ providers: THREE, reserveProviders: [], lastUsed: latestTicketProvider(dir) }).providers,
    ).toEqual(["codex", "claude-code", "antigravity"]);
    expect(
      resolveProviderSuggestion({ cwd: dir, config: loadConfig(dir), quotas: [], now: RESERVE_NOW }).providers,
    ).toEqual(["codex", "claude-code", "antigravity"]);

    writeProviders([{ name: "claude-code", reserve: true }, { name: "antigravity" }, { name: "codex" }]);
    expect(
      resolveProviderSuggestion({
        cwd: dir,
        config: loadConfig(dir),
        quotas: [quotaOf("claude-code", 0.9), quotaOf("antigravity", 0.9), quotaOf("codex", 0.9)],
        now: RESERVE_NOW,
        providerRefusal: () => undefined,
        codexHold: () => undefined,
      }),
    ).toEqual({ providers: ["codex", "antigravity"] });
  });

  it("does not move the turn on a plan merge or a fix", () => {
    writeProviders([{ name: "claude-code" }, { name: "antigravity" }, { name: "codex" }]);
    writeRunLines([
      { kind: "run", ticket: "f/plan", role: "planner", provider: "claude-code" },
      { kind: "run", ticket: "f/plan", role: "merger", provider: "antigravity" },
      { kind: "run", ticket: "f/plan", role: "merge", provider: "codex" },
      { kind: "run", ticket: "f/01", role: "fixer", provider: "codex" },
    ]);
    expect(
      suggestProviders({ providers: THREE, reserveProviders: [], lastUsed: latestTicketProvider(dir) }).providers,
    ).toEqual(["antigravity", "codex", "claude-code"]);
    expect(
      resolveProviderSuggestion({ cwd: dir, config: loadConfig(dir), quotas: [], now: RESERVE_NOW }).providers,
    ).toEqual(["antigravity", "codex", "claude-code"]);
  });
});

describe("a merger run on another provider and the turn", () => {
  it("leaves the next suggestion and the merger's order as they were", () => {
    writeProviders([{ name: "claude-code" }, { name: "antigravity" }, { name: "codex" }]);
    writeRunLines([{ kind: "run", ticket: "f/01", role: "implementer", provider: "claude-code" }]);
    const before = resolveProviderSuggestion({ cwd: dir, config: loadConfig(dir), quotas: [], now: RESERVE_NOW }).providers;
    expect(before).toEqual(["antigravity", "codex", "claude-code"]);
    writeRunLines([
      { kind: "run", ticket: "f/01", role: "implementer", provider: "claude-code" },
      { kind: "run", ticket: "f/01", role: "merger", provider: "antigravity" },
    ]);
    expect(resolveProviderSuggestion({ cwd: dir, config: loadConfig(dir), quotas: [], now: RESERVE_NOW }).providers).toEqual(before);
    expect(mergerOrder(loadConfig(dir), latestTicketProvider(dir))).toEqual(before);
  });
});

describe("run(): Antigravity switches in the provider question", () => {
  it("shows the roles that would switch, and nothing with --ignore-quota", async () => {
    const readQuota = (p: string): ProviderQuota | undefined =>
      p === "antigravity" ? quotaOf("antigravity", 0.05, "Claude") : quotaOf("claude-code", 0.9);
    const shownWith = async (args: string[]) => {
      writeProviders([{ name: "claude-code" }, { name: "antigravity" }]);
      const printed: string[] = [];
      const terminal: Terminal = { print: (l) => printed.push(l), ask: () => Promise.reject(new Error("asked")) };
      await expect(runCommand(args, dir, terminal, reserveRunOverrides([], { readQuota }))).rejects.toThrow("asked");
      return printed.join("\n");
    };
    expect(await shownWith([])).toContain(
      "  implementer would run on gemini-4-neon-high instead of claude-sonnet-5-5-medium: antigravity's Claude: 5-hour is at 5%",
    );
    expect(await shownWith(["--ignore-quota"])).not.toContain("would run on");
  });
});
