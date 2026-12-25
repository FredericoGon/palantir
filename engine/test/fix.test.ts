import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeCode, type AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { answer } from "../src/answer.ts";
import { fix, readNote, type FixOptions } from "../src/adapters/fix.ts";
import { formatFixList, listFix } from "../src/adapters/fix-list.ts";
import { ISENGARD_MARKER } from "../src/core/pull-request-marker.ts";
import { INBOX_RETRO_EXTRA } from "../src/core/project-lessons.ts";
import { loadConfig } from "../src/config.ts";
import { tickets } from "../src/overview.ts";
import { run } from "../src/session.ts";
import { watch } from "../src/watch.ts";
import { readWatchTicketStates } from "../src/adapters/watch-history.ts";
import { findReadyTickets } from "../src/tickets.ts";
import type { OpenPullRequest, Publisher } from "../src/publisher.ts";
import type { ReviewComments } from "../src/core/fix-comments.ts";
import { appendRecord, RECORD_SCHEMA_VERSION, type RetroRecord } from "../src/records.ts";
import { holdClaim } from "./hold-claim.ts";
import {
  CODEX_ENTRY,
  holderNow,
  holdForOtherProject,
  leaveStaleHold,
  OTHER_REFUSAL,
  restoreCodexPath,
  signInCodexForTest,
} from "./codex-hold-fixture.ts";

let dir: string;
let remote: string;
let home: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const TICKET = ".scratch/f/issues/01-first.md";
const BRANCH = "sandcastle/f/01-first";
const PR_URL = "https://example.test/pull/7";
const NOTE = "Rename the helper to something that says what it does";
const ticketText = (status: string) =>
  `# 01: First\n\n**What to build:** a\n\n**Blocked by:** None\n\n**Status:** ${status}\n`;

interface Comment {
  number: number;
  body: string;
}

function fakePublisher(
  options: {
    pr?: Partial<OpenPullRequest> | null;
    failComment?: boolean;
    failDraft?: boolean;
    /** What the comments read returns, or the error it fails with. */
    review?: ReviewComments | Error;
  } = {},
) {
  const comments: Comment[] = [];
  /** What happened to the pull request, in order, with origin's branch at that moment. */
  const events: string[] = [];
  let draft = options.pr?.draft ?? false;
  const publisher: Publisher = {
    openPullRequest: () => Promise.reject(new Error("not used")),
    findOpenPullRequest: ({ cwd, branch }) =>
      Promise.resolve(
        options.pr === null
          ? null
          : {
              number: 7,
              url: PR_URL,
              checks: [],
              ...options.pr,
              draft,
              head: options.pr?.head ?? git(cwd, "rev-parse", `origin/${branch}`),
            },
      ),
    commentOnPullRequest: ({ number, body }) => {
      if (options.failComment) return Promise.reject(new Error("GitHub is down"));
      comments.push({ number, body });
      events.push(`comment at ${remoteHead()}`);
      return Promise.resolve(`${PR_URL}#issuecomment-1`);
    },
    markPullRequestReady: () => {
      events.push("ready");
      draft = false;
      return Promise.resolve();
    },
    readReviewComments: () =>
      options.review instanceof Error
        ? Promise.reject(options.review)
        : Promise.resolve(
            options.review ?? { account: "dev", threads: [], reviews: [], comments: [] },
          ),
    convertToDraft: () => {
      if (options.failDraft) return Promise.reject(new Error("Drafts are not supported"));
      events.push("draft");
      draft = true;
      return Promise.resolve();
    },
    mergePullRequest: () => Promise.resolve(),
    readPullRequestBody: () => Promise.resolve(""),
    updatePullRequestBody: () => {
      events.push("update body");
      return Promise.resolve();
    },
    readEarlierChecks: () => Promise.resolve([]),
    readVisibility: () => Promise.resolve("public"),
  };
  return { comments, events, publisher, isDraft: () => draft };
}

interface Rec {
  kind: string;
  checkFixUp?: boolean;
  retro?: object;
  [key: string]: unknown;
}

const records = (): Rec[] =>
  readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as Rec);
const quiet = (): void => undefined;
const hasRecords = () => existsSync(join(dir, ".isengard/runs.jsonl"));
const remoteGit = (...args: string[]) => git(remote, "--git-dir", remote, ...args);
const remoteHead = () => remoteGit("rev-parse", BRANCH);

/** Publishes the ticket branch as an agent would have: on origin, no local branch. */
function pushBranch(status = "done") {
  git(dir, "checkout", "-q", "-b", BRANCH);
  writeFileSync(join(dir, TICKET), ticketText(status));
  writeFileSync(join(dir, "work.txt"), "work\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "work");
  git(dir, "push", "-q", "origin", BRANCH);
  git(dir, "checkout", "-q", "main");
  git(dir, "branch", "-q", "-D", BRANCH);
}

const writeConfig = (config: object) => {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify(config));
};

// Lines shaped like the real `claude -p --output-format stream-json --verbose` output (Claude Code 2.1.330).
const streamLines = (session: string, text: string) => [
  JSON.stringify({
    type: "system",
    subtype: "init",
    cwd: "/work",
    session_id: session,
    model: "claude-opus-5-5",
    permissionMode: "default",
  }),
  JSON.stringify({
    type: "assistant",
    message: {
      role: "assistant",
      type: "message",
      content: [{ type: "text", text }],
      usage: { input_tokens: 1, output_tokens: 1 },
    },
    parent_tool_use_id: null,
    session_id: session,
  }),
  JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    session_id: session,
    usage: {
      input_tokens: 1,
      output_tokens: 2,
      cache_read_input_tokens: 3,
      cache_creation_input_tokens: 4,
    },
    result: text,
  }),
];

const report = (entries: Record<string, { result: string; explanation: string }>) =>
  `Done.\n<fix-report>\n${JSON.stringify(entries)}\n</fix-report>`;
const NOTE_DONE = report({ N: { result: "changed", explanation: "Renamed the helper." } });
const NO_FINDINGS = `<retro>\n${JSON.stringify({ findings: [], failedCommands: [] })}\n</retro>`;
const LESSON = `<retro>\n${JSON.stringify({ findings: [{ kind: "project-lesson", summary: "Tests run with vitest", detail: "Use npm test." }], failedCommands: [] })}\n</retro>`;
const COMMIT = "echo changed > fixed.txt; git add fixed.txt; git commit -qm 'Rename the helper'";

interface Script {
  /** Shell run by the fixer's work step, then the text it ends with. */
  work?: string;
  text?: string;
  fail?: boolean;
  /** The reply to being asked for the report again. */
  ask?: string;
  retro?: { shell?: string; text: string };
  fixUp?: string;
}

interface Calls {
  kinds: string[];
  prompts: string[];
}

const kindOf = (prompt: string, resumed: boolean): string => {
  if (!resumed || prompt.startsWith("A human answered Question")) return "work";
  if (prompt.startsWith("Your report is incomplete")) return "ask";
  return prompt.includes("Isengard ran the project's check") ? "fixup" : "retro";
};

const stepsOf = (script: Script) => ({
  work: { shell: script.work ?? COMMIT, text: script.text ?? NOTE_DONE },
  ask: { shell: "true", text: script.ask ?? "" },
  retro: { shell: script.retro?.shell ?? "true", text: script.retro?.text ?? NO_FINDINGS },
  fixup: { shell: script.fixUp ?? "true", text: "fixed the check" },
});

const sessionStorage = {
  captureToHost: () => Promise.resolve(),
  resumeIntoSandbox: () => Promise.resolve(),
  readHostSession: () => Promise.resolve(undefined),
  existsOnHost: () => Promise.resolve(true),
  hostSessionFilePath: () => undefined,
  findByIdOnHost: () => Promise.resolve({ path: "/fake", searchedRoot: "/fake" }),
};

/** A fake fixer: one scripted work step, then the steps that resume its session: the report request, the retro and the check's fix-up. */
function fakeFixer(
  script: Script,
  calls: Calls = { kinds: [], prompts: [] },
): (role: string) => AgentProvider {
  const scratch = mkdtempSync(join(tmpdir(), "isengard-fix-agent-"));
  let count = 0;
  return () => ({
    ...claudeCode("opus"),
    name: "claude-code",
    env: {},
    captureSessions: false,
    sessionStorage,
    buildPrintCommand: ({ prompt, resumeSession }) => {
      const kind = kindOf(prompt, resumeSession !== undefined);
      calls.kinds.push(kind);
      calls.prompts.push(prompt);
      const steps = stepsOf(script);
      const step = new Map(Object.entries(steps)).get(kind) ?? steps.work;
      const file = join(scratch, `stream-${String(count++)}`);
      writeFileSync(
        file,
        streamLines(`s-${kind}`, step.text)
          .map((l) => `${l}\n`)
          .join(""),
      );
      const exit = kind === "work" && script.fail ? "; exit 1" : "";
      const run = `${step.shell}; cat '${file}'${exit}`;
      return { command: `sh -c '${run.replaceAll("'", "'\\''")}'` };
    },
  });
}

const noAgent = (): AgentProvider => {
  throw new Error("no agent expected");
};

const go = (publisher: Publisher, extra: Partial<FixOptions> = {}) =>
  fix({
    cwd: dir,
    ticket: "f/01",
    note: NOTE,
    publisher,
    log: quiet,
    warn: quiet,
    sandbox: noSandbox(),
    ...extra,
  });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-fix-"));
  remote = mkdtempSync(join(tmpdir(), "isengard-fix-remote-"));
  home = mkdtempSync(join(tmpdir(), "isengard-fix-home-"));
  process.env.ISENGARD_HOME = home;
  signInCodexForTest();
  git(remote, "init", "-q", "--bare", "-b", "main");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "Test");
  git(dir, "remote", "add", "origin", remote);
  mkdirSync(join(dir, ".scratch/f/issues"), { recursive: true });
  writeFileSync(join(dir, TICKET), ticketText("ready-for-agent"));
  writeFileSync(join(dir, ".scratch/f/spec.md"), "# Spec\n\nThe feature.\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "ticket");
  git(dir, "push", "-q", "-u", "origin", "main");
});

afterEach(() => {
  restoreCodexPath();
  delete process.env.ISENGARD_HOME;
  for (const path of [dir, remote, home]) rmSync(path, { recursive: true, force: true });
});

describe("the note", () => {
  it("counts an empty or whitespace-only note as none, and refuses both forms together", () => {
    expect(readNote({ note: "  \n " })).toBeNull();
    expect(readNote({ note: NOTE })).toBe(NOTE);
    expect(() => readNote({ note: "a", noteFile: "b" })).toThrow(/not both/);
  });

  it("reads the note file, and never deletes it", () => {
    const file = join(home, "note.txt");
    writeFileSync(file, `${NOTE}\n`);
    expect(readNote({ noteFile: file })).toBe(`${NOTE}\n`);
    expect(existsSync(file)).toBe(true);
    writeFileSync(file, "  \n");
    expect(readNote({ noteFile: file })).toBeNull();
    expect(() => readNote({ noteFile: join(home, "missing.txt") })).toThrow(
      /Cannot read the note file/,
    );
  });
});

const refuses = async (
  message: RegExp,
  extra: Partial<FixOptions> = {},
  pr: { pr?: Partial<OpenPullRequest> | null; review?: ReviewComments | Error } = {},
) => {
  const { comments, publisher } = fakePublisher(pr);
  await expect(go(publisher, { agent: noAgent, ...extra })).rejects.toThrow(message);
  expect(hasRecords()).toBe(false);
  expect(comments).toEqual([]);
};

