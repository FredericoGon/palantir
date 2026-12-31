import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeCode, type AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PullRequestOpener, PullRequestRequest } from "../src/publisher.ts";
import { answer } from "../src/answer.ts";
import { ROLES_DIR, loadRoles } from "../src/roles.ts";
import { run } from "../src/session.ts";

let dir: string;
let scratch: string;
let home: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const TICKET = ".scratch/f/issues/01-a.md";
const BRANCH = "sandcastle/f/01-a";

// Lines shaped like the real `claude -p --output-format stream-json --verbose` output (Claude Code 2.1.330).
const SESSION = "6f1c0d0e-52d1-4a4e-9a57-3c2f4c1d9b10";
const streamLines = (text: string) => [
  JSON.stringify({ type: "system", subtype: "init", cwd: "/work", session_id: SESSION, model: "claude-sonnet-5-5", permissionMode: "default" }),
  JSON.stringify({
    type: "assistant",
    message: { role: "assistant", type: "message", content: [{ type: "text", text }], usage: { input_tokens: 1, output_tokens: 1 } },
    parent_tool_use_id: null,
    session_id: SESSION,
  }),
  JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    session_id: SESSION,
    usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 30, cache_creation_input_tokens: 40 },
    result: text,
  }),
];

const QUESTION_TEXT = [
  "**What:** Which storage should the cache use?",
  "",
  "**Why:** The spec does not say.",
  "",
  "**Options:**",
  "1. Memory: simple (recommended)",
  "2. Disk: survives restarts",
].join("\n");

const askShell = (number = 1, text = QUESTION_TEXT) =>
  `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** needs-info/' ${TICKET} && printf '\\n## Questions\\n\\n### Question ${number}\\n\\n%s\\n' '${text}' >> ${TICKET} && git add -A && git commit -qm "Ask question ${number}"`;
const doneShell = `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** done/' ${TICKET} && git add -A && git commit -qm work`;

const seenRuns: { role: string; prompt: string; resumeSession: string | undefined }[] = [];

/** A fake agent that runs `shell` (or the shell it returns for each call) and replies `text`. */
function fakeAgent(shell: string | (() => string), role = "", text = "I need a decision."): AgentProvider {
  const stream = join(scratch, `stream-${role}`);
  writeFileSync(stream, streamLines(text).map((l) => `${l}\n`).join(""));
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
    buildPrintCommand: (options) => {
      seenRuns.push({ role, prompt: options.prompt, resumeSession: options.resumeSession });
      const command = typeof shell === "string" ? shell : shell();
      return { command: `sh -c '${`${command}; cat '${stream}'`.replaceAll("'", "'\\''")}'` };
    },
  };
}

async function runWith(implementer: string, reviewer = "true", agentOverride?: (agent: AgentProvider) => AgentProvider) {
  const requests: PullRequestRequest[] = [];
  const publisher: PullRequestOpener = {
    async openPullRequest(request) {
      requests.push(request);
      return "https://example.test/pull/1";
    },
  };
  const logs: string[] = [];
  const result = await run({
    cwd: dir,
    dryRun: false,
    log: (l) => logs.push(l),
    warn: (l) => logs.push(l),
    agent: (role) => {
      const agent = fakeAgent(role === "implementer" ? implementer : reviewer, role);
      return agentOverride ? agentOverride(agent) : agent;
    },
    sandbox: noSandbox(),
    publisher,
  });
  return { requests, result, logs };
}

const records = () =>
  readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-q-"));
  scratch = mkdtempSync(join(tmpdir(), "isengard-q-scratch-"));
  seenRuns.length = 0;
  home = mkdtempSync(join(tmpdir(), "isengard-q-home-"));
  process.env.ISENGARD_HOME = home;
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "Test");
  mkdirSync(join(dir, ".scratch/f/issues"), { recursive: true });
  writeFileSync(join(dir, TICKET), "# Add the thing\n\n**Blocked by:** None\n\n**Status:** ready-for-agent\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-m", "tickets");
});

afterEach(() => {
  for (const d of [dir, scratch, home]) rmSync(d, { recursive: true, force: true });
});

