import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeCode, type AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { answer } from "../src/answer.ts";
import { run } from "../src/session.ts";
import { holdClaim } from "./hold-claim.ts";
import { claimHolder } from "../src/adapters/project-claim.ts";
import type { ProviderQuota } from "../src/quota.ts";
import { CODEX_ENTRY, holderNow, holdForOtherProject, OTHER_REFUSAL, restoreCodexPath, signInCodexForTest } from "./codex-hold-fixture.ts";

let dir: string;
let scratch: string;
let home: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const TICKET = ".scratch/f/issues/01-a.md";
const BRANCH = "sandcastle/f/01-a";
const SESSION = "6f1c0d0e-52d1-4a4e-9a57-3c2f4c1d9b10";
const LINES = [
  JSON.stringify({ type: "system", subtype: "init", cwd: "/work", session_id: SESSION, model: "claude-sonnet-5-5", permissionMode: "default" }),
  JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    session_id: SESSION,
    usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 30, cache_creation_input_tokens: 40 },
    result: "I need a decision.",
  }),
];
const QUESTION_TEXT = "**What:** Which storage?\n\n**Options:**\n1. Memory (recommended)\n2. Disk";
const ask = `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** needs-info/' ${TICKET} && printf '\\n## Questions\\n\\n### Question 1\\n\\n%s\\n' '${QUESTION_TEXT}' >> ${TICKET} && git add -A && git commit -qm "Ask question 1"`;

function fakeAgent(shell: string): AgentProvider {
  const stream = join(scratch, "stream");
  writeFileSync(stream, LINES.map((l) => `${l}\n`).join(""));
  return {
    ...claudeCode("sonnet"),
    name: "claude-code",
    env: {},
    captureSessions: false,
    sessionStorage: {
      captureToHost: async () => {},
      resumeIntoSandbox: async () => {},
      readHostSession: async () => undefined,
      existsOnHost: async () => true,
      hostSessionFilePath: () => undefined,
      findByIdOnHost: async () => ({ path: "/fake", searchedRoot: "/fake" }),
    },
    buildPrintCommand: () => ({ command: `sh -c '${`${shell}; cat '${stream}'`.replaceAll("'", "'\\''")}'` }),
  };
}

async function runAsking() {
  await run({
    cwd: dir,
    dryRun: false,
    log: () => {},
    warn: () => {},
    agent: (role) => fakeAgent(role === "implementer" ? ask : "true"),
    sandbox: noSandbox(),
    publisher: { openPullRequest: async () => "https://example.test/pull/1" },
  });
}

const records = () =>
  readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-a-"));
  scratch = mkdtempSync(join(tmpdir(), "isengard-a-scratch-"));
  home = mkdtempSync(join(tmpdir(), "isengard-a-home-"));
  process.env.ISENGARD_HOME = home;
  signInCodexForTest();
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "Test");
  mkdirSync(join(dir, ".scratch/f/issues"), { recursive: true });
  writeFileSync(join(dir, TICKET), "# Add the thing\n\n**Blocked by:** None\n\n**Status:** ready-for-agent\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-m", "tickets");
});

afterEach(() => {
  restoreCodexPath();
  for (const d of [dir, scratch, home]) rmSync(d, { recursive: true, force: true });
});

