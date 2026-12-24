import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildAgent } from "../src/agents.ts";
import { codexAuthFile, codexHome } from "../src/home.ts";
import type { PullRequestOpener } from "../src/publisher.ts";
import type { RunRecord } from "../src/records.ts";
import type { AgentSettings } from "../src/roles.ts";
import { run } from "../src/session.ts";

const T1 = ".scratch/f/issues/01-a.md";
const T2 = ".scratch/f/issues/02-b.md";
const FIRST_TURN = join(import.meta.dirname, "fixtures", "codex", "first-turn.jsonl");
const CODEX_MODEL = "gpt-6.2-sol";
const quiet = (): void => undefined;

let dir: string;
let remote: string;
const savedHome = process.env.ISENGARD_HOME;
const savedPath = process.env.PATH;

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const sh = (script: string): string => `sh -c '${script.replaceAll("'", "'\\''")}'`;
const finish = (file: string): string =>
  `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** done/' ${file} && git add -A && git commit -qm work`;

/** A stand-in for any provider: runs a script in the worktree and reports nothing. */
const scriptAgent = (script: string, name: string): AgentProvider => ({
  name,
  env: {},
  captureSessions: false,
  buildPrintCommand: () => ({ command: sh(script) }),
  parseStreamLine: () => [],
});

/** Isengard's real Codex agent, whose command runs `script` and then prints the trial's real `codex exec --json` stream. */
function codexWithTrialStream(settings: AgentSettings, script: string): AgentProvider {
  const agent = buildAgent("implementer", settings);
  return {
    ...agent,
    buildPrintCommand: () => ({ command: sh(`${script} && cat '${FIRST_TURN}'`) }),
  };
}

const publisher: PullRequestOpener = {
  openPullRequest(request) {
    git(request.cwd, "push", "-u", "origin", request.branch);
    return Promise.resolve("https://example.test/pull/1");
  },
};

const isRun = (record: { kind: string }): record is RunRecord => record.kind === "run";

function runRecords(): RunRecord[] {
  const file = join(dir, ".isengard/runs.jsonl");
  if (!existsSync(file)) return [];
  const lines = readFileSync(file, "utf8").trim().split("\n").filter(Boolean);
  return lines.map((line) => JSON.parse(line) as { kind: string }).filter(isRun);
}

/** Signs in for Isengard: a stand-in `codex` on `PATH` and a dummy `auth.json`. */
function signIn(): void {
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "codex"), "#!/bin/sh\nexit 1\n");
  chmodSync(join(bin, "codex"), 0o755);
  process.env.PATH = `${bin}:${savedPath ?? ""}`;
  mkdirSync(codexHome(), { recursive: true });
  writeFileSync(codexAuthFile(), "dummy-auth");
}

const base = () => ({
  cwd: dir,
  dryRun: false,
  log: quiet,
  warn: quiet,
  sandbox: noSandbox(),
  publisher,
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-codexrun-"));
  remote = mkdtempSync(join(tmpdir(), "isengard-codexrun-remote-"));
  process.env.ISENGARD_HOME = join(dir, ".scratch-home");
  git(remote, "init", "--bare", "-b", "main");
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "Test");
  git(dir, "remote", "add", "origin", remote);
  mkdirSync(join(dir, ".scratch/f/issues"), { recursive: true });
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  const ticketText = "**Blocked by:** None\n\n**Status:** ready-for-agent\n";
  writeFileSync(join(dir, T1), `# One\n\n${ticketText}`);
  writeFileSync(join(dir, T2), `# Two\n\n${ticketText}`);
  writeFileSync(join(dir, ".gitignore"), ".scratch-home/\nbin/\n");
  const codexRoles = { model: CODEX_MODEL, effort: "medium" };
  const providers = [
    { name: "claude-code" },
    { name: "codex", agents: { implementer: codexRoles, reviewer: codexRoles } },
  ];
  writeFileSync(
    join(dir, ".isengard/config.json"),
    JSON.stringify({ sandbox: "bwrap", providers }),
  );
  git(dir, "add", "-A");
  git(dir, "commit", "-m", "tickets");
  git(dir, "push", "-q", "-u", "origin", "main");
});

afterEach(() => {
  process.env.PATH = savedPath;
  if (savedHome === undefined) Reflect.deleteProperty(process.env, "ISENGARD_HOME");
  else process.env.ISENGARD_HOME = savedHome;
  rmSync(dir, { recursive: true, force: true });
  rmSync(remote, { recursive: true, force: true });
});

describe("run(): Codex's program and sign-in are checked before ticket work", () => {
  it("refuses a named Codex ticket without Isengard's sign-in, naming `isengard login codex`, starting nothing", async () => {
    await expect(
      run({
        ...base(),
        ticket: "f/01",
        provider: "codex",
        agent: (role) => scriptAgent("exit 1", role),
      }),
    ).rejects.toThrow(/isengard login codex/);
    expect(runRecords()).toEqual([]);
    expect(git(dir, "branch", "--list", "sandcastle/*")).toBe("");
  });

  it("skips only the Codex ticket in a session, and the ticket on another provider goes ahead", async () => {
    const result = await run({
      ...base(),
      providerFor: { "f/01": "codex", "f/02": "claude-code" },
      agent: (role, settings) =>
        scriptAgent(role === "reviewer" ? "true" : finish(T2), settings.provider),
    });
    const skipped = result.skipped.find((s) => s.ticket.id === "f/01");
    expect(skipped?.reason).toMatch(/Codex .*isengard login codex/);
    expect(runRecords().map((r) => [r.ticket, r.role, r.provider])).toEqual([
      ["f/02", "implementer", "claude-code"],
      ["f/02", "reviewer", "claude-code"],
    ]);
  });
});

describe("run(): a Codex ticket's records", () => {
  it("hold the provider, the model, the trial stream's tokens and the outcome", async () => {
    signIn();
    await run({
      ...base(),
      ticket: "f/01",
      provider: "codex",
      agent: (role, settings) =>
        codexWithTrialStream(settings, role === "reviewer" ? "true" : finish(T1)),
    });
    const implementer = runRecords().find((r) => r.role === "implementer");
    expect(implementer).toMatchObject({
      ticket: "f/01",
      provider: "codex",
      model: CODEX_MODEL,
      outcome: "committed",
      // `turn.completed`: 26163 input tokens of which 24393 cached, and 95 output.
      tokens: { input: 1770, output: 95, cacheRead: 24393, cacheWrite: 0 },
    });
    expect(implementer?.retro.outcome).toBe("skipped");
    expect(implementer?.retro.reason).toMatch(/codex agent provider cannot resume a session/);
    expect(existsSync(join(codexHome(), "auth.json"))).toBe(true);
  });
});
