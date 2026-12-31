import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { antigravity } from "../src/antigravity.ts";
import { formatLocalDateTime, formatModelSwitchLine } from "../src/core/quota.ts";
import { plan } from "../src/plan.ts";
import type { OpenPullRequest, Publisher, PullRequestRequest } from "../src/publisher.ts";
import type { ProviderQuota } from "../src/quota.ts";
import { RECORDS_DIR, RECORDS_FILE, type RunRecord, type TicketRecord } from "../src/records.ts";
import type { AgentSettings } from "../src/roles.ts";
import { run, type RunOptions } from "../src/session.ts";

let dir: string;
let remote: string;
let scratch: string;
let home: string;
let streamSeq = 0;

const T1 = ".scratch/f/issues/01-a.md";
const B1 = "sandcastle/f/01-a";
const SPEC = ".scratch/f/spec.md";
const NOW = new Date("2026-12-15T15:00:00.000Z");
const RESET_EARLY = "2026-12-15T17:30:00.000Z";
const RESET_LATE = "2026-12-15T20:00:00.000Z";
const AFTER_EARLY = new Date("2026-12-15T18:00:00.000Z");
const quiet = (): void => undefined;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const markDone = (path: string) =>
  `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** done/' ${path} && git add -A && git commit -qm work`;

const PLANNER_SCRIPT = [
  "mkdir -p .scratch/f/issues",
  "printf '# First\\n\\n**Blocked by:** None\\n\\n**Status:** ready-for-agent\\n' > .scratch/f/issues/01-first.md",
  "perl -pi -e 's/ready-for-planner/planned/' .scratch/f/spec.md",
  "git add -A && git commit -qm plan",
].join(" && ");

const VALID_REPORT = `<review-report>${JSON.stringify({
  verdict: "ready",
  requirements: [{ criterion: "Works", checked: true, how: "Ran tests" }],
  triedOn: "fixture",
  fixed: [],
  privateDetails: "none",
})}</review-report>`;

const VALID_RETRO = `<retro>${JSON.stringify({ findings: [], failedCommands: [] })}</retro>`;

function agyLines(sessionId: string, text: string): string[] {
  return [
    JSON.stringify({ event: "init", conversation_id: sessionId }),
    JSON.stringify({
      event: "step_update",
      step_update: { step_type: "agent_response", state: "DONE", text_delta: text },
    }),
    JSON.stringify({ event: "result", result: { status: "SUCCESS", response: text } }),
  ];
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
  readonly text?: string;
}

interface CommandCall {
  readonly model: string;
  readonly resumeSession: string | undefined;
  readonly prompt: string;
}

function scriptedAgyAgent(
  model: string,
  sessionId: string,
  turns: readonly TurnSpec[],
  calls?: CommandCall[],
): AgentProvider {
  const queue = [...turns];
  const base = antigravity(model);
  return {
    ...base,
    env: {},
    captureSessions: false,
    sessionStorage: stubSessionStorage(),
    buildPrintCommand: ({ prompt, resumeSession }) => {
      calls?.push({ model, resumeSession, prompt });
      const turn = queue.shift() ?? { text: VALID_RETRO };
      const file = join(scratch, `stream-${String(streamSeq++)}`);
      writeFileSync(file, `${agyLines(sessionId, turn.text ?? "ok").join("\n")}\n`);
      const parts = [turn.shell, `cat "${file}"`].filter(Boolean).join("; ");
      return { command: `sh -c '${parts.replaceAll("'", "'\\''")}'` };
    },
  };
}

function agyQuota(
  geminiRemaining: number,
  claudeRemaining: number,
  geminiReset: string | null = RESET_EARLY,
  claudeReset: string | null = RESET_LATE,
  readAt = "2026-12-15T14:50:00.000Z",
): ProviderQuota {
  return {
    provider: "antigravity",
    limits: [
      {
        label: "Gemini Models: Five Hour Limit Remaining",
        group: "Gemini Models",
        remaining: geminiRemaining,
        resetsAt: geminiReset,
        readAt,
      },
      {
        label: "Claude and GPT models: Five Hour Limit Remaining",
        group: "Claude and GPT models",
        remaining: claudeRemaining,
        resetsAt: claudeReset,
        readAt,
      },
    ],
  };
}

