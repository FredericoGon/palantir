import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeCode, type AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answer } from "../src/answer.ts";
import type { PullRequestRequest } from "../src/publisher.ts";
import type { RunRecord, TicketRecord } from "../src/records.ts";
import { retry } from "../src/retry.ts";
import { run } from "../src/session.ts";

let dir: string;
let remote: string;
let home: string;

const TICKET = ".scratch/f/issues/01-a.md";
const BRANCH = "sandcastle/f/01-a";
const SESSION = "6f1c0d0e-52d1-4a4e-9a57-3c2f4c1d9b10";
const MARKER = "Isengard ran the project's check";
const ANALYSIS_MARKER = "Isengard ran the project's analysis";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const setStatus = (status: string) =>
  `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** ${status}/' ${TICKET} && git add -A && git commit -qm "work"`;
const FIX = "echo fixed > fixed.flag && git add -A && git commit -qm fix";
const ASK =
  `printf '\\n## Questions\\n\\n### Question 1\\n\\n- **What:** Which way?\\n' >> ${TICKET} && ` +
  setStatus("needs-info");
const CHECK = ["echo boom-output >&2; test -f fixed.flag"];

const RESULT_LINES = [
  JSON.stringify({
    type: "system",
    subtype: "init",
    cwd: "/work",
    session_id: SESSION,
    model: "m",
    permissionMode: "default",
  }),
  JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    session_id: SESSION,
    usage: {
      input_tokens: 1,
      output_tokens: 1,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
    },
    result: "ok",
  }),
];

interface Call {
  role: string;
  prompt: string;
  resumeSession: string | undefined;
}

interface Scripts {
  implementer: string;
  fixUp: string;
  analysisFixUp?: () => string;
  afterAnswer?: string;
  /** The reviewer's ordinary runs; `true` when absent. */
  reviewer?: string;
  /** Provider cannot resume. */
  noResume?: boolean;
  /** Provider reports no session id. */
  noSession?: boolean;
}

const calls: Call[] = [];

const STORAGE: NonNullable<AgentProvider["sessionStorage"]> = {
  captureToHost: () => Promise.resolve(),
  resumeIntoSandbox: () => Promise.resolve(),
  readHostSession: () => Promise.resolve(undefined),
  existsOnHost: () => Promise.resolve(true),
  hostSessionFilePath: () => undefined,
  findByIdOnHost: () => Promise.resolve({ path: "/fake", searchedRoot: "/fake" }),
};

function agentFor(role: string, scripts: Scripts, stream: string): AgentProvider {
  const agent: AgentProvider = {
    ...claudeCode("sonnet"),
    name: "claude-code",
    env: {},
    captureSessions: false,
    sessionStorage: STORAGE,
    buildPrintCommand: ({ prompt, resumeSession }) => {
      calls.push({ role, prompt, resumeSession });
      const script = agentScript(role, scripts, prompt);
      const tail = scripts.noSession ? "" : `; cat '${stream}'`;
      return { command: `sh -c '${`${script}${tail}`.replaceAll("'", "'\\''")}'` };
    },
  };
  const mutable: { sessionStorage?: AgentProvider["sessionStorage"] | undefined } = agent;
  if (scripts.noResume) mutable.sessionStorage = undefined;
  return agent;
}

function agentScript(role: string, scripts: Scripts, prompt: string): string {
  if (role === "implementer") return scripts.implementer;
  if (scripts.analysisFixUp && prompt.startsWith("Your report is incomplete")) return "true";
  if (prompt.includes(MARKER)) return scripts.fixUp;
  if (prompt.includes(ANALYSIS_MARKER)) return scripts.analysisFixUp?.() ?? "true";
  if (scripts.afterAnswer && prompt.startsWith("A human answered")) return scripts.afterAnswer;
  return scripts.reviewer ?? "true";
}

async function runOnce(scripts: Scripts, extra: Record<string, unknown> = {}) {
  const stream = join(home, "stream");
  writeFileSync(stream, RESULT_LINES.map((l) => `${l}\n`).join(""));
  const requests: PullRequestRequest[] = [];
  const logs: string[] = [];
  const result = await run({
    cwd: dir,
    dryRun: false,
    log: (line) => void logs.push(line),
    warn: (line) => void logs.push(line),
    agent: (role, settings) => {
      if (scripts.analysisFixUp) expect(settings.provider).toBe("claude-code");
      return agentFor(role, scripts, stream);
    },
    ...(scripts.analysisFixUp ? { provider: "claude-code", providerRefusal: () => undefined } : {}),
    sandbox: scripts.analysisFixUp === undefined ? noSandbox() : undefined,
    publisher: {
      openPullRequest(request) {
        if (scripts.analysisFixUp) recordPublication();
        requests.push(request);
        git(request.cwd, "push", "-u", "origin", request.branch);
        return Promise.resolve(`https://example.test/pull/${String(requests.length)}`);
      },
    },
    ...extra,
  });
  return { requests, result, logs };
}