describe("a Question", () => {
  it("is explained to every role, and ready-for-human is only for a check a human must do", () => {
    const QUESTION = readFileSync(join(ROLES_DIR, "shared/question.md"), "utf8").trimEnd();
    for (const { text } of Object.values(loadRoles())) {
      expect(text).toContain(QUESTION);
      // the old instruction for a blocked agent is gone; ready-for-human now only means a human check is left
      expect(text).not.toContain("explaining what blocks you");
      for (const line of text.split("\n").filter((l) => l.includes("ready-for-human"))) {
        expect(line).toMatch(/check (only )?a human (can|must) do/);
      }
    }
    expect(QUESTION).toContain("needs-info");
    expect(QUESTION).toContain("### Question <n>");
    expect(QUESTION).toContain("## Comments");
  });

  it("ends the run asked: no retro, no later role, no pull request, branch kept", async () => {
    const { requests, result, logs } = await runWith(askShell());

    expect(result.results.map((r) => r.outcome)).toEqual(["asked"]);
    expect(records().filter((r) => r.kind === "run").map((r) => r.role)).toEqual(["implementer"]);
    expect(requests).toEqual([]);
    expect(git(dir, "branch", "--list", BRANCH)).toContain(BRANCH);
    expect(git(dir, "branch", "--show-current")).toBe("main");

    const [runRecord, ticketRecord] = records();
    expect(runRecord).toMatchObject({
      schemaVersion: 12,
      kind: "run",
      role: "implementer",
      outcome: "asked",
      question: 1,
      start: "new",
      agentSession: SESSION,
      retro: { outcome: "skipped", reason: "the run asked a Question; the retro runs when the work ends" },
    });
    expect(ticketRecord).toMatchObject({
      schemaVersion: 12,
      kind: "ticket",
      outcome: "asked",
      pullRequest: null,
      question: { number: 1, text: QUESTION_TEXT, role: "implementer" },
    });
    expect(records()).toHaveLength(2);

    const summary = logs.join("\n");
    expect(summary).toContain("Questions asked:\n  " + `${TICKET}: **What:** Which storage should the cache use?`);
    expect(summary).toContain("Draft pull requests opened (a human check remains):\n  none");
  });

  it("shows the question in the summary when its label stands on a line of its own", async () => {
    const { logs } = await runWith(askShell(1, QUESTION_TEXT.replace("**What:** ", "**What**\n\n")));
    expect(logs.join("\n")).toContain(`Questions asked:\n  ${TICKET}: Which storage should the cache use?`);
  });

  it("keeps the branch when the Question is its only commit, and the next run skips the ticket", async () => {
    await runWith(askShell());
    expect(git(dir, "rev-list", "--count", `main..${BRANCH}`)).toBe("1");

    const again = await runWith("exit 1");
    expect(again.result.results).toEqual([]);
    expect(again.result.skipped.map((s) => s.reason)).toEqual(["waiting for an answer"]);
    expect(again.logs.join("\n")).toContain("waiting for an answer");
  });

  it("is not asked when the Question already has an answer", async () => {
    const answered = `${askShell()}; printf '\\n**Answer** (2026-12-09):\\nMemory.\\n' >> ${TICKET}; perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** done/' ${TICKET}; git add -A; git commit -qm answered`;
    const { result } = await runWith(answered);
    expect(result.results.map((r) => r.outcome)).toEqual(["done"]);
  });
});

describe("a pipeline that stops without finishing or asking", () => {
  it("is blocked with no pull request and its branch kept, the summary lists it, and the next run says why it skips it", async () => {
    const stopped = `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** in-progress/' ${TICKET} && git add -A && git commit -qm stopped`;
    const { requests, result, logs } = await runWith(stopped);
    expect(result.results.map((r) => r.outcome)).toEqual(["blocked"]);
    expect(requests).toEqual([]);
    expect(git(dir, "branch", "--list", BRANCH)).toContain(BRANCH);
    expect(logs.join("\n")).toContain(
      `Stopped without finishing or asking (no pull request, branch kept):\n  ${TICKET}: status in-progress, branch ${BRANCH}`,
    );

    const again = await runWith("exit 1");
    expect(again.result.results).toEqual([]);
    expect(again.result.skipped.map((s) => s.reason)).toEqual([
      `stopped without finishing or asking (status in-progress); branch ${BRANCH} kept with 1 commit, no pull request. Run \`isengard retry f/01\` to start over.`,
    ]);
  });

  it("is still skipped as awaiting review once its ticket is done on the branch", async () => {
    await runWith(doneShell);
    const again = await runWith("exit 1");
    expect(again.result.skipped.map((s) => s.reason)).toEqual([`branch ${BRANCH} already exists, awaiting review`]);
  });
});