function fakePublisher(
  findPr: () => Promise<OpenPullRequest | null> = () => Promise.resolve(null),
) {
  const requests: PullRequestRequest[] = [];
  const publisher: Publisher = {
    openPullRequest(request) {
      requests.push(request);
      git(request.cwd, "push", "-u", "origin", request.branch);
      return Promise.resolve(`https://example.test/pull/${String(requests.length)}`);
    },
    findOpenPullRequest: findPr,
    mergePullRequest: () => Promise.resolve(),
    markPullRequestReady: () => Promise.resolve(),
    readReviewComments: () =>
      Promise.resolve({ account: "dev", threads: [], reviews: [], comments: [] }),
    convertToDraft: () => Promise.resolve(),
    commentOnPullRequest: () => Promise.resolve(),
    readPullRequestBody: () => Promise.resolve(""),
    updatePullRequestBody: () => Promise.resolve(),
    readEarlierChecks: () => Promise.resolve([]),
    readVisibility: () => Promise.resolve("public"),
  };
  return { requests, publisher };
}

function writeConfig(config: unknown): void {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify(config));
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "config");
  git(dir, "push", "-q", "origin", "main");
}

function setupTicketRepo(): void {
  mkdirSync(join(dir, ".scratch/f/issues"), { recursive: true });
  writeFileSync(join(dir, SPEC), "# Feature f\n\n**Status:** planned\n");
  writeFileSync(join(dir, T1), "# First\n\n**Blocked by:** None\n\n**Status:** ready-for-agent\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
  git(dir, "push", "-q", "-u", "origin", "main");
}

function setupPlanRepo(): void {
  mkdirSync(join(dir, ".scratch/f"), { recursive: true });
  writeFileSync(join(dir, SPEC), "# Feature f\n\n**Status:** ready-for-planner\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "spec");
  git(dir, "push", "-q", "-u", "origin", "main");
}

function readRecords(): (RunRecord | TicketRecord)[] {
  const path = join(dir, RECORDS_DIR, RECORDS_FILE);
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as RunRecord | TicketRecord);
}

const runRecords = (): RunRecord[] => readRecords().filter((r): r is RunRecord => r.kind === "run");
const ticketRecords = (): TicketRecord[] =>
  readRecords().filter((r): r is TicketRecord => r.kind === "ticket");

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-sm-run-"));
  remote = mkdtempSync(join(tmpdir(), "isengard-sm-run-remote-"));
  scratch = mkdtempSync(join(tmpdir(), "isengard-sm-run-scratch-"));
  home = mkdtempSync(join(tmpdir(), "isengard-sm-run-home-"));
  process.env.ISENGARD_HOME = home;
  git(remote, "init", "--bare", "-b", "main");
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "Test");
  git(dir, "remote", "add", "origin", remote);
});

afterEach(() => {
  for (const d of [dir, remote, scratch, home]) rmSync(d, { recursive: true, force: true });
});

describe("isengard plan: switching to second model (Claude to Gemini)", () => {
  it("switches planner from Claude to Gemini when Claude quota is low, logs switch, and records switchedFrom", async () => {
    setupPlanRepo();
    writeConfig({ retro: false, providers: [{ name: "antigravity" }] });
    const { publisher } = fakePublisher();
    const built: { role: string; model: string }[] = [];
    const logs: string[] = [];

    const result = await plan({
      cwd: dir,
      feature: "f",
      providerRefusal: () => undefined,
      now: () => NOW,
      readQuota: () => agyQuota(0.8, 0.03),
      log: (line) => {
        logs.push(line);
      },
      warn: quiet,
      sandbox: noSandbox(),
      publisher,
      agent: (role, settings: AgentSettings) => {
        built.push({ role, model: settings.model });
        return scriptedAgyAgent(settings.model, `conv-${role}`, [
          { shell: role === "planner" ? PLANNER_SCRIPT : "true" },
        ]);
      },
    });

    expect(result.outcome).toBe("done");
    expect(built).toEqual([
      { role: "planner", model: "gemini-4-neon-high" },
      { role: "reviewer", model: "gemini-4-neon-high" },
    ]);
    const expectedReason = `antigravity's Claude and GPT models: Five Hour Limit Remaining is at 3% (minimum 10%), resets ${formatLocalDateTime(RESET_LATE)}`;
    expect(logs).toContain(
      formatModelSwitchLine("planner", "gemini-4-neon-high", {
        model: "claude-opus-5-5-medium",
        reason: expectedReason,
      }),
    );
    expect(
      runRecords().map((r) => ({ role: r.role, model: r.model, switchedFrom: r.switchedFrom })),
    ).toEqual([
      {
        role: "planner",
        model: "gemini-4-neon-high",
        switchedFrom: { model: "claude-opus-5-5-medium", reason: expectedReason },
      },
      {
        role: "reviewer",
        model: "gemini-4-neon-high",
        switchedFrom: { model: "claude-sonnet-5-5-medium", reason: expectedReason },
      },
    ]);
  });
});

