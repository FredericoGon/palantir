import { execFile, execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { claudeCode, type AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CODEX_HOLD_SCHEMA_VERSION,
  codexHoldHolder,
  codexHoldPath,
  type CodexHold,
} from "../src/adapters/codex-hold.ts";
import { restoreIsengardHome, signInCodexForTest } from "./codex-hold-fixture.ts";
import { fakeCodexAppServer, trialReadAt, trialReply } from "./codex-quota-fixture.ts";
import { answer } from "../src/answer.ts";
import type { PullRequestOpener, PullRequestRequest } from "../src/publisher.ts";
import { projectQuotas, type ProviderQuota } from "../src/quota.ts";
import { codexHome } from "../src/home.ts";
import { RECORDS_DIR, RECORDS_FILE } from "../src/records.ts";
import { run } from "../src/session.ts";
import { readStatus } from "../src/status.ts";
import { timeLimit } from "./time-limit.ts";

let scratchRoot: string;
let homeDir: string;
let savedHome: string | undefined;
let streamSeq = 0;

const T1 = ".scratch/f/issues/01-a.md";
const T2 = ".scratch/f/issues/02-b.md";
const B1 = "sandcastle/f/01-a";
const B2 = "sandcastle/f/02-b";
const SESSION_ID = "4f2c0d0e-52d1-4a4e-9a57-3c2f4c1d9b99";
const NOW = new Date("2026-12-24T12:00:00.000Z");
const RESET_LATER = "2026-12-24T18:00:00.000Z";
const noop = (): void => undefined;

const CODEX_ENTRY = {
  name: "codex",
  agents: {
    implementer: { model: "gpt-6.2-sol" },
    reviewer: { model: "gpt-6.2-sol" },
    planner: { model: "gpt-6.2-sol" },
    merger: { model: "gpt-6.2-sol" },
  },
};

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const ticketText = (title: string, blockedBy = "None", status = "ready-for-agent"): string =>
  `# ${title}\n\n**Blocked by:** ${blockedBy}\n\n**Status:** ${status}\n`;

const markDone = (path: string): string =>
  `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** done/' ${path} && git add -A && git commit -qm work`;

const askQuestion = (path: string): string =>
  [
    `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** needs-info/' ${path}`,
    `printf '\\n## Questions\\n\\n### Question 1\\n\\n- **What**: Pick A or B.\\n- **Why**: Ambiguous.\\n- **Options**: A or B.\\n' >> ${path}`,
    `git add -A && git commit -qm "ask question"`,
  ].join(" && ");

const codexQuota = (remaining: number): ProviderQuota => ({
  provider: "codex",
  limits: [{ label: "5-hour", remaining, resetsAt: RESET_LATER, readAt: NOW.toISOString() }],
});

interface ProjectFixture {
  readonly dir: string;
  readonly remote: string;
}

function createProject(
  name: string,
  config: Record<string, unknown>,
  tickets: readonly { path: string; title: string }[] = [{ path: T1, title: "First" }],
): ProjectFixture {
  const dir = join(scratchRoot, name);
  const remote = join(scratchRoot, `${name}-remote.git`);
  mkdirSync(dir, { recursive: true });
  mkdirSync(remote, { recursive: true });
  git(remote, "init", "--bare", "-b", "main");
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "Test");
  git(dir, "remote", "add", "origin", remote);
  mkdirSync(join(dir, ".scratch/f/issues"), { recursive: true });
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(join(dir, ".scratch/f/spec.md"), "# Spec\n");
  for (const item of tickets) writeFileSync(join(dir, item.path), ticketText(item.title));
  writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify(config));
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
  git(dir, "push", "-u", "-q", "origin", "main");
  return { dir, remote };
}

function fakePublisher(onOpen?: (request: PullRequestRequest) => void) {
  const requests: PullRequestRequest[] = [];
  const publisher: PullRequestOpener = {
    openPullRequest(request) {
      requests.push(request);
      onOpen?.(request);
      git(request.cwd, "push", "-u", "origin", request.branch);
      return Promise.resolve(`https://example.test/pull/${String(requests.length)}`);
    },
  };
  return { requests, publisher };
}