describe("isengard fix refusals", () => {
  it("refuses a missing ticket, a plan and a kept branch", async () => {
    await refuses(/No ticket f\/09/, { ticket: "f/09" });
    await refuses(/Plans can't be fixed yet/, { ticket: "f/plan" });
    pushBranch();
    appendRecord(dir, {
      schemaVersion: RECORD_SCHEMA_VERSION,
      kind: "ticket",
      session: "s",
      project: "p",
      ticket: "f/01",
      ticketPath: TICKET,
      branch: BRANCH,
      startedAt: "t",
      ticketBlob: null,
      startedBy: "run",
      endedAt: "t",
      outcome: "failed",
      pullRequest: null,
    });
    await expect(go(fakePublisher().publisher, { agent: noAgent })).rejects.toThrow(
      /kept branch.*isengard retry f\/01/,
    );
  });

  it("refuses an open Question, pointing at isengard answer", async () => {
    pushBranch("needs-info");
    writeFileSync(join(dir, "q.txt"), "x");
    git(dir, "checkout", "-q", BRANCH);
    writeFileSync(
      join(dir, TICKET),
      `${ticketText("needs-info")}\n## Questions\n\n### Question 1\n\n**What**: x\n`,
    );
    git(dir, "commit", "-qam", "ask");
    git(dir, "push", "-q", "origin", BRANCH);
    git(dir, "checkout", "-q", "main");
    git(dir, "branch", "-q", "-D", BRANCH);
    await refuses(/open Question.*isengard answer f\/01/);
  });

  it("refuses without a pull request, a branch on origin, or origin's branch at the pull request's head", async () => {
    await refuses(/no open pull request/, {}, { pr: null });
    pushBranch();
    await expect(
      go(fakePublisher({ pr: { head: "0".repeat(40) } }).publisher, { agent: noAgent }),
    ).rejects.toThrow(/not at the pull request's head/);
    remoteGit("branch", "-q", "-D", BRANCH);
    await refuses(/is not on origin/, {}, { pr: { head: "0".repeat(40) } });
  });

  it("refuses a local branch with commits origin lacks, and a branch checked out elsewhere", async () => {
    pushBranch();
    git(dir, "checkout", "-q", "-b", BRANCH, `origin/${BRANCH}`);
    await refuses(/is checked out in .*Check out another branch/);
    writeFileSync(join(dir, "mine.txt"), "mine\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "mine");
    git(dir, "checkout", "-q", "main");
    await refuses(/commits that origin's doesn't. Push them or delete the branch/);
  });
});

const LOW_QUOTA = {
  readQuota: () => ({
    provider: "claude-code",
    limits: [
      { label: "5-hour", remaining: 0.02, resetsAt: null, readAt: "2026-12-15T14:55:00.000Z" },
    ],
  }),
  now: () => new Date("2026-12-15T15:00:00Z"),
};

describe("isengard fix refusals about what there is to fix", () => {
  it("refuses when there is nothing to fix: no note and the ticket is not check-failed", async () => {
    pushBranch();
    await refuses(/nothing to fix/, { note: "  " });
  });

  it("refuses when the fixer has no model for the ticket's provider, and when the quota is low unless it is ignored", async () => {
    pushBranch();
    writeConfig({
      providers: [
        { name: "claude-code" },
        { name: "copilot", agents: { implementer: { model: "m" }, reviewer: { model: "m" } } },
      ],
    });
    appendRecord(dir, {
      schemaVersion: RECORD_SCHEMA_VERSION,
      kind: "run",
      session: "s",
      project: "p",
      ticket: "f/01",
      ticketPath: TICKET,
      branch: BRANCH,
      role: "implementer",
      roleHash: "h",
      provider: "copilot",
      model: "m",
      startedAt: "t",
      endedAt: "t",
      outcome: "committed",
      start: "new",
      tokens: { input: null, output: null, cacheRead: null, cacheWrite: null },
      commits: [],
      retro: {
        outcome: "skipped",
        tokens: { input: null, output: null, cacheRead: null, cacheWrite: null },
        commits: [],
        findings: [],
      },
    });
    const before = readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8");
    await expect(go(fakePublisher().publisher, { agent: noAgent })).rejects.toThrow(
      /no model for copilot.*"fixer" setting/,
    );
    expect(readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8")).toBe(before);
    writeConfig({});
    const quota = LOW_QUOTA;
    await expect(go(fakePublisher().publisher, { agent: noAgent, ...quota })).rejects.toThrow(
      /claude-code's 5-hour is at 2%/,
    );
    const result = await go(fakePublisher().publisher, {
      agent: fakeFixer({}),
      ignoreQuota: true,
      ...quota,
    });
    expect(result.outcome).toBe("fixed");
  });

  it("refuses, without a providers list, a fixer whose settings name another provider than the project's", async () => {
    pushBranch();
    const copilot = { provider: "copilot", model: "m" };
    writeConfig({ pipeline: ["implementer"], agents: { implementer: copilot } });
    await refuses(/no model for copilot.*top-level `agents`/);
    writeConfig({ pipeline: ["implementer"], agents: { implementer: copilot, fixer: copilot } });
    const result = await go(fakePublisher().publisher, {
      agent: fakeFixer({}),
      ignoreQuota: true,
      providerRefusal: () => undefined,
    });
    expect(result.outcome).toBe("fixed");
  });

  it("refuses while another session holds the project's claim", async () => {
    pushBranch();
    holdClaim(dir, "run");
    await refuses(/A session is running in this project/);
  });
});

describe("isengard fix with a note", () => {
  it.each([["done"], ["ready-for-human"]])(
    "fixes a %s ticket: pushes, posts one summary with the marker, records fixed",
    async (status) => {
      pushBranch(status);
      const before = remoteHead();
      const calls: Calls = { kinds: [], prompts: [] };
      const { comments, publisher } = fakePublisher();
      const result = await go(publisher, { agent: fakeFixer({}, calls) });
      expect(result).toMatchObject({ outcome: "fixed", pullRequest: PR_URL, warnings: [] });
      expect(calls.kinds).toEqual(["work", "retro"]);
      expect(calls.prompts[0]).toContain("# Role: fixer");
      expect(calls.prompts[0]).toContain("**What to build:** a");
      expect(calls.prompts[0]).toContain("The feature.");
      expect(calls.prompts[0]).toContain("+work");
      expect(calls.prompts[0]).toMatch(
        /## The developer's note \(`N`\)\n\nRename the helper to something/,
      );
      expect(remoteHead()).not.toBe(before);
      expect(remoteHead()).toBe(git(dir, "rev-parse", BRANCH));
      expect(comments).toHaveLength(1);
      expect(comments[0]?.body).toContain("### From the developer's note");
      expect(comments[0]?.body).toContain("Renamed the helper.");
      expect(comments[0]?.body.endsWith(`\n\n${ISENGARD_MARKER}`)).toBe(true);
      expect(git(dir, "show", `${BRANCH}:${TICKET}`)).toContain(`**Status:** ${status}`);
      const all = records();
      expect(all.filter((r) => r.kind === "run")).toHaveLength(1);
      expect(all[0]).toMatchObject({
        role: "fixer",
        provider: "claude-code",
        outcome: "committed",
        start: "new",
        retro: { outcome: "done" },
      });
      expect(all.at(-1)).toMatchObject({
        schemaVersion: 11,
        kind: "ticket",
        startedBy: "fix",
        outcome: "fixed",
        pullRequest: PR_URL,
        fix: {
          note: NOTE,
          startCommit: before,
          summaryComment: `${PR_URL}#issuecomment-1`,
          warnings: [],
          report: { N: { result: "changed" } },
        },
      });
      expect(git(dir, "worktree", "list")).not.toContain("sandcastle");
    },
  );
});

describe("isengard fix on other tickets", () => {
  it("fixes a look-again ticket, creates a missing local branch and fast-forwards one that is behind", async () => {
    pushBranch();
    appendRecord(dir, {
      schemaVersion: RECORD_SCHEMA_VERSION,
      kind: "ticket",
      session: "s",
      project: "p",
      ticket: "f/01",
      ticketPath: TICKET,
      branch: BRANCH,
      startedAt: "t",
      ticketBlob: null,
      startedBy: "merge",
      endedAt: "t",
      outcome: "look-again",
      pullRequest: PR_URL,
    });
    git(dir, "branch", BRANCH, `origin/${BRANCH}~0`);
    git(dir, "checkout", "-q", BRANCH);
    writeFileSync(join(dir, "later.txt"), "later\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "later");
    git(dir, "push", "-q", "origin", BRANCH);
    git(dir, "reset", "-q", "--hard", "HEAD~1");
    git(dir, "checkout", "-q", "main");
    const result = await go(fakePublisher().publisher, { agent: fakeFixer({}) });
    expect(result.outcome).toBe("fixed");
    expect(git(dir, "show", `${BRANCH}:later.txt`)).toBe("later");
    expect(remoteHead()).toBe(git(dir, "rev-parse", BRANCH));
  });

  it("reports the ticket as awaiting review with lastFix, never shows the note, and lets merge accept it", async () => {
    pushBranch();
    await go(fakePublisher().publisher, { agent: fakeFixer({}) });
    const entry = tickets({ cwd: dir })
      .features.flatMap((f) => f.tickets)
      .find((t) => t.id === "f/01");
    expect(entry).toMatchObject({
      state: "awaiting-review",
      lastFix: { outcome: "fixed", reason: null, failedRef: null },
    });
    expect(JSON.stringify(tickets({ cwd: dir }))).not.toContain(NOTE);
    const { merge } = await import("../src/merge.ts");
    const merged = await merge({
      cwd: dir,
      ticket: "f/01",
      publisher: fakePublisher().publisher,
      log: quiet,
      warn: quiet,
    });
    expect(merged.outcome).toBe("merged");
  });
});

describe("isengard fix and the ticket's provider", () => {
  it("runs on the primary provider with the usual reason when the ticket's provider is no longer listed", async () => {
    pushBranch();
    const tokens = { input: null, output: null, cacheRead: null, cacheWrite: null };
    const retro: RetroRecord = { outcome: "skipped", tokens, commits: [], findings: [] };
    appendRecord(dir, {
      schemaVersion: RECORD_SCHEMA_VERSION,
      kind: "run",
      session: "s",
      project: "p",
      ticket: "f/01",
      ticketPath: TICKET,
      branch: BRANCH,
      role: "implementer",
      roleHash: "h",
      provider: "antigravity",
      model: "m",
      startedAt: "t",
      endedAt: "t",
      outcome: "committed",
      start: "new",
      tokens,
      commits: [],
      retro,
    });
    const result = await go(fakePublisher().publisher, { agent: fakeFixer({}) });
    expect(result.outcome).toBe("fixed");
    const run = records().find((r) => r.role === "fixer");
    expect(run).toMatchObject({ provider: "claude-code", start: "new" });
    expect(run?.startReason).toMatch(/antigravity.*no longer listed/);
  });
});

describe("isengard fix after a note", () => {
  it("is skipped by a run and the watch as awaiting review once fixed", async () => {
    pushBranch();
    await go(fakePublisher().publisher, { agent: fakeFixer({}) });
    const config = loadConfig(dir);
    const found = findReadyTickets(dir, config, { offline: true });
    expect(found.ready).toEqual([]);
    expect(found.skipped).toMatchObject([{ kind: "awaiting-review" }]);
    expect(found.skipped[0]?.reason).toContain("awaiting review");
  });

  it("posts the explanation and counts as fixed when no code changed, pushing nothing without a lesson", async () => {
    pushBranch();
    writeConfig({ check: ["true"] });
    const before = remoteHead();
    const { comments, publisher } = fakePublisher();
    const text = report({
      N: { result: "no-change", explanation: "The helper is already named well." },
    });
    const result = await go(publisher, { agent: fakeFixer({ work: "true", text }) });
    expect(result.outcome).toBe("fixed");
    expect(remoteHead()).toBe(before);
    expect(comments[0]?.body).toContain("No change needed. The helper is already named well.");
    expect(comments[0]?.body).toContain("No code changed, so the project's check was not run.");
  });

  it("pushes the lesson the retro committed when no code changed", async () => {
    pushBranch();
    const before = remoteHead();
    const retro = {
      shell: "echo lesson > lesson.md; git add lesson.md; git commit -qm 'Add a lesson'",
      text: LESSON,
    };
    const text = report({ N: { result: "no-change", explanation: "Nothing to change." } });
    const result = await go(fakePublisher().publisher, {
      agent: fakeFixer({ work: "true", text, retro }),
    });
    expect(result.outcome).toBe("fixed");
    expect(remoteHead()).not.toBe(before);
    expect(remoteGit("show", `${BRANCH}:lesson.md`)).toBe("lesson");
  });

  it("tells the retro not to quote the note, and leaves the outcome fixed when the retro fails", async () => {
    pushBranch();
    const calls: Calls = { kinds: [], prompts: [] };
    const result = await go(fakePublisher().publisher, {
      agent: fakeFixer({ retro: { text: "no tag here" } }, calls),
    });
    expect(result.outcome).toBe("fixed");
    expect(calls.prompts.at(1)).toMatch(/Do not quote the developer's note in a lesson/);
    expect(calls.prompts.at(1)).toMatch(/why the implementer or the reviewer did not get it right/);
    expect(records().find((r) => r.kind === "run")?.retro).toMatchObject({ outcome: "failed" });
  });
});

describe("isengard fix endings", () => {
  const unchanged = (before: string) => {
    expect(remoteHead()).toBe(before);
    expect(git(dir, "rev-parse", BRANCH)).toBe(before);
    expect(git(dir, "worktree", "list")).not.toContain("sandcastle");
  };

  it("ends not-fixed, pushing and posting nothing, when the agent fails", async () => {
    pushBranch();
    const before = remoteHead();
    const { comments, publisher } = fakePublisher();
    const result = await go(publisher, {
      agent: fakeFixer({ work: `${COMMIT}; echo dirty > d.txt`, fail: true }),
    });
    expect(result.outcome).toBe("not-fixed");
    expect(result.reason).toContain("The fixer failed");
    unchanged(before);
    expect(comments).toEqual([]);
    expect(records().at(-1)).toMatchObject({
      kind: "ticket",
      outcome: "not-fixed",
      startedBy: "fix",
    });
    expect(records().at(-1)?.reason).toContain("failed");
    expect(records().find((r) => r.kind === "run")).toMatchObject({
      outcome: "failed",
      retro: { outcome: "skipped" },
    });
  });

  it("ends not-fixed when a push is rejected, putting the local branch back", async () => {
    pushBranch();
    const before = remoteHead();
    writeFileSync(join(remote, "hooks", "pre-receive"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const { comments, publisher } = fakePublisher();
    const result = await go(publisher, { agent: fakeFixer({}) });
    expect(result.outcome).toBe("not-fixed");
    expect(result.reason).toContain("was rejected");
    unchanged(before);
    expect(comments).toEqual([]);
  });

  it("keeps the outcome fixed when the comment fails, with a warning, the record and the summary in the log", async () => {
    pushBranch();
    const lines: string[] = [];
    const warnings: string[] = [];
    const result = await go(fakePublisher({ failComment: true }).publisher, {
      agent: fakeFixer({}),
      log: (l) => lines.push(l),
      warn: (w) => warnings.push(w),
    });
    expect(result.outcome).toBe("fixed");
    expect(result.warnings.join()).toContain("GitHub is down");
    expect(warnings.join("\n")).toContain("Could not comment on the pull request");
    expect(lines.join("\n")).toContain("### From the developer's note");
    expect(records().at(-1)).toMatchObject({ outcome: "fixed", fix: { summaryComment: null } });
    expect(JSON.stringify(records().at(-1)?.fix)).toContain("GitHub is down");
    expect(remoteHead()).toBe(git(dir, "rev-parse", BRANCH));
  });
});

describe("isengard fix and the project's check", () => {
  const CHECK = { check: ["test -f ok.txt"] };

  it("pushes when the check passes, and runs no reviewer", async () => {
    pushBranch();
    writeConfig(CHECK);
    const calls: Calls = { kinds: [], prompts: [] };
    const { comments, publisher } = fakePublisher();
    const result = await go(publisher, {
      agent: fakeFixer({ work: `touch ok.txt; ${COMMIT}` }, calls),
    });
    expect(result.outcome).toBe("fixed");
    expect(calls.kinds).toEqual(["work", "retro"]);
    expect(comments[0]?.body).toContain("The project's check passed.");
    expect(records().at(-1)).toMatchObject({ check: { outcome: "passed" } });
  });

  it("gives the check one fix-up by the fixer, recorded as such, and pushes when it then passes", async () => {
    pushBranch();
    writeConfig(CHECK);
    const calls: Calls = { kinds: [], prompts: [] };
    const fixUp = "touch ok.txt; git add ok.txt; git commit -qm 'Make the check pass'";
    const { comments, publisher } = fakePublisher();
    const result = await go(publisher, { agent: fakeFixer({ fixUp }, calls) });
    expect(result.outcome).toBe("fixed");
    expect(calls.kinds).toEqual(["work", "retro", "fixup"]);
    expect(comments[0]?.body).toContain("passed after one fix-up");
    expect(
      records()
        .filter((r) => r.kind === "run")
        .map((r) => r.checkFixUp),
    ).toEqual([undefined, true]);
    expect(records().at(-1)).toMatchObject({ check: { outcome: "fixed" } });
  });

  it("runs no check when the fixer committed nothing, and ends check-failed when the check still fails", async () => {
    pushBranch();
    writeConfig(CHECK);
    const before = remoteHead();
    const calls: Calls = { kinds: [], prompts: [] };
    const none = await go(fakePublisher().publisher, { agent: fakeFixer({ work: "true" }, calls) });
    expect(none.outcome).toBe("fixed");
    expect(calls.kinds).toEqual(["work", "retro"]);
    const result = await go(fakePublisher().publisher, { agent: fakeFixer({}) });
    expect(result.outcome).toBe("check-failed");
    expect(remoteHead()).not.toBe(before);
    expect(records().at(-1)).toMatchObject({
      outcome: "check-failed",
      check: { outcome: "failed" },
    });
  });
});

describe("isengard fix and the report", () => {
  it("asks the same session once for a missing entry, and uses what it answers", async () => {
    pushBranch();
    const calls: Calls = { kinds: [], prompts: [] };
    const { comments, events, publisher } = fakePublisher();
    const result = await go(publisher, {
      agent: fakeFixer({ text: "I renamed it.", ask: NOTE_DONE }, calls),
    });
    expect(result.outcome).toBe("fixed");
    expect(calls.kinds).toEqual(["work", "ask", "retro"]);
    expect(calls.prompts[1]).toMatch(/no <fix-report> tag.*each of N/);
    expect(comments[0]?.body).toContain("Renamed the helper.");
    expect(events).not.toContain("update body");
    expect(records().at(-1)).not.toHaveProperty("review");
  });

  it("ends not-fixed with nothing pushed when the report is still incomplete after asking once", async () => {
    pushBranch();
    const before = remoteHead();
    const calls: Calls = { kinds: [], prompts: [] };
    const { comments, publisher } = fakePublisher();
    const result = await go(publisher, {
      agent: fakeFixer({ text: "I renamed it.", ask: "still no report" }, calls),
    });
    expect(result.outcome).toBe("not-fixed");
    expect(result.reason).toContain("still incomplete");
    expect(calls.kinds).toEqual(["work", "ask"]);
    expect(remoteHead()).toBe(before);
    expect(git(dir, "rev-parse", BRANCH)).toBe(before);
    expect(comments).toEqual([]);
  });
});

describe("isengard fix and the note", () => {
  it("never lets the note into a commit Isengard makes, the summary or isengard tickets, even when the report quotes it", async () => {
    pushBranch();
    const quoted = report({ N: { result: "changed", explanation: `You said: ${NOTE}. Done.` } });
    const { comments, publisher } = fakePublisher();
    await go(publisher, { agent: fakeFixer({ text: quoted }) });
    expect(comments[0]?.body).toContain("Done as asked in the note.");
    expect(comments[0]?.body).not.toContain(NOTE);
    expect(git(dir, "log", "--format=%B", `main..${BRANCH}`)).not.toContain(NOTE);
    expect(JSON.stringify(tickets({ cwd: dir }))).not.toContain(NOTE);
  });

  it("keeps a short quoted line, since only lines of 20 characters or more count", async () => {
    pushBranch();
    const short = report({ N: { result: "changed", explanation: "Renamed the helper." } });
    const { comments, publisher } = fakePublisher();
    await go(publisher, {
      agent: fakeFixer({ text: short }),
      note: "Rename it\nRenamed the helper.",
    });
    expect(comments[0]?.body).toContain("Renamed the helper.");
  });
});

describe("records written before schema 10", () => {
  it("still read: a schema 9 record gives the ticket's state, and a not-fixed record is passed over", () => {
    pushBranch();
    const line = {
      schemaVersion: 9,
      kind: "ticket",
      session: "s",
      project: "p",
      ticket: "f/01",
      ticketPath: TICKET,
      branch: BRANCH,
      startedAt: "t",
      ticketBlob: null,
      startedBy: "run",
      endedAt: "t",
      outcome: "check-failed",
      pullRequest: PR_URL,
    };
    mkdirSync(join(dir, ".isengard"), { recursive: true });
    const notFixed = {
      ...line,
      schemaVersion: 10,
      startedBy: "fix",
      outcome: "not-fixed",
      reason: "no",
    };
    writeFileSync(
      join(dir, ".isengard/runs.jsonl"),
      `${JSON.stringify(line)}\n${JSON.stringify(notFixed)}\n`,
    );
    const entry = tickets({ cwd: dir })
      .features.flatMap((f) => f.tickets)
      .find((t) => t.id === "f/01");
    expect(entry).toMatchObject({ state: "check-failed", pullRequest: PR_URL });
    expect(entry?.lastFix).toMatchObject({ outcome: "not-fixed", failedRef: null });
  });
});

const LIMIT = "echo 'usage limit reached' >&2; exit 1";
const failedRefs = () => git(dir, "for-each-ref", "--format=%(refname)", "refs/isengard/failed/");

/** The local branch is back on origin's commit, the worktree is gone and the branch still exists. */
const putBack = (before: string) => {
  expect(remoteHead()).toBe(before);
  expect(git(dir, "rev-parse", `refs/heads/${BRANCH}`)).toBe(before);
  expect(git(dir, "worktree", "list")).not.toContain("sandcastle");
};

const lastTicket = () =>
  records()
    .filter((r) => r.kind === "ticket")
    .at(-1);

describe("isengard fix putting the branch back", () => {
  it("keeps the fixer's commits in a failed-branch ref when the agent fails after committing", async () => {
    pushBranch();
    const before = remoteHead();
    const { comments, publisher } = fakePublisher();
    const result = await go(publisher, { agent: fakeFixer({ fail: true }) });
    expect(result.outcome).toBe("not-fixed");
    putBack(before);
    expect(comments).toEqual([]);
    const ref = failedRefs();
    expect(ref).toContain(`refs/isengard/failed/${BRANCH}/`);
    expect(result.failedRef).toBe(ref);
    expect(git(dir, "show", `${ref}:fixed.txt`)).toBe("changed");
    expect(lastTicket()).toMatchObject({ outcome: "not-fixed", fix: { failedRef: ref } });
    expect(lastTicket()).not.toHaveProperty("pause");
  });

  it("records no failed-branch ref when the fixer committed nothing", async () => {
    pushBranch();
    const result = await go(fakePublisher().publisher, {
      agent: fakeFixer({ work: "true", fail: true }),
    });
    expect(result.outcome).toBe("not-fixed");
    expect(failedRefs()).toBe("");
    expect(lastTicket()).toMatchObject({ fix: { failedRef: null } });
  });

  it("ends not-fixed, with no pause, when a limit is hit in the fixer", async () => {
    pushBranch();
    const before = remoteHead();
    const result = await go(fakePublisher().publisher, {
      agent: fakeFixer({ work: `${COMMIT}; ${LIMIT}` }),
    });
    expect(result.outcome).toBe("not-fixed");
    putBack(before);
    expect(failedRefs()).not.toBe("");
    expect(lastTicket()).toMatchObject({ outcome: "not-fixed" });
    expect(lastTicket()).not.toHaveProperty("pause");
  });

  it("leaves the outcome fixed and pushes the commits when a limit is hit in the retro", async () => {
    pushBranch();
    const before = remoteHead();
    const result = await go(fakePublisher().publisher, {
      agent: fakeFixer({ retro: { shell: LIMIT, text: "" } }),
    });
    expect(result.outcome).toBe("fixed");
    expect(remoteHead()).not.toBe(before);
    expect(failedRefs()).toBe("");
  });

  it("ends not-fixed when the fix is stopped, keeping what it committed", async () => {
    pushBranch();
    const before = remoteHead();
    const { comments, publisher } = fakePublisher();
    const stop = new AbortController();
    const committed = join(home, "committed");
    const watching = setInterval(() => {
      if (existsSync(committed)) stop.abort();
    }, 20);
    const result = await go(publisher, {
      agent: fakeFixer({ work: `${COMMIT}; touch '${committed}'; sleep 5` }),
      signal: stop.signal,
    }).finally(() => {
      clearInterval(watching);
    });
    expect(result).toMatchObject({
      outcome: "not-fixed",
      reason: "The fix was stopped; nothing was pushed.",
    });
    putBack(before);
    expect(comments).toEqual([]);
    expect(result.failedRef).toBe(failedRefs());
    expect(git(dir, "show", `${failedRefs()}:fixed.txt`)).toBe("changed");
  });
});

describe("isengard fix putting the branch back after other endings", () => {
  it("names the last commit in a warning when the commits can't be kept in a ref", async () => {
    pushBranch();
    const before = remoteHead();
    mkdirSync(join(dir, ".git/refs/isengard"), { recursive: true });
    writeFileSync(join(dir, ".git/refs/isengard/failed"), `${before}\n`);
    const lines: string[] = [];
    const result = await go(fakePublisher().publisher, {
      agent: fakeFixer({ fail: true }),
      log: (l) => lines.push(l),
    });
    putBack(before);
    expect(result.failedRef).toBeNull();
    const lost = /the last one is ([0-9a-f]{40})/.exec(result.warnings.join("\n"))?.[1] ?? "";
    expect(git(dir, "show", `${lost}:fixed.txt`)).toBe("changed");
    expect(lines.join("\n")).toContain(lost);
    expect(lines.join("\n")).not.toContain("committed nothing");
  });

  it("keeps the commits when the report is incomplete or the push is rejected", async () => {
    pushBranch();
    const before = remoteHead();
    const incomplete = await go(fakePublisher().publisher, {
      agent: fakeFixer({ text: report({}) }),
    });
    expect(incomplete.outcome).toBe("not-fixed");
    putBack(before);
    expect(incomplete.failedRef).toBeTruthy();
    writeFileSync(join(remote, "hooks", "pre-receive"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const rejected = await go(fakePublisher().publisher, { agent: fakeFixer({}) });
    expect(rejected.reason).toContain("was rejected");
    putBack(before);
    expect(rejected.failedRef).toBeTruthy();
  });

  it("says why in its output and names the failed-branch ref", async () => {
    pushBranch();
    const lines: string[] = [];
    await go(fakePublisher().publisher, {
      agent: fakeFixer({ fail: true }),
      log: (l) => lines.push(l),
    });
    const out = lines.join("\n");
    expect(out).toContain("Not fixed: The fixer failed");
    expect(out).toContain(`refs/isengard/failed/${BRANCH}/`);
  });
});

describe("a not-fixed record after each earlier state", () => {
  const line = (outcome: string, extra: object = {}) => ({
    schemaVersion: 11,
    kind: "ticket",
    session: "s",
    project: "p",
    ticket: "f/01",
    ticketPath: TICKET,
    branch: BRANCH,
    startedAt: "t",
    ticketBlob: null,
    startedBy: "run",
    endedAt: "t",
    outcome,
    pullRequest: PR_URL,
    ...extra,
  });
  const notFixed = line("not-fixed", {
    startedBy: "fix",
    reason: "The fixer failed",
    fix: { failedRef: "refs/isengard/failed/x/1" },
  });
  const entry = () =>
    tickets({ cwd: dir })
      .features.flatMap((f) => f.tickets)
      .find((t) => t.id === "f/01");
  const write = (...recs: object[]) => {
    mkdirSync(join(dir, ".isengard"), { recursive: true });
    writeFileSync(
      join(dir, ".isengard/runs.jsonl"),
      recs.map((r) => `${JSON.stringify(r)}\n`).join(""),
    );
  };

  it.each([
    ["done", "awaiting-review"],
    ["ready-for-human", "awaiting-review"],
    ["check-failed", "check-failed"],
    ["look-again", "awaiting-review"],
  ])("keeps the state after %s, adding lastFix and never branch-kept", (outcome, state) => {
    pushBranch();
    write(line(outcome), notFixed);
    expect(entry()).toMatchObject({
      state,
      lastFix: {
        outcome: "not-fixed",
        reason: "The fixer failed",
        failedRef: "refs/isengard/failed/x/1",
      },
    });
  });

  it("gives a null failedRef when nothing was kept, and drops lastFix once the ticket moves on", () => {
    pushBranch();
    write(line("done"), { ...notFixed, fix: { failedRef: null } });
    expect(entry()?.lastFix).toMatchObject({ failedRef: null });
    write(line("done"), notFixed, line("check-failed"));
    expect(entry()?.lastFix).toBeNull();
  });

  it("is shown as lastFix when the ticket has no earlier record, as on another computer", () => {
    pushBranch();
    git(dir, "branch", BRANCH, `origin/${BRANCH}`);
    write(notFixed);
    expect(entry()).toMatchObject({
      state: "awaiting-review",
      lastFix: { outcome: "not-fixed", reason: "The fixer failed" },
    });
  });

  it("is ignored by the watch, so a failed fix is never a ticket needing a human", () => {
    pushBranch();
    write(line("check-failed"), notFixed);
    expect(readWatchTicketStates(dir).get("f/01")?.outcome).toBe("check-failed");
    write(line("done"), notFixed);
    expect(readWatchTicketStates(dir).get("f/01")?.outcome).toBe("done");
  });
});

const CHECK_FAILED_LINE = (output: string, extra: object = {}) => ({
  schemaVersion: 11,
  kind: "ticket",
  session: "s",
  project: "p",
  ticket: "f/01",
  ticketPath: TICKET,
  branch: BRANCH,
  startedAt: "t",
  ticketBlob: null,
  startedBy: "run",
  endedAt: "t",
  outcome: "check-failed",
  pullRequest: PR_URL,
  check: {
    outcome: "failed",
    attempts: [
      {
        commands: [
          { command: "test -f ok.txt", exitCode: 1, timedOut: false, durationMs: 1, output },
        ],
      },
    ],
  },
  ...extra,
});

const NOT_FIXED_LINE = (extra: object = {}) => ({
  ...CHECK_FAILED_LINE("", { outcome: "not-fixed", startedBy: "fix", reason: "failed" }),
  check: undefined,
  ...extra,
});

const seed = (...lines: object[]) => {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(
    join(dir, ".isengard/runs.jsonl"),
    lines.map((l) => `${JSON.stringify(l)}\n`).join(""),
  );
};
const K_DONE = report({ K: { result: "changed", explanation: "Made the check pass." } });
const MAKE_PASS = "touch ok.txt; git add ok.txt; git commit -qm 'Make the check pass'";
const bare = { note: undefined };

describe("isengard fix on a check-failed ticket", () => {
  const CHECK = { check: ["test -f ok.txt"] };

  it("runs bare with only K in the prompt, takes the draft out when the check passes, and pushes before the comment", async () => {
    pushBranch();
    writeConfig(CHECK);
    seed(CHECK_FAILED_LINE("ok.txt is missing"));
    const before = remoteHead();
    const calls: Calls = { kinds: [], prompts: [] };
    const { comments, events, publisher, isDraft } = fakePublisher({ pr: { draft: true } });
    const result = await go(publisher, {
      ...bare,
      agent: fakeFixer({ work: MAKE_PASS, text: K_DONE }, calls),
    });
    expect(result.outcome).toBe("fixed");
    expect(calls.prompts[0]).toContain("(`K`)");
    expect(calls.prompts[0]).toContain("ok.txt is missing");
    expect(calls.prompts[0]).not.toContain("(`N`)");
    expect(remoteHead()).not.toBe(before);
    expect(events).toEqual([`comment at ${remoteHead()}`, "ready"]);
    expect(isDraft()).toBe(false);
    expect(comments[0]?.body).toContain("### From the failing check");
    expect(records().at(-1)).toMatchObject({ outcome: "fixed", check: { outcome: "passed" } });
  });

  it("keeps a ready-for-human draft a draft", async () => {
    pushBranch("ready-for-human");
    writeConfig(CHECK);
    seed(CHECK_FAILED_LINE("ok.txt is missing"));
    const { events, publisher, isDraft } = fakePublisher({ pr: { draft: true } });
    const result = await go(publisher, {
      ...bare,
      agent: fakeFixer({ work: MAKE_PASS, text: K_DONE }),
    });
    expect(result.outcome).toBe("fixed");
    expect(events).toHaveLength(1);
    expect(isDraft()).toBe(true);
  });

  it("sends the failing output after a not-fixed with no check, and after one with a check of its own, and with a note", async () => {
    pushBranch();
    const own = {
      check: {
        outcome: "failed",
        attempts: [
          {
            commands: [
              { command: "other", exitCode: 2, timedOut: false, durationMs: 1, output: "put back" },
            ],
          },
        ],
      },
    };
    const both = report({
      N: { result: "changed", explanation: "Done." },
      K: { result: "changed", explanation: "Fixed." },
    });
    for (const later of [NOT_FIXED_LINE(), NOT_FIXED_LINE(own)]) {
      seed(CHECK_FAILED_LINE("ok.txt is missing"), later);
      const calls: Calls = { kinds: [], prompts: [] };
      await go(fakePublisher().publisher, {
        ...bare,
        agent: fakeFixer({ work: "true", text: K_DONE }, calls),
      }).catch(quiet);
      expect(calls.prompts[0]).toContain("ok.txt is missing");
      expect(calls.prompts[0]).not.toContain("put back");
    }
    seed(CHECK_FAILED_LINE("ok.txt is missing"));
    const calls: Calls = { kinds: [], prompts: [] };
    await go(fakePublisher().publisher, { agent: fakeFixer({ work: "true", text: both }, calls) });
    expect(calls.prompts[0]).toContain("ok.txt is missing");
    expect(calls.prompts[0]).toContain(NOTE);
  });
});

describe("isengard fix when the last check passed", () => {
  it("sends no failing output when the ticket's last check passed", async () => {
    pushBranch();
    seed(
      CHECK_FAILED_LINE("ok.txt is missing"),
      CHECK_FAILED_LINE("", { outcome: "done", check: { outcome: "passed", attempts: [] } }),
    );
    const calls: Calls = { kinds: [], prompts: [] };
    await go(fakePublisher().publisher, { agent: fakeFixer({ work: "true" }, calls) });
    expect(calls.prompts[0]).not.toContain("(`K`)");
  });
});

describe("isengard fix when the check still fails or nothing changes on a check-failed ticket", () => {
  const CHECK = { check: ["test -f ok.txt"] };
  const SAY = { text: K_DONE };

  it("pushes, comments with the failing commands, then makes the pull request a draft, ending check-failed", async () => {
    pushBranch();
    writeConfig(CHECK);
    const before = remoteHead();
    const { comments, events, publisher, isDraft } = fakePublisher();
    const result = await go(publisher, { agent: fakeFixer({ text: NOTE_DONE }) });
    expect(result.outcome).toBe("check-failed");
    expect(remoteHead()).not.toBe(before);
    expect(events).toEqual([`comment at ${remoteHead()}`, "draft"]);
    expect(comments[0]?.body).toContain("`test -f ok.txt`");
    expect(isDraft()).toBe(true);
    expect(records().at(-1)).toMatchObject({
      outcome: "check-failed",
      check: { outcome: "failed" },
    });
    const entry = tickets({ cwd: dir })
      .features.flatMap((f) => f.tickets)
      .find((t) => t.id === "f/01");
    expect(entry).toMatchObject({ state: "check-failed", pullRequest: PR_URL });
  });

  it("runs the check with no commits on a check-failed ticket: fixed when it passes, check-failed when not", async () => {
    pushBranch();
    writeConfig(CHECK);
    seed(CHECK_FAILED_LINE("ok.txt is missing"));
    const calls: Calls = { kinds: [], prompts: [] };
    const before = remoteHead();
    const failed = await go(fakePublisher({ pr: { draft: true } }).publisher, {
      ...bare,
      agent: fakeFixer({ work: "true", ...SAY }, calls),
    });
    expect(failed.outcome).toBe("check-failed");
    expect(remoteHead()).toBe(before);
    const passes = "touch ok.txt";
    const draft = fakePublisher({ pr: { draft: true } });
    const fixed = await go(draft.publisher, {
      ...bare,
      agent: fakeFixer({ work: passes, ...SAY }),
    });
    expect(fixed.outcome).toBe("fixed");
    expect(fixed.warnings[0]).toContain("left uncommitted changes");
    expect(draft.isDraft()).toBe(true);
    expect(records().at(-1)).toMatchObject({ outcome: "fixed", check: { outcome: "passed" } });
  });

  it("leaves the outcome as it was, with a warning in the output and the record, when the draft change fails", async () => {
    pushBranch();
    writeConfig(CHECK);
    const warnings: string[] = [];
    const { publisher } = fakePublisher({ failDraft: true });
    const result = await go(publisher, {
      agent: fakeFixer({ text: NOTE_DONE }),
      warn: (line) => warnings.push(line),
    });
    expect(result.outcome).toBe("check-failed");
    expect(result.warnings[0]).toContain("Drafts are not supported");
    expect(warnings.join("\n")).toContain("Drafts are not supported");
    expect(records().at(-1)).toMatchObject({
      outcome: "check-failed",
      fix: { warnings: [result.warnings[0]] },
    });
  });
});

const plain = (id: string, body: string, extra: object = {}) => ({
  id,
  author: "dev",
  body,
  url: `https://example.test/c/${id}`,
  createdAt: "2026-01-01T00:00:00Z",
  viewerDidAuthor: true,
  ...extra,
});
const threadComment = (id: string, body: string, extra: object = {}) => ({
  ...plain(id, body, extra),
  reviewId: null,
  reviewState: null,
  diffHunk: "@@ -1 +1 @@\n-old line\n+new line",
});
const threadOf = (id: string, ...comments: ReturnType<typeof threadComment>[]) => ({
  id,
  path: "src/a.ts",
  line: 10,
  originalLine: 10,
  isResolved: false,
  isOutdated: false,
  comments,
});
const reviewOf = (...items: ReturnType<typeof plain>[]): ReviewComments => ({
  account: "dev",
  threads: [],
  reviews: [],
  comments: items,
});
const C_DONE = report({
  C1: { result: "changed", explanation: "Renamed it." },
  C2: { result: "no-change", explanation: "Already handled." },
});

describe("isengard fix with comments", () => {
  it("sends only the account's comments, labelled with path, line and diff excerpt, and answers each in the summary", async () => {
    pushBranch();
    const review: ReviewComments = {
      ...reviewOf(
        plain("IC_1", "Please add docs"),
        plain("IC_2", "Someone else's remark", { viewerDidAuthor: false, author: "x" }),
        plain("IC_3", `Isengard's own\n\n${ISENGARD_MARKER}`),
      ),
      threads: [
        threadOf("T1", threadComment("RC_1", "Rename this")),
        { ...threadOf("T2", threadComment("RC_2", "Resolved one")), isResolved: true },
      ],
    };
    const calls: Calls = { kinds: [], prompts: [] };
    const { comments, publisher } = fakePublisher({ review });
    const result = await go(publisher, {
      note: undefined,
      agent: fakeFixer({ text: C_DONE }, calls),
    });
    expect(result.outcome).toBe("fixed");
    const prompt = calls.prompts[0] ?? "";
    expect(prompt).toMatch(/### `C1` \(thread\) `src\/a.ts:10`/);
    expect(prompt).toContain("+new line");
    expect(prompt).toContain("Rename this");
    expect(prompt).toMatch(/### `C2` \(comment\)\nPlease add docs/);
    for (const hidden of ["Someone else's", "Isengard's own", "Resolved one"]) {
      expect(prompt).not.toContain(hidden);
    }
    expect(prompt).not.toContain("(`N`)");
    const body = comments[0]?.body ?? "";
    expect(body).toContain("### [Comment C1](https://example.test/c/RC_1)");
    expect(body).toContain("### [Comment C2](https://example.test/c/IC_1)");
    expect(body).not.toContain("replied");
    const fixRecord = records().at(-1)?.fix as { comments: object[] };
    expect(fixRecord.comments).toEqual([
      {
        label: "C1",
        id: "RC_1",
        kind: "thread",
        path: "src/a.ts",
        line: 10,
        url: "https://example.test/c/RC_1",
      },
      {
        label: "C2",
        id: "IC_1",
        kind: "comment",
        path: null,
        line: null,
        url: "https://example.test/c/IC_1",
      },
    ]);
  });

  it("sends the comments with a note and the check, and asks for an entry for every label", async () => {
    pushBranch();
    const calls: Calls = { kinds: [], prompts: [] };
    const { comments, publisher } = fakePublisher({ review: reviewOf(plain("IC_1", "Add docs")) });
    const text = report({ C1: { result: "changed", explanation: "Docs added." } });
    await go(publisher, { agent: fakeFixer({ text, ask: NOTE_DONE }, calls) });
    expect(calls.kinds).toEqual(["work", "ask", "retro"]);
    expect(calls.prompts[1]).toContain("N");
    expect(comments[0]?.body).toMatch(/Comment C1[\s\S]*From the developer's note/);
  });
});

describe("the diff excerpt of a comment", () => {
  it("keeps code fences in the excerpt from ending its block", async () => {
    pushBranch();
    const calls: Calls = { kinds: [], prompts: [] };
    const comment = {
      ...threadComment("RC_1", "Name the language"),
      diffHunk: "@@ -1 +1 @@\n+```",
    };
    const text = report({ C1: { result: "changed", explanation: "Named it." } });
    await go(
      fakePublisher({ review: { ...reviewOf(), threads: [threadOf("T1", comment)] } }).publisher,
      {
        note: undefined,
        agent: fakeFixer({ text }, calls),
      },
    );
    expect(calls.prompts[0]).toContain("````diff\n@@ -1 +1 @@\n+```\n````\nName the language");
  });
});

describe("isengard fix refusals with comments", () => {
  it("refuses as nothing to fix when only others' comments exist", async () => {
    pushBranch();
    const review = reviewOf(plain("IC_1", "Not mine", { viewerDidAuthor: false }));
    await refuses(/nothing to fix/, { note: undefined }, { review });
  });

  it("refuses with gh's message when the comments can't be read, also with a note", async () => {
    pushBranch();
    await refuses(
      /Cannot read the comments.*gh is not signed in/,
      {},
      { review: new Error("gh is not signed in") },
    );
  });
});

describe("isengard fix after an earlier fix", () => {
  const first = async () => {
    const review: ReviewComments = {
      ...reviewOf(plain("IC_1", "Add docs")),
      threads: [threadOf("T1", threadComment("RC_1", "Rename this"))],
    };
    const done = await go(fakePublisher({ review }).publisher, {
      note: undefined,
      agent: fakeFixer({ text: C_DONE }),
    });
    expect(done.outcome).toBe("fixed");
    return review;
  };

  it("leaves a handled thread alone, sends nothing again, and sends the thread again after a reply", async () => {
    pushBranch();
    const review = await first();
    await expect(
      go(fakePublisher({ review }).publisher, { note: undefined, agent: noAgent }),
    ).rejects.toThrow(/nothing to fix/);
    const calls: Calls = { kinds: [], prompts: [] };
    const reply = threadComment("RC_2", "Also rename the test", {
      createdAt: "2026-01-02T00:00:00Z",
    });
    const replied: ReviewComments = {
      ...review,
      threads: [threadOf("T1", threadComment("RC_1", "Rename this"), reply)],
    };
    const text = report({
      C1: { result: "changed", explanation: "a" },
      C2: { result: "changed", explanation: "b" },
    });
    await go(fakePublisher({ review: replied }).publisher, {
      note: undefined,
      agent: fakeFixer({ text }, calls),
    });
    const prompt = calls.prompts[0] ?? "";
    expect(prompt).toContain("Rename this");
    expect(prompt).toContain("Also rename the test");
    expect(prompt).not.toContain("Add docs");
    expect(prompt).not.toContain("Threads already handled");
  });

  it("lists a handled thread under already handled, with a note to fix", async () => {
    pushBranch();
    const review = await first();
    const calls: Calls = { kinds: [], prompts: [] };
    await go(fakePublisher({ review }).publisher, { agent: fakeFixer({}, calls) });
    const prompt = calls.prompts[0] ?? "";
    expect(prompt).toMatch(
      /## Threads already handled, leave alone[\s\S]*`src\/a.ts:10`[\s\S]*Rename this/,
    );
    expect(prompt).not.toContain("### `C1`");
  });
});

const EARLIER = "An earlier fix of these comments ended with the project's check failing";

describe("isengard fix after an unsuccessful fix of comments", () => {
  const review = reviewOf(plain("IC_1", "Add docs"));
  const tryFix = (agent: ReturnType<typeof fakeFixer>) =>
    go(fakePublisher({ review }).publisher, { note: undefined, agent });

  it("sends the comments again after a not-fixed", async () => {
    pushBranch();
    expect((await tryFix(fakeFixer({ fail: true }))).outcome).toBe("not-fixed");
    const calls: Calls = { kinds: [], prompts: [] };
    const text = report({ C1: { result: "changed", explanation: "Docs." } });
    expect((await tryFix(fakeFixer({ text }, calls))).outcome).toBe("fixed");
    expect(calls.prompts[0]).toContain("Add docs");
    expect(calls.prompts[0]).not.toContain("An earlier fix of these comments");
  });

  it("sends them again after a check-failed, saying how the earlier fix ended", async () => {
    pushBranch();
    writeConfig({ check: ["test -f ok.txt"] });
    const text = report({ C1: { result: "changed", explanation: "Docs." } });
    expect((await tryFix(fakeFixer({ text }))).outcome).toBe("check-failed");
    const calls: Calls = { kinds: [], prompts: [] };
    await tryFix(fakeFixer({ text, work: MAKE_PASS }, calls));
    expect(calls.prompts[0]).toContain("Add docs");
    expect(calls.prompts[0]).toContain(EARLIER);
  });

  it("no longer speaks of a check-failed fix once a later one fixed the comments", async () => {
    pushBranch();
    writeConfig({ check: ["test -f ok.txt"] });
    const before: ReviewComments = {
      ...reviewOf(),
      threads: [threadOf("T1", threadComment("RC_1", "Rename this"))],
    };
    const text = report({
      C1: { result: "changed", explanation: "a" },
      C2: { result: "changed", explanation: "b" },
      K: { result: "changed", explanation: "c" },
    });
    const run = (given: ReviewComments, script: object, calls?: Calls) =>
      go(fakePublisher({ review: given }).publisher, {
        note: undefined,
        agent: fakeFixer({ text, ...script }, calls),
      });
    expect((await run(before, {})).outcome).toBe("check-failed");
    expect((await run(before, { work: MAKE_PASS })).outcome).toBe("fixed");
    const replied: ReviewComments = {
      ...before,
      threads: [
        threadOf("T1", threadComment("RC_1", "Rename this"), threadComment("RC_2", "And the test")),
      ],
    };
    const calls: Calls = { kinds: [], prompts: [] };
    await run(replied, {}, calls);
    expect(calls.prompts[0]).toContain("And the test");
    expect(calls.prompts[0]).not.toContain(EARLIER);
  });
});

const LISTED: ReviewComments = {
  account: "dev",
  threads: [
    threadOf(
      "T1",
      threadComment("RC_1", "Rename this"),
      threadComment("RC_2", "Not mine", {
        author: "other",
        viewerDidAuthor: false,
      }),
    ),
    { ...threadOf("T2", threadComment("RC_3", "Old and done")), isResolved: true },
    threadOf("T3", threadComment("RC_4", "Fixed before")),
  ],
  reviews: [
    {
      ...plain("PRR_1", "Looks mostly fine"),
      state: "COMMENTED",
      submittedAt: "2026-01-01T00:00:00Z",
    },
  ],
  comments: [
    plain("IC_1", `Isengard says\n${ISENGARD_MARKER}`),
    plain("IC_2", "Please add docs", { author: "x", viewerDidAuthor: false }),
    plain("IC_3", "Handled plain"),
  ],
};

const listIt = (
  review: ReviewComments | Error = LISTED,
  pr: Partial<OpenPullRequest> | null = {},
) => listFix({ cwd: dir, ticket: "f/01", publisher: fakePublisher({ review, pr }).publisher });

const handledRecord = (...ids: string[]) =>
  CHECK_FAILED_LINE("", {
    outcome: "fixed",
    startedBy: "fix",
    check: undefined,
    fix: { comments: ids.map((id) => ({ id })) },
  });

describe("isengard fix --list", () => {
  it("lists what a fix would send and every skipped comment with its reason", async () => {
    pushBranch();
    seed(handledRecord("RC_4", "IC_3"));
    const list = await listIt();
    expect(list).toMatchObject({
      schemaVersion: 1,
      ticket: "f/01",
      pullRequest: { number: 7, url: PR_URL },
      account: "dev",
      checkFailing: false,
      refusal: null,
    });
    expect(list.comments.map((c) => [c.id, c.kind, c.path, c.line])).toEqual([
      ["RC_1", "thread", "src/a.ts", 10],
      ["PRR_1", "review", null, null],
    ]);
    const reasons = list.skipped.map((c) => [c.id, c.reason]);
    expect(reasons).toEqual(
      expect.arrayContaining([
        ["RC_2", "other-author"],
        ["RC_3", "resolved"],
        ["RC_4", "handled"],
        ["IC_1", "isengard"],
        ["IC_2", "other-author"],
        ["IC_3", "handled"],
      ]),
    );
    expect(reasons).toHaveLength(6);
    expect(list.skipped.find((c) => c.id === "RC_3")).toMatchObject({
      kind: "thread",
      path: "src/a.ts",
    });
  });

  it("is exactly what the fix sends next", async () => {
    pushBranch();
    const list = await listIt();
    const calls: Calls = { kinds: [], prompts: [] };
    await go(fakePublisher({ review: LISTED }).publisher, {
      note: undefined,
      agent: fakeFixer(
        {
          text: report({
            C1: { result: "changed", explanation: "a" },
            C2: { result: "changed", explanation: "b" },
            C3: { result: "changed", explanation: "c" },
            C4: { result: "changed", explanation: "d" },
          }),
        },
        calls,
      ),
    });
    const prompt = calls.prompts[0] ?? "";
    for (const c of list.comments) expect(prompt).toContain(c.body);
    for (const c of list.skipped) expect(prompt).not.toContain(c.body);
    const sent = records().at(-1)?.fix as { comments: { label: string; id: string }[] };
    expect(sent.comments.map((c) => [c.label, c.id])).toEqual(
      list.comments.map((c, i) => [`C${String(i + 1)}`, c.id]),
    );
    expect(list.comments).toHaveLength(4);
  });
});

describe("isengard fix --list, refusals and no side effects", () => {
  it("says whether the failing check output goes, and when a note would lift the refusal", async () => {
    pushBranch();
    const nothing = await listIt(reviewOf());
    expect(nothing).toMatchObject({ comments: [], checkFailing: false, refusal: "nothing-to-fix" });
    seed(CHECK_FAILED_LINE("expected ok.txt"));
    const failing = await listIt(reviewOf());
    expect(failing).toMatchObject({ checkFailing: true, refusal: null });
  });

  it("gives any other refusal as its message, with the list", async () => {
    pushBranch();
    git(dir, "branch", BRANCH, `origin/${BRANCH}`);
    git(dir, "checkout", "-q", BRANCH);
    git(dir, "commit", "-q", "--allow-empty", "-m", "mine");
    git(dir, "checkout", "-q", "main");
    const list = await listIt();
    expect(list.refusal).toMatch(/has commits that origin's doesn't/);
    expect(list.comments).not.toEqual([]);
    git(dir, "branch", "-q", "-D", BRANCH);
    writeConfig({
      providers: [
        { name: "claude-code" },
        { name: "copilot", agents: { implementer: { model: "m" }, reviewer: { model: "m" } } },
      ],
    });
    appendRecord(dir, {
      schemaVersion: RECORD_SCHEMA_VERSION,
      kind: "run",
      session: "s",
      project: "p",
      ticket: "f/01",
      ticketPath: TICKET,
      branch: BRANCH,
      role: "implementer",
      roleHash: "h",
      provider: "copilot",
      model: "m",
      startedAt: "t",
      endedAt: "t",
      outcome: "committed",
      start: "new",
      tokens: { input: null, output: null, cacheRead: null, cacheWrite: null },
      commits: [],
      retro: {
        outcome: "skipped",
        tokens: { input: null, output: null, cacheRead: null, cacheWrite: null },
        commits: [],
        findings: [],
      },
    });
    expect((await listIt()).refusal).toMatch(/no model for copilot/);
  });

  it("gives the reason the provider can't run", async () => {
    pushBranch();
    const { publisher } = fakePublisher({ review: LISTED });
    const providerRefusal = () => "Run `isengard login antigravity`.";
    const list = await listFix({ cwd: dir, ticket: "f/01", publisher, providerRefusal });
    expect(list.refusal).toBe("Run `isengard login antigravity`.");
  });

  it("has no list to show without an open pull request, or when the comments can't be read", async () => {
    pushBranch();
    await expect(listIt(LISTED, null)).rejects.toThrow(/no open pull request/);
    await expect(listIt(new Error("gh is down"))).rejects.toThrow(
      /Cannot read the comments.*gh is down/,
    );
    await expect(listFix({ cwd: dir, ticket: "f/plan" })).rejects.toThrow(/Plans can't be fixed/);
  });

  it("reads and changes nothing, also while another session holds the claim", async () => {
    pushBranch();
    holdClaim(dir, "run");
    const heads = git(dir, "for-each-ref", "--format=%(refname)", "refs/heads/");
    const list = await listIt();
    expect(list.refusal).toBeNull();
    expect(git(dir, "for-each-ref", "--format=%(refname)", "refs/heads/")).toBe(heads);
    expect(hasRecords()).toBe(false);
    expect(existsSync(join(dir, ".isengard/status.json"))).toBe(false);
  });
});

describe("isengard fix --list in text and on the command line", () => {
  it("shows the comments with labels, the skipped with reasons, the check and the refusal", async () => {
    pushBranch();
    const text = formatFixList(await listIt());
    expect(text).toMatch(/Would send:\n {2}C1 {2}thread src\/a\.ts:10 by dev: Rename this/);
    expect(text).toContain("C3  review by dev: Looks mostly fine");
    expect(text).toContain("thread src/a.ts:10 by other (other-author): Not mine");
    expect(text).toContain("(isengard)");
    expect(text).toContain("No failing check output would be sent.");
    const refused = formatFixList(await listIt(reviewOf()));
    expect(refused).toMatch(/refused: there is nothing to fix/);
  });

  it("keeps control characters in a comment away from the terminal", async () => {
    pushBranch();
    const body = "Red \u001b[31mtext\u202e\rhidden";
    const text = formatFixList(await listIt(reviewOf(plain("IC_1", body))));
    expect(text).toContain("C1  comment by dev: Red  [31mtext  hidden");
  });

  it("refuses --list with a note, a note file or --ignore-quota, and --json without --list", () => {
    const cli = join(import.meta.dirname, "../src/cli.ts");
    const usage = (...args: string[]) =>
      spawnSync(process.execPath, [cli, "fix", "f/01", ...args], { cwd: dir, encoding: "utf8" });
    for (const extra of [["--note", "x"], ["--note-file", "n"], ["--ignore-quota"]]) {
      const result = usage("--list", ...extra);
      expect(result.status).toBe(2);
      expect(result.stderr).toContain("--list [--json]");
    }
    expect(usage("--json").status).toBe(2);
    expect(hasRecords()).toBe(false);
  });
});

const NEEDS_INFO = `sed -i 's/^\\*\\*Status:\\*\\* .*/**Status:** needs-info/' ${TICKET}; git commit -qam ask`;
const ASK = `${COMMIT}; printf '\\n## Questions\\n\\n### Question 1\\n\\n**What**: which name?\\n' >> ${TICKET}; ${NEEDS_INFO}`;
const ASK_AGAIN = `printf '\\n### Question 2\\n\\n**What**: which folder?\\n' >> ${TICKET}; ${NEEDS_INFO}`;
const MORE = "echo more > more.txt; git add more.txt; git commit -qm 'Use the answer'";
const BOTH_DONE = report({
  C1: { result: "changed", explanation: "Docs added." },
  N: { result: "changed", explanation: "Renamed the helper." },
});
const ANSWER = "Call it renamed.";
const withDocs = () => fakePublisher({ review: reviewOf(plain("IC_1", "Please add docs")) });
const answerOptions = (agent: (role: string) => AgentProvider, publisher: Publisher) => ({
  agent,
  sandbox: noSandbox(),
  publisher,
  log: quiet,
  warn: quiet,
});

/** A fix with a note and one comment that asks its Question; the local branch holds its work and the Question. */
async function askFirst(extra: Partial<FixOptions> = {}) {
  pushBranch();
  const first = withDocs();
  const result = await go(first.publisher, { agent: fakeFixer({ work: ASK, text: "" }), ...extra });
  return { result, first };
}

/** A fixer's Question that was answered without resuming it. */
async function answeredFix() {
  await askFirst();
  await answer({
    cwd: dir,
    ticket: "f/01",
    text: ANSWER,
    noResume: true,
    ...answerOptions(noAgent, fakePublisher().publisher),
  });
}

describe("isengard fix --list after the fixer's Question", () => {
  const both = () =>
    reviewOf(plain("IC_1", "Please add docs, edited"), plain("IC_2", "A newer remark"));

  it("is refused while the Question is open", async () => {
    await askFirst();
    expect((await listIt(both())).refusal).toMatch(/open Question/);
  });

  it("lists the saved comments once it is answered, with no refusal, as the fix carries on with them", async () => {
    await answeredFix();
    const list = await listIt(both());
    expect(list).toMatchObject({ refusal: null, skipped: [] });
    expect(list.comments).toEqual([
      expect.objectContaining({ id: "IC_1", author: "dev", body: "Please add docs" }),
    ]);
    const result = await go(fakePublisher({ review: both() }).publisher, {
      note: undefined,
      agent: fakeFixer({ work: MORE, text: BOTH_DONE }),
    });
    expect(result.outcome).toBe("fixed");
    expect((lastTicket()?.fix as { comments: unknown[] }).comments).toHaveLength(1);
  });
});

describe("isengard fix asking a Question", () => {
  it("commits the Question locally only, leaving origin and the pull request alone, and keeps the inputs in the record", async () => {
    pushBranch();
    const before = remoteHead();
    const { comments, events, publisher } = withDocs();
    const result = await go(publisher, { agent: fakeFixer({ work: ASK, text: "" }) });
    expect(result).toMatchObject({ outcome: "asked", question: { number: 1 } });
    expect(remoteHead()).toBe(before);
    expect([comments, events]).toEqual([[], []]);
    expect(git(dir, "rev-list", "--count", `${before}..refs/heads/${BRANCH}`)).toBe("2");
    expect(git(dir, "show", `refs/heads/${BRANCH}:${TICKET}`)).toContain("needs-info");
    const record = lastTicket();
    expect(record).toMatchObject({
      outcome: "asked",
      startedBy: "fix",
      question: { number: 1, role: "fixer" },
      fix: { note: NOTE, startCommit: before, comments: [{ label: "C1", id: "IC_1" }] },
    });
    expect(records().find((r) => r.kind === "run")).toMatchObject({
      role: "fixer",
      outcome: "asked",
      retro: { outcome: "skipped" },
    });
  });

  it("is shown by isengard tickets as waiting for an answer, then answered", async () => {
    await askFirst();
    const state = () =>
      tickets({ cwd: dir })
        .features.flatMap((f) => f.tickets)
        .find((t) => t.id === "f/01")?.state;
    expect(state()).toBe("waiting-for-answer");
    await answer({
      cwd: dir,
      ticket: "f/01",
      text: ANSWER,
      noResume: true,
      ...answerOptions(noAgent, fakePublisher().publisher),
    });
    expect(state()).toBe("answered");
  });

  it("refuses a bare fix while the Question is open", async () => {
    await askFirst();
    await expect(go(fakePublisher().publisher, { agent: noAgent })).rejects.toThrow(
      /open Question/,
    );
  });
});

describe("isengard answer resuming a fixer", () => {
  const resume = (agent: (role: string) => AgentProvider, publisher: Publisher) =>
    answer({ cwd: dir, ticket: "f/01", text: ANSWER, ...answerOptions(agent, publisher) });

  it("carries on with the saved comments and note, in its session, without the new-branch preflight, then restores origin's status", async () => {
    const { first } = await askFirst();
    git(dir, "checkout", "-q", "-b", "elsewhere");
    const start = (lastTicket()?.fix as { startCommit: string }).startCommit;
    const calls: Calls = { kinds: [], prompts: [] };
    const later = fakePublisher({
      review: reviewOf(plain("IC_1", "Please add docs"), plain("IC_2", "A newer remark")),
    });
    const result = await resume(fakeFixer({ work: MORE, text: BOTH_DONE }, calls), later.publisher);
    expect(result.resumed).toBe(true);
    expect(calls.kinds).toEqual(["work", "retro"]);
    const prompt = calls.prompts[0] ?? "";
    expect(prompt).toMatch(/^A human answered Question 1/);
    expect(prompt).toContain("Do not change the ticket's status");
    expect(prompt).toContain("Never quote the developer's note");
    expect(prompt).not.toContain("newer remark");
    expect(first.comments).toEqual([]);
    expect(lastTicket()).toMatchObject({
      outcome: "fixed",
      startedBy: "answer",
      fix: { resumed: true, note: NOTE, startCommit: start, comments: [{ id: "IC_1" }] },
    });
    expect(
      records()
        .filter((r) => r.kind === "run")
        .at(-1),
    ).toMatchObject({ start: "resumed" });
    expect(later.comments).toHaveLength(1);
    expect(later.comments[0]?.body).not.toContain("newer remark");
    expect(remoteGit("show", `${BRANCH}:${TICKET}`)).toContain("**Status:** done");
    const message = remoteGit("log", "-1", "--format=%s", BRANCH);
    expect(message).toBe("Restore the status of f/01 to done after the fixer's Question");
    expect(remoteGit("log", "--format=%B", BRANCH)).not.toContain(NOTE);
    expect(git(dir, "rev-parse", `refs/heads/${BRANCH}`)).toBe(remoteHead());
  });

  it("leaves the comments written meanwhile for the next fix", async () => {
    await askFirst();
    const both = reviewOf(plain("IC_1", "Please add docs"), plain("IC_2", "A newer remark"));
    await resume(
      fakeFixer({ work: MORE, text: BOTH_DONE }),
      fakePublisher({ review: both }).publisher,
    );
    const calls: Calls = { kinds: [], prompts: [] };
    const next = report({ C1: { result: "changed", explanation: "Done." } });
    const result = await go(fakePublisher({ review: both }).publisher, {
      note: undefined,
      agent: fakeFixer(
        { work: "echo n > n.txt; git add n.txt; git commit -qm n", text: next },
        calls,
      ),
    });
    expect(result.outcome).toBe("fixed");
    expect(calls.prompts[0]).toContain("A newer remark");
    expect(calls.prompts[0]).not.toMatch(/### `C\d` \(comment\)\nPlease add docs/);
  });

  it("starts a fresh session with the Question and its answer in the prompt when it cannot resume", async () => {
    await askFirst();
    const calls: Calls = { kinds: [], prompts: [] };
    const agent = fakeFixer({ work: MORE, text: BOTH_DONE }, calls);
    const unresumable = (role: string): AgentProvider => {
      const built = agent(role);
      const loose: { sessionStorage?: AgentProvider["sessionStorage"] | undefined } = built;
      loose.sessionStorage = undefined;
      return built;
    };
    await resume(unresumable, withDocs().publisher);
    const prompt = calls.prompts[0] ?? "";
    for (const text of ["which name?", ANSWER, "Please add docs", NOTE, "Never quote"]) {
      expect(prompt).toContain(text);
    }
    expect(
      records()
        .filter((r) => r.kind === "run")
        .at(-1),
    ).toMatchObject({ start: "fresh" });
  });
});

describe("isengard run and a watch resuming a fixer", () => {
  const agent = () => fakeFixer({ work: MORE, text: BOTH_DONE });

  it("resumes through isengard run, holding the claim and recording startedBy run", async () => {
    await answeredFix();
    const { publisher, comments } = withDocs();
    await run({ cwd: dir, dryRun: false, ...answerOptions(agent(), publisher) });
    expect(lastTicket()).toMatchObject({
      outcome: "fixed",
      startedBy: "run",
      fix: { resumed: true },
    });
    expect(comments).toHaveLength(1);
    expect(remoteGit("show", `${BRANCH}:${TICKET}`)).toContain("**Status:** done");
  });

  it("resumes through a watch, recording startedBy watch", async () => {
    await answeredFix();
    const { publisher } = withDocs();
    const sleep = () => Promise.resolve();
    await watch({ cwd: dir, maxChecks: 1, sleep, ...answerOptions(agent(), publisher) });
    expect(lastTicket()).toMatchObject({ outcome: "fixed", startedBy: "watch" });
  });

  it("keeps to the watch's daily cap, and to the quota, leaving the answer for later", async () => {
    await answeredFix();
    seed(
      ...records(),
      CHECK_FAILED_LINE("", {
        ticket: "f/09",
        startedBy: "watch",
        startedAt: new Date().toISOString(),
      }),
    );
    const before = records();
    const logs: string[] = [];
    const held = {
      cwd: dir,
      ...answerOptions(noAgent, withDocs().publisher),
      log: (line: string) => logs.push(line),
    };
    const sleep = () => Promise.resolve();
    await watch({ ...held, maxChecks: 1, maxTicketsPerDay: 1, sleep });
    expect(logs.join("\n")).toContain("daily cap of 1 reached");
    await run({ ...held, dryRun: false, ...LOW_QUOTA });
    expect(logs.join("\n")).toContain("claude-code's 5-hour is at 2%");
    expect(records()).toEqual(before);
    const more = answerOptions(agent(), withDocs().publisher);
    await watch({ cwd: dir, maxChecks: 1, maxTicketsPerDay: 2, sleep, ...more });
    expect(lastTicket()).toMatchObject({ outcome: "fixed", startedBy: "watch" });
  });

  it("leaves a resumed fix that failed to a developer: a watch doesn't try it again", async () => {
    await answeredFix();
    const sleep = () => Promise.resolve();
    const failing = fakeFixer({ work: "true", fail: true });
    await watch({ cwd: dir, maxChecks: 1, sleep, ...answerOptions(failing, withDocs().publisher) });
    expect(lastTicket()).toMatchObject({ outcome: "not-fixed", startedBy: "watch" });
    const count = records().length;
    await watch({ cwd: dir, maxChecks: 2, sleep, ...answerOptions(noAgent, withDocs().publisher) });
    expect(records()).toHaveLength(count);
  }, 60_000);
});

describe("a resumed fixer that fails", () => {
  const resumeFailing = (extra: object = {}) =>
    answer({
      cwd: dir,
      ticket: "f/01",
      text: ANSWER,
      ...answerOptions(fakeFixer({ work: "true", fail: true, ...extra }), withDocs().publisher),
    });

  it("puts back the commits from before the Question and keeps them in the failed-branch ref", async () => {
    pushBranch();
    const before = remoteHead();
    await go(withDocs().publisher, { agent: fakeFixer({ work: ASK, text: "" }) });
    const asking = git(dir, "rev-parse", `refs/heads/${BRANCH}`);
    await resumeFailing();
    putBack(before);
    const ref = failedRefs();
    expect(ref).toContain(`refs/isengard/failed/${BRANCH}/`);
    expect(() => git(dir, "merge-base", "--is-ancestor", asking, ref)).not.toThrow();
    expect(lastTicket()).toMatchObject({
      outcome: "not-fixed",
      startedBy: "answer",
      fix: { resumed: true, failedRef: ref, startCommit: before },
    });
  });

  it("refuses when the local branch and origin's have diverged", async () => {
    await askFirst();
    git(dir, "checkout", "-q", "-b", "other", BRANCH);
    writeFileSync(join(dir, "o.txt"), "o");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "other");
    git(dir, "push", "-q", "origin", `other:${BRANCH}`);
    git(dir, "checkout", "-q", "main");
    await expect(resumeFailing()).rejects.toThrow(/diverged since the fixer asked/);
    expect(lastTicket()).toMatchObject({ outcome: "asked" });
  });
});

describe("the state after a failed resumed fix", () => {
  const prior = (outcome: string) =>
    CHECK_FAILED_LINE("ok.txt is missing", {
      outcome,
      ...(outcome === "check-failed" ? {} : { check: undefined }),
    });
  const entry = () =>
    tickets({ cwd: dir })
      .features.flatMap((f) => f.tickets)
      .find((t) => t.id === "f/01");

  it.each([
    ["done", "awaiting-review"],
    ["ready-for-human", "awaiting-review"],
    ["check-failed", "check-failed"],
    ["look-again", "awaiting-review"],
  ])("is the state before the fix that asked, after %s", async (outcome, state) => {
    pushBranch();
    seed(prior(outcome));
    await go(fakePublisher().publisher, { agent: fakeFixer({ work: ASK, text: "" }) });
    await answer({
      cwd: dir,
      ticket: "f/01",
      text: ANSWER,
      ...answerOptions(fakeFixer({ work: "true", fail: true }), fakePublisher().publisher),
    });
    expect(lastTicket()).toMatchObject({ outcome: "not-fixed" });
    expect(entry()).toMatchObject({ state, lastFix: { outcome: "not-fixed" } });
  });

  it("is the one before the first Question, after a resumed fix that asked again", async () => {
    pushBranch();
    const before = remoteHead();
    seed(prior("check-failed"));
    await go(fakePublisher().publisher, { agent: fakeFixer({ work: ASK, text: "" }) });
    const resumeWith = (agent: (role: string) => AgentProvider) =>
      answer({
        cwd: dir,
        ticket: "f/01",
        text: ANSWER,
        ...answerOptions(agent, fakePublisher().publisher),
      });
    await resumeWith(fakeFixer({ work: ASK_AGAIN, text: "" }));
    expect(lastTicket()).toMatchObject({
      outcome: "asked",
      question: { number: 2 },
      fix: { note: NOTE, startCommit: before, checkFailed: true },
    });
    await resumeWith(fakeFixer({ work: "true", fail: true }));
    expect(lastTicket()).toMatchObject({ outcome: "not-fixed", fix: { startCommit: before } });
    putBack(before);
    expect(entry()).toMatchObject({ state: "check-failed" });
  });

  it("still runs a bare fix on the check-failed ticket with its check output", async () => {
    pushBranch();
    seed(prior("check-failed"));
    await go(fakePublisher().publisher, { agent: fakeFixer({ work: ASK, text: "" }) });
    await answer({
      cwd: dir,
      ticket: "f/01",
      text: ANSWER,
      ...answerOptions(fakeFixer({ work: "true", fail: true }), fakePublisher().publisher),
    });
    const calls: Calls = { kinds: [], prompts: [] };
    const result = await go(fakePublisher().publisher, {
      note: undefined,
      agent: fakeFixer({ work: MAKE_PASS, text: K_DONE }, calls),
    });
    expect(result.outcome).toBe("fixed");
    expect(calls.prompts[0]).toContain("ok.txt is missing");
  });
});

const COMMITTING_LESSON = {
  shell: "echo lesson > lesson.md; git add lesson.md; git commit -qm 'Add a lesson'",
  text: LESSON,
};
const inboxText = (): string => {
  const folder = join(home, "lessons/inbox");
  if (!existsSync(folder)) return "";
  return readdirSync(folder)
    .map((f) => readFileSync(join(folder, f), "utf8"))
    .join("\n");
};
const fixWith = async (retro: { shell?: string; text: string }) => {
  const calls: Calls = { kinds: [], prompts: [] };
  const warnings: string[] = [];
  const result = await go(fakePublisher().publisher, {
    agent: fakeFixer({ retro }, calls),
    warn: (line) => warnings.push(line),
  });
  return { result, retroPrompt: calls.prompts.at(1) ?? "", warnings };
};

describe("the fixer's retro with projectLessons", () => {
  it("keeps the default: the fixer's own extra only, and a committed lesson stays out of the inbox", async () => {
    pushBranch();
    const { retroPrompt } = await fixWith(COMMITTING_LESSON);
    expect(retroPrompt).toMatch(/Do not quote the developer's note in a lesson/);
    expect(retroPrompt).not.toContain(INBOX_RETRO_EXTRA);
    expect(inboxText()).toBe("");
  });

  it("with inbox, keeps the fixer's extra, ends with the instruction and sends the lesson to the inbox", async () => {
    pushBranch();
    writeConfig({ projectLessons: "inbox" });
    const { retroPrompt, warnings, result } = await fixWith({ text: LESSON });
    expect(retroPrompt).toMatch(/Do not quote the developer's note in a lesson/);
    expect(retroPrompt.endsWith(`\n\n${INBOX_RETRO_EXTRA}`)).toBe(true);
    expect(inboxText()).toContain("# Tests run with vitest");
    expect(warnings.join("\n")).not.toContain("retro commit");
    expect(result.outcome).toBe("fixed");
  });

  it("with inbox, sends the lessons of a retro that commits anyway to the inbox and warns, keeping the commit", async () => {
    pushBranch();
    writeConfig({ projectLessons: "inbox" });
    const { warnings, result } = await fixWith(COMMITTING_LESSON);
    expect(inboxText()).toContain("# Tests run with vitest");
    const sha = remoteGit("log", "-1", "--format=%H", "--grep=Add a lesson", BRANCH);
    expect(sha).not.toBe("");
    const warning = warnings.find((l) => l.includes("retro commit"));
    expect(warning).toContain(BRANCH);
    expect(warning).toContain(sha.slice(0, 12));
    expect(remoteGit("show", `${BRANCH}:lesson.md`)).toBe("lesson");
    expect(result.outcome).toBe("fixed");
  });
});

const KEY_LINE = "Start every commit message on this branch with `F: `, retro commits included.";
const keyWarnings = (warnings: string[]) => warnings.filter((l) => l.includes("not start with"));
const fixWithKey = async (config: object, script: Script) => {
  pushBranch();
  writeConfig(config);
  const calls: Calls = { kinds: [], prompts: [] };
  const warnings: string[] = [];
  const result = await go(fakePublisher().publisher, {
    agent: fakeFixer(script, calls),
    warn: (line) => warnings.push(line),
  });
  return { result, calls, warnings };
};
const shaOf = (subject: string) =>
  remoteGit("log", "-1", "--format=%H", `--grep=${subject}`, BRANCH);

describe("the fixer with ticketKey", () => {
  it("asks for the key and warns once about its and its retro's commits that miss it", async () => {
    const { result, calls, warnings } = await fixWithKey(
      { ticketKey: "f" },
      { retro: COMMITTING_LESSON },
    );
    expect(calls.prompts.at(0)).toContain(KEY_LINE);
    expect(keyWarnings(warnings)).toHaveLength(1);
    const warning = keyWarnings(warnings).at(0);
    expect(warning).toContain(`${shaOf("Rename the helper").slice(0, 12)} Rename the helper`);
    expect(warning).toContain(`${shaOf("Add a lesson").slice(0, 12)} Add a lesson`);
    expect(warning).not.toContain("work");
    expect(result.outcome).toBe("fixed");
  });

  it("warns about the check fix-up's commit that misses the key", async () => {
    const { result, warnings } = await fixWithKey(
      { ticketKey: "f", check: ["test -f ok.txt"] },
      {
        work: "echo changed > fixed.txt; git add fixed.txt; git commit -qm 'F: Rename'",
        fixUp: MAKE_PASS,
      },
    );
    expect(keyWarnings(warnings)).toHaveLength(1);
    expect(keyWarnings(warnings).at(0)).toContain("Make the check pass");
    expect(result.outcome).toBe("fixed");
  });

  it("leaves the prompt and the warnings as they are without ticketKey", async () => {
    const { calls, warnings } = await fixWithKey({}, { retro: COMMITTING_LESSON });
    expect(calls.prompts.at(0)).not.toContain("Start every commit message");
    expect(keyWarnings(warnings)).toEqual([]);
  });
});

const LOW_QUOTA_CODEX = {
  readQuota: () => {
    held.push(holderNow());
    return { ...LOW_QUOTA.readQuota(), provider: "codex" as const };
  },
  now: LOW_QUOTA.now,
};
const held: unknown[] = [];

/** Publishes the ticket branch as Codex's implementer would have left it, in a project whose primary is Claude Code. */
function pushCodexTicket(extra: object = {}): void {
  pushBranch();
  writeConfig({ providers: [{ name: "claude-code" }, CODEX_ENTRY], ...extra });
  const tokens = { input: null, output: null, cacheRead: null, cacheWrite: null };
  appendRecord(dir, {
    schemaVersion: RECORD_SCHEMA_VERSION,
    kind: "run",
    session: "s",
    project: "p",
    ticket: "f/01",
    ticketPath: TICKET,
    branch: BRANCH,
    role: "implementer",
    roleHash: "h",
    provider: "codex",
    model: "gpt-6.2-sol",
    startedAt: "t",
    endedAt: "t",
    outcome: "committed",
    start: "new",
    tokens,
    commits: [],
    retro: { outcome: "skipped", tokens, commits: [], findings: [] },
  });
}

/** A fake fixer that notes, for each step it runs, the step, its provider and who held Codex. */
function watchedFixer(script: Script, seen: unknown[][]) {
  const calls: Calls = { kinds: [], prompts: [] };
  const fixer = fakeFixer(script, calls);
  return (role: string, settings: { provider: string }): AgentProvider => {
    const agent = fixer(role);
    return {
      ...agent,
      buildPrintCommand: (options) => {
        const built = agent.buildPrintCommand(options);
        seen.push([calls.kinds.at(-1), settings.provider, holderNow()]);
        return built;
      },
    };
  };
}

describe("isengard fix on a Codex ticket: the hold", () => {
  const own = () => [dir.split("/").at(-1), "f/01", true];

  it("fixes on Codex, the ticket's provider, holding it through the fixer, its retro and the check's fix-up", async () => {
    pushCodexTicket({ check: ["test -f ok.txt"] });
    const seen: unknown[][] = [];
    const fixUp = "touch ok.txt; git add ok.txt; git commit -qm 'Make the check pass'";
    const result = await go(fakePublisher().publisher, { agent: watchedFixer({ fixUp }, seen) });
    expect(result.outcome).toBe("fixed");
    expect(seen).toEqual([
      ["work", "codex", own()],
      ["retro", "codex", own()],
      ["fixup", "codex", own()],
    ]);
    expect(holderNow()).toBeUndefined();
  });

  it("is refused at once while another project holds Codex, starting nothing", async () => {
    pushCodexTicket();
    const before = remoteHead();
    const seen: unknown[][] = [];
    const other = holdForOtherProject();
    try {
      await expect(
        go(fakePublisher().publisher, { agent: watchedFixer({}, seen) }),
      ).rejects.toThrow(OTHER_REFUSAL);
    } finally {
      other.release();
    }
    expect(seen).toEqual([]);
    expect(remoteHead()).toBe(before);
    expect(records().map((r) => r.kind)).toEqual(["run"]);
  });

  it("frees Codex when the fixer fails or the quota refuses it, and takes over a crashed holder's hold", async () => {
    pushCodexTicket();
    const failed = await go(fakePublisher().publisher, { agent: watchedFixer({ fail: true }, []) });
    expect(failed.outcome).toBe("not-fixed");
    expect(holderNow()).toBeUndefined();
    await expect(
      go(fakePublisher().publisher, { agent: noAgent, ...LOW_QUOTA_CODEX }),
    ).rejects.toThrow("5-hour");
    expect(held.at(-1)).toEqual(own());
    expect(holderNow()).toBeUndefined();
    await leaveStaleHold();
    const seen: unknown[][] = [];
    const fixed = await go(fakePublisher().publisher, { agent: watchedFixer({}, seen) });
    expect(fixed.outcome).toBe("fixed");
    expect(seen.at(0)).toEqual(["work", "codex", own()]);
    expect(holderNow()).toBeUndefined();
  });
});

describe("resuming a fixer's Question on Codex: the hold", () => {
  const own = () => [dir.split("/").at(-1), "f/01", true];
  const asks = async (): Promise<void> => {
    pushCodexTicket();
    const agent = watchedFixer({ work: ASK, text: "" }, []);
    expect((await go(withDocs().publisher, { agent })).outcome).toBe("asked");
  };
  const resuming = (seen: unknown[][]) => ({
    ...answerOptions(noAgent, withDocs().publisher),
    cwd: dir,
    agent: watchedFixer({ work: MORE, text: BOTH_DONE }, seen),
  });

  it("is handed from the answer to the fix, which doesn't refuse itself", async () => {
    await asks();
    const seen: unknown[][] = [];
    const result = await answer({ ...resuming(seen), ticket: "f/01", text: ANSWER });
    expect(result.resumed).toBe(true);
    expect(seen).toEqual([
      ["work", "codex", own()],
      ["retro", "codex", own()],
    ]);
    expect(lastTicket()).toMatchObject({ outcome: "fixed", startedBy: "answer" });
    expect(holderNow()).toBeUndefined();
  });

  it("refuses the named ticket and skips it in a session while another project holds Codex, then resumes it", async () => {
    await asks();
    const seen: unknown[][] = [];
    await answer({ ...resuming(seen), ticket: "f/01", text: ANSWER, noResume: true });
    const other = holdForOtherProject();
    try {
      await expect(run({ ...resuming(seen), dryRun: false, ticket: "f/01" })).rejects.toThrow(
        OTHER_REFUSAL,
      );
      const session = await run({ ...resuming(seen), dryRun: false });
      expect(session.skipped.map((s) => s.reason)).toEqual([OTHER_REFUSAL]);
    } finally {
      other.release();
    }
    expect(seen).toEqual([]);
    await run({ ...resuming(seen), dryRun: false });
    expect(seen.at(0)).toEqual(["work", "codex", own()]);
    expect(lastTicket()).toMatchObject({ outcome: "fixed", startedBy: "run" });
    expect(holderNow()).toBeUndefined();
  });
});