describe("a ticket left ready-for-human for a human check", () => {
  const humanCheck = `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** ready-for-human/' ${TICKET} && git add -A && git commit -qm "work, check by eye left"`;

  it("opens a draft pull request saying a human check remains", async () => {
    const { requests, result, logs } = await runWith(humanCheck);
    expect(result.results.map((r) => r.outcome)).toEqual(["ready-for-human"]);
    expect(requests).toHaveLength(1);
    expect(requests.at(0)?.draft).toBe(true);
    expect(requests.at(0)?.body).toContain("a check only a human can do");
    expect(records().at(-1)).toMatchObject({ kind: "ticket", outcome: "ready-for-human", pullRequest: "https://example.test/pull/1" });
    expect(logs.join("\n")).toContain(
      `Draft pull requests opened (a human check remains):\n  ${TICKET}: https://example.test/pull/1`,
    );
  });

  it("is skipped as awaiting review on the next run", async () => {
    await runWith(humanCheck);
    const again = await runWith("exit 1");
    expect(again.result.skipped.map((s) => s.reason)).toEqual([`branch ${BRANCH} already exists, awaiting review`]);
  });

  it("opens a normal pull request when the ticket is done", async () => {
    const { requests } = await runWith(doneShell);
    expect(requests).toHaveLength(1);
    expect(requests.at(0)?.draft).toBeUndefined();
  });
});