function fakeAgent(
  script: string,
  providerName = "codex",
  onCommand?: (prompt: string) => void,
): AgentProvider {
  return {
    name: providerName,
    env: {},
    captureSessions: false,
    buildPrintCommand: ({ prompt }) => {
      onCommand?.(prompt);
      return { command: `sh -c '${script.replaceAll("'", "'\\''")}'` };
    },
    parseStreamLine: () => [],
  };
}

function resumableAgent(
  providerName: string,
  scriptForPrompt: (prompt: string) => { shell: string; reply: string },
): AgentProvider {
  const base = claudeCode("sonnet");
  return {
    ...base,
    name: providerName,
    env: {},
    captureSessions: false,
    sessionStorage: {
      captureToHost: () => Promise.resolve(),
      resumeIntoSandbox: () => Promise.resolve(),
      readHostSession: () => Promise.resolve(undefined),
      existsOnHost: () => Promise.resolve(true),
      hostSessionFilePath: () => undefined,
      findByIdOnHost: () => Promise.resolve({ path: "/fake", searchedRoot: "/fake" }),
    },
    buildPrintCommand: ({ prompt }) => {
      const { shell, reply } = scriptForPrompt(prompt);
      const stream = join(scratchRoot, `stream-${String(streamSeq++)}.jsonl`);
      const lines = [
        JSON.stringify({
          type: "system",
          subtype: "init",
          cwd: "/work",
          session_id: SESSION_ID,
          model: "gpt-6.2-sol",
          permissionMode: "default",
        }),
        JSON.stringify({
          type: "assistant",
          message: { content: [{ type: "text", text: reply }] },
        }),
        JSON.stringify({
          type: "result",
          subtype: "success",
          is_error: false,
          session_id: SESSION_ID,
          usage: {
            input_tokens: 1,
            output_tokens: 2,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
          },
          result: reply,
        }),
      ];
      writeFileSync(stream, `${lines.join("\n")}\n`);
      const command = `${shell} && cat '${stream}'`;
      return { command: `sh -c '${command.replaceAll("'", "'\\''")}'` };
    },
  };
}

function waitForFile(path: string, timeoutMs = timeLimit(15_000)): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const check = (): void => {
      if (existsSync(path)) {
        resolve();
        return;
      }
      if (Date.now() > deadline) {
        reject(new Error(`Timed out waiting for ${path}`));
        return;
      }
      setTimeout(check, 20);
    };
    check();
  });
}

async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ["-e", "0"], { stdio: "ignore" });
  await new Promise((resolve) => child.once("exit", resolve));
  return child.pid ?? 0;
}

const branchList = (cwd: string): string[] =>
  git(cwd, "branch", "--format=%(refname:short)").split("\n").filter(Boolean);

interface GatedCodexRun {
  finish(): Promise<Awaited<ReturnType<typeof run>>>;
}

async function startGatedCodexRun(cwd: string, tag: string): Promise<GatedCodexRun> {
  const entered = join(scratchRoot, `${tag}-entered`);
  const release = join(scratchRoot, `${tag}-release`);
  const gateScript = [
    `touch '${entered}'`,
    `while [ ! -f '${release}' ]; do sleep 0.02; done`,
    markDone(T1),
  ].join(" && ");
  const pub = fakePublisher();
  const promise = run({
    cwd,
    dryRun: false,
    log: noop,
    warn: noop,
    agent: (role) => fakeAgent(role === "implementer" ? gateScript : "true"),
    sandbox: noSandbox(),
    publisher: pub.publisher,
  });
  await waitForFile(entered);
  return {
    finish: () => {
      if (!existsSync(release)) writeFileSync(release, "go");
      return promise;
    },
  };
}

beforeEach(() => {
  savedHome = process.env.ISENGARD_HOME;
  scratchRoot = mkdtempSync(join(tmpdir(), "isengard-codex-session-"));
  homeDir = join(scratchRoot, "isengard-home");
  mkdirSync(homeDir, { recursive: true, mode: 0o700 });
  process.env.ISENGARD_HOME = homeDir;
  signInCodexForTest();
});

