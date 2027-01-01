import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { answer } from "../src/answer.ts";
import { antigravity } from "../src/antigravity.ts";
import { formatLocalDateTime } from "../src/core/quota.ts";
import { plan } from "../src/plan.ts";
import type { OpenPullRequest, Publisher, PullRequestRequest } from "../src/publisher.ts";
import type { ProviderQuota } from "../src/quota.ts";
import { RECORDS_DIR, RECORDS_FILE, type RunRecord, type TicketRecord } from "../src/records.ts";
import type { AgentSettings } from "../src/roles.ts";
import { run } from "../src/session.ts";

let dir: string;
let remote: string;
let scratch: string;
let home: string;
let streamSeq = 0;

const T1 = ".scratch/f/issues/01-a.md";
const SPEC = ".scratch/f/spec.md";
const NOW = new Date("2026-12-15T15:00:00.000Z");
const RESET_EARLY = "2026-12-15T17:30:00.000Z";
const RESET_LATE = "2026-12-15T20:00:00.000Z";
const quiet = (): void => undefined;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const markDone = (path: string) =>
  `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** done/' ${path} && git add -A && git commit -qm work`;

const askQuestion = (path: string) =>
  [
    `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** needs-info/' ${path}`,
    `printf '\\n## Questions\\n\\n### Question 1\\n\\n- **What**: Pick A or B.\\n- **Why**: Ambiguous.\\n- **Options**: A or B.\\n' >> ${path}`,
    `git add -A && git commit -qm "ask question"`,
  ].join(" && ");

const PLANNER_FINISH = [
  "mkdir -p .scratch/f/issues",
  "printf '# First\\n\\n**Blocked by:** None\\n\\n**Status:** ready-for-agent\\n' > .scratch/f/issues/01-first.md",
  "perl -pi -e 's/ready-for-planner/planned/' .scratch/f/spec.md",
  "git add -A && git commit -qm plan",
].join(" && ");

const VALID_REPORT = `<review-report>${JSON.stringify({
  verdict: "ready",
  requirements: [{ criterion: 1, text: "Works", checked: true, how: "Ran tests" }],
  triedOn: "fixture",
  fixed: [],
  privateDetails: "none",
})}</review-report>`;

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

interface CallRecord {
  readonly model: string;
  readonly resumeSession: string | undefined;
  readonly prompt: string;
}

function scriptedAgyAgent(
  model: string,
  turns: readonly TurnSpec[],
  calls?: CallRecord[],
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
      const turn = queue.shift() ?? { lines: agyOkLines("conv-default", "ok") };
      const file = join(scratch, `stream-${String(streamSeq++)}`);
      writeFileSync(file, `${turn.lines.join("\n")}\n`);
      const parts = [
        turn.shell,
        `cat "${file}"`,
        ...(turn.exitCode !== undefined && turn.exitCode !== 0
          ? [`exit ${String(turn.exitCode)}`]
          : []),
      ].filter(Boolean);
      return { command: `sh -c '${parts.join("; ").replaceAll("'", "'\\''")}'` };
    },
  };
}

