import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeCode, type AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { answer } from "../src/answer.ts";
import { plan } from "../src/plan.ts";
import type { PullRequestOpener } from "../src/publisher.ts";
import type { RunRecord, TicketRecord } from "../src/records.ts";
import { run } from "../src/session.ts";

let dir: string;
let home: string;

const TICKET = ".scratch/f/issues/01-a.md";
const SPEC = ".scratch/f/spec.md";
const SESSION = "6f1c0d0e-52d1-4a4e-9a57-3c2f4c1d9b10";
const RETRO_REPLY = '<retro>{"findings":[],"failedCommands":[]}</retro>';
const quiet = (): void => undefined;
const publisher: PullRequestOpener = {
  openPullRequest: () => Promise.resolve("https://example.test/pull/1"),
};

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function resumableAgent(scriptForCall: () => string, streamFile: string): AgentProvider {
  const lines = [
    JSON.stringify({
      type: "system",
      subtype: "init",
      cwd: "/work",
      session_id: SESSION,
      model: "claude-sonnet-5-5",
      permissionMode: "default",
    }),
    JSON.stringify({
      type: "assistant",
      message: { content: [{ type: "text", text: RETRO_REPLY }] },
    }),
    JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      session_id: SESSION,
      result: RETRO_REPLY,
    }),
  ];
  writeFileSync(streamFile, `${lines.join("\n")}\n`);
  return {
    ...claudeCode("sonnet"),
    name: "claude-code",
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
    buildPrintCommand: () => {
      const script = scriptForCall();
      return {
        command: `sh -c '${`${script}; cat '${streamFile}'`.replaceAll("'", "'\\''")}'`,
      };
    },
  };
}

const fakeAgent = (scriptForCall: () => string, name = "fake"): AgentProvider => ({
  name,
  env: {},
  captureSessions: false,
  buildPrintCommand: () => {
    const script = scriptForCall();
    return { command: `sh -c '${script.replaceAll("'", "'\\''")}'` };
  },
  parseStreamLine: () => [],
});

function readRecords(): (RunRecord | TicketRecord)[] {
  return readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as RunRecord | TicketRecord);
}

function readTicketRecords(): TicketRecord[] {
  return readRecords().filter((record): record is TicketRecord => record.kind === "ticket");
}

function writeTicket(status = "ready-for-agent"): void {
  mkdirSync(join(dir, ".scratch/f/issues"), { recursive: true });
  writeFileSync(
    join(dir, TICKET),
    `# Add feature\n\n**Blocked by:** None\n\n**Status:** ${status}\n`,
  );
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "add ticket");
}

function writeConfig(config: unknown): void {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify(config));
}

const markDone = `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** done/' ${TICKET}`;
const askQuestion = `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** needs-info/' ${TICKET} && printf '\\n## Questions\\n\\n### Question 1\\n\\n**What:** Choice?\\n' >> ${TICKET}`;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-cl-session-"));
  home = mkdtempSync(join(tmpdir(), "isengard-cl-home-"));
  process.env.ISENGARD_HOME = home;
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "t@example.test");
  writeFileSync(join(dir, ".gitignore"), ".sandcastle/\n.isengard/\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
});

afterEach(() => {
  for (const folder of [dir, home]) rmSync(folder, { recursive: true, force: true });
});

describe("TicketRecord changedLines on run pipelines", () => {
  it("measures pipeline commits including fix-ups and Retro while excluding .scratch/ and lockfiles", async () => {
    writeTicket();
    writeConfig({
      pipeline: ["implementer"],
      retro: true,
      check: ["test -f fixed.txt"],
    });
    const scripts = [
      `mkdir -p src && printf 'a\\nb\\nc\\n' > src/app.ts && printf 'lock1\\nlock2\\nlock3\\n' > package-lock.json && ${markDone} && git add -A && git commit -qm impl`,
      `mkdir -p docs && printf 'l1\\nl2\\n' > docs/lesson.md && git add -A && git commit -qm retro`,
      `printf 'ok\\n' > fixed.txt && git add -A && git commit -qm fixup`,
      "true",
    ];
    const streamFile = join(home, "stream.jsonl");
    const result = await run({
      cwd: dir,
      dryRun: false,
      log: quiet,
      warn: quiet,
      agent: () => resumableAgent(() => scripts.shift() ?? "true", streamFile),
      sandbox: noSandbox(),
      publisher,
      providerRefusal: () => undefined,
    });

    expect(result.results.at(0)?.outcome).toBe("done");
    expect(readTicketRecords().at(-1)?.changedLines).toBe(6);
  });

  it("records measured zero when commits only change excluded files", async () => {
    writeTicket();
    writeConfig({ pipeline: ["implementer"], retro: false });
    const onlyExcluded = `printf 'lock\\n' > package-lock.json && ${markDone} && git add -A && git commit -qm excluded`;

    await run({
      cwd: dir,
      dryRun: false,
      log: quiet,
      warn: quiet,
      agent: () => fakeAgent(() => onlyExcluded),
      sandbox: noSandbox(),
      publisher,
      providerRefusal: () => undefined,
    });

    expect(readTicketRecords().at(-1)?.changedLines).toBe(0);
  });

  it("omits changedLines when the pipeline produces no commits", async () => {
    writeTicket();
    writeConfig({ pipeline: ["implementer"], retro: false });

    await run({
      cwd: dir,
      dryRun: false,
      log: quiet,
      warn: quiet,
      agent: () => fakeAgent(() => "true"),
      sandbox: noSandbox(),
      publisher,
      providerRefusal: () => undefined,
    });

    const ticketRecord = readTicketRecords().at(-1);
    expect(ticketRecord?.outcome).toBe("no-commits");
    expect(ticketRecord).not.toHaveProperty("changedLines");
  });
});