afterEach(() => {
  restoreIsengardHome(savedHome);
  rmSync(scratchRoot, { recursive: true, force: true });
});

const cli = join(import.meta.dirname, "../src/cli.ts");
const startQuotaCommand = (cwd: string) =>
  promisify(execFile)(process.execPath, [cli, "quota", "--json"], {
    cwd,
    timeout: timeLimit(15_000),
  });

describe("Codex quota and ticket work across projects", () => {
  it("lets a ticket take the hold when a live app-server answers in another process", async () => {
    const projectA = createProject("project-a", { retro: false, providers: [CODEX_ENTRY] });
    const projectB = createProject("project-b", { retro: false, providers: [CODEX_ENTRY] });
    const trace = fakeCodexAppServer(trialReply, "delayed");
    const reading = startQuotaCommand(projectA.dir);
    try {
      await waitForFile(trace);
      expect(codexHoldHolder()).toMatchObject({ kind: "quota" });
      const result = await run({
        cwd: projectB.dir,
        dryRun: false,
        ticket: "f/01",
        ignoreQuota: true,
        log: noop,
        warn: noop,
        agent: (role) => fakeAgent(role === "implementer" ? markDone(T1) : "true"),
        sandbox: noSandbox(),
        publisher: fakePublisher().publisher,
      });
      expect(result.results.at(0)?.outcome).toBe("done");
    } finally {
      await reading;
    }
    expect(codexHoldHolder()).toBeUndefined();
  });

  it("uses the cache without touching the sign-in during a run in another project", async () => {
    const projectA = createProject("project-a", {
      retro: false,
      minQuotaPercent: 0,
      providers: [CODEX_ENTRY],
    });
    const projectB = createProject("project-b", { retro: false, providers: [CODEX_ENTRY] });
    const trace = fakeCodexAppServer(trialReply);
    const live = await projectQuotas(projectB.dir, trialReadAt);
    expect(live.quotas.at(0)?.limits).toHaveLength(2);
    const gated = await startGatedCodexRun(projectA.dir, "quota-busy");
    try {
      const debris = join(codexHome(), "discard-me");
      writeFileSync(debris, "belongs to the current role");
      expect(await projectQuotas(projectB.dir, trialReadAt)).toEqual(live);
      const afterReset = await projectQuotas(projectB.dir, new Date("2026-12-25T00:00:00Z"));
      expect(afterReset.quotas.at(0)?.limits.map((limit) => limit.remaining)).toEqual([null, 0.97]);
      writeFileSync(join(homeDir, "quota", "codex.json"), "{unreadable");
      const corrupt = await projectQuotas(projectB.dir, trialReadAt);
      expect(corrupt.quotas.at(0)?.unknown).toBeDefined();
      expect(existsSync(debris)).toBe(true);
      expect(readFileSync(trace, "utf8")).toBe(
        "initialize\ninitialized\naccount/rateLimits/read\n",
      );
    } finally {
      await gated.finish();
    }
  });

  it("stops a silent app-server after ten seconds and serves saved figures to another project meanwhile", async () => {
    const projectA = createProject("project-a", { providers: [CODEX_ENTRY] });
    const projectB = createProject("project-b", { providers: [CODEX_ENTRY] });
    const trace = fakeCodexAppServer(trialReply);
    const live = await projectQuotas(projectB.dir, trialReadAt);
    rmSync(trace);
    fakeCodexAppServer(trialReply, "hang");
    const started = performance.now();
    const reading = startQuotaCommand(projectA.dir);
    try {
      await waitForFile(trace);
      expect(codexHoldHolder()).toMatchObject({ kind: "quota" });
      expect(await projectQuotas(projectB.dir, trialReadAt)).toEqual(live);
    } finally {
      const timedOut = await reading;
      expect(timedOut.stdout).toContain("timed out after 10 seconds");
    }
    expect(performance.now() - started).toBeGreaterThanOrEqual(10_000);
    expect(codexHoldHolder()).toBeUndefined();
    expect(readFileSync(trace, "utf8")).toBe("initialize\ninitialized\naccount/rateLimits/read\n");
  });
});