function records(): Record<string, unknown>[] {
  return readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

function ticketRecord(): TicketRecord {
  const found = records()
    .filter((r) => r.kind === "ticket")
    .at(-1);
  if (!found) throw new Error("expected a ticket record");
  return found as unknown as TicketRecord;
}

function fixUpRuns(): RunRecord[] {
  return records().filter(
    (r) => r.kind === "run" && r.checkFixUp === true,
  ) as unknown as RunRecord[];
}

function fixUpCall(): Call {
  const found = calls.find((c) => c.prompt.includes(MARKER));
  if (!found) throw new Error("expected a fix-up call");
  return found;
}

function onlyFixUpRun(): RunRecord {
  const found = fixUpRuns();
  const first = found.at(0);
  if (found.length !== 1 || !first)
    throw new Error(`expected one fix-up run, got ${String(found.length)}`);
  return first;
}

function writeConfig(config: Record<string, unknown>): void {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify(config));
}

function firstRequest(requests: PullRequestRequest[]): PullRequestRequest {
  const first = requests.at(0);
  if (!first) throw new Error("expected a pull request");
  return first;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-fix-"));
  remote = mkdtempSync(join(tmpdir(), "isengard-fix-remote-"));
  home = mkdtempSync(join(tmpdir(), "isengard-fix-home-"));
  process.env.ISENGARD_HOME = home;
  calls.length = 0;
  git(remote, "init", "--bare", "-b", "main");
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "t@example.test");
  git(dir, "config", "user.name", "Test");
  git(dir, "remote", "add", "origin", remote);
  mkdirSync(join(dir, ".scratch/f/issues"), { recursive: true });
  writeFileSync(join(dir, ".scratch/f/spec.md"), "# Spec for f\n");
  writeFileSync(
    join(dir, TICKET),
    "# Add the thing\n\n**Blocked by:** None\n\n**Status:** ready-for-agent\n",
  );
  git(dir, "add", "-A");
  git(dir, "commit", "-m", "tickets");
  writeConfig({ check: CHECK });
});

afterEach(() => {
  vi.unstubAllEnvs();
  for (const d of [dir, remote, home]) rmSync(d, { recursive: true, force: true });
});

