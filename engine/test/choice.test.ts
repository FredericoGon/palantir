import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { askProviders, nextProvider, parseAnswer, resumeProvider, suggest, ticketsNeedingChoice, type Terminal } from "../src/choice.ts";
import type { PullRequestOpener } from "../src/publisher.ts";
import { latestTicketProvider } from "../src/records.ts";
import { runCommand } from "../src/run-command.ts";
import type { AgentSettings } from "../src/roles.ts";
import { run } from "../src/session.ts";
import type { Ticket } from "../src/tickets.ts";
import { restoreCodexPath, signInCodexForTest } from "./codex-hold-fixture.ts";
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

describe("the latest ticket's provider", () => {
  it("is that of the most recent run record, plans, merges and fixes excluded", () => {
    expect(latestTicketProvider(dir)).toBeUndefined();
    const lines = [
      { kind: "run", ticket: "f/01", role: "implementer", provider: "antigravity" },
      { kind: "run", ticket: "f/01", role: "merger", provider: "claude-code" },
      { kind: "run", ticket: "f/01", role: "fixer", provider: "codex" },
      { kind: "run", ticket: "f/plan", role: "planner", provider: "claude-code" },
      { kind: "ticket", ticket: "f/02", provider: "claude-code" },
    ];
    mkdirSync(join(dir, ".isengard"), { recursive: true });
    writeFileSync(join(dir, ".isengard/runs.jsonl"), `${lines.map((l) => JSON.stringify(l)).join("\n")}\nnot json\n`);
    expect(latestTicketProvider(dir)).toBe("antigravity");
    expect(latestTicketProvider(dir, "f/01")).toBe("antigravity");
    expect(latestTicketProvider(dir, "f/02")).toBeUndefined();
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
    expect(printed.join("\n")).toContain("5-hour: 83% left, resets 2026-12-24T18:50:32.000Z");
    expect(printed.join("\n")).toContain("7-day: 97% left, resets 2026-12-31T13:50:32.000Z");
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