describe("isengard run: Codex hold contention across projects", () => {
  it("refuses a named Codex ticket immediately while a session skips it and continues with another provider", async () => {
    const projectA = createProject("project-a", { retro: false, providers: [CODEX_ENTRY] });
    const projectB = createProject(
      "project-b",
      { retro: false, providers: [{ name: "claude-code" }, CODEX_ENTRY] },
      [
        { path: T1, title: "Codex work" },
        { path: T2, title: "Claude work" },
      ],
    );
    const pubB = fakePublisher();
    const logsB: string[] = [];
    const refusal = "Codex is in use by project-a (ticket f/01).";
    const gatedA = await startGatedCodexRun(projectA.dir, "a");

    try {
      expect(codexHoldHolder()).toMatchObject({
        kind: "work",
        project: "project-a",
        ticket: "f/01",
      });
      await expect(
        run({
          cwd: projectB.dir,
          dryRun: false,
          ticket: "f/01",
          provider: "codex",
          log: noop,
          warn: noop,
          agent: () => fakeAgent(markDone(T1)),
          sandbox: noSandbox(),
          publisher: pubB.publisher,
        }),
      ).rejects.toThrow(refusal);
      expect(branchList(projectB.dir)).toEqual(["main"]);
      expect(readStatus(projectB.dir)).toBeUndefined();
      expect(existsSync(join(projectB.dir, RECORDS_DIR, RECORDS_FILE))).toBe(false);

      const sessionB = await run({
        cwd: projectB.dir,
        dryRun: false,
        providerFor: { "f/01": "codex", "f/02": "claude-code" },
        log: (l) => logsB.push(l),
        warn: (l) => logsB.push(l),
        agent: (role, settings) =>
          fakeAgent(role === "implementer" ? markDone(T2) : "true", settings.provider),
        sandbox: noSandbox(),
        publisher: pubB.publisher,
      });

      expect(sessionB.skipped.map((s) => [s.ticket.id, s.reason])).toEqual([["f/01", refusal]]);
      expect(sessionB.results.map((r) => [r.ticket.id, r.outcome])).toEqual([["f/02", "done"]]);
      expect(branchList(projectB.dir)).not.toContain(B1);
      expect(pubB.requests.map((r) => r.branch)).toEqual([B2]);
      expect(readStatus(projectB.dir)?.skipped.map((s) => [s.ticket, s.reason])).toEqual([
        ["f/01", refusal],
      ]);
      expect(logsB.join("\n")).toContain(`Skipping ${T1}: ${refusal}`);
      expect(git(projectB.dir, "log", "--all", "--format=%B")).not.toContain("project-a");
      expect(pubB.requests.map((r) => `${r.title}\n${r.body}`).join("\n")).not.toContain(
        "project-a",
      );
    } finally {
      const resultA = await gatedA.finish();
      expect(resultA.results.map((r) => [r.ticket.id, r.outcome])).toEqual([["f/01", "done"]]);
    }
    expect(codexHoldHolder()).toBeUndefined();

    const retryB = await run({
      cwd: projectB.dir,
      dryRun: false,
      ticket: "f/01",
      provider: "codex",
      log: noop,
      warn: noop,
      agent: (role) => fakeAgent(role === "implementer" ? markDone(T1) : "true"),
      sandbox: noSandbox(),
      publisher: pubB.publisher,
    });
    expect(retryB.results.map((r) => [r.ticket.id, r.outcome])).toEqual([["f/01", "done"]]);
    expect(codexHoldHolder()).toBeUndefined();
  });
});

function fixUpScript(
  role: string,
  prompt: string,
  seen: (stage: string) => void,
): { shell: string; reply: string } {
  if (prompt.includes("<retro>")) {
    seen(`${role}-retro`);
    return { shell: "true", reply: '<retro>{"findings":[],"failedCommands":[]}</retro>' };
  }
  if (prompt.startsWith("Your report is incomplete")) {
    seen("reviewer-report");
    return { shell: "true", reply: "Done." };
  }
  if (prompt.includes("these commands failed")) {
    seen("check-fixup");
    return {
      shell: "echo ok > pass.ok && git add pass.ok && git commit -qm fix-check",
      reply: "Fixed check.",
    };
  }
  seen(role);
  return { shell: role === "implementer" ? markDone(T1) : "true", reply: "Done." };
}

