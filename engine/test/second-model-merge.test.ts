import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { warnAssignedFixerQuotas } from "../src/adapters/assigned-fixer-advisory.ts";
import { fixerAdvisoryForProvider, withFixerAdvisories } from "../src/adapters/fixer-advisory.ts";
import { chooseMergerProvider } from "../src/adapters/merger-provider.ts";
import { resolveProviderSuggestion } from "../src/adapters/provider-suggestion.ts";
import { answer } from "../src/answer.ts";
import { antigravity } from "../src/antigravity.ts";
import { loadConfig } from "../src/config.ts";
import { formatLocalDateTime } from "../src/core/quota.ts";
import { merge } from "../src/merge.ts";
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
const NOW = new Date("2026-12-15T15:00:00.000Z");
const RESET_EARLY = "2026-12-15T17:30:00.000Z";
const RESET_LATE = "2026-12-15T20:00:00.000Z";
const quiet = (): void => undefined;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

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

function simpleQuota(provider: string, remaining: number, resetsAt = RESET_LATE): ProviderQuota {
  return {
    provider,
    limits: [{ label: "5-hour", remaining, resetsAt, readAt: NOW.toISOString() }],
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
    commentOnPullRequest: () => Promise.resolve(),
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

function pushTicketBranch(extraFile?: { name: string; content: string }): void {
  git(dir, "checkout", "-q", "-b", BRANCH);
  writeFileSync(
    join(dir, TICKET),
    "# 01: First\n\n**What to build:** a\n\n**Blocked by:** None\n\n**Status:** done\n",
  );
  writeFileSync(join(dir, extraFile?.name ?? "shared.txt"), extraFile?.content ?? "from-branch\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "branch work");
  git(dir, "push", "-q", "origin", BRANCH);
  git(dir, "checkout", "-q", "main");
  git(dir, "branch", "-q", "-D", BRANCH);
}

function advanceMain(file: string, content: string): void {
  writeFileSync(join(dir, file), content);
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", `main updates ${file}`);
  git(dir, "push", "-q", "origin", "main");
}

const RESOLVE_CONFLICT = [
  "(git merge --no-edit origin/main || true)",
  "printf 'resolved\\n' > shared.txt",
  "git add shared.txt",
  "git commit -qm 'resolve conflict'",
].join(" && ");

const ASK_MERGER_QUESTION = [
  `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** needs-info/' ${TICKET}`,
  `printf '\\n## Questions\\n\\n### Question 1\\n\\n- **What**: Resolve how?\\n- **Why**: Conflict.\\n- **Options**: A or B.\\n' >> ${TICKET}`,
  `git add ${TICKET} && git commit -qm 'merger asks'`,
].join(" && ");

const RESTORE_AND_RESOLVE = [
  RESOLVE_CONFLICT,
  `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** done/' ${TICKET}`,
  `git add ${TICKET} && git commit -qm 'restore status'`,
].join(" && ");

beforeEach(() => {
  streamSeq = 0;
  remote = mkdtempSync(join(tmpdir(), "isengard-sm-merge-remote-"));
  dir = mkdtempSync(join(tmpdir(), "isengard-sm-merge-"));
  scratch = mkdtempSync(join(tmpdir(), "isengard-sm-merge-scratch-"));
  home = mkdtempSync(join(tmpdir(), "isengard-sm-merge-home-"));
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
  writeFileSync(join(dir, "shared.txt"), "initial\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
  git(dir, "push", "-q", "-u", "origin", "main");
});

afterEach(() => {
  delete process.env.ISENGARD_HOME;
  rmSync(dir, { recursive: true, force: true });
  rmSync(remote, { recursive: true, force: true });
  rmSync(scratch, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

describe("resolveProviderSuggestion: Antigravity second model with reserves", () => {
  it("keeps Antigravity available while either model of the starting role has enough quota", () => {
    writeConfig({
      sandbox: "bwrap",
      providers: [{ name: "claude-code", reserve: true }, { name: "antigravity" }],
    });
    const claudeLow = resolveProviderSuggestion({
      cwd: dir,
      config: loadConfig(dir),
      quotas: [simpleQuota("claude-code", 0.9), agyQuota(0.8, 0.03)],
      now: NOW,
      providerRefusal: () => undefined,
      codexHold: () => undefined,
    });
    expect(claudeLow).toEqual({ providers: ["antigravity"] });

    writeConfig({
      sandbox: "bwrap",
      providers: [
        { name: "claude-code", reserve: true },
        { name: "antigravity", agents: { implementer: { model: "gemini-4-neon-high" } } },
      ],
    });
    const geminiLow = resolveProviderSuggestion({
      cwd: dir,
      config: loadConfig(dir),
      quotas: [simpleQuota("claude-code", 0.9), agyQuota(0.04, 0.7)],
      now: NOW,
      providerRefusal: () => undefined,
      codexHold: () => undefined,
    });
    expect(geminiLow).toEqual({ providers: ["antigravity"] });
  });

  it("suggests the reserve provider with both reasons only when both Antigravity models are low", () => {
    writeConfig({
      sandbox: "bwrap",
      providers: [{ name: "claude-code", reserve: true }, { name: "antigravity" }],
    });
    const suggested = resolveProviderSuggestion({
      cwd: dir,
      config: loadConfig(dir),
      quotas: [simpleQuota("claude-code", 0.9), agyQuota(0.04, 0.03, RESET_LATE, RESET_EARLY)],
      now: NOW,
      providerRefusal: () => undefined,
      codexHold: () => undefined,
    });
    expect(suggested.providers).toEqual(["claude-code"]);
    expect(suggested.reason).toContain("Suggesting reserve:");
    expect(suggested.reason).toContain("Claude and GPT models: Weekly Limit is at 3%");
    expect(suggested.reason).toContain("Gemini Models: Weekly Limit is at 4%");
    expect(suggested.reason).toContain(`first reset ${formatLocalDateTime(RESET_EARLY)}`);
  });
});

describe("chooseMergerProvider: Antigravity second model", () => {
  it("tries both Antigravity merger models before moving to another provider", async () => {
    writeConfig({
      sandbox: "bwrap",
      providers: [{ name: "antigravity" }, { name: "claude-code" }],
    });
    const choice = await chooseMergerProvider({
      cwd: dir,
      config: loadConfig(dir),
      now: NOW,
      providerRefusal: () => undefined,
      codexHold: () => undefined,
      readQuota: (provider) =>
        provider === "antigravity" ? agyQuota(0.7, 0.02) : simpleQuota(provider, 0.9),
    });
    expect(choice.provider).toBe("antigravity");
    expect(choice.line).toContain("next in turn");
  });

  it("moves to the next provider or reports both reasons and first reset when both models are low", async () => {
    writeConfig({
      sandbox: "bwrap",
      providers: [{ name: "antigravity" }, { name: "claude-code" }],
    });
    const moved = await chooseMergerProvider({
      cwd: dir,
      config: loadConfig(dir),
      now: NOW,
      providerRefusal: () => undefined,
      codexHold: () => undefined,
      readQuota: (provider) =>
        provider === "antigravity"
          ? agyQuota(0.04, 0.02, RESET_LATE, RESET_EARLY)
          : simpleQuota(provider, 0.9),
    });
    expect(moved.provider).toBe("claude-code");
    expect(moved.line).toContain("Claude and GPT models: Weekly Limit is at 2%");
    expect(moved.line).toContain("Gemini Models: Weekly Limit is at 4%");

    await expect(
      chooseMergerProvider({
        cwd: dir,
        config: loadConfig(dir),
        now: NOW,
        providerRefusal: () => undefined,
        codexHold: () => undefined,
        readQuota: (provider) =>
          provider === "antigravity"
            ? agyQuota(0.04, 0.02, RESET_LATE, RESET_EARLY)
            : simpleQuota(provider, 0.01, RESET_LATE),
      }),
    ).rejects.toThrow(
      new RegExp(
        `Claude and GPT models: Weekly Limit is at 2%.*Gemini Models: Weekly Limit is at 4%.*first reset is ${formatLocalDateTime(RESET_EARLY)}`,
      ),
    );
  });
});

describe("fixer quota advisories: Antigravity second model", () => {
  it("emits an advisory for Antigravity only when both fixer models are low", async () => {
    writeConfig({
      sandbox: "bwrap",
      providers: [{ name: "antigravity" }],
    });
    const config = loadConfig(dir);
    const claudeOnlyLow = agyQuota(0.8, 0.04, RESET_LATE, RESET_EARLY);
    const bothLow = agyQuota(0.05, 0.02, RESET_EARLY, RESET_LATE);

    expect(
      fixerAdvisoryForProvider({ config, provider: "antigravity", quota: claudeOnlyLow, now: NOW }),
    ).toBeUndefined();
    expect(withFixerAdvisories([claudeOnlyLow], config, NOW).at(0)?.fixerAdvisory).toBeUndefined();

    const advisory = fixerAdvisoryForProvider({
      config,
      provider: "antigravity",
      quota: bothLow,
      now: NOW,
    });
    expect(advisory).toEqual({
      model: "gemini-4-neon-high",
      limit: "Gemini Models: Weekly Limit",
      remainingPercent: 5,
    });

    const singleLogs: string[] = [];
    await warnAssignedFixerQuotas({
      config,
      providers: ["antigravity"],
      readQuota: () => claudeOnlyLow,
      now: () => NOW,
      log: (line) => singleLogs.push(line),
    });
    expect(singleLogs).toEqual([]);

    const bothLogs: string[] = [];
    await warnAssignedFixerQuotas({
      config,
      providers: ["antigravity"],
      readQuota: () => bothLow,
      now: () => NOW,
      log: (line) => bothLogs.push(line),
    });
    expect(bothLogs).toHaveLength(1);
    expect(bothLogs.at(0)).toContain("Low fixer quota for antigravity (gemini-4-neon-high)");
  });
});

function baseMergeOptions() {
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

async function seedAskedMerger(): Promise<void> {
  writeConfig({ sandbox: "bwrap", retro: false, providers: [{ name: "antigravity" }] });
  pushTicketBranch();
  advanceMain("shared.txt", "from-main\n");
  const first = await merge({
    ...baseMergeOptions(),
    readQuota: () => agyQuota(0.85, 0.85),
    agent: (_role, settings: AgentSettings) =>
      scriptedAgyAgent(
        settings.model,
        [{ shell: ASK_MERGER_QUESTION, lines: agyOkLines("conv-merger-ask", "asked") }],
        [],
      ),
  });
  expect(first.outcome).toBe("asked");
}

describe("isengard merge: model switching Claude->Gemini up front", () => {
  it("switches Claude->Gemini up front, logs the switch, records switchedFrom, and keeps retro on the same agent", async () => {
    writeConfig({ sandbox: "bwrap", providers: [{ name: "antigravity" }] });
    pushTicketBranch();
    advanceMain("shared.txt", "from-main\n");
    const builtModels: string[] = [];
    const calls: BuiltCall[] = [];
    const logs: string[] = [];

    const result = await merge({
      ...baseMergeOptions(),
      readQuota: () => agyQuota(0.85, 0.03),
      log: (line) => logs.push(line),
      agent: (_role, settings: AgentSettings) => {
        builtModels.push(settings.model);
        return scriptedAgyAgent(
          settings.model,
          [
            { shell: RESOLVE_CONFLICT, lines: agyOkLines("conv-m1", "merged") },
            { lines: agyOkLines("conv-m1", NO_FINDINGS) },
          ],
          calls,
        );
      },
    });

    expect(result.outcome).toBe("look-again");
    expect(builtModels).toEqual(["gemini-4-neon-high"]);
    expect(calls.map((c) => [c.model, c.resumeSession])).toEqual([
      ["gemini-4-neon-high", undefined],
      ["gemini-4-neon-high", "conv-m1"],
    ]);
    expect(logs.join("\n")).toContain(
      `The merger runs on gemini-4-neon-high instead of claude-opus-5-5-medium: antigravity's Claude and GPT models: Weekly Limit is at 3% (minimum 10%), resets ${formatLocalDateTime(RESET_EARLY)}.`,
    );
    const runRec = readRecords().find((r): r is RunRecord => r.kind === "run");
    expect(runRec?.model).toBe("gemini-4-neon-high");
    expect(runRec?.switchedFrom).toEqual({
      model: "claude-opus-5-5-medium",
      reason: `antigravity's Claude and GPT models: Weekly Limit is at 3% (minimum 10%), resets ${formatLocalDateTime(RESET_EARLY)}`,
    });
  });
});

describe("isengard merge: model switching Gemini->Claude and both-low refusal", () => {
  it("switches Gemini->Claude up front and refuses with combined reasons when both models are low", async () => {
    writeConfig({
      sandbox: "bwrap",
      retro: false,
      providers: [{ name: "antigravity", agents: { merger: { model: "gemini-4-neon-high" } } }],
    });
    pushTicketBranch();
    advanceMain("shared.txt", "from-main\n");

    await expect(
      merge({
        ...baseMergeOptions(),
        readQuota: () => agyQuota(0.04, 0.02, RESET_LATE, RESET_EARLY),
      }),
    ).rejects.toThrow(
      new RegExp(
        `Gemini Models: Weekly Limit is at 4%.*Claude and GPT models: Weekly Limit is at 2%.*first reset ${formatLocalDateTime(RESET_EARLY)}`,
      ),
    );

    const builtModels: string[] = [];
    const result = await merge({
      ...baseMergeOptions(),
      readQuota: () => agyQuota(0.04, 0.75),
      agent: (_role, settings: AgentSettings) => {
        builtModels.push(settings.model);
        return scriptedAgyAgent(
          settings.model,
          [{ shell: RESOLVE_CONFLICT, lines: agyOkLines("conv-m2", "merged") }],
          [],
        );
      },
    });
    expect(result.outcome).toBe("look-again");
    expect(builtModels).toEqual(["claude-opus-5-5-medium"]);
    expect(readRecords().find((r): r is RunRecord => r.kind === "run")?.switchedFrom?.model).toBe(
      "gemini-4-neon-high",
    );
  });
});

describe("isengard merge: late merger switch after a clean Git merge fails check", () => {
  it("switches on late merger after a clean Git merge fails check", async () => {
    writeConfig({
      sandbox: "bwrap",
      retro: false,
      check: ["test ! -f branch-only.txt || test -f fixed.txt"],
      providers: [{ name: "antigravity" }],
    });
    pushTicketBranch({ name: "branch-only.txt", content: "b\n" });
    advanceMain("other.txt", "from-main\n");
    const builtModels: string[] = [];
    const logs: string[] = [];

    const result = await merge({
      ...baseMergeOptions(),
      readQuota: () => agyQuota(0.8, 0.03),
      log: (line) => logs.push(line),
      agent: (_role, settings: AgentSettings) => {
        builtModels.push(settings.model);
        return scriptedAgyAgent(
          settings.model,
          [
            {
              shell: "printf 'ok\\n' > fixed.txt && git add fixed.txt && git commit -qm fix",
              lines: agyOkLines("conv-late", "fixed"),
            },
          ],
          [],
        );
      },
    });

    expect(result.outcome).toBe("look-again");
    expect(builtModels).toEqual(["gemini-4-neon-high"]);
    expect(logs.join("\n")).toContain(
      "The merger runs on gemini-4-neon-high instead of claude-opus-5-5-medium",
    );
    expect(readRecords().find((r): r is RunRecord => r.kind === "run")?.switchedFrom?.model).toBe(
      "claude-opus-5-5-medium",
    );
  });
});

describe("isengard merge: check fix-up model switch and session-resume refusal", () => {
  it("switches on merger check fix-up and falls back to fresh session with clean wrappers when Antigravity refuses", async () => {
    writeConfig({
      sandbox: "bwrap",
      retro: false,
      check: ["test ! -f broken.txt || test -f fixed.txt"],
      providers: [{ name: "antigravity" }],
    });
    pushTicketBranch();
    advanceMain("shared.txt", "from-main\n");
    let claudeLow = false;
    const builtModels: string[] = [];
    const calls: BuiltCall[] = [];

    const result = await merge({
      ...baseMergeOptions(),
      readQuota: () => (claudeLow ? agyQuota(0.85, 0.02) : agyQuota(0.85, 0.85)),
      agent: (_role, settings: AgentSettings) => {
        builtModels.push(settings.model);
        if (builtModels.length === 1) {
          claudeLow = true;
          return scriptedAgyAgent(
            settings.model,
            [
              {
                shell: `${RESOLVE_CONFLICT} && printf 'bad\\n' > broken.txt && git add broken.txt && git commit -qm break`,
                lines: agyOkLines("conv-conflict", "resolved"),
              },
            ],
            calls,
          );
        }
        return scriptedAgyAgent(
          settings.model,
          [
            {
              lines: [
                JSON.stringify({ event: "init", conversation_id: "conv-stale" }),
                ...agyErrorLines("incompatible model for session"),
              ],
              exitCode: 1,
            },
            {
              shell: "printf 'ok\\n' > fixed.txt && git add fixed.txt && git commit -qm fix",
              lines: agyOkLines("conv-fresh-fixup", "fixed check"),
            },
          ],
          calls,
        );
      },
    });

    expect(result.outcome).toBe("look-again");
    expect(builtModels).toEqual(["claude-opus-5-5-medium", "gemini-4-neon-high"]);
    expect(calls.map((c) => [c.model, c.resumeSession])).toEqual([
      ["claude-opus-5-5-medium", undefined],
      ["gemini-4-neon-high", "conv-conflict"],
      ["gemini-4-neon-high", undefined],
    ]);
    const fixUpRec = readRecords().find(
      (r): r is RunRecord => r.kind === "run" && r.checkFixUp === true,
    );
    expect(fixUpRec).toMatchObject({
      model: "gemini-4-neon-high",
      start: "fresh",
      agentSession: "conv-fresh-fixup",
      switchedFrom: { model: "claude-opus-5-5-medium" },
    });
    expect(fixUpRec?.startReason).toContain(
      "could not resume claude-opus-5-5-medium session with gemini-4-neon-high: incompatible model for session",
    );
  });
});

describe("isengard merge: answering a merger Question with model switch", () => {
  it("switches via answer() without re-checking quota and falls back to fresh session on refusal", async () => {
    await seedAskedMerger();
    const builtModels: string[] = [];
    const calls: BuiltCall[] = [];
    const logs: string[] = [];
    const readQuota = vi.fn(() => agyQuota(0.85, 0.03));

    const answered = await answer({
      ...baseMergeOptions(),
      text: "Keep both changes.",
      readQuota,
      log: (line) => logs.push(line),
      agent: (_role, settings: AgentSettings) => {
        builtModels.push(settings.model);
        return scriptedAgyAgent(
          settings.model,
          [
            { lines: agyErrorLines("cannot switch model on resume"), exitCode: 1 },
            { shell: RESTORE_AND_RESOLVE, lines: agyOkLines("conv-merger-fresh", "done") },
          ],
          calls,
        );
      },
    });

    expect(answered.resumed).toBe(true);
    expect(readQuota).toHaveBeenCalledTimes(1);
    expect(builtModels).toEqual(["gemini-4-neon-high"]);
    expect(calls.map((c) => [c.model, c.resumeSession])).toEqual([
      ["gemini-4-neon-high", "conv-merger-ask"],
      ["gemini-4-neon-high", undefined],
    ]);
    expect(logs.join("\n")).toContain(
      "The merger runs on gemini-4-neon-high instead of claude-opus-5-5-medium",
    );
    const resumedRec = readRecords()
      .filter((r): r is RunRecord => r.kind === "run")
      .at(-1);
    expect(resumedRec).toMatchObject({
      model: "gemini-4-neon-high",
      start: "fresh",
      agentSession: "conv-merger-fresh",
      switchedFrom: { model: "claude-opus-5-5-medium" },
    });
    expect(resumedRec?.startReason).toContain(
      "could not resume claude-opus-5-5-medium session with gemini-4-neon-high",
    );
  });
});

describe("isengard merge: aborted continuation after changing models", () => {
  it("stops when the agent throws AbortError before the caller's signal is aborted", async () => {
    await seedAskedMerger();
    await answer({ ...baseMergeOptions(), text: "Keep both changes.", noResume: true });
    const abort = new AbortController();
    const calls: BuiltCall[] = [];
    await merge({
      ...baseMergeOptions(),
      signal: abort.signal,
      readQuota: () => agyQuota(0.85, 0.03),
      agent: (_role, { model }) => {
        const agent = scriptedAgyAgent(model, [], calls);
        return {
          ...agent,
          buildPrintCommand: (options) => {
            const command = agent.buildPrintCommand(options);
            if (options.resumeSession) throw new DOMException("Agent stopped", "AbortError");
            return command;
          },
        };
      },
    });

    expect(abort.signal.aborted).toBe(false);
    expect(calls.map((c) => [c.model, c.resumeSession])).toEqual([
      ["gemini-4-neon-high", "conv-merger-ask"],
    ]);
    const resumedRec = readRecords()
      .filter((r): r is RunRecord => r.kind === "run")
      .at(-1);
    expect(resumedRec).toMatchObject({
      model: "gemini-4-neon-high",
      start: "resumed",
      outcome: "failed",
      failure: { kind: "stopped" },
    });
  });
});

describe("isengard merge: successful continuation without a session event", () => {
  it("keeps the session it continued on the second model", async () => {
    await seedAskedMerger();
    const calls: BuiltCall[] = [];
    const answered = await answer({
      ...baseMergeOptions(),
      text: "Keep both changes.",
      readQuota: () => agyQuota(0.85, 0.03),
      agent: (_role, settings: AgentSettings) =>
        scriptedAgyAgent(
          settings.model,
          [
            {
              shell: RESTORE_AND_RESOLVE,
              lines: agyOkLines("conv-merger-ask", "done").slice(1),
            },
          ],
          calls,
        ),
    });

    expect(answered.resumed).toBe(true);
    expect(calls.map((c) => [c.model, c.resumeSession])).toEqual([
      ["gemini-4-neon-high", "conv-merger-ask"],
    ]);
    const resumedRec = readRecords()
      .filter((r): r is RunRecord => r.kind === "run")
      .at(-1);
    expect(resumedRec).toMatchObject({
      model: "gemini-4-neon-high",
      start: "resumed",
      agentSession: "conv-merger-ask",
      outcome: "committed",
    });
  });
});

it.each([
  { check: false, stops: false },
  { check: true, stops: false },
  { check: false, stops: true },
  { check: true, stops: true },
])(
  "restarts the merger once from its starting commit (check=$check, second limit=$stops)",
  async ({ check, stops }) => {
    writeConfig({
      sandbox: "bwrap",
      retro: false,
      providers: [{ name: "antigravity" }],
      ...(check ? { check: ["test ! -f branch-only.txt || test -f fixed.txt"] } : {}),
    });
    pushTicketBranch(check ? { name: "branch-only.txt", content: "b\n" } : undefined);
    advanceMain(check ? "other.txt" : "shared.txt", "from-main\n");
    const originHead = git(dir, "rev-parse", `origin/${BRANCH}`);
    const calls: BuiltCall[] = [];
    const limit = agyErrorLines("5-hour usage limit reached. Resets in 1h.");
    const repair = check
      ? "test -f branch-only.txt && test -f other.txt && touch fixed.txt && git add fixed.txt && git commit -qm fixed"
      : RESOLVE_CONFLICT;
    const result = await merge({
      ...baseMergeOptions(),
      readQuota: () => agyQuota(0.9, 0.9),
      agent: (_role, { model }) =>
        scriptedAgyAgent(
          model,
          [
            calls.length === 0
              ? {
                  shell:
                    "(touch partial && git add partial && git commit -qm partial && touch dirty) || exit 2",
                  lines: limit,
                  exitCode: 1,
                }
              : {
                  shell: `(test ! -e partial && test ! -e dirty && ${repair}) || exit 2`,
                  lines: stops ? limit : agyOkLines("second", "fixed"),
                  exitCode: stops ? 1 : 0,
                },
          ],
          calls,
        ),
    });
    expect(calls.map((call) => [call.model, call.resumeSession])).toEqual([
      ["claude-opus-5-5-medium", undefined],
      ["gemini-4-neon-high", undefined],
    ]);
    expect(result.outcome).toBe(stops ? "not-merged" : "look-again");
    expect(git(dir, "log", "--format=%s", `${originHead}..${BRANCH}`)).not.toContain("partial");
    if (stops) expect(git(dir, "rev-parse", BRANCH)).toBe(originHead);
    const records = readRecords().filter((record) => record.kind === "run");
    expect(records.at(0)).toMatchObject({
      outcome: "failed",
      failure: { kind: "limit-reached" },
      retro: { reason: "limit reached" },
    });
    expect(records.at(1)).toMatchObject({
      model: "gemini-4-neon-high",
      switchedFrom: { model: "claude-opus-5-5-medium" },
      ...(stops ? { outcome: "failed", failure: { kind: "limit-reached" } } : {}),
    });
  },
);

describe("isengard merge: holding both-low answer and run() resume limit handling", () => {
  it("does not fall back when a model-changed merger resume hits a limit, and holds answer when both models are low", async () => {
    await seedAskedMerger();
    const holdLogs: string[] = [];
    const held = await answer({
      ...baseMergeOptions(),
      text: "Keep both.",
      readQuota: () => agyQuota(0.02, 0.03, RESET_LATE, RESET_EARLY),
      log: (line) => holdLogs.push(line),
    });
    expect(held.resumed).toBe(false);
    expect(holdLogs.join("\n")).toContain("Claude and GPT models: Weekly Limit is at 3%");
    expect(holdLogs.join("\n")).toContain("Gemini Models: Weekly Limit is at 2%");

    const calls: BuiltCall[] = [];
    const readQuota = vi.fn(() => agyQuota(0.85, 0.03));
    await run({
      ...baseMergeOptions(),
      dryRun: false,
      readQuota,
      agent: (_role, settings: AgentSettings) =>
        scriptedAgyAgent(
          settings.model,
          [
            {
              lines: agyErrorLines(
                'AGY_ERROR: {"status":"RESOURCE_EXHAUSTED","error_code":429,"message":"5-hour limit reached. Resets in 1h."}',
              ),
              exitCode: 1,
            },
          ],
          calls,
        ),
    });

    expect(readQuota).toHaveBeenCalledTimes(2);
    expect(calls.map((c) => [c.model, c.resumeSession])).toEqual([
      ["gemini-4-neon-high", "conv-merger-ask"],
    ]);
    const failedRec = readRecords()
      .filter((r): r is RunRecord => r.kind === "run")
      .at(-1);
    expect(failedRec).toMatchObject({
      model: "gemini-4-neon-high",
      outcome: "failed",
      start: "resumed",
      failure: { kind: "limit-reached" },
      switchedFrom: { model: "claude-opus-5-5-medium" },
    });
  });
});