function agyQuota(
  geminiRemaining: number,
  claudeRemaining: number,
  geminiReset: string | null = RESET_EARLY,
  claudeReset: string | null = RESET_LATE,
): ProviderQuota {
  return {
    provider: "antigravity",
    limits: [
      {
        label: "Gemini Models: Five Hour Limit Remaining",
        group: "Gemini Models",
        remaining: geminiRemaining,
        resetsAt: geminiReset,
        readAt: "2026-12-15T14:50:00.000Z",
      },
      {
        label: "Claude and GPT models: Five Hour Limit Remaining",
        group: "Claude and GPT models",
        remaining: claudeRemaining,
        resetsAt: claudeReset,
        readAt: "2026-12-15T14:50:00.000Z",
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

function setupTicketWithQuestion(): ReturnType<typeof fakePublisher> {
  mkdirSync(join(dir, ".scratch/f/issues"), { recursive: true });
  writeFileSync(join(dir, SPEC), "# Feature f\n\n**Status:** planned\n");
  writeFileSync(join(dir, T1), "# First\n\n**Blocked by:** None\n\n**Status:** ready-for-agent\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
  git(dir, "push", "-q", "-u", "origin", "main");
  writeConfig({ retro: false, providers: [{ name: "antigravity" }] });
  return fakePublisher();
}

async function askOnTicket(publisher: Publisher): Promise<void> {
  const asked = await run({
    cwd: dir,
    dryRun: false,
    providerRefusal: () => undefined,
    now: () => NOW,
    readQuota: () => agyQuota(0.8, 0.8),
    log: quiet,
    warn: quiet,
    sandbox: noSandbox(),
    publisher,
    agent: (_role, settings: AgentSettings) =>
      scriptedAgyAgent(settings.model, [
        { shell: askQuestion(T1), lines: agyOkLines("conv-ask", "asking") },
      ]),
  });
  expect(asked.results.map((r) => r.outcome)).toEqual(["asked"]);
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
  dir = mkdtempSync(join(tmpdir(), "isengard-sm-res-"));
  remote = mkdtempSync(join(tmpdir(), "isengard-sm-res-remote-"));
  scratch = mkdtempSync(join(tmpdir(), "isengard-sm-res-scratch-"));
  home = mkdtempSync(join(tmpdir(), "isengard-sm-res-home-"));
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

describe("isengard answer: model switching for ticket resumes", () => {
  it("switches a ticket resume to the second model, passes it without re-checking first role, and continues the session", async () => {
    const { publisher } = setupTicketWithQuestion();
    await askOnTicket(publisher);

    const built: { role: string; model: string }[] = [];
    const calls: CallRecord[] = [];
    const logs: string[] = [];
    let quotaReads = 0;

    const res = await answer({
      cwd: dir,
      ticket: "f/01",
      text: "Pick A.",
      providerRefusal: () => undefined,
      now: () => NOW,
      readQuota: () => {
        quotaReads++;
        return agyQuota(0.8, 0.03);
      },
      log: (line) => {
        logs.push(line);
      },
      warn: quiet,
      sandbox: noSandbox(),
      publisher,
      agent: (role, settings: AgentSettings) => {
        built.push({ role, model: settings.model });
        const shell = role === "implementer" ? markDone(T1) : "true";
        const text = role === "reviewer" ? VALID_REPORT : "done";
        return scriptedAgyAgent(
          settings.model,
          [{ shell, lines: agyOkLines(`conv-${role}-2`, text) }],
          calls,
        );
      },
    });

    expect(res.resumed).toBe(true);
    // 1 in answer() for implementer, 1 in runTicket for reviewer (first role not re-checked).
    expect(quotaReads).toBe(2);
    expect(built).toEqual([
      { role: "implementer", model: "gemini-4-neon-high" },
      { role: "reviewer", model: "gemini-4-neon-high" },
    ]);
    expect(calls.at(0)?.resumeSession).toBe("conv-ask");
    expect(
      logs.some((l) =>
        l.startsWith(
          "The implementer runs on gemini-4-neon-high instead of claude-sonnet-5-5-medium:",
        ),
      ),
    ).toBe(true);
    const resumedRun = runRecords().at(1);
    expect(resumedRun).toMatchObject({
      role: "implementer",
      model: "gemini-4-neon-high",
      start: "resumed",
    });
    expect(resumedRun?.switchedFrom?.model).toBe("claude-sonnet-5-5-medium");
  });
});

describe("isengard answer: model switching for plan resumes", () => {
  it("switches a plan resume to the second model via isengard answer <feature>", async () => {
    mkdirSync(join(dir, ".scratch/f"), { recursive: true });
    writeFileSync(join(dir, SPEC), "# Feature f\n\n**Status:** ready-for-planner\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "spec");
    git(dir, "push", "-q", "-u", "origin", "main");
    writeConfig({ retro: false, providers: [{ name: "antigravity" }] });
    const { publisher } = fakePublisher();

    const asked = await plan({
      cwd: dir,
      feature: "f",
      providerRefusal: () => undefined,
      now: () => NOW,
      readQuota: () => agyQuota(0.8, 0.8),
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher,
      agent: (_role, settings: AgentSettings) =>
        scriptedAgyAgent(settings.model, [
          { shell: askQuestion(SPEC), lines: agyOkLines("conv-plan-ask", "asking") },
        ]),
    });
    expect(asked.outcome).toBe("asked");

    const built: { role: string; model: string }[] = [];
    const calls: CallRecord[] = [];
    const res = await answer({
      cwd: dir,
      ticket: "f",
      text: "Pick A.",
      providerRefusal: () => undefined,
      now: () => NOW,
      readQuota: () => agyQuota(0.8, 0.03),
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher,
      agent: (role, settings: AgentSettings) => {
        built.push({ role, model: settings.model });
        return scriptedAgyAgent(
          settings.model,
          [
            {
              shell: role === "planner" ? PLANNER_FINISH : "true",
              lines: agyOkLines(`conv-${role}`, "ok"),
            },
          ],
          calls,
        );
      },
    });

    expect(res.resumed).toBe(true);
    expect(built).toEqual([
      { role: "planner", model: "gemini-4-neon-high" },
      { role: "reviewer", model: "gemini-4-neon-high" },
    ]);
    expect(calls.at(0)?.resumeSession).toBe("conv-plan-ask");
    expect(runRecords().at(1)?.switchedFrom?.model).toBe("claude-opus-5-5-medium");
  });
});

describe("isengard answer: both quotas low", () => {
  it("holds a ticket answer resume with both reasons and the first known reset when both quotas are low", async () => {
    const { publisher } = setupTicketWithQuestion();
    await askOnTicket(publisher);
    const logs: string[] = [];

    const res = await answer({
      cwd: dir,
      ticket: "f/01",
      text: "Pick A.",
      providerRefusal: () => undefined,
      now: () => NOW,
      readQuota: () => agyQuota(0.02, 0.03, RESET_EARLY, RESET_LATE),
      log: (line) => {
        logs.push(line);
      },
      warn: quiet,
      sandbox: noSandbox(),
      publisher,
      agent: () => {
        throw new Error("should not start agent");
      },
    });

    expect(res.resumed).toBe(false);
    const holdLine = logs.find((l) => l.includes("the resume did not start")) ?? "";
    expect(holdLine).toContain("Claude and GPT models");
    expect(holdLine).toContain("Gemini Models");
    expect(holdLine).toContain(`first reset ${formatLocalDateTime(RESET_EARLY)}`);
  });
});

describe("isengard answer: role removed from pipeline", () => {
  it("ignores a handed-over model chosen for a removed role and checks the actual starting role", async () => {
    const { publisher } = setupTicketWithQuestion();
    const agents = {
      implementer: { model: "claude-sonnet-5-5-medium" },
      reviewer: { model: "gemini-4-neon-high" },
    };
    writeConfig({
      retro: false,
      pipeline: ["implementer", "reviewer"],
      providers: [{ name: "antigravity", agents }],
    });

    const asked = await run({
      cwd: dir,
      dryRun: false,
      providerRefusal: () => undefined,
      now: () => NOW,
      readQuota: () => agyQuota(0.8, 0.8),
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher,
      agent: (role, settings: AgentSettings) =>
        scriptedAgyAgent(settings.model, [
          {
            shell: role === "implementer" ? markDone(T1) : askQuestion(T1),
            lines: agyOkLines(`conv-${role}`, "ok"),
          },
        ]),
    });
    expect(asked.results.map((r) => r.outcome)).toEqual(["asked"]);

    writeConfig({
      retro: false,
      pipeline: ["implementer"],
      providers: [{ name: "antigravity", agents }],
    });

    const built: { role: string; model: string }[] = [];
    const res = await answer({
      cwd: dir,
      ticket: "f/01",
      text: "Pick A.",
      providerRefusal: () => undefined,
      now: () => NOW,
      readQuota: () => agyQuota(0.8, 0.8),
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher,
      agent: (role, settings: AgentSettings) => {
        built.push({ role, model: settings.model });
        return scriptedAgyAgent(settings.model, [
          { shell: markDone(T1), lines: agyOkLines("conv-impl-2", "done") },
        ]);
      },
    });

    expect(res.resumed).toBe(true);
    expect(built).toEqual([{ role: "implementer", model: "claude-sonnet-5-5-medium" }]);
  });
});

describe("Antigravity session continuation fallback: answer resume", () => {
  it("falls back to a fresh session with startReason when Antigravity refuses to resume with the new model", async () => {
    const { publisher } = setupTicketWithQuestion();
    await askOnTicket(publisher);
    const calls: CallRecord[] = [];

    await answer({
      cwd: dir,
      ticket: "f/01",
      text: "Pick A.",
      providerRefusal: () => undefined,
      now: () => NOW,
      readQuota: () => agyQuota(0.8, 0.03),
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher,
      agent: (role, settings: AgentSettings) => {
        if (role === "implementer") {
          return scriptedAgyAgent(
            settings.model,
            [
              {
                lines: agyErrorLines("cannot resume conversation with different model"),
                exitCode: 1,
              },
              { shell: markDone(T1), lines: agyOkLines("conv-fresh", "done") },
            ],
            calls,
          );
        }
        return scriptedAgyAgent(settings.model, [{ lines: agyOkLines("conv-rev", VALID_REPORT) }]);
      },
    });

    expect(calls.map((c) => [c.model, c.resumeSession])).toEqual([
      ["gemini-4-neon-high", "conv-ask"],
      ["gemini-4-neon-high", undefined],
    ]);
    const freshRun = runRecords().at(1);
    expect(freshRun).toMatchObject({
      role: "implementer",
      model: "gemini-4-neon-high",
      start: "fresh",
      outcome: "committed",
      agentSession: "conv-fresh",
    });
    expect(freshRun?.startReason).toContain("cannot resume conversation with different model");
    expect(freshRun?.switchedFrom?.model).toBe("claude-sonnet-5-5-medium");
  });
});

describe("Antigravity session continuation fallback: clean wrappers", () => {
  it("uses clean wrappers for the fresh fallback so the failed resume's signals do not leak", async () => {
    const { publisher } = setupTicketWithQuestion();
    await askOnTicket(publisher);
    const refusalLine = JSON.stringify({
      event: "result",
      result: {
        status: "ERROR",
        error:
          'AGY_ERROR: {"status":"INVALID_ARGUMENT","error_code":400,"message":"model mismatch on resume"}',
      },
    });

    await answer({
      cwd: dir,
      ticket: "f/01",
      text: "Pick A.",
      providerRefusal: () => undefined,
      now: () => NOW,
      readQuota: () => agyQuota(0.8, 0.03),
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher,
      agent: (_role, settings: AgentSettings) =>
        scriptedAgyAgent(settings.model, [
          {
            lines: [
              JSON.stringify({ event: "init", conversation_id: "conv-refused" }),
              refusalLine,
            ],
            exitCode: 1,
          },
          {
            shell: "printf '5-hour usage limit reached. Resets in 1h.\\n' >&2",
            lines: [],
            exitCode: 1,
          },
        ]),
    });

    const failedFresh = runRecords().at(1);
    expect(failedFresh?.start).toBe("fresh");
    expect(failedFresh?.startReason).toContain("model mismatch on resume");
    expect(failedFresh?.agentSession).toBeUndefined();
    expect(failedFresh?.failure?.kind).toBe("limit-reached");
    expect(ticketRecords().at(-1)?.outcome).toBe("paused");
  });
});

describe("Antigravity session continuation fallback: check fix-up", () => {
  it("falls back to a fresh session on a model-changed check fix-up when Antigravity refuses resume", async () => {
    const { publisher } = setupTicketWithQuestion();
    writeConfig({
      retro: false,
      check: ["test -f checked.txt"],
      providers: [{ name: "antigravity" }],
    });
    let claudeLow = false;
    const fixCalls: CallRecord[] = [];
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
        if (role === "implementer") {
          return scriptedAgyAgent(settings.model, [
            { shell: markDone(T1), lines: agyOkLines("conv-impl", "done") },
          ]);
        }
        if (!claudeLow) {
          claudeLow = true;
          return scriptedAgyAgent(settings.model, [
            { lines: agyOkLines("conv-rev", VALID_REPORT) },
          ]);
        }
        return scriptedAgyAgent(
          settings.model,
          [
            { lines: agyErrorLines("cannot continue with switched model"), exitCode: 1 },
            {
              shell: "touch checked.txt && git add checked.txt && git commit -qm fix",
              lines: agyOkLines("conv-rev-fresh", VALID_REPORT),
            },
          ],
          fixCalls,
        );
      },
    });
    expect(result.results.at(0)?.outcome).toBe("done");
    expect(fixCalls.slice(0, 2).map((c) => [c.model, c.resumeSession])).toEqual([
      ["gemini-4-neon-high", "conv-rev"],
      ["gemini-4-neon-high", undefined],
    ]);
    const fixUp = runRecords().find((r) => r.checkFixUp === true);
    expect(fixUp?.start).toBe("fresh");
    expect(fixUp?.startReason).toContain("cannot continue with switched model");
  });
});

it("restarts an answered ticket on its usual model if the second model hits a limit", async () => {
  const { publisher } = setupTicketWithQuestion();
  await askOnTicket(publisher);
  const calls: CallRecord[] = [];
  const logs: string[] = [];
  let reads = 0;
  await answer({
    cwd: dir,
    ticket: "f/01",
    text: "Pick A.",
    providerRefusal: () => undefined,
    now: () => NOW,
    readQuota: () => agyQuota(0.8, ++reads === 1 ? 0.03 : 0.8),
    log: (line) => {
      logs.push(line);
    },
    warn: quiet,
    sandbox: noSandbox(),
    publisher,
    agent: (role, { model }) => {
      if (calls.length === 0) {
        return scriptedAgyAgent(
          model,
          [
            {
              shell: "touch kept && git add kept && git commit -qm kept && touch dirty",
              lines: agyErrorLines("5-hour usage limit reached. Resets in 1h."),
              exitCode: 1,
            },
          ],
          calls,
        );
      }
      const shell =
        role === "implementer"
          ? `test -f kept && test ! -f dirty && grep -Fq 'Pick A.' ${T1} && ${markDone(T1)} || exit 2`
          : "true";
      return scriptedAgyAgent(model, [{ shell, lines: agyOkLines("fresh", VALID_REPORT) }], calls);
    },
  });
  expect(calls.slice(0, 2).map((call) => [call.model, call.resumeSession])).toEqual([
    ["gemini-4-neon-high", "conv-ask"],
    ["claude-sonnet-5-5-medium", undefined],
  ]);
  expect(calls.at(1)?.prompt).toContain("A human answered Question 1");
  expect(calls.at(1)?.prompt).toContain("Pick A.");
  expect(ticketRecords().at(-1)?.outcome).toBe("done");
  expect(runRecords().at(2)?.switchedFrom).toBeUndefined();
  expect(
    logs.some((line) =>
      line.startsWith(
        "The implementer runs on claude-sonnet-5-5-medium instead of gemini-4-neon-high:",
      ),
    ),
  ).toBe(true);
});

it.each(["retro", "report"])(
  "does not restart a reviewer after a limit in its %s",
  async (followUp) => {
    const { publisher } = setupTicketWithQuestion();
    if (followUp === "retro") writeConfig({ retro: true, providers: [{ name: "antigravity" }] });
    const models: string[] = [];
    const calls: CallRecord[] = [];
    const result = await run({
      cwd: dir,
      dryRun: false,
      providerRefusal: () => undefined,
      now: () => NOW,
      ignoreQuota: true,
      readQuota: () => {
        throw new Error("Quota reads are disabled");
      },
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher,
      agent: (role, { model }) => {
        if (role === "implementer") {
          return scriptedAgyAgent(model, [
            { shell: markDone(T1), lines: agyOkLines("work", "done") },
            { lines: agyOkLines("work", '<retro>{"findings":[],"failedCommands":[]}</retro>') },
          ]);
        }
        models.push(model);
        return scriptedAgyAgent(
          model,
          [
            { lines: agyOkLines("review", followUp === "retro" ? VALID_REPORT : "incomplete") },
            { lines: agyErrorLines("5-hour usage limit reached. Resets in 1h."), exitCode: 1 },
          ],
          calls,
        );
      },
    });
    expect(result.results.at(0)?.outcome).toBe("done");
    expect(models).toEqual(["claude-sonnet-5-5-medium"]);
    expect(calls.map((call) => call.resumeSession)).toEqual([undefined, "review"]);
    const reviewer = runRecords().at(-1);
    expect(reviewer?.failure).toBeUndefined();
    if (followUp === "retro") expect(reviewer?.retro.outcome).toBe("failed");
    else expect(reviewer?.report).toBeNull();
  },
);

describe("Antigravity session continuation fallback: non-fallback failures", () => {
  it("does not fall back when the resume attempt hits a limit", async () => {
    const { publisher } = setupTicketWithQuestion();
    await askOnTicket(publisher);
    const limitCalls: CallRecord[] = [];
    const limitLine = JSON.stringify({
      event: "result",
      result: {
        status: "ERROR",
        error:
          'AGY_ERROR: {"status":"RESOURCE_EXHAUSTED","error_code":429,"message":"5-hour usage limit reached. Resets in 1h."}',
      },
    });

    await answer({
      cwd: dir,
      ticket: "f/01",
      text: "Pick A.",
      providerRefusal: () => undefined,
      now: () => NOW,
      readQuota: () => agyQuota(0.8, 0.03),
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher,
      agent: (_role, settings: AgentSettings) =>
        scriptedAgyAgent(settings.model, [{ lines: [limitLine], exitCode: 1 }], limitCalls),
    });

    expect(limitCalls).toHaveLength(1);
    expect(ticketRecords().at(-1)?.outcome).toBe("paused");
    expect(runRecords().at(-1)?.failure?.kind).toBe("limit-reached");
  });
});

describe("Antigravity session continuation fallback: limit mentioning resumeSession", () => {
  it("does not fall back when a limit error mentions resumeSession", async () => {
    const { publisher } = setupTicketWithQuestion();
    await askOnTicket(publisher);
    const limitCalls: CallRecord[] = [];
    const limitLine = JSON.stringify({
      event: "result",
      result: {
        status: "ERROR",
        error:
          'AGY_ERROR: {"status":"RESOURCE_EXHAUSTED","error_code":429,"message":"5-hour usage limit reached while loading resumeSession conv-ask. Resets in 1h."}',
      },
    });

    await answer({
      cwd: dir,
      ticket: "f/01",
      text: "Pick A.",
      providerRefusal: () => undefined,
      now: () => NOW,
      readQuota: () => agyQuota(0.8, 0.03),
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher,
      agent: (_role, settings: AgentSettings) =>
        scriptedAgyAgent(settings.model, [{ lines: [limitLine], exitCode: 1 }], limitCalls),
    });

    expect(limitCalls).toHaveLength(1);
    expect(ticketRecords().at(-1)?.outcome).toBe("paused");
    expect(runRecords().at(-1)?.failure?.kind).toBe("limit-reached");
  });
});

describe("Antigravity session continuation fallback: went-silent and post-commit failure", () => {
  it("does not swallow went-silent or a failure after committing during a model-changed resume", async () => {
    const { publisher } = setupTicketWithQuestion();
    await askOnTicket(publisher);
    await answer({ cwd: dir, ticket: "f/01", text: "Pick A.", noResume: true, log: quiet });

    const silentCalls: CallRecord[] = [];
    const silentRun = await run({
      cwd: dir,
      dryRun: false,
      only: "f/01",
      idleTimeoutSeconds: 0.2,
      providerRefusal: () => undefined,
      now: () => NOW,
      readQuota: () => agyQuota(0.8, 0.03),
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher,
      agent: (_role, settings: AgentSettings) =>
        scriptedAgyAgent(settings.model, [{ shell: "sleep 2", lines: [] }], silentCalls),
    });
    expect(silentCalls).toHaveLength(1);
    expect(silentRun.results.at(0)?.outcome).toBe("failed");
    expect(runRecords().at(-1)?.failure?.kind).toBe("went-silent");
    expect(ticketRecords().at(-1)?.failure?.kind).toBe("went-silent");

    const commitCalls: CallRecord[] = [];
    const committedFail = await run({
      cwd: dir,
      dryRun: false,
      only: "f/01",
      providerRefusal: () => undefined,
      now: () => NOW,
      readQuota: () => agyQuota(0.8, 0.03),
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher,
      agent: (_role, settings: AgentSettings) =>
        scriptedAgyAgent(
          settings.model,
          [
            {
              shell: "echo wip > wip.txt && git add wip.txt && git commit -qm wip",
              lines: agyErrorLines("failed after commit"),
              exitCode: 1,
            },
          ],
          commitCalls,
        ),
    });
    expect(commitCalls).toHaveLength(1);
    expect(committedFail.results.at(0)?.outcome).toBe("failed");
    expect(runRecords().at(-1)?.failure?.kind).toBe("other");
    expect(ticketRecords().at(-1)?.failure?.kind).toBe("other");
  });
});

describe("Antigravity session continuation fallback: abort", () => {
  it("does not fall back when aborted during a model-changed resume", async () => {
    const { publisher } = setupTicketWithQuestion();
    await askOnTicket(publisher);
    await answer({ cwd: dir, ticket: "f/01", text: "Pick A.", noResume: true, log: quiet });

    const abort = new AbortController();
    const calls: CallRecord[] = [];
    const running = run({
      cwd: dir,
      dryRun: false,
      only: "f/01",
      signal: abort.signal,
      providerRefusal: () => undefined,
      now: () => NOW,
      readQuota: () => agyQuota(0.8, 0.03),
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher,
      agent: (_role, settings: AgentSettings) => {
        const agent = scriptedAgyAgent(settings.model, [{ lines: [] }], calls);
        return {
          ...agent,
          buildPrintCommand: (options) => {
            const command = agent.buildPrintCommand(options);
            abort.abort(new Error("user stopped"));
            return command;
          },
        };
      },
    });

    const result = await running;
    expect(calls).toHaveLength(1);
    expect(result.results.at(0)?.outcome).toBe("failed");
    expect(runRecords().at(-1)?.failure?.kind).toBe("stopped");
    expect(ticketRecords().at(-1)?.failure?.kind).toBe("stopped");
  });
});