describe("isengard run: hold survives roles, retros and check fix-up", () => {
  it("keeps one hold across roles, report requests, retros, the between-role gap and a check fix-up, then releases it", async () => {
    const projectA = createProject("project-a", {
      retro: true,
      check: ["test -f pass.ok"],
      providers: [CODEX_ENTRY],
    });
    const projectB = createProject("project-b", { retro: false, providers: [CODEX_ENTRY] });
    const observed: { stage: string; hold: CodexHold | undefined }[] = [];
    const seen = (stage: string): void => {
      observed.push({ stage, hold: codexHoldHolder() });
    };
    const pub = fakePublisher(() => {
      seen("open-pr");
    });

    let tick = 0;
    const clock = (): Date => new Date(NOW.getTime() + tick++ * 1000);
    const result = await run({
      cwd: projectA.dir,
      dryRun: false,
      now: clock,
      readQuota: () => {
        if (observed.length > 0) seen("between-roles-quota");
        return codexQuota(0.8);
      },
      log: noop,
      warn: noop,
      agent: (role) => resumableAgent("codex", (prompt) => fixUpScript(role, prompt, seen)),
      sandbox: noSandbox(),
      publisher: pub.publisher,
    });

    expect(result.results.map((r) => [r.ticket.id, r.outcome])).toEqual([["f/01", "done"]]);
    expect(observed.map((o) => o.stage)).toEqual([
      "implementer",
      "implementer-retro",
      "between-roles-quota",
      "reviewer",
      "reviewer-report",
      "reviewer-retro",
      "between-roles-quota",
      "check-fixup",
      "reviewer-report",
      "reviewer-retro",
      "open-pr",
    ]);
    expect(new Set(observed.map((o) => o.hold?.claimedAt)).size).toBe(1);
    for (const entry of observed) {
      expect(entry.hold).toMatchObject({ kind: "work", project: "project-a", ticket: "f/01" });
    }
    expect(codexHoldHolder()).toBeUndefined();

    const resultB = await run({
      cwd: projectB.dir,
      dryRun: false,
      log: noop,
      warn: noop,
      agent: (role) => fakeAgent(role === "implementer" ? markDone(T1) : "true"),
      sandbox: noSandbox(),
      publisher: fakePublisher().publisher,
    });
    expect(resultB.results.map((r) => [r.ticket.id, r.outcome])).toEqual([["f/01", "done"]]);
    expect(codexHoldHolder()).toBeUndefined();
  });
});

describe("isengard run: multiple Codex tickets in one session", () => {
  it("takes and releases distinct holds in turn for two Codex tickets in one session", async () => {
    const project = createProject("project-a", { retro: false, providers: [CODEX_ENTRY] }, [
      { path: T1, title: "First" },
      { path: T2, title: "Second" },
    ]);
    let tick = 0;
    const clock = (): Date => new Date(NOW.getTime() + tick++ * 1000);
    const holdsSeen: (CodexHold | undefined)[] = [];
    const pub = fakePublisher();

    const result = await run({
      cwd: project.dir,
      dryRun: false,
      now: clock,
      log: noop,
      warn: noop,
      agent: (role) =>
        fakeAgent(
          role === "implementer" ? `${markDone(T1)} ; ${markDone(T2)} || true` : "true",
          "codex",
          () => {
            if (role === "implementer") holdsSeen.push(codexHoldHolder());
          },
        ),
      sandbox: noSandbox(),
      publisher: pub.publisher,
    });

    expect(result.results.map((r) => [r.ticket.id, r.outcome])).toEqual([
      ["f/01", "done"],
      ["f/02", "done"],
    ]);
    expect(holdsSeen).toHaveLength(2);
    expect(holdsSeen.at(0)).toMatchObject({ kind: "work", project: "project-a", ticket: "f/01" });
    expect(holdsSeen.at(1)).toMatchObject({ kind: "work", project: "project-a", ticket: "f/02" });
    expect(holdsSeen.at(0)?.claimedAt).not.toBe(holdsSeen.at(1)?.claimedAt);
    expect(codexHoldHolder()).toBeUndefined();
  });
});

