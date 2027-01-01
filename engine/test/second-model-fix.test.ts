import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fix } from "../src/adapters/fix.ts";
import { answer } from "../src/answer.ts";
import { antigravity } from "../src/antigravity.ts";
import { formatLocalDateTime } from "../src/core/quota.ts";
import type { OpenPullRequest, Publisher } from "../src/publisher.ts";
import type { ProviderQuota } from "../src/quota.ts";
import { RECORDS_DIR, RECORDS_FILE, type RunRecord, type TicketRecord } from "../src/records.ts";
import type { AgentSettings } from "../src/roles.ts";
import { run } from "../src/session.ts";

let dir: string;
let remote: string;
let scratch: string;
let home: string;
let streamSeq = 0;

const TICKET = ".scratch/f/issues/01-first.md";
const BRANCH = "sandcastle/f/01-first";
const NOTE = "Clean up the helper naming";
const NOW = new Date("2026-12-15T15:00:00.000Z");
const RESET_EARLY = "2026-12-15T17:30:00.000Z";
const RESET_LATE = "2026-12-15T20:00:00.000Z";
const quiet = (): void => undefined;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const FIX_REPORT = `Done.\n<fix-report>\n${JSON.stringify({
  N: { result: "changed", explanation: "Renamed the helper." },
})}\n</fix-report>`;

const NO_FINDINGS = `<retro>\n${JSON.stringify({ findings: [], failedCommands: [] })}\n</retro>`;

function agyOkLines(sessionId: string, text: string): string[] {
  return [
    JSON.stringify({ event: "init", conversation_id: sessionId }),
    JSON.stringify({
      event: "step_update",
      step_update: { step_type: "agent_response", state: "DONE", text_delta: text },
    }),
    JSON.stringify({ event: "result", result: { status: "SUCCESS", response: text } }),
  ];
}

function agyErrorLines(error: string): string[] {
  return [JSON.stringify({ event: "result", result: { status: "ERROR", error } })];
}

function stubSessionStorage(): NonNullable<AgentProvider["sessionStorage"]> {
  return {
    canFork: false,
    hostSessionFilePath: () => undefined,
    existsOnHost: () => Promise.resolve(true),
    findByIdOnHost: () => Promise.resolve({ path: "/fake", searchedRoot: "/fake" }),
    readHostSession: () => Promise.resolve(undefined),
    captureToHost: () => Promise.resolve(),
    resumeIntoSandbox: () => Promise.resolve(),
  };
}

interface TurnSpec {
  readonly shell?: string;
  readonly lines: readonly string[];
  readonly exitCode?: number;
}

interface BuiltCall {
  readonly model: string;
  readonly resumeSession: string | undefined;
  readonly prompt: string;
}

function scriptedAgyAgent(
  model: string,
  turns: readonly TurnSpec[],
  calls: BuiltCall[],
): AgentProvider {
  const queue = [...turns];
  const base = antigravity(model);
  return {
    ...base,
    env: {},
    captureSessions: false,
    sessionStorage: stubSessionStorage(),
    buildPrintCommand: ({ prompt, resumeSession }) => {
      calls.push({ model, resumeSession, prompt });
      const turn = queue.shift() ?? { lines: agyOkLines("conv-default", NO_FINDINGS) };
      const file = join(scratch, `stream-${String(streamSeq++)}`);
      writeFileSync(file, `${turn.lines.join("\n")}\n`);
      const parts = [
        turn.shell,
        `cat "${file}"`,
        ...(turn.exitCode !== undefined && turn.exitCode !== 0
          ? [`exit ${String(turn.exitCode)}`]
          : []),
      ].filter((part): part is string => part !== undefined && part !== "");
      return { command: `sh -c '${parts.join("; ").replaceAll("'", "'\\''")}'` };
    },
  };
}

function agyQuota(
  geminiRemaining: number,
  claudeRemaining: number,
  geminiReset = RESET_LATE,
  claudeReset = RESET_EARLY,
): ProviderQuota {
  return {
    provider: "antigravity",
    limits: [
      {
        label: "Gemini Models: Weekly Limit",
        group: "Gemini Models",
        remaining: geminiRemaining,
        resetsAt: geminiReset,
        readAt: NOW.toISOString(),
      },
      {
        label: "Claude and GPT models: Weekly Limit",
        group: "Claude and GPT models",
        remaining: claudeRemaining,
        resetsAt: claudeReset,
        readAt: NOW.toISOString(),
      },
    ],
  };
}

