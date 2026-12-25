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
import { dirname, join } from "node:path";
import type { AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildAgent } from "../src/agents.ts";
import { answer } from "../src/answer.ts";
import { fix } from "../src/adapters/fix.ts";
import { codexAuthFile, codexHome, codexSessionsDir } from "../src/home.ts";
import type { Publisher } from "../src/publisher.ts";
import type { RunRecord } from "../src/records.ts";
import type { AgentSettings } from "../src/roles.ts";
import { run } from "../src/session.ts";

const T1 = ".scratch/f/issues/01-a.md";
const T2 = ".scratch/f/issues/02-b.md";
const BRANCH = "sandcastle/f/01-a";
const FIXTURES = join(import.meta.dirname, "fixtures", "codex");
const TRIAL_ID = "00000000-0000-4000-8000-000000000001";
const REVIEW_ID = "00000000-0000-4000-8000-000000000002";
const FIXER_ID = "00000000-0000-4000-8000-000000000003";
const CODEX_MODEL = "gpt-6.2-sol";
const FIRST_TOKENS = { input: 1770, output: 95, cacheRead: 24393, cacheWrite: 0 };
const RESUMED_TOKENS = { input: 80, output: 6, cacheRead: 13156, cacheWrite: 0 };
const quiet = (): void => undefined;

const FIRST_TEXT = readFileSync(join(FIXTURES, "first-turn.jsonl"), "utf8");
const RESUMED_TEXT = readFileSync(join(FIXTURES, "resumed-turn.jsonl"), "utf8");
const TURN1_SESSION = `${readFileSync(join(FIXTURES, "session.jsonl"), "utf8").trim().split("\n").slice(0, 3).join("\n")}\n`;

const NO_FINDINGS = '<retro>{"findings":[],"failedCommands":[]}</retro>';
const REVIEW_OK =
  '<review-report>{"verdict":"ready","requirements":[{"criterion":1,"text":"Done","checked":true,"how":"tests"}],"triedOn":"unit tests","fixed":[],"privateDetails":"none"}</review-report>';
const FIX_OK =
  '<fix-report>{"N":{"result":"changed","explanation":"Applied the change."}}</fix-report>';

let dir: string;
let remote: string;
const savedHome = process.env.ISENGARD_HOME;
const savedPath = process.env.PATH;

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const sh = (script: string): string => `sh -c '${script.replaceAll("'", "'\\''")}'`;
const finish = (file: string): string =>
  `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** done/' ${file} && git add -A && git commit -qm work`;
const askQuestion = (file: string): string =>
  `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** needs-info/' ${file} && printf '\\n## Questions\\n\\n### Question 1\\n\\n- **What**: Which path?\\n' >> ${file} && git add -A && git commit -qm 'Ask question'`;

const scriptAgent = (script: string, name: string): AgentProvider => ({
  name,
  env: {},
  captureSessions: false,
  buildPrintCommand: () => ({ command: sh(script) }),
  parseStreamLine: () => [],
});

interface TurnScript {
  readonly shell: string;
  readonly sessionId: string;
  readonly resumed: boolean;
  readonly text?: string;
  /** Write Turn 1's real `session.jsonl` to `codexSessionsDir()`, simulating `captureToHost` in `noSandbox()`. */
  readonly saveSession?: boolean;
}

interface RecordedCall {
  readonly role: string;
  readonly provider: string;
  readonly resumeSession: string | undefined;
}

function streamFor(turn: TurnScript): string {
  const base = (turn.resumed ? RESUMED_TEXT : FIRST_TEXT).replaceAll(TRIAL_ID, turn.sessionId);
  if (turn.text === undefined) return base;
  const extra = JSON.stringify({
    type: "item.completed",
    item: { id: "item_reply", type: "agent_message", text: turn.text, phase: "final_answer" },
  });
  const lines = base.trim().split("\n");
  lines.splice(lines.length - 1, 0, extra);
  return `${lines.join("\n")}\n`;
}

function saveHostSession(sessionId: string): void {
  const file = join(
    codexSessionsDir(),
    "2026",
    "12",
    "24",
    `rollout-2026-12-24T15-13-45-${sessionId}.jsonl`,
  );
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, TURN1_SESSION.replaceAll(TRIAL_ID, sessionId));
}