describe("isengard run: Codex hold release on failed, stopped and crashed exits", () => {
  it("releases the hold on failed and stopped (aborted) outcomes", async () => {
    const project = createProject("project-a", { retro: false, providers: [CODEX_ENTRY] });
    const pub = fakePublisher();

    const failed = await run({
      cwd: project.dir,
      dryRun: false,
      log: noop,
      warn: noop,
      agent: () => fakeAgent("exit 1"),
      sandbox: noSandbox(),
      publisher: pub.publisher,
    });
    expect(failed.results.map((r) => r.outcome)).toEqual(["failed"]);
    expect(codexHoldHolder()).toBeUndefined();

    const controller = new AbortController();
    const entered = join(scratchRoot, "stop-entered");
    const stoppedRun = run({
      cwd: project.dir,
      dryRun: false,
      signal: controller.signal,
      log: noop,
      warn: noop,
      agent: () => fakeAgent(`touch '${entered}' && sleep 30`),
      sandbox: noSandbox(),
      publisher: pub.publisher,
    });
    await waitForFile(entered);
    expect(codexHoldHolder()).toMatchObject({ kind: "work", project: "project-a", ticket: "f/01" });
    controller.abort(new Error("stopped"));
    const stopped = await stoppedRun;
    expect(stopped.results.map((r) => r.outcome)).toEqual(["failed"]);
    expect(codexHoldHolder()).toBeUndefined();
  });

  it("replaces a stale hold left by a crashed process", async () => {
    const project = createProject("project-b", { retro: false, providers: [CODEX_ENTRY] });
    writeFileSync(
      codexHoldPath(),
      JSON.stringify({
        schemaVersion: CODEX_HOLD_SCHEMA_VERSION,
        pid: await deadPid(),
        processStart: "crashed",
        claimedAt: "2026-12-24T09:00:00.000Z",
        kind: "work",
        project: "project-a",
        ticket: "f/03",
      }),
    );
    let activeDuringRun: CodexHold | undefined;

    const result = await run({
      cwd: project.dir,
      dryRun: false,
      log: noop,
      warn: noop,
      agent: (role) =>
        fakeAgent(role === "implementer" ? markDone(T1) : "true", "codex", () => {
          if (role === "implementer") activeDuringRun = codexHoldHolder();
        }),
      sandbox: noSandbox(),
      publisher: fakePublisher().publisher,
    });

    expect(result.results.map((r) => [r.ticket.id, r.outcome])).toEqual([["f/01", "done"]]);
    expect(activeDuringRun).toMatchObject({
      kind: "work",
      pid: process.pid,
      project: "project-b",
      ticket: "f/01",
    });
    expect(codexHoldHolder()).toBeUndefined();
  });
});