describe("the fix-up after a failing check", () => {
  it("resumes the last role's session, then opens a normal pull request with outcome fixed", async () => {
    const { requests, result } = await runOnce({ implementer: setStatus("done"), fixUp: FIX });

    expect(result.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(firstRequest(requests).draft).toBeUndefined();
    const record = ticketRecord();
    expect(record.commit).toBe(git(dir, "rev-parse", BRANCH));
    expect(record.check?.outcome).toBe("fixed");
    expect(record.check?.attempts).toHaveLength(2);

    const call = fixUpCall();
    expect(call.role).toBe("reviewer");
    expect(call.resumeSession).toBe(SESSION);
    expect(call.prompt).toContain(CHECK[0]);
    expect(call.prompt).toContain("boom-output\n");
    expect(call.prompt).toMatch(/loosen/);

    const fixUp = onlyFixUpRun();
    expect(fixUp).toMatchObject({ role: "reviewer", start: "resumed", checkFixUp: true });
    expect(fixUp.retro).toBeDefined();
    expect(records().filter((r) => r.kind === "run" && r.role === "reviewer")).toHaveLength(2);
  });

  it("opens a draft pull request that names the failing commands, with no output, when it still fails", async () => {
    const { requests, result } = await runOnce({ implementer: setStatus("done"), fixUp: "true" });

    expect(result.results.map((r) => r.outcome)).toEqual(["check-failed"]);
    const pr = firstRequest(requests);
    expect(pr.draft).toBe(true);
    expect(pr.body).toContain("after one fix-up");
    expect(pr.body).toContain(CHECK[0]);
    expect(pr.body).not.toContain("boom-output\n");
    const record = ticketRecord();
    expect(record.outcome).toBe("check-failed");
    expect(record.commit).toBe(git(dir, "rev-parse", BRANCH));
    expect(record.check?.outcome).toBe("failed");
    expect(record.check?.attempts).toHaveLength(2);
    expect(calls.filter((c) => c.prompt.includes(MARKER))).toHaveLength(1);
  });

  it("opens a draft pull request when the fixed ticket is ready-for-human", async () => {
    const { requests, result } = await runOnce({
      implementer: setStatus("ready-for-human"),
      fixUp: FIX,
    });
    expect(result.results.map((r) => r.outcome)).toEqual(["ready-for-human"]);
    expect(firstRequest(requests).draft).toBe(true);
    expect(ticketRecord().check?.outcome).toBe("fixed");
  });

  it.each([
    ["the provider cannot resume", { noResume: true }],
    ["no session id was captured", { noSession: true }],
  ])("starts fresh with the role's prompt and the ticket text when %s", async (_name, flags) => {
    const { requests } = await runOnce({ implementer: setStatus("done"), fixUp: FIX, ...flags });

    expect(firstRequest(requests).draft).toBeUndefined();
    const call = fixUpCall();
    expect(call.resumeSession).toBeUndefined();
    expect(call.prompt).toContain("# Role: reviewer");
    expect(call.prompt).toContain("# Add the thing");
    const fixUp = onlyFixUpRun();
    expect(fixUp.start).toBe("fresh");
    expect(fixUp.startReason).toBeTruthy();
    expect(ticketRecord().check?.outcome).toBe("fixed");
  });
});

describe("where the fix-up leaves the ticket", () => {
  it("ends asked with no pull request when it asks a Question, and checks again once answered", async () => {
    const first = await runOnce({ implementer: setStatus("done"), fixUp: ASK });
    expect(first.result.results.map((r) => r.outcome)).toEqual(["asked"]);
    expect(first.requests).toHaveLength(0);
    expect(onlyFixUpRun().outcome).toBe("asked");

    await answer({ cwd: dir, ticket: "f/1", text: "This way.", log: () => undefined });
    const second = await runOnce({
      implementer: setStatus("done"),
      fixUp: "true",
      reviewer: `${FIX} && ${setStatus("done")}`,
    });
    expect(second.result.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(firstRequest(second.requests).draft).toBeUndefined();
    expect(ticketRecord().check?.outcome).toBe("passed");
  });

  it("ends blocked with no pull request when it leaves another status", async () => {
    const { requests, result } = await runOnce({
      implementer: setStatus("done"),
      fixUp: setStatus("wontfix"),
    });
    expect(result.results.map((r) => r.outcome)).toEqual(["blocked"]);
    expect(requests).toHaveLength(0);
    expect(existsSync(join(dir, "fixed.flag"))).toBe(false);
  });

  it("ends failed, keeping the branch, when the fix-up run fails", async () => {
    const { requests, result } = await runOnce({
      implementer: setStatus("done"),
      fixUp: "exit 1",
    }).catch((error: unknown) => ({
      requests: [],
      result: { results: [{ outcome: String(error) }] },
    }));
    expect(requests).toHaveLength(0);
    expect(result.results.at(0)?.outcome).not.toBe("done");
    expect(ticketRecord().outcome).toBe("failed");
    expect(git(dir, "branch", "--list", BRANCH)).toContain(BRANCH);
  });
});

const RESET = "2026-12-15T18:30:00.000Z";
const NOW = new Date("2026-12-15T15:00:00.000Z");
const AFTER_RESET = new Date("2026-12-15T19:00:00.000Z");
const REVIEW = "echo r > review.txt && git add -A && git commit -qm review";
const PAUSING: Scripts = { implementer: setStatus("done"), reviewer: REVIEW, fixUp: FIX };

/** Reads for the advisory, before the implementer and before the reviewer find quota; the one before the fix-up finds it low. */
function lowBeforeFixUp(reads: { count: number }) {
  return () => {
    reads.count++;
    const remaining = reads.count >= 4 ? 0.04 : 0.8;
    return {
      provider: "claude-code",
      limits: [{ label: "5-hour", remaining, resetsAt: RESET, readAt: "2026-12-15T14:50:00.000Z" }],
    };
  };
}

const enoughQuota = () => ({
  provider: "claude-code",
  limits: [
    { label: "5-hour", remaining: 0.8, resetsAt: RESET, readAt: "2026-12-15T18:50:00.000Z" },
  ],
});

async function pauseBeforeFixUp() {
  const reads = { count: 0 };
  const paused = await runOnce(PAUSING, { now: () => NOW, readQuota: lowBeforeFixUp(reads) });
  return { paused, reads };
}

function fixTheBranch(): void {
  git(dir, "checkout", "-q", BRANCH);
  writeFileSync(join(dir, "fixed.flag"), "fixed\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "human fix");
  git(dir, "checkout", "-q", "main");
}

const TOKEN = "test-analysis-token";
const ANALYSIS_PASS = "touch accepted && git add accepted && git commit -qm accepted";
const ANALYSIS_EDIT = "touch edited && git add edited && git commit -qm edited";
const BREAK_CHECK = "touch broken && git add broken && git commit -qm broken";
const REPAIR_CHECK = "git rm broken && " + ANALYSIS_PASS;

function logStep(step: string): string {
  return `echo '${step}' >> '${join(home, "order")}'`;
}

function analysisFixture(steps: string[], status = "done", initialCheckFails = false): Scripts {
  vi.stubEnv("ANALYZER_TOKEN", TOKEN);
  const command = "sh scripts/analyze.sh";
  mkdirSync(join(dir, "scripts"));
  writeFileSync(join(dir, ".gitignore"), ".sandcastle/\n");
  writeFileSync(
    join(dir, "scripts/analyze.sh"),
    `#!/bin/sh
${logStep("analysis")}
printf 'coverage finding %s\n' "$ANALYZER_TOKEN"
test -f accepted || test -f '${join(home, "accept")}'
`,
  );
  git(dir, "add", ".gitignore", "scripts");
  git(dir, "commit", "-qm", "add analysis script");
  writeConfig({
    sandbox: "no-sandbox",
    providers: [
      {
        name: "copilot",
        agents: {
          implementer: { model: "m" },
          reviewer: { model: "m" },
          planner: { model: "m" },
          merger: { model: "m" },
        },
      },
      { name: "claude-code" },
    ],
    retro: false,
    check: [
      `${logStep("check")}; ${initialCheckFails ? "test -f fixed.flag && " : ""}test ! -f broken`,
    ],
    analysis: { commands: [command], env: ["ANALYZER_TOKEN"] },
  });
  return {
    implementer: `${logStep("implementer")} && ${setStatus(status)}`,
    reviewer: logStep("reviewer"),
    fixUp: `${logStep("check fix-up")} && ${FIX}`,
    analysisFixUp: () =>
      `${logStep("analysis fix-up")} && test -z "$ANALYZER_TOKEN" && ${steps.shift() ?? "true"}`,
    afterAnswer: `git show HEAD:${TICKET} | grep -qF 'Proceed with the fix.' && ${logStep("answer")}`,
  };
}

const analysisRuns = () => records().filter((r) => r.kind === "run" && r.analysisFixUp === true);
const order = () => readFileSync(join(home, "order"), "utf8").trim().split("\n");

function recordPublication(): void {
  execFileSync("sh", ["-c", logStep("publish")]);
}

const initialOrder = ["implementer", "reviewer", "check", "analysis"];
const fixAndAnalyze = ["analysis fix-up", "check", "analysis"];

it.each([
  { steps: [ANALYSIS_PASS], order: fixAndAnalyze, attempts: 2 },
  {
    steps: [ANALYSIS_EDIT, ANALYSIS_PASS],
    order: [...fixAndAnalyze, ...fixAndAnalyze],
    attempts: 3,
  },
])("records a pass after $attempts analysis attempts", async (scenario) => {
  const scripts = analysisFixture([...scenario.steps], "done", true);
  const { requests, result } = await runOnce(scripts);
  expect(result.results.at(0)?.outcome).toBe("done");
  expect(order()).toEqual([
    ...initialOrder.slice(0, -1),
    "check fix-up",
    "check",
    "analysis",
    ...scenario.order,
    "publish",
  ]);
  expect(fixUpRuns()).toHaveLength(1);
  expect(analysisRuns()).toHaveLength(scenario.steps.length);
  expect(analysisRuns().at(0)).toMatchObject({ role: "reviewer", start: "resumed" });
  const prompt = calls.find((call) => call.prompt.includes(ANALYSIS_MARKER))?.prompt;
  expect(prompt).toContain("coverage finding ***");
  expect(prompt).not.toContain(TOKEN);
  expect(prompt).not.toContain("sh scripts/analyze.sh");
  expect(prompt).toMatch(/silence.*exclude.*lower/);
  expect(prompt).toMatch(/behaviour.*lines/);
  expect(prompt).toMatch(/status.*Question/);
  const analysis = ticketRecord().analysis;
  expect(analysis?.outcome).toBe("fixed");
  expect(analysis?.attempts).toHaveLength(scenario.attempts);
  expect(analysis?.attempts.at(-1)?.commit).toBe(git(dir, "rev-parse", BRANCH));
  expect(firstRequest(requests).body).toContain(
    `Analysis passed on commit \`${git(dir, "rev-parse", "--short", BRANCH)}\` after a fix-up.`,
  );
});

it("uses the second fix-up after a no-commit run without repeating analysis", async () => {
  const { result } = await runOnce(analysisFixture(["exit 0", ANALYSIS_PASS]));
  expect(order()).toEqual([...initialOrder, "analysis fix-up", ...fixAndAnalyze, "publish"]);
  expect(analysisRuns().at(0)?.outcome).toBe("no-commits");
  expect(
    calls
      .filter(({ prompt }) => prompt.includes(ANALYSIS_MARKER))
      .map(({ resumeSession }) => resumeSession),
  ).toEqual([SESSION, SESSION]);
  expect(ticketRecord().analysis?.attempts).toHaveLength(2);
  expect(ticketRecord().analysis?.outcome).toBe("fixed");
  expect(result.results.at(0)?.outcome).toBe("done");
});

it("opens a draft after two fix-ups leave refused commits", async () => {
  const secondEdit = "touch second && git add second && git commit -qm second";
  const { requests, result } = await runOnce(analysisFixture([ANALYSIS_EDIT, secondEdit]));
  expect(order()).toEqual([...initialOrder, ...fixAndAnalyze, ...fixAndAnalyze, "publish"]);
  expect(result.results.at(0)?.outcome).toBe("check-failed");
  expect(firstRequest(requests)).toMatchObject({ draft: true });
  expect(ticketRecord().analysis).toMatchObject({ outcome: "refused" });
  expect(ticketRecord().analysis?.attempts.at(-1)?.commit).toBe(git(dir, "rev-parse", BRANCH));
});

it("spends the second analysis fix-up on a failing check after the first", async () => {
  const scripts = analysisFixture([BREAK_CHECK]);
  const { requests } = await runOnce({
    ...scripts,
    fixUp: `${logStep("check fix-up")} && ${REPAIR_CHECK}`,
  });
  expect(order()).toEqual([
    ...initialOrder,
    "analysis fix-up",
    "check",
    "check fix-up",
    "check",
    "analysis",
    "publish",
  ]);
  expect(analysisRuns()).toHaveLength(2);
  expect(fixUpRuns()).toHaveLength(0);
  expect(firstRequest(requests).body).toContain(
    `Analysis passed on commit \`${git(dir, "rev-parse", "--short", BRANCH)}\` after a fix-up.`,
  );
});

it("opens an ordinary failed-check draft when the check fails after the second fix-up", async () => {
  const { requests, result } = await runOnce(analysisFixture([ANALYSIS_EDIT, BREAK_CHECK]));
  expect(order()).toEqual([
    ...initialOrder,
    ...fixAndAnalyze,
    "analysis fix-up",
    "check",
    "publish",
  ]);
  expect(result.results.at(0)?.outcome).toBe("check-failed");
  expect(firstRequest(requests).draft).toBe(true);
  expect(ticketRecord().check?.outcome).toBe("failed");
  expect(ticketRecord().analysis?.attempts).toHaveLength(2);
});

const analysisQuota = (remaining: number) => ({
  provider: "claude-code",
  limits: [
    {
      label: "5-hour",
      remaining,
      resetsAt: RESET,
      readAt: NOW.toISOString(),
    },
  ],
});

it("rechecks and analyzes after a pause before the first fix-up", async () => {
  const scripts = analysisFixture([]);
  const paused = await runOnce(scripts, {
    now: () => NOW,
    readQuota: () => analysisQuota(calls.some(({ role }) => role === "reviewer") ? 0.04 : 0.8),
  });
  expect(paused.requests).toHaveLength(0);
  expect(ticketRecord().pause).toMatchObject({
    role: "reviewer",
    provider: "claude-code",
    analysisFixUpsUsed: 0,
  });
  expect(order()).toEqual(initialOrder);
  writeFileSync(join(home, "accept"), "");
  const resumed = await runOnce(scripts, { now: () => AFTER_RESET, ignoreQuota: true });
  expect(resumed.result.results.at(0)?.outcome).toBe("done");
  expect(order()).toEqual([...initialOrder, "check", "analysis", "publish"]);
  expect(analysisRuns()).toHaveLength(0);
  expect(ticketRecord().analysis?.outcome).toBe("passed");
});

it("keeps the first attempt when quota pauses before the second fix-up", async () => {
  const scripts = analysisFixture([ANALYSIS_EDIT, BREAK_CHECK]);
  const paused = await runOnce(scripts, {
    now: () => NOW,
    readQuota: () =>
      analysisQuota(calls.some((call) => call.prompt.includes(ANALYSIS_MARKER)) ? 0.04 : 0.8),
  });
  expect(paused.requests).toHaveLength(0);
  expect(ticketRecord().pause).toMatchObject({
    role: "reviewer",
    provider: "claude-code",
    analysisFixUpsUsed: 1,
  });
  expect(order()).toEqual([...initialOrder, ...fixAndAnalyze]);
  const resumed = await runOnce(scripts, { now: () => AFTER_RESET, ignoreQuota: true });
  expect(resumed.result.results.at(0)?.outcome).toBe("check-failed");
  expect(order()).toEqual([
    ...initialOrder,
    ...fixAndAnalyze,
    "check",
    "analysis",
    "analysis fix-up",
    "check",
    "publish",
  ]);
  expect(analysisRuns()).toHaveLength(2);
  expect(analysisRuns().at(-1)?.start).toBe("resumed");
  expect(ticketRecord().analysis?.attempts).toHaveLength(3);
});

function hitAnalysisLimit(): string {
  const event = readFileSync(
    new URL("./fixtures/antigravity/claude-code-limit-event.jsonl", import.meta.url),
    "utf8",
  )
    .trim()
    .replace('"status":"allowed_warning"', '"status":"rejected"');
  return `printf '%s\\n' '${event}'; exit 1`;
}

it("preserves the branch and spent budget when a provider limit stops a fix-up", async () => {
  const scripts = analysisFixture([ANALYSIS_EDIT, hitAnalysisLimit()]);
  const paused = await runOnce(scripts, { ignoreQuota: true });
  expect(paused.requests).toHaveLength(0);
  expect(ticketRecord()).toMatchObject({
    outcome: "paused",
    failure: { kind: "limit-reached" },
    pause: { role: "reviewer", provider: "claude-code", analysisFixUpsUsed: 2 },
  });
  expect(git(dir, "rev-parse", BRANCH)).toBe(ticketRecord().analysis?.attempts.at(-1)?.commit);
  const resumed = await runOnce(scripts, { ignoreQuota: true });
  expect(resumed.result.results.at(0)?.outcome).toBe("check-failed");
  expect(order()).toEqual([
    ...initialOrder,
    ...fixAndAnalyze,
    "analysis fix-up",
    "check",
    "analysis",
    "publish",
  ]);
  expect(analysisRuns()).toHaveLength(2);
});

async function answerAnalysisQuestion(scripts: Scripts): Promise<PullRequestRequest[]> {
  const requests: PullRequestRequest[] = [];
  const answered = await answer({
    cwd: dir,
    ticket: "f/01",
    text: "Proceed with the fix.",
    now: () => NOW,
    ignoreQuota: true,
    providerRefusal: () => undefined,
    log: () => undefined,
    agent: (role, settings) => {
      expect(settings.provider).toBe("claude-code");
      return agentFor(role, scripts, join(home, "stream"));
    },
    publisher: {
      openPullRequest(request) {
        recordPublication();
        requests.push(request);
        return Promise.resolve("https://example.test/pull/1");
      },
    },
  });
  expect(answered.resumed).toBe(true);
  return requests;
}

const AFTER_ANALYSIS_LIMIT = new Date("2026-12-18T19:00:00.000Z");

it("resends the answer and keeps the fix-up budget after a provider limit", async () => {
  const scripts = analysisFixture([ASK, ANALYSIS_EDIT, ANALYSIS_PASS], "ready-for-human");
  await runOnce(scripts);
  expect(await answerAnalysisQuestion({ ...scripts, afterAnswer: hitAnalysisLimit() })).toEqual([]);
  const paused = ticketRecord();
  expect(paused).toMatchObject({
    outcome: "paused",
    failure: { kind: "limit-reached" },
    pause: { role: "reviewer", question: 1, analysisFixUpsUsed: 1 },
  });
  calls.length = 0;
  const continued = await runOnce(scripts, {
    now: () => AFTER_ANALYSIS_LIMIT,
    readQuota: enoughQuota,
  });
  expect(calls.at(0)).toMatchObject({ role: "reviewer", resumeSession: SESSION });
  expect(calls.at(0)?.prompt).toContain("A human answered Question 1");
  expect(firstRequest(continued.requests).draft).toBe(true);
  expect(ticketRecord().outcome).toBe("check-failed");
  expect(git(dir, "show", `${BRANCH}:${TICKET}`)).toContain("**Status:** ready-for-human");
  expect(order()).toEqual([
    ...initialOrder,
    "analysis fix-up",
    "answer",
    "check",
    "analysis",
    ...fixAndAnalyze,
    "publish",
  ]);
});

it("continues at the check when a later fix-up hits a limit after an answer", async () => {
  const scripts = analysisFixture([ASK, hitAnalysisLimit()]);
  await runOnce(scripts);
  expect(await answerAnalysisQuestion(scripts)).toEqual([]);
  expect(ticketRecord()).toMatchObject({ outcome: "paused", pause: { analysisFixUpsUsed: 2 } });
  expect(ticketRecord().pause).not.toHaveProperty("question");
  calls.length = 0;
  const continued = await runOnce(scripts, {
    now: () => AFTER_ANALYSIS_LIMIT,
    readQuota: enoughQuota,
  });
  expect(continued.result.results.at(0)?.outcome).toBe("check-failed");
  expect(calls).toEqual([]);
});

const crashAfterAnswer = () => `${logStep("crash")} && ${ANALYSIS_EDIT}; exit 1`;

it.each(["done", "ready-for-human"])(
  "resumes a %s ticket after the answered fix-up crashes",
  async (status) => {
    const scripts = analysisFixture([ASK, ANALYSIS_PASS], status);
    await runOnce(scripts);
    expect(await answerAnalysisQuestion({ ...scripts, afterAnswer: crashAfterAnswer() })).toEqual(
      [],
    );
    expect(ticketRecord().outcome).toBe("failed");
    expect(git(dir, "log", "-1", "--format=%s", BRANCH)).toBe("edited");
    calls.length = 0;
    const resumed = await runOnce(scripts);
    expect(calls.at(0)).toMatchObject({ role: "reviewer", resumeSession: SESSION });
    expect(calls.at(0)?.prompt).toContain("A human answered Question 1");
    expect(resumed.result.results.at(0)?.outcome).toBe(status);
    expect(resumed.result.results.at(0)?.ticket.resume?.analysisQuestion).toMatchObject({
      number: 1,
      analysisFixUpsUsed: 1,
      publicationStatus: status,
    });
    expect(git(dir, "show", `${BRANCH}:${TICKET}`)).toContain(`**Status:** ${status}`);
    expect(ticketRecord().analysis?.attempts).toHaveLength(3);
    expect(order()).toEqual([
      ...initialOrder,
      "analysis fix-up",
      "crash",
      "answer",
      "check",
      "analysis",
      ...fixAndAnalyze,
      "publish",
    ]);
    calls.length = 0;
    expect((await runOnce(scripts)).result.results).toEqual([]);
    expect(calls).toEqual([]);
  },
);

it("starts over when the developer retries a crashed answered analysis fix-up", async () => {
  const scripts = analysisFixture([ASK, ANALYSIS_PASS]);
  await runOnce(scripts);
  await answerAnalysisQuestion({ ...scripts, afterAnswer: crashAfterAnswer() });
  expect(ticketRecord().outcome).toBe("failed");
  retry({ cwd: dir, ticket: "f/01", log: () => undefined });
  calls.length = 0;
  await runOnce(scripts);
  expect(calls.at(0)?.role).toBe("implementer");
  expect(calls.some(({ prompt }) => prompt.includes("A human answered"))).toBe(false);
});

it.each(["done", "ready-for-human"])(
  "resumes the asking role and restores %s after an answer",
  async (status) => {
    const scripts = analysisFixture([ASK, ANALYSIS_PASS], status);
    const asked = await runOnce(scripts);
    expect(asked.requests).toHaveLength(0);
    expect(ticketRecord().question).toMatchObject({ role: "reviewer", analysisFixUpsUsed: 1 });
    expect(order()).toEqual([...initialOrder, "analysis fix-up"]);
    const requests = await answerAnalysisQuestion(scripts);
    expect(order()).toEqual([
      ...initialOrder,
      "analysis fix-up",
      "answer",
      "check",
      "analysis",
      ...fixAndAnalyze,
      "publish",
    ]);
    expect(calls.find((call) => call.prompt.startsWith("A human answered"))).toMatchObject({
      role: "reviewer",
      resumeSession: SESSION,
    });
    expect(firstRequest(requests).draft).toBe(status === "done" ? undefined : true);
    expect(ticketRecord().outcome).toBe(status);
    expect(git(dir, "show", `${BRANCH}:${TICKET}`)).toContain(`**Status:** ${status}`);
    expect(ticketRecord().analysis?.outcome).toBe("fixed");
    expect(ticketRecord().analysis?.attempts).toHaveLength(3);
    expect(analysisRuns()).toHaveLength(3);
  },
);

it("has only one analysis fix-up left after answering the first fix-up's Question", async () => {
  const scripts = analysisFixture([ASK, ANALYSIS_EDIT, ANALYSIS_PASS]);
  await runOnce(scripts);
  const requests = await answerAnalysisQuestion(scripts);
  expect(order()).toEqual([
    ...initialOrder,
    "analysis fix-up",
    "answer",
    "check",
    "analysis",
    ...fixAndAnalyze,
    "publish",
  ]);
  expect(firstRequest(requests).draft).toBe(true);
  expect(ticketRecord().outcome).toBe("check-failed");
  expect(analysisRuns()).toHaveLength(3);
});

describe("a low quota before the fix-up", () => {
  it("pauses at the last role with the failed attempt recorded, no fix-up run and no pull request", async () => {
    const { paused } = await pauseBeforeFixUp();

    expect(paused.result.results.map((r) => r.outcome)).toEqual(["paused"]);
    expect(paused.requests).toHaveLength(0);
    expect(fixUpRuns()).toHaveLength(0);
    expect(git(dir, "branch", "--list", BRANCH)).toContain(BRANCH);
    const record = ticketRecord();
    expect(record).toMatchObject({
      outcome: "paused",
      pause: { role: "reviewer", provider: "claude-code", checkFixUp: true },
      lowLimit: { remainingPercent: 4 },
    });
    expect(record.check?.outcome).toBe("failed");
    expect(record.check?.attempts).toHaveLength(1);
  });

  it("runs the fix-up without reading the quota under --ignore-quota", async () => {
    const reads = { count: 0 };
    const { requests } = await runOnce(PAUSING, {
      now: () => NOW,
      ignoreQuota: true,
      readQuota: lowBeforeFixUp(reads),
    });

    expect(reads.count).toBe(0);
    expect(firstRequest(requests).draft).toBeUndefined();
    expect(onlyFixUpRun().start).toBe("resumed");
  });
});

describe("continuing a ticket paused at the fix-up", () => {
  it("runs the check first and opens the pull request without any agent run when it passes", async () => {
    await pauseBeforeFixUp();
    fixTheBranch();
    const before = calls.length;

    const { requests, result } = await runOnce(PAUSING, {
      now: () => AFTER_RESET,
      readQuota: enoughQuota,
    });

    expect(calls).toHaveLength(before);
    expect(result.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(firstRequest(requests).draft).toBeUndefined();
    const record = ticketRecord();
    expect(record.check?.outcome).toBe("passed");
    expect(record.check?.attempts).toHaveLength(1);
  });

  it("runs the fix-up resuming the last role's session, then checks again, when the check fails", async () => {
    await pauseBeforeFixUp();

    const { requests, result } = await runOnce(PAUSING, {
      now: () => AFTER_RESET,
      readQuota: enoughQuota,
    });

    expect(result.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(firstRequest(requests).draft).toBeUndefined();
    expect(fixUpCall().resumeSession).toBe(SESSION);
    expect(onlyFixUpRun()).toMatchObject({ role: "reviewer", start: "resumed" });
    const record = ticketRecord();
    expect(record.check?.outcome).toBe("fixed");
    expect(record.check?.attempts).toHaveLength(2);
  });

  it("opens a draft pull request when the check still fails after the continued fix-up", async () => {
    await pauseBeforeFixUp();

    const { requests, result } = await runOnce(
      { ...PAUSING, fixUp: "true" },
      { now: () => AFTER_RESET, readQuota: enoughQuota },
    );

    expect(result.results.map((r) => r.outcome)).toEqual(["check-failed"]);
    expect(firstRequest(requests).draft).toBe(true);
  });
});
