import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeCode, type AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fix } from "../src/adapters/fix.ts";
import { merge } from "../src/merge.ts";
import { tickets } from "../src/overview.ts";
import { plan } from "../src/plan.ts";
import type {
  OpenPullRequest,
  Publisher,
  PullRequestOpener,
  PullRequestRequest,
} from "../src/publisher.ts";
import type { TicketRecord } from "../src/records.ts";
import { run, watchSkip, type RunOptions } from "../src/session.ts";
import { readStatus, type LiveStatus } from "../src/status.ts";
import { findReadyTickets } from "../src/tickets.ts";

let dir: string;
let remote: string;
let scratch: string;

const TICKET = ".scratch/f/issues/01-a.md";
const BRANCH = "sandcastle/f/01-a";
const TOKEN = "dummy-analysis-token-98765";
const ANALYZE_CMD = "sh ./scripts/analyze.sh";
const NOTICE =
  "After your work, Isengard runs the project's analysis to have a code analyzer judge the change. You cannot run it yourself, so follow the project's written standards, including any coverage target, from the start.";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const quiet = (): void => undefined;

const setStatus = (status: string, extra = "") =>
  `${extra ? `${extra} && ` : ""}perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** ${status}/' ${TICKET} && git add -A && git commit -qm "work"`;

function writeConfig(config: Record<string, unknown>): void {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(join(dir, ".isengard/config.json"), `${JSON.stringify(config, null, 2)}\n`);
}

function writeAnalysisScript(opts: {
  exitCode: number;
  reportPath: string;
  orderPath?: string;
  statusCopyPath?: string;
  finding?: string;
}): void {
  mkdirSync(join(dir, "scripts"), { recursive: true });
  const finding = opts.finding ?? "finding-details-private";
  const copyStatus = opts.statusCopyPath
    ? `cp '${join(dir, ".isengard/status.json")}' '${opts.statusCopyPath}'`
    : ":";
  const recordOrder = opts.orderPath ? `echo analysis >> '${opts.orderPath}'` : ":";
  const remoteCheck = `git ls-remote --heads origin '${BRANCH}' | wc -l | tr -d ' '`;
  const script = [
    "#!/bin/sh",
    recordOrder,
    copyStatus,
    `printf '%s\\n' "$ISENGARD_BRANCH" "$ISENGARD_BASE" "$ISENGARD_COMMIT" "$(git rev-parse HEAD)" "$ANALYZER_TOKEN" "$(${remoteCheck})" > '${opts.reportPath}'`,
    `printf 'stdout %s %s\\n' "$ANALYZER_TOKEN" '${finding}'`,
    `printf 'stderr %s %s\\n' "$ANALYZER_TOKEN" '${finding}' >&2`,
    `exit ${String(opts.exitCode)}`,
  ].join("\n");
  writeFileSync(join(dir, "scripts/analyze.sh"), `${script}\n`);
  git(dir, "add", "scripts/analyze.sh");
  git(dir, "commit", "-qm", "add analysis script");
}

function reviewStreamCommand(text: string): string {
  const events = [
    {
      type: "system",
      subtype: "init",
      cwd: "/work",
      session_id: "s-review",
      model: "claude-sonnet-5-5",
      permissionMode: "default",
    },
    {
      type: "assistant",
      message: { role: "assistant", type: "message", content: [{ type: "text", text }] },
      parent_tool_use_id: null,
      session_id: "s-review",
    },
    {
      type: "result",
      subtype: "success",
      is_error: false,
      session_id: "s-review",
      result: text,
    },
  ];
  return `printf '%s\\n' ${events.map((event) => `'${JSON.stringify(event).replaceAll("'", "'\\''")}'`).join(" ")}`;
}

function fakeAgent(
  script: string,
  capturedPrompts?: { role: string; prompt: string }[],
  role = "implementer",
  stdoutText?: string,
): AgentProvider {
  const parser = claudeCode("sonnet");
  return {
    name: "fake",
    env: {},
    captureSessions: false,
    buildPrintCommand: ({ prompt }) => {
      capturedPrompts?.push({ role, prompt });
      const extra = stdoutText === undefined ? "" : ` && ${reviewStreamCommand(stdoutText)}`;
      return { command: `sh -c '${script.replaceAll("'", "'\\''")}'${extra}` };
    },
    parseStreamLine: (line) => parser.parseStreamLine(line),
  };
}