/** Wraps Isengard's real Codex agent with scripted shells and the trial's real `codex exec --json` streams. */
function scriptedCodex(
  role: string,
  settings: AgentSettings,
  nextTurn: (prompt: string, resumeSession: string | undefined) => TurnScript,
  calls: RecordedCall[],
): AgentProvider {
  const agent = buildAgent(role, settings);
  let seq = 0;
  return {
    ...agent,
    buildPrintCommand: (options) => {
      // Trigger the real provider's command preparation so token baselines load from `codexSessionsDir()`.
      agent.buildPrintCommand(options);
      calls.push({ role, provider: settings.provider, resumeSession: options.resumeSession });
      const turn = nextTurn(options.prompt, options.resumeSession);
      const out = join(dir, `.stream-${role}-${String(++seq)}.jsonl`);
      writeFileSync(out, streamFor(turn));
      if (turn.saveSession !== false && !turn.resumed) saveHostSession(turn.sessionId);
      return { command: sh(`${turn.shell} && cat '${out}'`) };
    },
  };
}

function makePublisher(): Publisher {
  return {
    openPullRequest(request) {
      git(request.cwd, "push", "-u", "origin", request.branch);
      return Promise.resolve("https://example.test/pull/1");
    },
    findOpenPullRequest({ cwd, branch }) {
      const head = git(cwd, "rev-parse", `origin/${branch}`);
      return Promise.resolve({
        number: 1,
        url: "https://example.test/pull/1",
        draft: false,
        head,
        checks: [],
      });
    },
    commentOnPullRequest: () => Promise.resolve("https://example.test/pull/1#issuecomment-1"),
    markPullRequestReady: () => Promise.resolve(),
    convertToDraft: () => Promise.resolve(),
    readReviewComments: () =>
      Promise.resolve({ account: "dev", threads: [], reviews: [], comments: [] }),
    mergePullRequest: () => Promise.resolve(),
    readPullRequestBody: () => Promise.resolve(""),
    updatePullRequestBody: () => Promise.resolve(),
    readEarlierChecks: () => Promise.resolve([]),
    readVisibility: () => Promise.resolve("public"),
  };
}

const isRun = (record: { kind: string }): record is RunRecord => record.kind === "run";

function runRecords(): RunRecord[] {
  const file = join(dir, ".isengard/runs.jsonl");
  if (!existsSync(file)) return [];
  const lines = readFileSync(file, "utf8").trim().split("\n").filter(Boolean);
  return lines.map((line) => JSON.parse(line) as { kind: string }).filter(isRun);
}

function signIn(): void {
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "codex"), "#!/bin/sh\nexit 1\n");
  chmodSync(join(bin, "codex"), 0o755);
  process.env.PATH = `${bin}:${savedPath ?? ""}`;
  mkdirSync(codexHome(), { recursive: true });
  writeFileSync(codexAuthFile(), "dummy-auth");
}

function writeConfig(extra: Record<string, unknown> = {}): void {
  const codexRole = { model: CODEX_MODEL, effort: "medium" };
  const providers = [
    { name: "claude-code" },
    {
      name: "codex",
      agents: { implementer: codexRole, reviewer: codexRole, fixer: codexRole },
    },
  ];
  writeFileSync(
    join(dir, ".isengard/config.json"),
    JSON.stringify({ sandbox: "bwrap", providers, ...extra }),
  );
}