describe("the run records", () => {
  it("are version 4 with start new, also for a run that finished", async () => {
    const { result } = await runWith(doneShell);
    expect(result.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(records().filter((r) => r.kind === "run")).toEqual([
      expect.objectContaining({ schemaVersion: 12, outcome: "committed", start: "new" }),
      expect.objectContaining({ schemaVersion: 12, outcome: "no-commits", start: "new" }),
    ]);
    expect(records().at(-1)).toMatchObject({ schemaVersion: 12, kind: "ticket", outcome: "done" });
  });
});

const ANSWER = `printf '\\n**Answer** (2026-12-09):\\nMemory.\\n' >> ${TICKET}; perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** ready-for-agent/' ${TICKET}; git add -A; git commit -qm "Answer question 1"`;

/** Commits an answer on the ticket branch directly, without touching the checkout. */
function answerOnBranch() {
  const wt = mkdtempSync(join(tmpdir(), "isengard-q-wt-"));
  git(dir, "worktree", "add", wt, BRANCH);
  try {
    execFileSync("sh", ["-c", ANSWER], { cwd: wt });
  } finally {
    git(dir, "worktree", "remove", "--force", wt);
  }
}

const commitFile = "echo x > work.txt && git add -A && git commit -qm work";

describe("an answered ticket", () => {
  it("continues the asking run's session from the role that asked and opens the pull request at the end", async () => {
    const first = await runWith(commitFile, askShell());
    expect(first.result.results.map((r) => r.outcome)).toEqual(["asked"]);
    expect(records().filter((r) => r.kind === "run").map((r) => r.role)).toEqual(["implementer", "reviewer"]);
    answerOnBranch();
    seenRuns.length = 0;

    const second = await runWith("exit 1", `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** done/' ${TICKET} && git add -A && git commit -qm finish`);
    expect(second.result.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(second.requests).toHaveLength(1);
    expect(seenRuns.map((r) => r.role)).not.toContain("implementer");
    expect(seenRuns[0]).toMatchObject({ role: "reviewer", resumeSession: SESSION });
    expect(seenRuns.at(0)?.prompt).toContain(`Question 1`);
    const runs = records().filter((r) => r.kind === "run");
    expect(runs.at(-1)).toMatchObject({ role: "reviewer", start: "resumed", agentSession: SESSION, outcome: "committed" });
    expect(runs.filter((r) => r.role === "implementer")).toHaveLength(1);
    expect(records().at(-1)).toMatchObject({ kind: "ticket", outcome: "done" });
  });

  it("tells the resumed run the status Isengard set, and the final status to set whatever it says", async () => {
    await runWith(commitFile, askShell());
    answerOnBranch();
    seenRuns.length = 0;

    await runWith("exit 1", `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** done/' ${TICKET} && git add -A && git commit -qm finish`);
    const prompt = seenRuns[0]?.prompt ?? "";
    expect(prompt).toContain("Isengard changed the ticket's status line to `ready-for-agent`");
    expect(prompt).toContain("Set the status line to `done` whatever its current value is");
    expect(prompt).toContain("then read the line back to check it");
  });

  it("starts the same role fresh, with the reason, when the session cannot be resumed", async () => {
    await runWith(askShell());
    answerOnBranch();
    seenRuns.length = 0;
    const finish = `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** done/' ${TICKET} && git add -A && git commit -qm finish`;
    const { result } = await runWith(finish, "true", (agent) => {
      const fresh = { ...agent };
      delete fresh.sessionStorage;
      return fresh;
    });
    expect(result.results.map((r) => r.outcome)).toEqual(["done"]);
    const firstRun = seenRuns.at(0);
    expect(firstRun?.resumeSession).toBeUndefined();
    expect(firstRun?.prompt).toContain("Memory.");
    expect(firstRun?.prompt).toContain("continue the ticket");
    const resumedRun = records().filter((r) => r.kind === "run").find((r) => r.start === "fresh");
    expect(resumedRun).toMatchObject({ role: "implementer", start: "fresh", startReason: "claude-code cannot resume a session" });
  });

  it("starts fresh when the asking run captured no session id", async () => {
    await runWith(askShell());
    answerOnBranch();
    const text = readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8").replace(`,"agentSession":"${SESSION}"`, "");
    writeFileSync(join(dir, ".isengard/runs.jsonl"), text);
    const { result } = await runWith(doneShell);
    expect(result.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(records().find((r) => r.start === "fresh")).toMatchObject({ startReason: expect.stringContaining("no agent session") });
  });

  it("can ask again, and then waits for a new answer", async () => {
    await runWith(askShell());
    answerOnBranch();
    const again = await runWith(askShell(2).replace("needs-info", "needs-info"));
    expect(again.result.results.map((r) => r.outcome)).toEqual(["asked"]);
    expect(records().at(-1)).toMatchObject({ kind: "ticket", outcome: "asked", question: { number: 2 } });
    const third = await runWith("exit 1");
    expect(third.result.skipped.map((s) => s.reason)).toEqual(["waiting for an answer"]);
  });
});

// A plainly made-up value: this repository is public.
const DETAIL = "FAKE-SECRET-0000";
const PULL_URL = "https://example.test/pull/1";
const setDone = `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** done/' ${TICKET}`;
const plantDetail = `echo 'token = ${DETAIL}' > work.txt && ${setDone} && git add -A && git commit -qm "Add the work with ${DETAIL}"`;
const PRIVATE_QUESTION = [
  "**What:** A private detail is in `work.txt` line 1 and in the message of the commit that adds `work.txt`.",
  "",
  "**Why:** It would be published when the branch is pushed.",
  "",
  "**Options:**",
  "1. It's fine: the ticket carries on as it is",
  "2. Remove it: the branch is rebuilt without it (recommended)",
].join("\n");
const askPrivate = () =>
  `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** needs-info/' ${TICKET} && printf '\\n## Questions\\n\\n### Question 1\\n\\n' >> ${TICKET} && cat '${join(scratch, "question.md")}' >> ${TICKET} && git add -A && git commit -qm "Ask about a private detail"`;
// What the reviewer does on "Remove it": takes the detail out, then one commit from the merge base.
const rebuild = `perl -pi -e 's/${DETAIL}/a placeholder/' work.txt && ${setDone} && git add -A && git commit -qm "Remove the detail" && git reset -q --soft "$(git merge-base main HEAD)" && git commit -qm "Add the work"`;
const SETTLED_REPORT = `<review-report>\n${JSON.stringify({
  verdict: "ready",
  requirements: [{ criterion: 1, text: "Add the thing", checked: true, how: "read the code" }],
  triedOn: "a throwaway project",
  fixed: [],
  privateDetails: "settled",
})}\n</review-report>`;

let origin: string;

/** Opens a fake pull request after pushing the branch to the bare `origin`, as the real publisher does. */
function pushingPublisher(requests: PullRequestRequest[]): PullRequestOpener {
  return {
    openPullRequest: (request) => {
      requests.push(request);
      git(request.cwd, "push", "-q", "origin", request.branch);
      return Promise.resolve(PULL_URL);
    },
  };
}

/** Runs the ticket: the implementer plants the detail and the reviewer asks about it. */
async function runAskingAboutDetail(requests: PullRequestRequest[]) {
  writeFileSync(join(scratch, "question.md"), `${PRIVATE_QUESTION}\n`);
  return run({
    cwd: dir,
    dryRun: false,
    log: () => undefined,
    warn: () => undefined,
    agent: (role) => fakeAgent(role === "implementer" ? plantDetail : askPrivate(), role),
    sandbox: noSandbox(),
    publisher: pushingPublisher(requests),
  });
}

describe("the reviewer's Question about a private detail", () => {
  beforeEach(() => {
    origin = join(scratch, "origin.git");
    git(scratch, "init", "-q", "--bare", "-b", "main", origin);
    git(dir, "remote", "add", "origin", origin);
    git(dir, "push", "-q", "origin", "main");
  });

  it("ends the run asked, with nothing pushed and no pull request, and the Question does not repeat the detail", async () => {
    const requests: PullRequestRequest[] = [];
    const result = await runAskingAboutDetail(requests);

    expect(result.results.map((r) => r.outcome)).toEqual(["asked"]);
    expect(requests).toEqual([]);
    expect(git(origin, "--git-dir", origin, "branch", "--list")).not.toContain(BRANCH);
    expect(records().at(-1)).toMatchObject({ kind: "ticket", outcome: "asked", pullRequest: null, question: { number: 1, role: "reviewer" } });
    const ticketFile = git(dir, "show", `${BRANCH}:${TICKET}`);
    expect(ticketFile).toContain("### Question 1");
    expect(ticketFile).not.toContain(DETAIL);
  });

  it("after Remove it, rebuilds the branch so no pushed commit or message holds the detail, and opens the pull request", async () => {
    await runAskingAboutDetail([]);
    const oldTip = git(dir, "rev-parse", BRANCH);
    expect(git(dir, "log", "-p", "--format=%B", `main..${BRANCH}`)).toContain(DETAIL);

    const requests: PullRequestRequest[] = [];
    const lines: string[] = [];
    const reviewerShells = [rebuild];
    const answered = await answer({
      cwd: dir,
      ticket: "f/01",
      text: "Remove it.",
      log: (line) => lines.push(line),
      warn: (line) => lines.push(line),
      agent: (role) => fakeAgent(role === "implementer" ? "exit 1" : () => reviewerShells.shift() ?? "true", role, SETTLED_REPORT),
      sandbox: noSandbox(),
      publisher: pushingPublisher(requests),
    });

    expect(answered.resumed).toBe(true);
    expect(lines).toContain("The answer is published with the ticket when its pull request opens: keep private details out of it.");
    expect(requests).toHaveLength(1);
    expect(requests.at(0)?.body).toContain("**Private details:** settled with the developer");
    expect(requests.at(0)?.body).not.toContain(DETAIL);
    expect(git(origin, "--git-dir", origin, "rev-list", "--count", `main..${BRANCH}`)).toBe("1");
    expect(git(origin, "--git-dir", origin, "log", "-p", "--format=%B", BRANCH)).not.toContain(DETAIL);
    expect(() => git(origin, "--git-dir", origin, "cat-file", "-e", oldTip)).toThrow();
    expect(git(origin, "--git-dir", origin, "show", `${BRANCH}:${TICKET}`)).toContain("Remove it.");
    expect(records().at(-1)).toMatchObject({ kind: "ticket", outcome: "done", pullRequest: PULL_URL });
  });
});