describe("isengard answer", () => {
  it("commits the answer under the Question on the ticket branch and leaves the checkout alone", async () => {
    await runAsking();
    git(dir, "checkout", "-q", "-b", "other");
    writeFileSync(join(dir, TICKET), "# Add the thing\n\n**Status:** ready-for-agent\n\nlocal edit\n");
    writeFileSync(join(dir, "untracked.txt"), "x");
    git(dir, "add", TICKET);
    const before = { status: git(dir, "status", "--porcelain"), head: git(dir, "rev-parse", "HEAD"), diff: git(dir, "diff", "--cached") };
    const worktrees = git(dir, "worktree", "list");

    const result = await answer({ cwd: dir, ticket: "f/1", text: "Use memory.", log: () => {} });

    expect(result).toMatchObject({ ticket: "f/01", question: 1, branch: BRANCH, resumed: false });
    expect(git(dir, "branch", "--show-current")).toBe("other");
    expect(git(dir, "status", "--porcelain")).toBe(before.status);
    expect(git(dir, "rev-parse", "HEAD")).toBe(before.head);
    expect(git(dir, "diff", "--cached")).toBe(before.diff);
    expect(git(dir, "worktree", "list")).toBe(worktrees);

    expect(git(dir, "log", "-1", "--format=%s", BRANCH)).toBe("Answer question 1 on f/01");
    const file = git(dir, "show", `${BRANCH}:${TICKET}`);
    expect(file).toMatch(/\*\*Status:\*\* ready-for-agent/);
    expect(file).toMatch(new RegExp(`${QUESTION_TEXT.split("\n").at(-1)}\\n\\n\\*\\*Answer\\*\\* \\(\\d{4}-\\d\\d-\\d\\d\\):\\n\\nUse memory\\.$`));

    expect(records().at(-1)).toMatchObject({
      schemaVersion: 11,
      kind: "answer",
      ticket: "f/01",
      question: 1,
      text: "Use memory.",
      resumed: false,
    });
    await expect(answer({ cwd: dir, ticket: "f/01", text: "again", log: () => {} })).rejects.toThrow(/no open Question/);
  });

  it("refuses a ticket with no branch or no open Question, writing nothing", async () => {
    await expect(answer({ cwd: dir, ticket: "f/01", text: "x", log: () => {} })).rejects.toThrow(/no branch/);
    await expect(answer({ cwd: dir, ticket: "f/09", text: "x", log: () => {} })).rejects.toThrow(/No ticket/);
    await runAsking();
    const count = records().length;
    const tip = git(dir, "rev-parse", BRANCH);
    git(dir, "branch", "-f", "sandcastle/f/02-b", "main");
    await expect(answer({ cwd: dir, ticket: "f/01", text: "  ", log: () => {} })).rejects.toThrow(/empty/);
    expect(records()).toHaveLength(count);
    expect(git(dir, "rev-parse", BRANCH)).toBe(tip);
  });

  it("removes the temporary worktree when it fails", async () => {
    await runAsking();
    git(dir, "checkout", "-q", BRANCH);
    await expect(answer({ cwd: dir, ticket: "f/01", text: "x", log: () => {} })).rejects.toThrow(/worktree/);
    expect(git(dir, "worktree", "list").split("\n")).toHaveLength(1);
    expect(records().filter((r) => r.kind === "answer")).toEqual([]);
  });

  describe("resuming", () => {
    const finish = `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** done/' ${TICKET} && git add -A && git commit -qm finish`;
    const resumeOptions = () => ({
      cwd: dir,
      log: (line: string) => lines.push(line),
      warn: () => {},
      agent: (role: string) => fakeAgent(role === "implementer" ? finish : "true"),
      sandbox: noSandbox(),
      publisher: { openPullRequest: async () => "https://example.test/pull/9" },
    });
    let lines: string[];
    beforeEach(() => {
      lines = [];
    });

    it("resumes only that ticket from the role that asked, and the record says so", async () => {
      writeFileSync(join(dir, ".scratch/f/issues/02-b.md"), "# Other\n\n**Blocked by:** None\n\n**Status:** ready-for-agent\n");
      git(dir, "add", "-A");
      git(dir, "commit", "-m", "second ticket");
      await run({
        cwd: dir, dryRun: false, log: () => {}, warn: () => {}, maxTickets: 1,
        agent: (role) => fakeAgent(role === "implementer" ? ask : "true"),
        sandbox: noSandbox(),
        publisher: { openPullRequest: async () => "https://example.test/pull/1" },
      });
      const result = await answer({ ...resumeOptions(), ticket: "f/01", text: "Use memory." });
      expect(result.resumed).toBe(true);
      expect(records().filter((r) => r.kind === "answer").at(-1)).toMatchObject({ resumed: true });
      const runs = records().filter((r) => r.kind === "run");
      expect(runs.at(-2)).toMatchObject({ ticket: "f/01", role: "implementer", start: "resumed", agentSession: SESSION });
      expect(runs.some((r) => r.ticket === "f/02")).toBe(false);
      expect(records().filter((r) => r.kind === "ticket").at(-1)).toMatchObject({ ticket: "f/01", outcome: "done", pullRequest: "https://example.test/pull/9" });
    });

    it("holds one claim from before the answer until the resumed session has ended", async () => {
      await runAsking();
      const held: (string | undefined)[] = [];
      const options = resumeOptions();
      await answer({
        ...options,
        ticket: "f/01",
        text: "Use memory.",
        log: (line) => {
          if (line.startsWith("Answered question")) held.push(claimHolder(dir)?.command);
        },
        publisher: {
          openPullRequest: () => {
            held.push(claimHolder(dir)?.command);
            return Promise.resolve("https://example.test/pull/9");
          },
        },
      });
      expect(held).toEqual(["answer", "answer"]);
      expect(claimHolder(dir)).toBeUndefined();
    });

    it("records only, starting nothing, with --no-resume", async () => {
      await runAsking();
      const count = records().filter((r) => r.kind === "run").length;
      const result = await answer({ ...resumeOptions(), ticket: "f/01", text: "x", noResume: true });
      expect(result.resumed).toBe(false);
      expect(records().filter((r) => r.kind === "run")).toHaveLength(count);
      expect(records().at(-1)).toMatchObject({ kind: "answer", resumed: false });
    });

    it("records only and says the next run will pick it up when a session is running", async () => {
      await runAsking();
      holdClaim(dir, "run");
      const result = await answer({ ...resumeOptions(), ticket: "f/01", text: "x" });
      expect(result.resumed).toBe(false);
      expect(lines.join("\n")).toMatch(/session is running.*next `isengard run` will pick the ticket up/);
      expect(records().at(-1)).toMatchObject({ kind: "answer", resumed: false });
    });

    it("keeps the answer and says what to fix when the preconditions fail", async () => {
      await runAsking();
      git(dir, "checkout", "-q", "-b", "other");
      const result = await answer({ ...resumeOptions(), ticket: "f/01", text: "x" });
      expect(result.resumed).toBe(false);
      expect(lines.join("\n")).toMatch(/recorded but nothing was started: Check out main first/);
      expect(git(dir, "log", "-1", "--format=%s", BRANCH)).toBe("Answer question 1 on f/01");
      expect(records().at(-1)).toMatchObject({ kind: "answer", resumed: false });
    });
  });

  it("takes the text from standard input, or --file, through the command", async () => {
    await runAsking();
    const cli = join(import.meta.dirname, "../src/cli.ts");
    const result = spawnSync(process.execPath, [cli, "answer", "f/01", "--no-resume"], {
      cwd: dir,
      input: "Use memory.\nSecond line.\n",
      encoding: "utf8",
    });
    expect(result.status, result.stderr).toBe(0);
    expect(git(dir, "show", `${BRANCH}:${TICKET}`)).toContain("Use memory.\nSecond line.");
    const again = spawnSync(process.execPath, [cli, "answer", "f/01", "x"], { cwd: dir, encoding: "utf8" });
    expect(again.status).toBe(1);
    expect(again.stderr).toContain("no open Question");
  });

  it("takes the text from --file", async () => {
    await runAsking();
    const cli = join(import.meta.dirname, "../src/cli.ts");
    const file = join(scratch, "answer.md");
    writeFileSync(file, "From a file.\n");
    const result = spawnSync(process.execPath, [cli, "answer", "f/01", "--file", file, "--no-resume"], { cwd: dir, encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
    expect(git(dir, "show", `${BRANCH}:${TICKET}`)).toContain("From a file.");
  });
});

const quietLog = (): void => undefined;
const FINISH = `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** done/' ${TICKET} && git add -A && git commit -qm finish`;

/** An agent on Codex running `shell`, noting each command's prompt and who held Codex when it started. */
function codexAgent(shell: string, seen: unknown[][]): AgentProvider {
  const agent = { ...fakeAgent(shell), name: "codex" };
  return {
    ...agent,
    buildPrintCommand: (options) => {
      seen.push([options.prompt.slice(0, 25), holderNow()]);
      return agent.buildPrintCommand(options);
    },
  };
}

/** Options for a run or an answer on the Codex project, with the implementer running `implementer`. */
function onCodex(implementer: string, seen: unknown[][] = [], lines: string[] = []) {
  return {
    cwd: dir,
    log: (line: string) => lines.push(line),
    warn: quietLog,
    agent: (role: string) => codexAgent(role === "implementer" ? implementer : "true", seen),
    sandbox: noSandbox(),
    publisher: { openPullRequest: () => Promise.resolve("https://example.test/pull/9") },
  };
}

async function askOnCodex(): Promise<void> {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify({ retro: false, providers: [CODEX_ENTRY] }));
  const asked = await run({ ...onCodex(ask), dryRun: false });
  expect(asked.results.map((r) => r.outcome)).toEqual(["asked"]);
}

describe("isengard answer on a Codex ticket: the hold", () => {
  it("holds Codex from before the answer is recorded through the continuation run() makes, taking it once", async () => {
    await askOnCodex();
    const seen: unknown[][] = [];
    const lines: string[] = [];
    const heldAtAnswer: unknown[] = [];
    const result = await answer({
      ...onCodex(FINISH, seen, lines),
      log: (line) => {
        lines.push(line);
        if (line.startsWith("Answered question")) heldAtAnswer.push(holderNow());
      },
      ticket: "f/01",
      text: "Use memory.",
    });
    expect(result.resumed).toBe(true);
    const own = [dir.split("/").at(-1), "f/01", true];
    expect(heldAtAnswer).toEqual([own]);
    expect(seen.at(0)).toEqual(["A human answered Question", own]);
    for (const entry of seen) expect(entry.at(1)).toEqual(own);
    expect(lines.join("\n")).not.toContain("Codex is in use");
    expect(git(dir, "log", "-1", "--format=%s", BRANCH)).toBe("finish");
    expect(holderNow()).toBeUndefined();
  });

  it("keeps the answer when another project holds Codex, and a later run continues from it", async () => {
    await askOnCodex();
    const other = holdForOtherProject();
    const lines: string[] = [];
    const seen: unknown[][] = [];
    try {
      const refused = await answer({ ...onCodex(FINISH, seen, lines), ticket: "f/01", text: "Use memory." });
      expect(refused.resumed).toBe(false);
    } finally {
      other.release();
    }
    expect(seen).toEqual([]);
    expect(lines.join("\n")).toContain(
      `The answer is recorded but nothing was started: ${OTHER_REFUSAL} The next \`isengard run\` or watch check will resume f/01.`,
    );
    expect(git(dir, "log", "-1", "--format=%s", BRANCH)).toBe("Answer question 1 on f/01");
    const later = await run({ ...onCodex(FINISH, seen), dryRun: false });
    expect(later.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(seen.at(0)?.at(0)).toBe("A human answered Question");
    expect(holderNow()).toBeUndefined();
  });

  it("frees Codex when the continuation fails", async () => {
    await askOnCodex();
    const failed = await answer({ ...onCodex("exit 1"), ticket: "f/01", text: "y" });
    expect(failed.resumed).toBe(true);
    expect(holderNow()).toBeUndefined();
  });

  it("frees Codex when the quota check refuses the resume", async () => {
    await askOnCodex();
    const during: unknown[] = [];
    const low = (): ProviderQuota => {
      during.push(holderNow());
      return { provider: "codex", limits: [{ label: "5-hour", remaining: 0.01, resetsAt: "2026-12-24T18:00:00.000Z", readAt: "2026-12-24T11:59:00.000Z" }] };
    };
    const now = (): Date => new Date("2026-12-24T12:00:00.000Z");
    const lowAnswer = await answer({ ...onCodex(FINISH), ticket: "f/01", text: "x", readQuota: low, now });
    expect(lowAnswer.resumed).toBe(false);
    expect(during.at(0)).toEqual([dir.split("/").at(-1), "f/01", true]);
    expect(holderNow()).toBeUndefined();
  });
});