function writeConfig(config: Record<string, unknown>): void {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify(config));
}

function readRecords(): (RunRecord | TicketRecord)[] {
  return readFileSync(join(dir, RECORDS_DIR, RECORDS_FILE), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as RunRecord | TicketRecord);
}

function fakePublisher(): Publisher {
  return {
    openPullRequest: () => Promise.reject(new Error("not used")),
    findOpenPullRequest: ({ cwd, branch }) =>
      Promise.resolve({
        number: 7,
        url: "https://example.test/pull/7",
        head: git(cwd, "rev-parse", `origin/${branch}`),
        draft: false,
        checks: [],
      } satisfies OpenPullRequest),
    commentOnPullRequest: () => Promise.resolve("https://example.test/pull/7#issuecomment-1"),
    markPullRequestReady: () => Promise.resolve(),
    readReviewComments: () =>
      Promise.resolve({ account: "dev", threads: [], reviews: [], comments: [] }),
    convertToDraft: () => Promise.resolve(),
    readPullRequestBody: () => Promise.resolve(""),
    updatePullRequestBody: () => Promise.resolve(),
    readEarlierChecks: () => Promise.resolve([]),
    readVisibility: () => Promise.resolve("public"),
    mergePullRequest: () => Promise.resolve(),
  };
}