function readTicketRecords(): TicketRecord[] {
  const file = join(dir, ".isengard/runs.jsonl");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((entry) => entry.kind === "ticket") as unknown as TicketRecord[];
}

function requireTicketRecord(): TicketRecord {
  const record = readTicketRecords().at(-1);
  if (!record) throw new Error("expected a ticket record");
  return record;
}

function fakePublisher(onOpen?: (req: PullRequestRequest) => void) {
  const requests: PullRequestRequest[] = [];
  const publisher: PullRequestOpener = {
    openPullRequest(request) {
      onOpen?.(request);
      requests.push(request);
      git(request.cwd, "push", "-u", "origin", request.branch);
      return Promise.resolve(`https://example.test/pull/${String(requests.length)}`);
    },
  };
  return { requests, publisher };
}

function requirePr(requests: PullRequestRequest[]): PullRequestRequest {
  const pr = requests.at(0);
  if (!pr) throw new Error("expected an opened pull request");
  return pr;
}

async function runTicketOnce(
  script: string,
  extra: Partial<RunOptions> = {},
  hooks?: {
    onOpen?: (req: PullRequestRequest) => void;
    prompts?: { role: string; prompt: string }[];
    reviewerStdout?: string;
  },
) {
  const { requests, publisher } = fakePublisher(hooks?.onOpen);
  const logs: string[] = [];
  const result = await run({
    cwd: dir,
    dryRun: false,
    log: (line) => {
      logs.push(line);
    },
    warn: (line) => {
      logs.push(line);
    },
    agent: (role) =>
      fakeAgent(
        role === "reviewer" ? "true" : script,
        hooks?.prompts,
        role,
        role === "reviewer" ? hooks?.reviewerStdout : undefined,
      ),
    sandbox: noSandbox(),
    publisher,
    ...extra,
  });
  return { requests, result, logs };
}

function assertNoTokenLeak(inputs: {
  prompts: { role: string; prompt: string }[];
  logs: string[];
  prBody: string;
  agentEnvPath?: string;
  duringStatusPath?: string;
}): void {
  const rawRecords = readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8");
  const rawStatus = readFileSync(join(dir, ".isengard/status.json"), "utf8");
  for (const prompt of inputs.prompts.map((entry) => entry.prompt)) {
    expect(prompt).not.toContain(TOKEN);
    expect(prompt).not.toContain(ANALYZE_CMD);
    expect(prompt).not.toContain("ANALYZER_TOKEN");
    expect(prompt).not.toContain("analysis.env");
  }
  expect(rawRecords).not.toContain(TOKEN);
  expect(inputs.logs.join("\n")).not.toContain(TOKEN);
  expect(rawStatus).not.toContain(TOKEN);
  expect(inputs.prBody).not.toContain(TOKEN);
  if (inputs.duringStatusPath) {
    expect(readFileSync(inputs.duringStatusPath, "utf8")).not.toContain(TOKEN);
  }
  if (inputs.agentEnvPath) {
    expect(readFileSync(inputs.agentEnvPath, "utf8")).not.toContain(TOKEN);
  }
}