describe("isengard plan: switching Gemini to Claude and both-low refusal", () => {
  it("switches planner and reviewer from Gemini to Claude when Gemini quota is low", async () => {
    setupPlanRepo();
    writeConfig({
      retro: false,
      providers: [
        {
          name: "antigravity",
          agents: {
            planner: { model: "gemini-4-neon-high" },
            reviewer: { model: "gemini-4-neon-high" },
          },
        },
      ],
    });
    const { publisher } = fakePublisher();
    const built: { role: string; model: string }[] = [];
    const logs: string[] = [];

    const result = await plan({
      cwd: dir,
      feature: "f",
      providerRefusal: () => undefined,
      now: () => NOW,
      readQuota: () => agyQuota(0.04, 0.75),
      log: (line) => {
        logs.push(line);
      },
      warn: quiet,
      sandbox: noSandbox(),
      publisher,
      agent: (role, settings: AgentSettings) => {
        built.push({ role, model: settings.model });
        return scriptedAgyAgent(settings.model, `conv-${role}`, [
          { shell: role === "planner" ? PLANNER_SCRIPT : "true" },
        ]);
      },
    });

    expect(result.outcome).toBe("done");
    expect(built).toEqual([
      { role: "planner", model: "claude-opus-5-5-medium" },
      { role: "reviewer", model: "claude-sonnet-5-5-medium" },
    ]);
    expect(
      logs.some((l) =>
        l.startsWith("The planner runs on claude-opus-5-5-medium instead of gemini-4-neon-high:"),
      ),
    ).toBe(true);
    expect(
      logs.some((l) =>
        l.startsWith(
          "The reviewer runs on claude-sonnet-5-5-medium instead of gemini-4-neon-high:",
        ),
      ),
    ).toBe(true);
  });
});

describe("isengard plan: both quotas low", () => {
  it("refuses isengard plan with both reasons and the first known reset when both quotas are low", async () => {
    setupPlanRepo();
    writeConfig({ retro: false, providers: [{ name: "antigravity" }] });
    const { publisher } = fakePublisher();
    let agentCalled = false;

    const promise = plan({
      cwd: dir,
      feature: "f",
      providerRefusal: () => undefined,
      now: () => NOW,
      readQuota: () => agyQuota(0.02, 0.03, RESET_EARLY, RESET_LATE),
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher,
      agent: () => {
        agentCalled = true;
        throw new Error("should not build agent");
      },
    });

    await expect(promise).rejects.toThrow(
      /Claude and GPT models.*3%.*Gemini Models.*2%.*first reset/,
    );
    await expect(promise).rejects.toThrow(formatLocalDateTime(RESET_EARLY));
    expect(agentCalled).toBe(false);
  });
});