function pushTicketBranch(): void {
  git(dir, "checkout", "-q", "-b", BRANCH);
  writeFileSync(
    join(dir, TICKET),
    "# 01: First\n\n**What to build:** a\n\n**Blocked by:** None\n\n**Status:** done\n",
  );
  writeFileSync(join(dir, "work.txt"), "initial\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "initial work");
  git(dir, "push", "-q", "origin", BRANCH);
  git(dir, "checkout", "-q", "main");
  git(dir, "branch", "-q", "-D", BRANCH);
}

function baseFixOptions() {
  return {
    cwd: dir,
    ticket: "f/01",
    publisher: fakePublisher(),
    sandbox: noSandbox(),
    now: () => NOW,
    providerRefusal: () => undefined,
    log: quiet,
    warn: quiet,
  };
}

const COMMIT_FIX = "printf 'fixed\\n' > work.txt && git add work.txt && git commit -qm 'apply fix'";

const ASK_FIX_QUESTION = [
  `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** needs-info/' ${TICKET}`,
  `printf '\\n## Questions\\n\\n### Question 1\\n\\n- **What**: Which name?\\n- **Why**: Unclear.\\n- **Options**: foo or bar.\\n' >> ${TICKET}`,
  `git add ${TICKET} && git commit -qm 'fixer asks'`,
].join(" && ");

async function seedAskedFixer(): Promise<void> {
  writeConfig({ sandbox: "bwrap", retro: false, providers: [{ name: "antigravity" }] });
  const first = await fix({
    ...baseFixOptions(),
    note: NOTE,
    readQuota: () => agyQuota(0.85, 0.85),
    agent: (_role, settings: AgentSettings) =>
      scriptedAgyAgent(
        settings.model,
        [{ shell: ASK_FIX_QUESTION, lines: agyOkLines("conv-fix-ask", "asked") }],
        [],
      ),
  });
  expect(first.outcome).toBe("asked");
}

beforeEach(() => {
  streamSeq = 0;
  remote = mkdtempSync(join(tmpdir(), "isengard-sm-fix-remote-"));
  dir = mkdtempSync(join(tmpdir(), "isengard-sm-fix-"));
  scratch = mkdtempSync(join(tmpdir(), "isengard-sm-fix-scratch-"));
  home = mkdtempSync(join(tmpdir(), "isengard-sm-fix-home-"));
  process.env.ISENGARD_HOME = home;
  git(remote, "init", "--bare", "-q", "-b", "main");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  git(dir, "remote", "add", "origin", remote);
  writeFileSync(join(dir, ".gitignore"), ".sandcastle/\n.isengard/\n");
  mkdirSync(join(dir, ".scratch/f/issues"), { recursive: true });
  writeFileSync(join(dir, ".scratch/f/spec.md"), "# Feature\n\n**Status:** planned\n");
  writeFileSync(
    join(dir, TICKET),
    "# 01: First\n\n**What to build:** a\n\n**Blocked by:** None\n\n**Status:** ready-for-agent\n",
  );
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
  git(dir, "push", "-q", "-u", "origin", "main");
  pushTicketBranch();
});

afterEach(() => {
  delete process.env.ISENGARD_HOME;
  rmSync(dir, { recursive: true, force: true });
  rmSync(remote, { recursive: true, force: true });
  rmSync(scratch, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

describe("isengard fix: initial run Claude->Gemini switch", () => {
  it("switches Claude->Gemini, logs switch, records switchedFrom, and keeps reportFrom and runRetro on the same agent", async () => {
    writeConfig({ sandbox: "bwrap", providers: [{ name: "antigravity" }] });
    const builtModels: string[] = [];
    const calls: BuiltCall[] = [];
    const logs: string[] = [];
    const readQuota = vi.fn(() => agyQuota(0.85, 0.03));

    const result = await fix({
      ...baseFixOptions(),
      note: NOTE,
      readQuota,
      log: (line) => logs.push(line),
      agent: (_role, settings: AgentSettings) => {
        builtModels.push(settings.model);
        return scriptedAgyAgent(
          settings.model,
          [
            { shell: COMMIT_FIX, lines: agyOkLines("conv-fix-1", "missing report") },
            { lines: agyOkLines("conv-fix-1", FIX_REPORT) },
            { lines: agyOkLines("conv-fix-1", NO_FINDINGS) },
          ],
          calls,
        );
      },
    });

    expect(result.outcome).toBe("fixed");
    expect(readQuota).toHaveBeenCalledTimes(1);
    expect(builtModels).toEqual(["gemini-4-neon-high"]);
    expect(calls.map((c) => [c.model, c.resumeSession])).toEqual([
      ["gemini-4-neon-high", undefined],
      ["gemini-4-neon-high", "conv-fix-1"],
      ["gemini-4-neon-high", "conv-fix-1"],
    ]);
    expect(logs.join("\n")).toContain(
      `The fixer runs on gemini-4-neon-high instead of claude-opus-5-5-medium: antigravity's Claude and GPT models: Weekly Limit is at 3% (minimum 10%), resets ${formatLocalDateTime(RESET_EARLY)}.`,
    );
    const runRec = readRecords().find((r): r is RunRecord => r.kind === "run");
    expect(runRec).toMatchObject({
      role: "fixer",
      model: "gemini-4-neon-high",
      switchedFrom: {
        model: "claude-opus-5-5-medium",
        reason: `antigravity's Claude and GPT models: Weekly Limit is at 3% (minimum 10%), resets ${formatLocalDateTime(RESET_EARLY)}`,
      },
    });
  });
});

describe("isengard fix: initial run Gemini->Claude switch and both-low refusal", () => {
  it("switches Gemini->Claude and refuses up front with combined reasons when both models are low", async () => {
    writeConfig({
      sandbox: "bwrap",
      retro: false,
      providers: [{ name: "antigravity", agents: { fixer: { model: "gemini-4-neon-high" } } }],
    });

    await expect(
      fix({
        ...baseFixOptions(),
        note: NOTE,
        readQuota: () => agyQuota(0.04, 0.02, RESET_LATE, RESET_EARLY),
      }),
    ).rejects.toThrow(
      new RegExp(
        `Gemini Models: Weekly Limit is at 4%.*Claude and GPT models: Weekly Limit is at 2%.*first reset ${formatLocalDateTime(RESET_EARLY)}`,
      ),
    );

    const builtModels: string[] = [];
    const result = await fix({
      ...baseFixOptions(),
      note: NOTE,
      readQuota: () => agyQuota(0.04, 0.8),
      agent: (_role, settings: AgentSettings) => {
        builtModels.push(settings.model);
        return scriptedAgyAgent(
          settings.model,
          [{ shell: COMMIT_FIX, lines: agyOkLines("conv-fix-g2c", FIX_REPORT) }],
          [],
        );
      },
    });
    expect(result.outcome).toBe("fixed");
    expect(builtModels).toEqual(["claude-opus-5-5-medium"]);
    expect(readRecords().find((r): r is RunRecord => r.kind === "run")?.switchedFrom?.model).toBe(
      "gemini-4-neon-high",
    );
  });
});

describe("isengard fix: answering a fixer Question with model switch", () => {
  it("switches via answer() without re-checking quota and falls back to fresh session on refusal", async () => {
    await seedAskedFixer();
    const builtModels: string[] = [];
    const calls: BuiltCall[] = [];
    const logs: string[] = [];
    const readQuota = vi.fn(() => agyQuota(0.85, 0.03));

    const answered = await answer({
      ...baseFixOptions(),
      text: "Use foo.",
      readQuota,
      log: (line) => logs.push(line),
      agent: (_role, settings: AgentSettings) => {
        builtModels.push(settings.model);
        return scriptedAgyAgent(
          settings.model,
          [
            {
              lines: [
                JSON.stringify({ event: "init", conversation_id: "conv-leaked" }),
                ...agyErrorLines("model mismatch on resume"),
              ],
              exitCode: 1,
            },
            { shell: COMMIT_FIX, lines: agyOkLines("conv-fix-fresh", FIX_REPORT) },
          ],
          calls,
        );
      },
    });

    expect(answered.resumed).toBe(true);
    expect(readQuota).toHaveBeenCalledTimes(1);
    expect(builtModels).toEqual(["gemini-4-neon-high"]);
    expect(calls.map((c) => [c.model, c.resumeSession])).toEqual([
      ["gemini-4-neon-high", "conv-fix-ask"],
      ["gemini-4-neon-high", undefined],
    ]);
    expect(logs.join("\n")).toContain(
      "The fixer runs on gemini-4-neon-high instead of claude-opus-5-5-medium",
    );
    const resumedRec = readRecords()
      .filter((r): r is RunRecord => r.kind === "run")
      .at(-1);
    expect(resumedRec).toMatchObject({
      model: "gemini-4-neon-high",
      start: "fresh",
      agentSession: "conv-fix-fresh",
      switchedFrom: { model: "claude-opus-5-5-medium" },
    });
    expect(resumedRec?.startReason).toContain(
      "could not resume claude-opus-5-5-medium session with gemini-4-neon-high: model mismatch on resume",
    );
  });
});

describe("isengard fix: holding both-low answer and resuming via run()", () => {
  it("holds answer when both models are low and resumes via run() takeResumeHold without re-checking quota", async () => {
    await seedAskedFixer();
    const holdLogs: string[] = [];
    const held = await answer({
      ...baseFixOptions(),
      text: "Use bar.",
      readQuota: () => agyQuota(0.02, 0.03, RESET_LATE, RESET_EARLY),
      log: (line) => holdLogs.push(line),
    });
    expect(held.resumed).toBe(false);
    expect(holdLogs.join("\n")).toContain("Claude and GPT models: Weekly Limit is at 3%");
    expect(holdLogs.join("\n")).toContain("Gemini Models: Weekly Limit is at 2%");

    const builtModels: string[] = [];
    const calls: BuiltCall[] = [];
    const readQuota = vi.fn(() => agyQuota(0.85, 0.03));

    await run({
      ...baseFixOptions(),
      dryRun: false,
      readQuota,
      agent: (_role, settings: AgentSettings) => {
        builtModels.push(settings.model);
        return scriptedAgyAgent(
          settings.model,
          [{ shell: COMMIT_FIX, lines: agyOkLines("conv-fix-ask", FIX_REPORT).slice(1) }],
          calls,
        );
      },
    });

    expect(readQuota).toHaveBeenCalledTimes(1);
    expect(builtModels).toEqual(["gemini-4-neon-high"]);
    expect(calls.map((c) => [c.model, c.resumeSession])).toEqual([
      ["gemini-4-neon-high", "conv-fix-ask"],
    ]);
    const resumedRec = readRecords()
      .filter((r): r is RunRecord => r.kind === "run")
      .at(-1);
    expect(resumedRec).toMatchObject({
      model: "gemini-4-neon-high",
      start: "resumed",
      agentSession: "conv-fix-ask",
      switchedFrom: { model: "claude-opus-5-5-medium" },
    });
  });
});

describe("isengard fix: check fix-up model switch and fallback", () => {
  it("switches check fix-up to second model and falls back to fresh session when Antigravity refuses", async () => {
    writeConfig({
      sandbox: "bwrap",
      retro: false,
      check: ["test -f check-pass"],
      providers: [{ name: "antigravity" }],
    });
    let claudeLow = false;
    const builtModels: string[] = [];
    const calls: BuiltCall[] = [];
    const logs: string[] = [];

    const result = await fix({
      ...baseFixOptions(),
      note: NOTE,
      readQuota: () => (claudeLow ? agyQuota(0.85, 0.03) : agyQuota(0.85, 0.85)),
      log: (line) => logs.push(line),
      agent: (_role, settings: AgentSettings) => {
        builtModels.push(settings.model);
        if (builtModels.length === 1) {
          claudeLow = true;
          return scriptedAgyAgent(
            settings.model,
            [{ shell: COMMIT_FIX, lines: agyOkLines("conv-fix-main", FIX_REPORT) }],
            calls,
          );
        }
        return scriptedAgyAgent(
          settings.model,
          [
            { lines: agyErrorLines("resume rejected on model change"), exitCode: 1 },
            {
              shell:
                "printf 'ok\\n' > check-pass && git add check-pass && git commit -qm 'fix check'",
              lines: agyOkLines("conv-fix-check-fresh", "fixed check"),
            },
          ],
          calls,
        );
      },
    });

    expect(result.outcome).toBe("fixed");
    expect(builtModels).toEqual(["claude-opus-5-5-medium", "gemini-4-neon-high"]);
    expect(calls.map((c) => [c.model, c.resumeSession])).toEqual([
      ["claude-opus-5-5-medium", undefined],
      ["gemini-4-neon-high", "conv-fix-main"],
      ["gemini-4-neon-high", undefined],
    ]);
    expect(calls.at(2)?.prompt).toContain("test -f check-pass");
    expect(logs.join("\n")).toContain(
      "The fixer runs on gemini-4-neon-high instead of claude-opus-5-5-medium",
    );
    const checkFixRec = readRecords().find(
      (r): r is RunRecord => r.kind === "run" && r.checkFixUp === true,
    );
    expect(checkFixRec).toMatchObject({
      model: "gemini-4-neon-high",
      start: "fresh",
      agentSession: "conv-fix-check-fresh",
      switchedFrom: { model: "claude-opus-5-5-medium" },
    });
    expect(checkFixRec?.startReason).toContain(
      "could not resume claude-opus-5-5-medium session with gemini-4-neon-high: resume rejected on model change",
    );
  });
});

describe("isengard fix: check fix-up both-low failure", () => {
  it("fails the fix cleanly with combined low-quota reason when both models are low before check fix-up", async () => {
    writeConfig({
      sandbox: "bwrap",
      retro: false,
      check: ["test -f check-pass"],
      providers: [{ name: "antigravity" }],
    });
    let bothLow = false;

    const result = await fix({
      ...baseFixOptions(),
      note: NOTE,
      readQuota: () =>
        bothLow ? agyQuota(0.04, 0.02, RESET_LATE, RESET_EARLY) : agyQuota(0.85, 0.85),
      agent: (_role, settings: AgentSettings) => {
        bothLow = true;
        return scriptedAgyAgent(
          settings.model,
          [{ shell: COMMIT_FIX, lines: agyOkLines("conv-fix-main", FIX_REPORT) }],
          [],
        );
      },
    });

    expect(result.outcome).toBe("not-fixed");
    expect(result.reason).toContain("Claude and GPT models: Weekly Limit is at 2%");
    expect(result.reason).toContain("Gemini Models: Weekly Limit is at 4%");
    expect(result.reason).toContain(`first reset ${formatLocalDateTime(RESET_EARLY)}`);
  });
});

describe("isengard fix: analysis fix-up model switch and fallback", () => {
  it("switches analysis fix-up to second model and falls back to fresh session on refusal", async () => {
    writeConfig({
      sandbox: "bwrap",
      retro: false,
      analysis: { commands: ["test -f analysis-pass"] },
      providers: [{ name: "antigravity" }],
    });
    let claudeLow = false;
    const builtModels: string[] = [];
    const calls: BuiltCall[] = [];
    const logs: string[] = [];

    const result = await fix({
      ...baseFixOptions(),
      note: NOTE,
      readQuota: () => (claudeLow ? agyQuota(0.85, 0.03) : agyQuota(0.85, 0.85)),
      log: (line) => logs.push(line),
      agent: (_role, settings: AgentSettings) => {
        builtModels.push(settings.model);
        if (builtModels.length === 1) {
          claudeLow = true;
          return scriptedAgyAgent(
            settings.model,
            [{ shell: COMMIT_FIX, lines: agyOkLines("conv-fix-main", FIX_REPORT) }],
            calls,
          );
        }
        return scriptedAgyAgent(
          settings.model,
          [
            { lines: agyErrorLines("cannot resume across models"), exitCode: 1 },
            {
              shell:
                "printf 'ok\\n' > analysis-pass && git add analysis-pass && git commit -qm 'fix analysis'",
              lines: agyOkLines("conv-fix-analysis-fresh", "fixed analysis"),
            },
          ],
          calls,
        );
      },
    });

    expect(result.outcome).toBe("fixed");
    expect(builtModels).toEqual(["claude-opus-5-5-medium", "gemini-4-neon-high"]);
    expect(calls.map((c) => [c.model, c.resumeSession])).toEqual([
      ["claude-opus-5-5-medium", undefined],
      ["gemini-4-neon-high", "conv-fix-main"],
      ["gemini-4-neon-high", undefined],
    ]);
    expect(calls.at(2)?.prompt).toContain("The analyzer refused the change.");
    expect(logs.join("\n")).toContain(
      "The fixer runs on gemini-4-neon-high instead of claude-opus-5-5-medium",
    );
    const analysisRec = readRecords().find(
      (r): r is RunRecord => r.kind === "run" && r.analysisFixUp === true,
    );
    expect(analysisRec).toMatchObject({
      model: "gemini-4-neon-high",
      start: "fresh",
      agentSession: "conv-fix-analysis-fresh",
      switchedFrom: { model: "claude-opus-5-5-medium" },
    });
    expect(analysisRec?.startReason).toContain(
      "could not resume claude-opus-5-5-medium session with gemini-4-neon-high: cannot resume across models",
    );
  });
});

describe("isengard fix: analysis fix-up both-low failure and ignoreQuota", () => {
  it("fails cleanly when both models are low before analysis fix-up, and skips fix-up quota checks with ignoreQuota", async () => {
    writeConfig({
      sandbox: "bwrap",
      retro: false,
      analysis: { commands: ["test -f analysis-pass"] },
      providers: [{ name: "antigravity" }],
    });
    let bothLow = false;

    const failed = await fix({
      ...baseFixOptions(),
      note: NOTE,
      readQuota: () =>
        bothLow ? agyQuota(0.04, 0.02, RESET_LATE, RESET_EARLY) : agyQuota(0.85, 0.85),
      agent: (_role, settings: AgentSettings) => {
        bothLow = true;
        return scriptedAgyAgent(
          settings.model,
          [{ shell: COMMIT_FIX, lines: agyOkLines("conv-fix-main", FIX_REPORT) }],
          [],
        );
      },
    });
    expect(failed.outcome).toBe("not-fixed");
    expect(failed.reason).toContain("Claude and GPT models: Weekly Limit is at 2%");
    expect(failed.reason).toContain("Gemini Models: Weekly Limit is at 4%");

    const builtModels: string[] = [];
    const readQuota = vi.fn(() => agyQuota(0.01, 0.01));
    const ignored = await fix({
      ...baseFixOptions(),
      note: NOTE,
      ignoreQuota: true,
      readQuota,
      agent: (_role, settings: AgentSettings) => {
        builtModels.push(settings.model);
        const turn =
          builtModels.length === 1
            ? { shell: COMMIT_FIX, lines: agyOkLines("conv-ig", FIX_REPORT) }
            : {
                shell:
                  "printf 'ok\\n' > analysis-pass && git add analysis-pass && git commit -qm 'fix analysis'",
                lines: agyOkLines("conv-ig", "fixed"),
              };
        return scriptedAgyAgent(settings.model, [turn], []);
      },
    });
    expect(ignored.outcome).toBe("fixed");
    expect(readQuota).not.toHaveBeenCalled();
    expect(builtModels).toEqual(["claude-opus-5-5-medium", "claude-opus-5-5-medium"]);
  });
});

describe("isengard fix: clean wrapper reset when fresh fallback fails", () => {
  it("does not leak the refused resume's session id or stream error into a failing fresh attempt", async () => {
    await seedAskedFixer();
    const result = await answer({
      ...baseFixOptions(),
      text: "Use foo.",
      readQuota: () => agyQuota(0.85, 0.03),
      agent: (_role, settings: AgentSettings) =>
        scriptedAgyAgent(
          settings.model,
          [
            {
              lines: [
                JSON.stringify({ event: "init", conversation_id: "conv-refused-leak" }),
                ...agyErrorLines("AGY_ERROR: incompatible model for session"),
              ],
              exitCode: 1,
            },
            { lines: [], exitCode: 1 },
          ],
          [],
        ),
    });

    expect(result.resumed).toBe(true);
    const failedRec = readRecords()
      .filter((r): r is RunRecord => r.kind === "run")
      .at(-1);
    expect(failedRec).toMatchObject({
      model: "gemini-4-neon-high",
      outcome: "failed",
      start: "fresh",
      switchedFrom: { model: "claude-opus-5-5-medium" },
    });
    expect(failedRec?.agentSession).toBeUndefined();
    expect(failedRec?.failure?.message).not.toContain("incompatible model for session");
    expect(failedRec?.startReason).toContain("incompatible model for session");
  });
});