function assertPassedAnalysisState(params: {
  head: string;
  short: string;
  pr: PullRequestRequest;
  duringStatusPath: string;
  statusAtPr: LiveStatus | undefined;
}): void {
  const record = requireTicketRecord();
  const attempt = record.analysis?.attempts.at(0);
  const cmd = attempt?.commands.at(0);
  expect(record.analysis?.outcome).toBe("passed");
  expect(record.analysis?.attempts).toHaveLength(1);
  expect(attempt?.commit).toBe(params.head);
  expect(cmd).toMatchObject({ command: ANALYZE_CMD, exitCode: 0, timedOut: false });
  expect(cmd && "output" in cmd).toBe(false);

  const during = JSON.parse(readFileSync(params.duringStatusPath, "utf8")) as LiveStatus;
  expect(during.current).toMatchObject({ role: "analysis", analysis: { state: "running" } });
  expect(params.statusAtPr?.current?.analysis).toEqual({ state: "passed" });
  expect(readStatus(dir)?.finished.at(0)?.analysis).toEqual({ state: "passed" });
  expect(readFileSync(join(dir, ".isengard/status.json"), "utf8")).not.toContain(
    "finding-details-private",
  );
  expect(params.pr.body).toContain(`Analysis passed on commit \`${params.short}\`.`);
  expect(params.pr.body).not.toContain(ANALYZE_CMD);
  expect(params.pr.body).not.toContain("finding-details-private");
}

async function assertCheckFailedWatchAndFixer(): Promise<void> {
  const overview = tickets({ cwd: dir }).features.flatMap((f) => f.tickets);
  expect(overview.find((t) => t.id === "f/01")?.state).toBe("check-failed");
  const readyFound = findReadyTickets(dir, {
    baseBranch: "main",
    ticketsDir: ".scratch",
    branchPattern: "sandcastle/{feature}/{name}",
  } as never);
  expect(readyFound.skipped.find((s) => s.ticket.id === "f/01")?.kind).toBe("check-failed");
  const ticketForWatch = {
    feature: "f",
    number: "01",
    id: "f/01",
    name: "01-a",
    path: TICKET,
    title: "Add the thing",
    status: "ready-for-agent",
    blockedBy: [],
    branch: BRANCH,
  };
  expect(watchSkip(dir, dir, "main")(ticketForWatch)).toMatch(/check failed|retry/i);

  const fixerPrompts: { role: string; prompt: string }[] = [];
  await fix({
    cwd: dir,
    ticket: "f/01",
    log: quiet,
    warn: quiet,
    agent: (role) => fakeAgent("true", fixerPrompts, role),
    sandbox: noSandbox(),
    publisher: fullPublisher(BRANCH, { draft: true }),
  });
  expect(fixerPrompts.map((entry) => entry.role)).toEqual(["fixer"]);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-ticket-analysis-"));
  remote = mkdtempSync(join(tmpdir(), "isengard-ticket-analysis-remote-"));
  scratch = mkdtempSync(join(tmpdir(), "isengard-ticket-analysis-out-"));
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
  git(dir, "commit", "-qm", "tickets");
  git(dir, "push", "-q", "-u", "origin", "main");
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
  rmSync(remote, { recursive: true, force: true });
  rmSync(scratch, { recursive: true, force: true });
});

describe("ticket analysis pass, ordering, isolation and live status", () => {
  it("runs after check and before push, isolates the token, and records the exact commit", async () => {
    vi.stubEnv("ANALYZER_TOKEN", TOKEN);
    const reportPath = join(scratch, "report");
    const orderPath = join(scratch, "order");
    const duringStatusPath = join(scratch, "during-status.json");
    const agentEnvPath = join(scratch, "agent-env");
    writeAnalysisScript({ exitCode: 0, reportPath, orderPath, statusCopyPath: duringStatusPath });
    writeConfig({
      sandbox: "no-sandbox",
      pipeline: ["implementer", "reviewer"],
      check: [`echo check >> '${orderPath}'`],
      analysis: { commands: [ANALYZE_CMD], env: ["ANALYZER_TOKEN"], unreachableExitCode: 75 },
    });

    const prompts: { role: string; prompt: string }[] = [];
    let statusAtPr: LiveStatus | undefined;
    const { requests, result, logs } = await runTicketOnce(
      setStatus(
        "done",
        `printf '[%s][%s]' "$ANALYZER_TOKEN" "$ISENGARD_COMMIT" > '${agentEnvPath}'`,
      ),
      { sandbox: undefined },
      {
        prompts,
        onOpen: () => {
          statusAtPr = readStatus(dir);
          writeFileSync(orderPath, `${readFileSync(orderPath, "utf8")}publish\n`);
        },
      },
    );

    expect(result.results.map((r) => r.outcome)).toEqual(["done"]);
    const pr = requirePr(requests);
    expect(pr.draft).toBeUndefined();
    const head = git(dir, "rev-parse", `refs/heads/${BRANCH}`);
    const short = git(dir, "rev-parse", "--short", head);
    expect(readFileSync(orderPath, "utf8").trim().split("\n")).toEqual([
      "check",
      "analysis",
      "publish",
    ]);
    expect(readFileSync(reportPath, "utf8").trim().split("\n")).toEqual([
      BRANCH,
      "main",
      head,
      head,
      TOKEN,
      "0",
    ]);
    expect(readFileSync(agentEnvPath, "utf8")).toBe("[][]");
    for (const entry of prompts) expect(entry.prompt).toContain(NOTICE);
    expect(prompts.map((entry) => entry.role)).toEqual(["implementer", "reviewer"]);
    assertPassedAnalysisState({ head, short, pr, duringStatusPath, statusAtPr });
    assertNoTokenLeak({ prompts, logs, prBody: pr.body, agentEnvPath, duringStatusPath });
  });
});