describe("isengard run: per-role switching", () => {
  it("runs implementer on usual model while reviewer switches, and runs named ticket on switched model", async () => {
    setupTicketRepo();
    writeConfig({ retro: false, providers: [{ name: "antigravity" }] });
    const { publisher } = fakePublisher();
    let claudeLow = false;
    const built: { role: string; model: string }[] = [];
    const logs: string[] = [];

    const result = await run({
      cwd: dir,
      dryRun: false,
      providerRefusal: () => undefined,
      now: () => NOW,
      readQuota: () => agyQuota(0.8, claudeLow ? 0.03 : 0.8),
      log: (line) => {
        logs.push(line);
      },
      warn: quiet,
      sandbox: noSandbox(),
      publisher,
      agent: (role, settings: AgentSettings) => {
        built.push({ role, model: settings.model });
        if (role === "implementer") {
          claudeLow = true;
          return scriptedAgyAgent(settings.model, "conv-impl", [{ shell: markDone(T1) }]);
        }
        return scriptedAgyAgent(settings.model, "conv-rev", [{ text: VALID_REPORT }]);
      },
    });

    expect(result.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(built).toEqual([
      { role: "implementer", model: "claude-sonnet-5-5-medium" },
      { role: "reviewer", model: "gemini-4-neon-high" },
    ]);
    expect(logs.some((l) => l.startsWith("The implementer runs on"))).toBe(false);
    expect(
      logs.some((l) =>
        l.startsWith(
          "The reviewer runs on gemini-4-neon-high instead of claude-sonnet-5-5-medium:",
        ),
      ),
    ).toBe(true);
    const runs = runRecords();
    expect(runs.at(0)?.switchedFrom).toBeUndefined();
    expect(runs.at(1)?.model).toBe("gemini-4-neon-high");
    expect(runs.at(1)?.switchedFrom?.model).toBe("claude-sonnet-5-5-medium");
  });
});

describe("isengard run: reset recovery and both-low pause", () => {
  it("returns a later role to its usual model after a reset", async () => {
    setupTicketRepo();
    writeConfig({ retro: false, providers: [{ name: "antigravity" }] });
    const { publisher } = fakePublisher();
    let clock = NOW;
    const built: { role: string; model: string }[] = [];

    const result = await run({
      cwd: dir,
      dryRun: false,
      ticket: "f/01",
      providerRefusal: () => undefined,
      now: () => clock,
      readQuota: () => agyQuota(0.8, 0.03, RESET_LATE, RESET_EARLY),
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher,
      agent: (role, settings: AgentSettings) => {
        built.push({ role, model: settings.model });
        if (role === "implementer") {
          clock = AFTER_EARLY;
          return scriptedAgyAgent(settings.model, "conv-impl", [{ shell: markDone(T1) }]);
        }
        return scriptedAgyAgent(settings.model, "conv-rev", [{ text: VALID_REPORT }]);
      },
    });

    expect(result.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(built).toEqual([
      { role: "implementer", model: "gemini-4-neon-high" },
      { role: "reviewer", model: "claude-sonnet-5-5-medium" },
    ]);
    expect(runRecords().at(0)?.switchedFrom?.model).toBe("claude-sonnet-5-5-medium");
    expect(runRecords().at(1)?.switchedFrom).toBeUndefined();
  });
});

describe("isengard run: both-low pause before a later role", () => {
  it("pauses before a later role when both quotas are low, recording both reasons and the first known reset", async () => {
    setupTicketRepo();
    writeConfig({ retro: false, providers: [{ name: "antigravity" }] });
    const { publisher } = fakePublisher();
    let bothLow = false;
    const built: { role: string; model: string }[] = [];

    const result = await run({
      cwd: dir,
      dryRun: false,
      providerRefusal: () => undefined,
      now: () => NOW,
      readQuota: () =>
        bothLow ? agyQuota(0.02, 0.04, RESET_EARLY, RESET_LATE) : agyQuota(0.8, 0.8),
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher,
      agent: (role, settings: AgentSettings) => {
        built.push({ role, model: settings.model });
        bothLow = true;
        return scriptedAgyAgent(settings.model, "conv-impl", [{ shell: markDone(T1) }]);
      },
    });

    expect(result.results.map((r) => r.outcome)).toEqual(["paused"]);
    expect(built).toEqual([{ role: "implementer", model: "claude-sonnet-5-5-medium" }]);
    const ticketRec = ticketRecords().at(-1);
    expect(ticketRec?.pause).toEqual({ role: "reviewer", provider: "antigravity" });
    expect(ticketRec?.lowLimit?.resetsAt).toBe(RESET_EARLY);
    expect(ticketRec?.lowLimit?.reason).toContain("Claude and GPT models");
    expect(ticketRec?.lowLimit?.reason).toContain("Gemini Models");
    expect(ticketRec?.lowLimit?.reason).toContain(
      `first reset ${formatLocalDateTime(RESET_EARLY)}`,
    );
  });
});

describe("isengard run: check fix-up switching", () => {
  it("switches a check fix-up to the second model when the usual model's quota drops", async () => {
    setupTicketRepo();
    writeConfig({
      retro: false,
      check: ["test -f checked.txt"],
      providers: [{ name: "antigravity" }],
    });
    const { publisher } = fakePublisher();
    let claudeLow = false;
    const built: { role: string; model: string }[] = [];
    const reviewerCalls: CommandCall[] = [];

    const result = await run({
      cwd: dir,
      dryRun: false,
      providerRefusal: () => undefined,
      now: () => NOW,
      readQuota: () => agyQuota(0.8, claudeLow ? 0.02 : 0.8),
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher,
      agent: (role, settings: AgentSettings) => {
        built.push({ role, model: settings.model });
        if (role === "implementer") {
          return scriptedAgyAgent(settings.model, "conv-impl", [{ shell: markDone(T1) }]);
        }
        if (!claudeLow) {
          claudeLow = true;
          return scriptedAgyAgent(
            settings.model,
            "conv-rev",
            [{ text: VALID_REPORT }],
            reviewerCalls,
          );
        }
        return scriptedAgyAgent(
          settings.model,
          "conv-rev",
          [
            {
              shell: "touch checked.txt && git add checked.txt && git commit -qm fix",
              text: VALID_REPORT,
            },
          ],
          reviewerCalls,
        );
      },
    });

    expect(result.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(built).toEqual([
      { role: "implementer", model: "claude-sonnet-5-5-medium" },
      { role: "reviewer", model: "claude-sonnet-5-5-medium" },
      { role: "reviewer", model: "gemini-4-neon-high" },
    ]);
    expect(reviewerCalls.at(1)?.resumeSession).toBe("conv-rev");
    const fixUpRun = runRecords().find((r) => r.checkFixUp === true);
    expect(fixUpRun?.model).toBe("gemini-4-neon-high");
    expect(fixUpRun?.switchedFrom?.model).toBe("claude-sonnet-5-5-medium");
  });
});

describe("isengard run: analysis fix-up switching", () => {
  it("switches an analysis fix-up to the second model when the usual model's quota drops", async () => {
    setupTicketRepo();
    writeConfig({
      retro: false,
      analysis: { commands: ["test -f analyzed.txt"] },
      providers: [{ name: "antigravity" }],
    });
    const { publisher } = fakePublisher();
    let claudeLow = false;
    const built: { role: string; model: string }[] = [];

    const result = await run({
      cwd: dir,
      dryRun: false,
      providerRefusal: () => undefined,
      now: () => NOW,
      readQuota: () => agyQuota(0.8, claudeLow ? 0.02 : 0.8),
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher,
      agent: (role, settings: AgentSettings) => {
        built.push({ role, model: settings.model });
        if (role === "implementer") {
          return scriptedAgyAgent(settings.model, "conv-impl", [{ shell: markDone(T1) }]);
        }
        if (!claudeLow) {
          claudeLow = true;
          return scriptedAgyAgent(settings.model, "conv-rev", [{ text: VALID_REPORT }]);
        }
        return scriptedAgyAgent(settings.model, "conv-rev", [
          {
            shell: "touch analyzed.txt && git add analyzed.txt && git commit -qm analyzed",
            text: VALID_REPORT,
          },
        ]);
      },
    });

    expect(result.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(built).toEqual([
      { role: "implementer", model: "claude-sonnet-5-5-medium" },
      { role: "reviewer", model: "claude-sonnet-5-5-medium" },
      { role: "reviewer", model: "gemini-4-neon-high" },
    ]);
    const fixUpRun = runRecords().find((r) => r.analysisFixUp === true);
    expect(fixUpRun?.model).toBe("gemini-4-neon-high");
    expect(fixUpRun?.switchedFrom?.model).toBe("claude-sonnet-5-5-medium");
  });
});

describe("isengard run: retro and review-report follow-ups", () => {
  it("keeps retro and review-report follow-ups on the switched model the role ran on", async () => {
    setupTicketRepo();
    writeConfig({ retro: true, providers: [{ name: "antigravity" }] });
    const { publisher } = fakePublisher();
    const reviewerCalls: CommandCall[] = [];

    const result = await run({
      cwd: dir,
      dryRun: false,
      providerRefusal: () => undefined,
      now: () => NOW,
      readQuota: () => agyQuota(0.8, 0.03),
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher,
      agent: (role, settings: AgentSettings) => {
        if (role === "implementer") {
          return scriptedAgyAgent(settings.model, "conv-impl", [
            { shell: markDone(T1), text: "done" },
            { text: VALID_RETRO },
          ]);
        }
        return scriptedAgyAgent(
          settings.model,
          "conv-rev",
          [
            { text: "Looks good without report tag." },
            { text: VALID_REPORT },
            { text: VALID_RETRO },
          ],
          reviewerCalls,
        );
      },
    });

    expect(result.results.map((r) => r.outcome)).toEqual(["done"]);
    // 1: initial review, 2: review-report follow-up, 3: retro — all on the switched model.
    expect(reviewerCalls.map((c) => c.model)).toEqual([
      "gemini-4-neon-high",
      "gemini-4-neon-high",
      "gemini-4-neon-high",
    ]);
    expect(reviewerCalls.map((c) => c.resumeSession)).toEqual([undefined, "conv-rev", "conv-rev"]);
    expect(runRecords().find((r) => r.role === "reviewer")?.retro.outcome).toBe("done");
  });
});

describe("isengard run: --ignore-quota and minQuotaPercent 0", () => {
  it.each([
    {
      label: "--ignore-quota",
      config: { retro: false, providers: [{ name: "antigravity" }] },
      ignoreQuota: true,
    },
    {
      label: "minQuotaPercent: 0",
      config: { retro: false, minQuotaPercent: 0, providers: [{ name: "antigravity" }] },
      ignoreQuota: false,
    },
  ])(
    "starts on the usual model without reading quota under $label",
    async ({ config, ignoreQuota }) => {
      setupTicketRepo();
      writeConfig(config);
      const { publisher } = fakePublisher();
      const built: string[] = [];
      const logs: string[] = [];

      const result = await run({
        cwd: dir,
        dryRun: false,
        ignoreQuota,
        providerRefusal: () => undefined,
        now: () => NOW,
        readQuota: () => {
          throw new Error("readQuota must not be called");
        },
        log: (line) => {
          logs.push(line);
        },
        warn: quiet,
        sandbox: noSandbox(),
        publisher,
        agent: (role, settings: AgentSettings) => {
          built.push(settings.model);
          return scriptedAgyAgent(settings.model, `conv-${role}`, [
            { shell: role === "implementer" ? markDone(T1) : "true", text: VALID_REPORT },
          ]);
        },
      });

      expect(result.results.map((r) => r.outcome)).toEqual(["done"]);
      expect(built).toEqual(["claude-sonnet-5-5-medium", "claude-sonnet-5-5-medium"]);
      expect(logs.some((l) => l.includes("instead of"))).toBe(false);
      expect(runRecords().every((r) => r.switchedFrom === undefined)).toBe(true);
    },
  );
});

describe("isengard run --dry-run: model switch reporting", () => {
  it("names the switched model and reason for a single-provider Antigravity ticket", async () => {
    setupTicketRepo();
    writeConfig({ providers: [{ name: "antigravity" }] });
    const logs: string[] = [];

    const result = await run({
      cwd: dir,
      dryRun: true,
      now: () => NOW,
      readQuota: () => agyQuota(0.8, 0.03),
      log: (line) => {
        logs.push(line);
      },
      warn: quiet,
    });

    expect(result.ready.map((t) => t.id)).toEqual(["f/01"]);
    const switchLine = logs.find((l) => l.includes("gemini-4-neon-high"));
    expect(switchLine).toContain(T1);
    expect(switchLine).toContain(
      "The implementer runs on gemini-4-neon-high instead of claude-sonnet-5-5-medium:",
    );
    expect(switchLine).toContain("at 3% (minimum 10%)");
    expect(git(dir, "branch", "--list", B1)).toBe("");
  });
});

describe("isengard run --dry-run: multi-provider and paused tickets", () => {
  it("reuses the reserve-suggestion quota reading and honors --provider antigravity and --ignore-quota", async () => {
    setupTicketRepo();
    writeConfig({
      providers: [{ name: "claude-code", reserve: true }, { name: "antigravity" }],
    });
    let agyReads = 0;
    const logs: string[] = [];

    const baseOpts: Partial<RunOptions> = {
      cwd: dir,
      dryRun: true,
      provider: "antigravity",
      providerRefusal: () => undefined,
      now: () => NOW,
      readQuota: (p) => {
        if (p === "antigravity") {
          agyReads++;
          return agyQuota(0.8, 0.03);
        }
        return { provider: p, limits: [] };
      },
      log: (line) => {
        logs.push(line);
      },
      warn: quiet,
    };

    await run(baseOpts as RunOptions);
    expect(agyReads).toBe(1);
    expect(
      logs.some((l) => l.includes("gemini-4-neon-high instead of claude-sonnet-5-5-medium")),
    ).toBe(true);

    const ignoredLogs: string[] = [];
    await run({
      cwd: dir,
      dryRun: true,
      provider: "antigravity",
      ignoreQuota: true,
      now: () => NOW,
      readQuota: () => {
        throw new Error("should not read quota under --ignore-quota");
      },
      log: (line) => {
        ignoredLogs.push(line);
      },
      warn: quiet,
    });
    expect(ignoredLogs.some((l) => l.includes("instead of"))).toBe(false);
  });
});

describe("isengard run --dry-run: paused Antigravity ticket", () => {
  it("checks the paused role on --dry-run for a paused Antigravity ticket", async () => {
    setupTicketRepo();
    writeConfig({
      retro: false,
      providers: [
        {
          name: "antigravity",
          agents: {
            implementer: { model: "claude-sonnet-5-5-medium" },
            reviewer: { model: "gemini-4-neon-high" },
          },
        },
      ],
    });
    const { publisher } = fakePublisher();
    let bothLow = false;
    await run({
      cwd: dir,
      dryRun: false,
      providerRefusal: () => undefined,
      now: () => NOW,
      readQuota: () => (bothLow ? agyQuota(0.02, 0.03) : agyQuota(0.8, 0.8)),
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher,
      agent: (_role, settings: AgentSettings) => {
        bothLow = true;
        return scriptedAgyAgent(settings.model, "conv-impl", [{ shell: markDone(T1) }]);
      },
    });
    const logs: string[] = [];
    await run({
      cwd: dir,
      dryRun: true,
      now: () => NOW,
      readQuota: () => agyQuota(0.02, 0.8),
      log: (line) => {
        logs.push(line);
      },
      warn: quiet,
    });
    expect(
      logs.some((l) =>
        l.includes("The reviewer runs on claude-sonnet-5-5-medium instead of gemini-4-neon-high:"),
      ),
    ).toBe(true);
  });
});

describe("isengard run: startup failure after model switch", () => {
  it("records the decided switched model when sandbox setup fails before the first role starts", async () => {
    setupTicketRepo();
    writeConfig({ retro: false, setup: ["exit 1"], providers: [{ name: "antigravity" }] });
    const { publisher } = fakePublisher();
    const built: string[] = [];

    const result = await run({
      cwd: dir,
      dryRun: false,
      providerRefusal: () => undefined,
      now: () => NOW,
      readQuota: () => agyQuota(0.8, 0.03),
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher,
      agent: (_role, settings: AgentSettings) => {
        built.push(settings.model);
        return scriptedAgyAgent(settings.model, "conv-never", []);
      },
    });

    expect(result.results.at(0)?.outcome).toBe("failed");
    expect(built).toEqual(["gemini-4-neon-high"]);
    const failedRun = runRecords().at(0);
    expect(failedRun?.model).toBe("gemini-4-neon-high");
    expect(failedRun?.switchedFrom?.model).toBe("claude-sonnet-5-5-medium");
    expect(failedRun?.failure?.kind).toBe("did-not-start");
  });
});