const base = () => ({
  cwd: dir,
  dryRun: false,
  log: quiet,
  warn: quiet,
  sandbox: noSandbox(),
  publisher: makePublisher(),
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
  const ticketText = "**Blocked by:** None\n\n**Status:** ready-for-agent\n";
  writeFileSync(join(dir, T1), `# One\n\n${ticketText}`);
  writeFileSync(join(dir, T2), `# Two\n\n${ticketText}`);
  writeFileSync(join(dir, ".gitignore"), ".isengard/\n.scratch-home/\nbin/\n.stream-*.jsonl\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-m", "tickets");
  git(dir, "push", "-q", "-u", "origin", "main");
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeConfig();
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

describe("run(): Codex retros and records", () => {
  it("records agentSession, resumes each role's retro on Codex and records only the resumed turn's tokens", async () => {
    signIn();
    const calls: RecordedCall[] = [];
    await run({
      ...base(),
      ticket: "f/01",
      provider: "codex",
      agent: (role, settings) =>
        scriptedCodex(
          role,
          settings,
          (_prompt, resumeSession) =>
            resumeSession !== undefined
              ? { shell: "true", sessionId: resumeSession, resumed: true, text: NO_FINDINGS }
              : role === "implementer"
                ? { shell: finish(T1), sessionId: TRIAL_ID, resumed: false }
                : { shell: "true", sessionId: REVIEW_ID, resumed: false, text: REVIEW_OK },
          calls,
        ),
    });
    const [implementer, reviewer] = runRecords();
    expect(implementer).toMatchObject({
      ticket: "f/01",
      provider: "codex",
      model: CODEX_MODEL,
      outcome: "committed",
      agentSession: TRIAL_ID,
      tokens: FIRST_TOKENS,
      retro: { outcome: "done", tokens: RESUMED_TOKENS },
    });
    expect(reviewer).toMatchObject({
      role: "reviewer",
      provider: "codex",
      agentSession: REVIEW_ID,
      tokens: FIRST_TOKENS,
      retro: { outcome: "done", tokens: RESUMED_TOKENS },
    });
    expect(calls).toEqual([
      { role: "implementer", provider: "codex", resumeSession: undefined },
      { role: "implementer", provider: "codex", resumeSession: TRIAL_ID },
      { role: "reviewer", provider: "codex", resumeSession: undefined },
      { role: "reviewer", provider: "codex", resumeSession: REVIEW_ID },
    ]);
  });
});

describe("run(): Codex check fix-ups", () => {
  it("resumes the last role's Codex session for a check fix-up with only the fix-up's tokens", async () => {
    signIn();
    writeConfig({ check: ["test -f fixed.txt"], retro: false });
    const calls: RecordedCall[] = [];
    const fixCheck = "echo ok > fixed.txt && git add fixed.txt && git commit -qm 'Fix check'";
    const result = await run({
      ...base(),
      ticket: "f/01",
      provider: "codex",
      agent: (role, settings) =>
        scriptedCodex(
          role,
          settings,
          (_prompt, resumeSession) =>
            resumeSession !== undefined
              ? { shell: fixCheck, sessionId: resumeSession, resumed: true, text: REVIEW_OK }
              : role === "implementer"
                ? { shell: finish(T1), sessionId: TRIAL_ID, resumed: false }
                : { shell: "true", sessionId: REVIEW_ID, resumed: false, text: REVIEW_OK },
          calls,
        ),
    });
    expect(result.results.at(0)?.outcome).toBe("done");
    const fixUp = runRecords().find((r) => r.checkFixUp === true);
    expect(fixUp).toMatchObject({
      role: "reviewer",
      provider: "codex",
      start: "resumed",
      agentSession: REVIEW_ID,
      tokens: RESUMED_TOKENS,
    });
    expect(calls).toEqual([
      { role: "implementer", provider: "codex", resumeSession: undefined },
      { role: "reviewer", provider: "codex", resumeSession: undefined },
      { role: "reviewer", provider: "codex", resumeSession: REVIEW_ID },
    ]);
  });
});

function askOnCodex(calls: RecordedCall[], saveSession: boolean): Promise<unknown> {
  return run({
    ...base(),
    ticket: "f/01",
    provider: "codex",
    agent: (role, settings) =>
      scriptedCodex(
        role,
        settings,
        () => ({ shell: askQuestion(T1), sessionId: TRIAL_ID, resumed: false, saveSession }),
        calls,
      ),
  });
}

describe("answer(): Codex Question resumes", () => {
  it("stays on Codex, resumes the asking session and records only the resumed turn's tokens", async () => {
    signIn();
    writeConfig({ retro: false });
    const calls: RecordedCall[] = [];
    await askOnCodex(calls, true);

    await answer({
      cwd: dir,
      ticket: "f/01",
      text: "Use path A.",
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher: makePublisher(),
      agent: (role, settings) =>
        scriptedCodex(
          role,
          settings,
          (_prompt, resumeSession) =>
            resumeSession !== undefined
              ? { shell: finish(T1), sessionId: resumeSession, resumed: true }
              : { shell: "true", sessionId: REVIEW_ID, resumed: false, text: REVIEW_OK },
          calls,
        ),
    });

    expect(runRecords().at(1)).toMatchObject({
      role: "implementer",
      provider: "codex",
      start: "resumed",
      agentSession: TRIAL_ID,
      tokens: RESUMED_TOKENS,
    });
    expect(calls).toEqual([
      { role: "implementer", provider: "codex", resumeSession: undefined },
      { role: "implementer", provider: "codex", resumeSession: TRIAL_ID },
      { role: "reviewer", provider: "codex", resumeSession: undefined },
    ]);
  });

  it("stays on Codex and starts fresh with a reason when the captured session is missing", async () => {
    signIn();
    writeConfig({ retro: false });
    const calls: RecordedCall[] = [];
    await askOnCodex(calls, false);

    await answer({
      cwd: dir,
      ticket: "f/01",
      text: "Use path A.",
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher: makePublisher(),
      agent: (role, settings) =>
        scriptedCodex(
          role,
          settings,
          () =>
            role === "implementer"
              ? { shell: finish(T1), sessionId: TRIAL_ID, resumed: false }
              : { shell: "true", sessionId: REVIEW_ID, resumed: false, text: REVIEW_OK },
          calls,
        ),
    });

    const fresh = runRecords().at(1);
    expect(fresh).toMatchObject({ role: "implementer", provider: "codex", start: "fresh" });
    expect(fresh?.startReason).toMatch(/resumeSession/);
  });
});

function finishCodexTicketOnOrigin(calls: RecordedCall[]): Promise<unknown> {
  return run({
    ...base(),
    ticket: "f/01",
    provider: "codex",
    agent: (role, settings) =>
      scriptedCodex(
        role,
        settings,
        () =>
          role === "implementer"
            ? { shell: finish(T1), sessionId: TRIAL_ID, resumed: false }
            : { shell: "true", sessionId: REVIEW_ID, resumed: false, text: REVIEW_OK },
        calls,
      ),
  });
}

describe("fix(): Codex fixes and fixer Question resumes", () => {
  it("stays on Codex, resumes the fixer's retro and resumes a fixer Question after Answer", async () => {
    signIn();
    writeConfig({ retro: false });
    const setupCalls: RecordedCall[] = [];
    await finishCodexTicketOnOrigin(setupCalls);
    git(dir, "branch", "-D", BRANCH);

    writeConfig({ retro: true });
    const fixCalls: RecordedCall[] = [];
    const asked = await fix({
      cwd: dir,
      ticket: "f/01",
      note: "Rename the helper.",
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher: makePublisher(),
      agent: (role, settings) =>
        scriptedCodex(
          role,
          settings,
          () => ({ shell: askQuestion(T1), sessionId: FIXER_ID, resumed: false }),
          fixCalls,
        ),
    });
    expect(asked.outcome).toBe("asked");

    const fixCommit = "echo fixed > fix.txt && git add fix.txt && git commit -qm 'Apply fix'";
    await answer({
      cwd: dir,
      ticket: "f/01",
      text: "Rename to helperB.",
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher: makePublisher(),
      agent: (role, settings) =>
        scriptedCodex(
          role,
          settings,
          (prompt, resumeSession) =>
            prompt.startsWith("A human answered Question")
              ? {
                  shell: fixCommit,
                  sessionId: resumeSession ?? FIXER_ID,
                  resumed: true,
                  text: FIX_OK,
                }
              : {
                  shell: "true",
                  sessionId: resumeSession ?? FIXER_ID,
                  resumed: true,
                  text: NO_FINDINGS,
                },
          fixCalls,
        ),
    });

    const fixerRuns = runRecords().filter((r) => r.role === "fixer");
    expect(fixerRuns.at(0)).toMatchObject({
      provider: "codex",
      outcome: "asked",
      agentSession: FIXER_ID,
      tokens: FIRST_TOKENS,
    });
    expect(fixerRuns.at(1)).toMatchObject({
      provider: "codex",
      outcome: "committed",
      start: "resumed",
      agentSession: FIXER_ID,
      tokens: RESUMED_TOKENS,
      retro: { outcome: "done" },
    });
    expect(fixCalls).toEqual([
      { role: "fixer", provider: "codex", resumeSession: undefined },
      { role: "fixer", provider: "codex", resumeSession: FIXER_ID },
      { role: "fixer", provider: "codex", resumeSession: FIXER_ID },
    ]);
  });
});