it("measures commits left by a failed agent without changing its Run record", async () => {
  writeTicket();
  writeConfig({ pipeline: ["implementer"], retro: false });
  const script =
    "printf 'a\\nb\\nc\\n' > file.ts && git add file.ts && git commit -qm work && exit 1";

  const result = await run({
    cwd: dir,
    dryRun: false,
    log: quiet,
    warn: quiet,
    agent: () => fakeAgent(() => script),
    sandbox: noSandbox(),
    publisher,
    providerRefusal: () => undefined,
  });

  expect(result.results.at(0)?.outcome).toBe("failed");
  expect(readRecords().find((record) => record.kind === "run")?.commits).toEqual([]);
  expect(readTicketRecords().at(-1)?.changedLines).toBe(3);
});

describe("TicketRecord changedLines on watch, answer, and plan", () => {
  it("records changedLines for watch and ticket answer sessions and stays append-only", async () => {
    writeTicket();
    writeConfig({ pipeline: ["implementer"], retro: false });
    const askScript = `mkdir -p src && printf 'a\\nb\\n' > src/first.ts && ${askQuestion} && git add -A && git commit -qm ask`;

    await run({
      cwd: dir,
      dryRun: false,
      startedBy: "watch",
      log: quiet,
      warn: quiet,
      agent: () => fakeAgent(() => askScript),
      sandbox: noSandbox(),
      publisher,
      providerRefusal: () => undefined,
    });

    const runsFile = join(dir, ".isengard/runs.jsonl");
    const before = readFileSync(runsFile, "utf8");
    expect(readTicketRecords().at(-1)).toMatchObject({
      startedBy: "watch",
      outcome: "asked",
      changedLines: 2,
    });

    const finishScript = `printf 'x\\ny\\nz\\n' > src/second.ts && ${markDone} && git add -A && git commit -qm finish`;
    await answer({
      cwd: dir,
      ticket: "f/01",
      text: "Option A.",
      log: quiet,
      warn: quiet,
      agent: () => fakeAgent(() => finishScript),
      sandbox: noSandbox(),
      publisher,
      providerRefusal: () => undefined,
    });

    const after = readFileSync(runsFile, "utf8");
    expect(after.startsWith(before)).toBe(true);
    expect(readTicketRecords().at(-1)).toMatchObject({
      startedBy: "answer",
      outcome: "done",
      changedLines: 3,
    });
  });

  it("omits changedLines on plan and plan-answer pipelines", async () => {
    mkdirSync(join(dir, ".scratch/f"), { recursive: true });
    writeFileSync(join(dir, SPEC), "# Feature\n\n**Status:** ready-for-planner\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "spec");
    writeConfig({ retro: false });

    const askSpec = `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** needs-info/' ${SPEC} && printf '\\n## Questions\\n\\n### Question 1\\n\\n**What:** Scope?\\n' >> ${SPEC} && printf 'a\\n' > plan-note.md && git add -A && git commit -qm ask-plan`;
    await plan({
      cwd: dir,
      feature: "f",
      log: quiet,
      warn: quiet,
      agent: (role) => fakeAgent(() => (role === "planner" ? askSpec : "true")),
      sandbox: noSandbox(),
      publisher,
      providerRefusal: () => undefined,
    });
    expect(readTicketRecords().at(-1)?.startedBy).toBe("plan");
    expect(readTicketRecords().at(-1)).not.toHaveProperty("changedLines");

    const finishSpec = `mkdir -p .scratch/f/issues && printf '# Ticket\\n\\n**Status:** ready-for-agent\\n' > ${TICKET} && printf 'b\\n' >> plan-note.md && git add -A && git commit -qm finish-plan`;
    await answer({
      cwd: dir,
      ticket: "f",
      text: "Small scope.",
      log: quiet,
      warn: quiet,
      agent: (role) => fakeAgent(() => (role === "planner" ? finishSpec : "true")),
      sandbox: noSandbox(),
      publisher,
      providerRefusal: () => undefined,
    });
    expect(readTicketRecords().at(-1)?.startedBy).toBe("answer");
    expect(readTicketRecords().at(-1)).not.toHaveProperty("changedLines");
  });
});