describe("small tickets, feature branches and no check", () => {
  it("analyzes a small ticket without a check and uses a feature branch as ISENGARD_BASE", async () => {
    vi.stubEnv("ANALYZER_TOKEN", TOKEN);
    writeFileSync(
      join(dir, TICKET),
      "# Small thing\n\n**Blocked by:** None\n\n**Size:** small\n\n**Status:** ready-for-agent\n",
    );
    git(dir, "add", TICKET);
    git(dir, "commit", "-qm", "small ticket");
    git(dir, "push", "-q", "origin", "main");
    git(dir, "switch", "-q", "-c", "feature/f", "--no-track", "origin/main");
    const reportPath = join(scratch, "feature-report");
    writeAnalysisScript({ exitCode: 0, reportPath });
    git(dir, "push", "-q", "-u", "origin", "feature/f");
    writeConfig({
      featureBranch: "feature/{feature}",
      pipeline: ["implementer"],
      analysis: { commands: [ANALYZE_CMD], env: ["ANALYZER_TOKEN"] },
    });

    const { requests, result } = await runTicketOnce(setStatus("done"));
    expect(result.results.map((r) => r.outcome)).toEqual(["done"]);
    const head = git(dir, "rev-parse", `refs/heads/${BRANCH}`);
    const short = git(dir, "rev-parse", "--short", head);
    expect(readFileSync(reportPath, "utf8").trim().split("\n").slice(0, 4)).toEqual([
      BRANCH,
      "feature/f",
      head,
      head,
    ]);
    expect(requirePr(requests).base).toBe("feature/f");
    expect(requirePr(requests).body).toContain(`Analysis passed on commit \`${short}\`.`);
    expect("check" in requireTicketRecord()).toBe(false);
    expect(requireTicketRecord().analysis?.outcome).toBe("passed");
  });
});