describe("isengard run: answered and paused Codex tickets returning through run()", () => {
  it("releases on waiting-for-answer and paused outcomes, and takes a hold on the ticket's provider when returning", async () => {
    const projectA = createProject("project-a", {
      retro: false,
      providers: [{ name: "claude-code" }, CODEX_ENTRY],
    });
    const projectB = createProject("project-b", { retro: false, providers: [CODEX_ENTRY] });
    const pubA = fakePublisher();

    const asked = await run({
      cwd: projectA.dir,
      dryRun: false,
      provider: "codex",
      log: noop,
      warn: noop,
      agent: () => fakeAgent(askQuestion(T1), "codex"),
      sandbox: noSandbox(),
      publisher: pubA.publisher,
    });
    expect(asked.results.map((r) => r.outcome)).toEqual(["asked"]);
    expect(codexHoldHolder()).toBeUndefined();

    await answer({ cwd: projectA.dir, ticket: "f/01", text: "Pick A.", noResume: true, log: noop });
    const gatedB = await startGatedCodexRun(projectB.dir, "b");
    try {
      await expect(
        run({
          cwd: projectA.dir,
          dryRun: false,
          ticket: "f/01",
          log: noop,
          warn: noop,
          agent: () => fakeAgent(markDone(T1)),
          sandbox: noSandbox(),
          publisher: pubA.publisher,
        }),
      ).rejects.toThrow("Codex is in use by project-b (ticket f/01).");
    } finally {
      await gatedB.finish();
    }
    expect(codexHoldHolder()).toBeUndefined();

    let quotaCalls = 0;
    const answerHolds: (CodexHold | undefined)[] = [];
    const paused = await run({
      cwd: projectA.dir,
      dryRun: false,
      now: () => NOW,
      readQuota: () => codexQuota(++quotaCalls === 1 ? 0.8 : 0.03),
      log: noop,
      warn: noop,
      agent: (role, settings) =>
        fakeAgent(role === "implementer" ? markDone(T1) : "true", settings.provider, () => {
          answerHolds.push(codexHoldHolder());
        }),
      sandbox: noSandbox(),
      publisher: pubA.publisher,
    });
    expect(paused.results.map((r) => [r.outcome, r.pause?.provider])).toEqual([
      ["paused", "codex"],
    ]);
    expect(answerHolds.at(0)).toMatchObject({ kind: "work", project: "project-a", ticket: "f/01" });
    expect(codexHoldHolder()).toBeUndefined();

    const pauseHolds: (CodexHold | undefined)[] = [];
    const finished = await run({
      cwd: projectA.dir,
      dryRun: false,
      now: () => NOW,
      readQuota: () => codexQuota(0.8),
      log: noop,
      warn: noop,
      agent: (_role, settings) =>
        fakeAgent("true", settings.provider, () => {
          pauseHolds.push(codexHoldHolder());
        }),
      sandbox: noSandbox(),
      publisher: pubA.publisher,
    });
    expect(finished.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(pauseHolds.at(0)).toMatchObject({ kind: "work", project: "project-a", ticket: "f/01" });
    expect(codexHoldHolder()).toBeUndefined();
  });
});

describe("isengard run: Codex hold release on pre-ticket low quota", () => {
  it("releases the hold when the first role is refused or skipped for low quota", async () => {
    const project = createProject("project-a", { retro: false, providers: [CODEX_ENTRY] });
    const holdsDuringQuota: (CodexHold | undefined)[] = [];
    const lowQuota = (): ProviderQuota => {
      holdsDuringQuota.push(codexHoldHolder());
      return codexQuota(0.03);
    };

    await expect(
      run({
        cwd: project.dir,
        dryRun: false,
        ticket: "f/01",
        now: () => NOW,
        readQuota: lowQuota,
        log: noop,
        warn: noop,
        agent: () => fakeAgent(markDone(T1)),
        sandbox: noSandbox(),
        publisher: fakePublisher().publisher,
      }),
    ).rejects.toThrow("5-hour");
    expect(codexHoldHolder()).toBeUndefined();

    const skipped = await run({
      cwd: project.dir,
      dryRun: false,
      now: () => NOW,
      readQuota: lowQuota,
      log: noop,
      warn: noop,
      agent: () => fakeAgent(markDone(T1)),
      sandbox: noSandbox(),
      publisher: fakePublisher().publisher,
    });
    expect(skipped.results).toEqual([]);
    expect(skipped.skipped).toHaveLength(1);
    expect(skipped.skipped.at(0)?.reason).toContain("5-hour");
    expect(holdsDuringQuota).toHaveLength(4);
    expect(holdsDuringQuota.at(0)).toBeUndefined();
    expect(holdsDuringQuota.at(1)).toMatchObject({
      kind: "work",
      project: "project-a",
      ticket: "f/01",
    });
    expect(holdsDuringQuota.at(2)).toBeUndefined();
    expect(holdsDuringQuota.at(3)).toMatchObject({
      kind: "work",
      project: "project-a",
      ticket: "f/01",
    });
    expect(codexHoldHolder()).toBeUndefined();
  });
});