describe("ticket analysis refusal", () => {
  it("opens a check-failed draft on refusal without a check, redacts findings, and integrates with watch", async () => {
    vi.stubEnv("ANALYZER_TOKEN", TOKEN);
    const reportPath = join(scratch, "refused-report");
    const duringStatusPath = join(scratch, "refused-during.json");
    writeAnalysisScript({
      exitCode: 8,
      reportPath,
      statusCopyPath: duringStatusPath,
      finding: "coverage-below-target-secret",
    });
    writeConfig({
      pipeline: ["implementer", "reviewer"],
      analysis: { commands: [ANALYZE_CMD], env: ["ANALYZER_TOKEN"], unreachableExitCode: 75 },
    });

    const reviewerReport = JSON.stringify({
      verdict: "ready",
      requirements: [{ criterion: 1, text: "Works", checked: true, how: "Ran tests" }],
      triedOn: "unit tests",
      fixed: [],
      privateDetails: "none",
    });
    const prompts: { role: string; prompt: string }[] = [];
    const { requests, result, logs } = await runTicketOnce(
      setStatus("done"),
      {},
      { prompts, reviewerStdout: `<review-report>${reviewerReport}</review-report>` },
    );

    expect(result.results.map((r) => r.outcome)).toEqual(["check-failed"]);
    const pr = requirePr(requests);
    expect(pr.draft).toBe(true);
    expect(pr.body).toContain("**Look at this first:** the project's analysis refused this change");
    expect(pr.body).toContain("Analysis refused this change.");
    expect(pr.body).toContain(".isengard/runs.jsonl");
    expect(pr.body).not.toContain(ANALYZE_CMD);
    expect(pr.body).not.toContain("coverage-below-target-secret");

    const head = git(dir, "rev-parse", `refs/heads/${BRANCH}`);
    const record = requireTicketRecord();
    expect(record.outcome).toBe("check-failed");
    expect(record.analysis?.outcome).toBe("refused");
    expect(record.analysis?.attempts.at(0)?.commit).toBe(head);
    const output = record.analysis?.attempts.at(0)?.commands.at(0)?.output ?? "";
    expect(output).toContain("coverage-below-target-secret");
    expect(output).toContain("***");
    expect(output).not.toContain(TOKEN);
    expect(readStatus(dir)?.finished.at(0)).toMatchObject({
      outcome: "check-failed",
      analysis: { state: "refused" },
    });
    expect(readFileSync(join(dir, ".isengard/status.json"), "utf8")).not.toContain(
      "coverage-below-target-secret",
    );
    await assertCheckFailedWatchAndFixer();
    assertNoTokenLeak({ prompts, logs, prBody: pr.body, duringStatusPath });
  });
});

it("says the check ran on the host in a draft opened after Analysis refused", async () => {
  writeConfig({
    sandbox: "no-sandbox",
    pipeline: ["implementer", "reviewer"],
    check: ["true"],
    analysis: { commands: ["exit 8"] },
  });
  const { requests, result } = await runTicketOnce(setStatus("done"));
  expect(result.results.map((r) => r.outcome)).toEqual(["check-failed"]);
  const pr = requirePr(requests);
  expect(pr.draft).toBe(true);
  expect(pr.body).toContain("Analysis refused this change.");
  expect(pr.body).toContain("- `true`: passed");
  expect(pr.body).toContain("Isengard ran the check on the host before this pull request opened");
});

describe("ticket analysis unreachable analyzer and ready-for-human", () => {
  it("opens the normal pull request when the analyzer is unreachable and omits the reason from public text", async () => {
    vi.stubEnv("ANALYZER_TOKEN", TOKEN);
    const reportPath = join(scratch, "unreachable-report");
    writeAnalysisScript({ exitCode: 75, reportPath, finding: "https://internal-analyzer.example" });
    writeConfig({
      pipeline: ["implementer"],
      analysis: { commands: [ANALYZE_CMD], env: ["ANALYZER_TOKEN"], unreachableExitCode: 75 },
    });

    const prompts: { role: string; prompt: string }[] = [];
    const { requests, result, logs } = await runTicketOnce(setStatus("done"), {}, { prompts });
    expect(result.results.map((r) => r.outcome)).toEqual(["done"]);
    const pr = requirePr(requests);
    expect(pr.draft).toBeUndefined();
    expect(pr.body).toContain("Analysis was not completed.");
    expect(pr.body).not.toContain(ANALYZE_CMD);
    expect(pr.body).not.toContain("internal-analyzer.example");
    expect(pr.body).not.toContain("could not be reached");

    const record = requireTicketRecord();
    expect(record.analysis?.outcome).toBe("not-analyzed");
    const attempt = record.analysis?.attempts.at(0);
    expect(attempt?.outcome).toBe("not-analyzed");
    if (attempt?.outcome === "not-analyzed") {
      expect(attempt.reason).toContain("could not be reached");
    }
    expect(readStatus(dir)?.finished.at(0)?.analysis).toEqual({ state: "not-analyzed" });
    assertNoTokenLeak({ prompts, logs, prBody: pr.body });
  });

  it("preserves the ready-for-human draft route on pass and not-analyzed", async () => {
    vi.stubEnv("ANALYZER_TOKEN", TOKEN);
    const reportPath = join(scratch, "human-report");
    writeAnalysisScript({ exitCode: 0, reportPath });
    writeConfig({
      pipeline: ["implementer"],
      analysis: { commands: [ANALYZE_CMD], env: ["ANALYZER_TOKEN"], unreachableExitCode: 75 },
    });

    const passedRun = await runTicketOnce(setStatus("ready-for-human"));
    expect(passedRun.result.results.map((r) => r.outcome)).toEqual(["ready-for-human"]);
    expect(requirePr(passedRun.requests).draft).toBe(true);
    expect(requirePr(passedRun.requests).body).toContain("a check only a human can do");
    expect(requirePr(passedRun.requests).body).toMatch(/Analysis passed on commit `[0-9a-f]+`\./);

    git(dir, "push", "origin", "--delete", BRANCH);
    git(dir, "branch", "-D", BRANCH);
    writeAnalysisScript({ exitCode: 75, reportPath });
    const unavailableRun = await runTicketOnce(setStatus("ready-for-human"));
    expect(unavailableRun.result.results.map((r) => r.outcome)).toEqual(["ready-for-human"]);
    expect(requirePr(unavailableRun.requests).draft).toBe(true);
    expect(requirePr(unavailableRun.requests).body).toContain("Analysis was not completed.");
  });
});

describe("when ticket analysis is skipped or unconfigured", () => {
  it("skips analysis when check fails, when there are no commits, and for plans", async () => {
    vi.stubEnv("ANALYZER_TOKEN", TOKEN);
    const sentinel = join(scratch, "analysis-ran");
    writeConfig({
      pipeline: ["implementer", "reviewer"],
      check: ["exit 1"],
      analysis: { commands: [`touch '${sentinel}'`], env: ["ANALYZER_TOKEN"] },
    });

    const failedCheck = await runTicketOnce(setStatus("done"));
    expect(failedCheck.result.results.map((r) => r.outcome)).toEqual(["check-failed"]);
    expect(existsSync(sentinel)).toBe(false);
    expect("analysis" in requireTicketRecord()).toBe(false);

    git(dir, "push", "origin", "--delete", BRANCH);
    git(dir, "branch", "-D", BRANCH);
    writeConfig({
      pipeline: ["implementer"],
      analysis: { commands: [`touch '${sentinel}'`], env: ["ANALYZER_TOKEN"] },
    });
    const noCommits = await runTicketOnce("true");
    expect(noCommits.result.results.map((r) => r.outcome)).toEqual(["no-commits"]);
    expect(existsSync(sentinel)).toBe(false);
    expect("analysis" in requireTicketRecord()).toBe(false);

    rmSync(join(dir, ".scratch/f/issues"), { recursive: true, force: true });
    writeFileSync(join(dir, ".scratch/f/spec.md"), "# Spec\n\n**Status:** ready-for-planner\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "plan ready");
    const planPrompts: { role: string; prompt: string }[] = [];
    const { publisher, requests } = fakePublisher();
    const planScript =
      "mkdir -p .scratch/f/issues && " +
      "printf '# One\\n\\n**Status:** ready-for-agent\\n' > .scratch/f/issues/01-one.md && " +
      "perl -pi -e 's/ready-for-planner/planned/' .scratch/f/spec.md && " +
      "git add -A && git commit -qm plan";
    const planResult = await plan({
      cwd: dir,
      feature: "f",
      log: quiet,
      warn: quiet,
      agent: (role) => fakeAgent(role === "reviewer" ? "true" : planScript, planPrompts, role),
      sandbox: noSandbox(),
      publisher,
    });
    expect(planResult.outcome).toBe("done");
    expect(existsSync(sentinel)).toBe(false);
    expect("analysis" in requireTicketRecord()).toBe(false);
    expect(requirePr(requests).body).not.toContain("Analysis");
    for (const entry of planPrompts) expect(entry.prompt).not.toContain(NOTICE);
  });

  it("leaves pull request text, records and live status byte-for-byte unchanged without analysis", async () => {
    writeConfig({ pipeline: ["implementer"] });
    const { requests, result } = await runTicketOnce(setStatus("done"));
    expect(result.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(requirePr(requests).body).toBe(
      [
        `Implements \`${TICKET}\`.`,
        "",
        "The agent marked the ticket done. Review the code and the ticket's ticked acceptance criteria.",
      ].join("\n"),
    );
    expect("analysis" in requireTicketRecord()).toBe(false);
    const finished = readStatus(dir)?.finished.at(0);
    expect(finished ? "analysis" in finished : true).toBe(false);
  });
});

function fullPublisher(branch: string, pr: Partial<OpenPullRequest> = {}): Publisher {
  return {
    openPullRequest: () => Promise.reject(new Error("unused")),
    findOpenPullRequest: ({ cwd }) =>
      Promise.resolve({
        number: 7,
        url: "https://example.test/pull/7",
        head: git(cwd, "rev-parse", `origin/${branch}`),
        draft: false,
        checks: [],
        ...pr,
      }),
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

describe("fixer and merger prompt notice propagation", () => {
  it("passes the analysis notice to fixer and merger when configured and leaves them unchanged without it", async () => {
    vi.stubEnv("ANALYZER_TOKEN", TOKEN);
    git(dir, "checkout", "-q", "-b", BRANCH);
    writeFileSync(
      join(dir, TICKET),
      "# Add the thing\n\n**Blocked by:** None\n\n**Status:** done\n",
    );
    writeFileSync(join(dir, "shared.txt"), "branch\n");
    git(dir, "add", TICKET, "shared.txt");
    git(dir, "commit", "-qm", "branch work");
    git(dir, "push", "-q", "-u", "origin", BRANCH);
    git(dir, "checkout", "-q", "main");
    writeFileSync(join(dir, "shared.txt"), "main\n");
    git(dir, "add", "shared.txt");
    git(dir, "commit", "-qm", "main conflict");
    git(dir, "push", "-q", "origin", "main");

    const captureFixPrompt = async () => {
      const prompts: { role: string; prompt: string }[] = [];
      await fix({
        cwd: dir,
        ticket: "f/01",
        note: "Check naming",
        log: quiet,
        warn: quiet,
        agent: (role) => fakeAgent("true", prompts, role),
        sandbox: noSandbox(),
        publisher: fullPublisher(BRANCH),
      });
      return prompts.at(0)?.prompt ?? "";
    };
    const captureMergePrompt = async () => {
      const prompts: { role: string; prompt: string }[] = [];
      await merge({
        cwd: dir,
        ticket: "f/01",
        log: quiet,
        warn: quiet,
        agent: (role) => fakeAgent("true", prompts, role),
        sandbox: noSandbox(),
        publisher: fullPublisher(BRANCH),
      });
      return prompts.at(0)?.prompt ?? "";
    };

    writeConfig({ sandbox: "no-sandbox" });
    const plainFix = await captureFixPrompt();
    const plainMerge = await captureMergePrompt();

    writeConfig({
      sandbox: "no-sandbox",
      analysis: { commands: [ANALYZE_CMD], env: ["ANALYZER_TOKEN"] },
    });
    const analysisFix = await captureFixPrompt();
    const analysisMerge = await captureMergePrompt();

    expect(plainFix).not.toContain(NOTICE);
    expect(plainMerge).not.toContain(NOTICE);
    expect(analysisFix).toContain(NOTICE);
    expect(analysisMerge).toContain(NOTICE);
    expect(analysisFix.replace(`\n\n${NOTICE}`, "")).toBe(plainFix);
    expect(analysisMerge.replace(`\n\n${NOTICE}`, "")).toBe(plainMerge);
    for (const prompt of [analysisFix, analysisMerge]) {
      expect(prompt).not.toContain(TOKEN);
      expect(prompt).not.toContain(ANALYZE_CMD);
      expect(prompt).not.toContain("ANALYZER_TOKEN");
      expect(prompt).not.toContain("analysis.env");
    }
  });
});
