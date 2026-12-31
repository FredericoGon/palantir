import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeCode, type AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, assert, beforeEach, describe, expect, it } from "vitest";
import type { PullRequestOpener, PullRequestRequest } from "../src/publisher.ts";
import { INBOX_RETRO_EXTRA } from "../src/core/project-lessons.ts";
import { loadRoles, retroPrompt } from "../src/roles.ts";
import { run } from "../src/session.ts";

let dir: string;
let scratch: string;
let home: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const TICKET = ".scratch/f/issues/01-a.md";
const BRANCH = "sandcastle/f/01-a";

// Lines shaped like the real `claude -p --output-format stream-json --verbose` output (Claude Code 2.1.330),
// with the session ids, text and usage filled in.
const init = (session: string) =>
  JSON.stringify({ type: "system", subtype: "init", cwd: "/work", session_id: session, model: "claude-sonnet-5-5", permissionMode: "default" });
const assistant = (session: string, text: string) =>
  JSON.stringify({
    type: "assistant",
    message: { role: "assistant", type: "message", content: [{ type: "text", text }], usage: { input_tokens: 1, output_tokens: 1 } },
    parent_tool_use_id: null,
    session_id: session,
  });
const result = (session: string, text: string, usage: { in: number; out: number; read: number; write: number }) =>
  JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    session_id: session,
    usage: {
      input_tokens: usage.in,
      output_tokens: usage.out,
      cache_read_input_tokens: usage.read,
      cache_creation_input_tokens: usage.write,
    },
    result: text,
  });

const RETRO_JSON = {
  findings: [
    { kind: "project-lesson", summary: "Tests run with vitest", detail: "The test command is npm test, not jest.", command: "npx jest", cause: "wrong runner" },
    { kind: "setup-issue", summary: "No docker in the sandbox", detail: "The sandbox has no docker.", command: "docker ps", cause: "not installed" },
  ],
  failedCommands: [{ command: "npx jest", cause: "wrong runner", verdict: "project-lesson" }],
};

const retroText = (json: unknown) => `Looking back.\n<retro>\n${JSON.stringify(json)}\n</retro>`;

interface Call {
  prompt: string;
  resumeSession: string | undefined;
}

/** Writes a stream to a file so the fake agent's command only has to cat it. */
let fileCount = 0;
const stream = (lines: string[]) => {
  const file = join(scratch, `stream-${fileCount++}`);
  writeFileSync(file, lines.map((l) => `${l}\n`).join(""));
  return file;
};

interface Step {
  /** Lines the agent prints. */
  lines: string[];
  /** A shell command run in the worktree first. */
  shell?: string;
  fail?: boolean;
}

/** A fake Claude Code: real stream parsing, resumable sessions, and one scripted step per call. */
function fakeAgent(steps: Step[], calls: Call[], opts: { resumable?: boolean } = {}): AgentProvider {
  const real = claudeCode("sonnet");
  const agent = {
    ...real,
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
    buildPrintCommand: ({ prompt, resumeSession }) => {
      calls.push({ prompt, resumeSession });
      const step = steps[calls.length - 1] ?? { lines: [] };
      const script = `${step.shell ?? "true"}; cat '${stream(step.lines)}'${step.fail ? "; exit 1" : ""}`;
      return { command: `sh -c '${script.replaceAll("'", "'\\''")}'` };
    },
  } satisfies AgentProvider;
  const storage: { sessionStorage?: AgentProvider["sessionStorage"] } = agent;
  if (opts.resumable === false) delete storage.sessionStorage;
  return agent;
}

const setStatus = (status: string) =>
  `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** ${status}/' ${TICKET} && git add -A && git commit -qm work`;

const workStep = (session: string, shell: string, usage = { in: 10, out: 20, read: 30, write: 40 }): Step => ({
  shell,
  lines: [init(session), assistant(session, "done"), result(session, "done", usage)],
});
const retroStep = (session: string, text: string, shell?: string, usage = { in: 1, out: 2, read: 3, write: 4 }): Step => ({
  ...(shell === undefined ? {} : { shell }),
  lines: [init(session), assistant(session, text), result(session, text, usage)],
});

const reviewStep = (shell = "true"): Step => retroStep("s-rev", `<review-report>\n${JSON.stringify({
  verdict: "ready",
  requirements: [{ criterion: 1, text: "Add the thing", checked: true, how: "read the code" }],
  triedOn: "a throwaway project",
  fixed: [],
  privateDetails: "none",
})}\n</review-report>`, shell);

async function runWith(perRole: Record<string, Step[]>, opts: { resumable?: boolean } = {}) {
  const requests: PullRequestRequest[] = [];
  const publisher: PullRequestOpener = {
    async openPullRequest(request) {
      requests.push(request);
      return "https://example.test/pull/1";
    },
  };
  const calls: { implementer: Call[]; reviewer: Call[] } = { implementer: [], reviewer: [] };
  const order: string[] = [];
  const logs: string[] = [];
  const results = await run({
    cwd: dir,
    dryRun: false,
    log: (l) => logs.push(l),
    warn: (l) => logs.push(l),
    agent: (role) => {
      if (role !== "implementer" && role !== "reviewer") throw new Error(`Unexpected role: ${role}`);
      const agent = fakeAgent(perRole[role] ?? [], calls[role], opts);
      const build = agent.buildPrintCommand;
      return {
        ...agent,
        buildPrintCommand: (o) => {
          order.push(`${role}:${o.resumeSession ? "retro" : "work"}`);
          return build(o);
        },
      };
    },
    sandbox: noSandbox(),
    publisher,
  });
  return { requests, results, calls, order, logs };
}

const records = () =>
  readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
const runRecord = (role: string) => records().find((r) => r.kind === "run" && r.role === role);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-retro-"));
  scratch = mkdtempSync(join(tmpdir(), "isengard-retro-scratch-"));
  home = mkdtempSync(join(tmpdir(), "isengard-retro-home-"));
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
  rmSync(dir, { recursive: true, force: true });
  rmSync(scratch, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

describe("the retro", () => {
  it("follows each run in the same session, before the next role starts", async () => {
    const { calls, order } = await runWith({
      implementer: [workStep("s-impl", setStatus("done")), retroStep("s-impl-2", retroText(RETRO_JSON))],
      reviewer: [reviewStep(), retroStep("s-rev-2", retroText({ findings: [], failedCommands: [] }))],
    });
    expect(order).toEqual(["implementer:work", "implementer:retro", "reviewer:work", "reviewer:retro"]);
    expect(calls.implementer.at(1)).toEqual({ prompt: retroPrompt(), resumeSession: "s-impl" });
    expect(calls.reviewer.at(1)?.resumeSession).toBe("s-rev");
  });

  it("shares one prompt that no role description contains", () => {
    for (const text of Object.values(loadRoles())) expect(text.text).not.toContain("<retro>");
    expect(retroPrompt()).toContain("<retro>");
    expect(retroPrompt()).toContain("docs/agents/lessons.md");
  });

  it("tells every retro that sandbox problems are setup issues and unconfirmed causes are guesses", () => {
    const prompt = retroPrompt();
    expect(prompt).toMatch(/sandbox caused is a `setup-issue`, never a `project-lesson`/);
    for (const example of ["stale build file", "container limit", "output cut off"]) expect(prompt).toContain(example);
    expect(prompt).toMatch(/cause that nobody confirmed[\s\S]*guess/);
  });

  it("tells every retro to report a setup issue only when the human has something to do", () => {
    const prompt = retroPrompt();
    expect(prompt).toMatch(/setup issue in your findings only when the human has something to do/);
    expect(prompt).toMatch(/got around it[^.]*leave it out of the findings/);
    expect(prompt).toMatch(/one cause once/);
  });

  it("records the retro in a version 3 run record, with its tokens kept apart from the run's", async () => {
    await runWith({
      implementer: [workStep("s-impl", setStatus("done")), retroStep("s-impl-2", retroText(RETRO_JSON))],
      reviewer: [reviewStep(), retroStep("s-rev-2", retroText({ findings: [], failedCommands: [] }))],
    });
    const impl = runRecord("implementer");
    expect(impl).toMatchObject({
      schemaVersion: 12,
      outcome: "committed",
      tokens: { input: 10, output: 20, cacheRead: 30, cacheWrite: 40 },
      retro: {
        outcome: "done",
        tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 },
        commits: [],
        findings: [
          { kind: "project-lesson", summary: "Tests run with vitest" },
          { kind: "setup-issue", summary: "No docker in the sandbox" },
        ],
      },
    });
    expect(impl.retro).not.toHaveProperty("reason");
    expect(runRecord("reviewer").retro).toMatchObject({ outcome: "done", findings: [] });
    expect(records().find((r) => r.kind === "ticket")).toMatchObject({ schemaVersion: 12, outcome: "done" });
  });

  it("records the retro's commits apart from the run's", async () => {
    const lesson = `mkdir -p docs/agents && echo lesson > docs/agents/lessons.md && git add -A && git commit -qm "Add lesson"`;
    await runWith({
      implementer: [workStep("s-impl", setStatus("done")), retroStep("s-impl-2", retroText(RETRO_JSON), lesson)],
      reviewer: [reviewStep(), retroStep("s-rev-2", retroText({ findings: [], failedCommands: [] }))],
    });
    const impl = runRecord("implementer");
    expect(impl.commits).toHaveLength(1);
    expect(impl.retro.commits).toHaveLength(1);
    expect(impl.retro.commits[0]).not.toBe(impl.commits[0]);
    expect(git(dir, "rev-list", "--count", `main..${BRANCH}`)).toBe("2");
  });

  it("holds a retro after a run that committed nothing, and then does not start the next role", async () => {
    const { order, results } = await runWith({
      implementer: [workStep("s-impl", "true"), retroStep("s-impl-2", retroText({ findings: [], failedCommands: [] }))],
    });
    expect(order).toEqual(["implementer:work", "implementer:retro"]);
    expect(results.results.map((r) => r.outcome)).toEqual(["no-commits"]);
    expect(runRecord("implementer")).toMatchObject({ outcome: "no-commits", retro: { outcome: "done" } });
  });

  it("holds a retro after a run that threw, resuming through the session id its stream reported", async () => {
    const { calls, results, requests } = await runWith({
      implementer: [
        { lines: [init("s-crash"), assistant("s-crash", "starting")], fail: true },
        retroStep("s-crash-2", retroText(RETRO_JSON)),
      ],
    });
    expect(calls.implementer.at(1)?.resumeSession).toBe("s-crash");
    expect(results.results.map((r) => r.outcome)).toEqual(["failed"]);
    expect(requests).toEqual([]);
    expect(runRecord("implementer")).toMatchObject({ outcome: "failed", retro: { outcome: "done" } });
  });

  it("never lets retro commits alone make a branch stay or a pull request open", async () => {
    const lesson = `echo lesson > lessons.md && git add -A && git commit -qm "Add lesson"`;
    const { results, requests, order } = await runWith({
      implementer: [workStep("s-impl", "true"), retroStep("s-impl-2", retroText(RETRO_JSON), lesson)],
    });
    expect(order).toEqual(["implementer:work", "implementer:retro"]);
    expect(results.results.map((r) => r.outcome)).toEqual(["no-commits"]);
    expect(requests).toEqual([]);
    expect(git(dir, "branch", "--list", BRANCH)).toBe("");
    expect(runRecord("implementer").retro.commits).toHaveLength(1);
  });

  it("removes the branch of a failed ticket whose only commits came from a retro", async () => {
    const lesson = `echo lesson > lessons.md && git add -A && git commit -qm "Add lesson"`;
    await runWith({
      implementer: [{ lines: [init("s-crash")], fail: true }, retroStep("s-crash-2", retroText(RETRO_JSON), lesson)],
    });
    expect(git(dir, "branch", "--list", BRANCH)).toBe("");
  });

  it("retries invalid output once, then records the retro done", async () => {
    const { calls } = await runWith({
      implementer: [
        workStep("s-impl", setStatus("done")),
        retroStep("s-impl-2", "no tag here"),
        retroStep("s-impl-3", retroText(RETRO_JSON)),
      ],
      reviewer: [reviewStep(), retroStep("s-rev-2", retroText({ findings: [], failedCommands: [] }))],
    });
    expect(calls.implementer).toHaveLength(3);
    const retry = calls.implementer.at(2);
    expect(retry?.resumeSession).toBe("s-impl-2");
    expect(retry?.prompt).toContain("no <retro> tag");
    expect(runRecord("implementer").retro).toMatchObject({
      outcome: "done",
      tokens: { input: 2, output: 4, cacheRead: 6, cacheWrite: 8 },
    });
  });

  it("records a retro that stays invalid after one retry as failed, with the outcomes unchanged", async () => {
    const bad = retroText({ findings: [{ kind: "wish", summary: "x", detail: "y" }], failedCommands: [] });
    const { calls, results, requests } = await runWith({
      implementer: [workStep("s-impl", setStatus("done")), retroStep("s-impl-2", bad), retroStep("s-impl-3", bad)],
      reviewer: [reviewStep(), retroStep("s-rev-2", retroText({ findings: [], failedCommands: [] }))],
    });
    expect(calls.implementer).toHaveLength(3);
    expect(runRecord("implementer")).toMatchObject({
      outcome: "committed",
      retro: { outcome: "failed", reason: expect.stringContaining("findings[0]"), findings: [] },
    });
    expect(results.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(requests).toHaveLength(1);
    expect(records().find((r) => r.kind === "ticket").outcome).toBe("done");
  });

  it("records a retro whose agent crashes as failed without changing the ticket's outcome", async () => {
    const { results } = await runWith({
      implementer: [workStep("s-impl", setStatus("done")), { lines: [init("s-impl-2"), assistant("s-impl-2", "started")], fail: true }],
      reviewer: [reviewStep(), retroStep("s-rev-2", retroText({ findings: [], failedCommands: [] }))],
    });
    expect(runRecord("implementer")).toMatchObject({
      tokens: { input: 10, output: 20, cacheRead: 30, cacheWrite: 40 },
      retro: { outcome: "failed", tokens: { input: 1, output: 1, cacheRead: null, cacheWrite: null } },
    });
    expect(results.results.map((r) => r.outcome)).toEqual(["done"]);
  });

  it("records the retro skipped, with a reason, when the provider cannot resume", async () => {
    const { calls } = await runWith(
      { implementer: [workStep("s-impl", setStatus("done"))], reviewer: [reviewStep()] },
      { resumable: false },
    );
    expect(calls.implementer).toHaveLength(1);
    expect(runRecord("implementer").retro).toEqual({
      outcome: "skipped",
      reason: expect.stringContaining("cannot resume"),
      tokens: { input: null, output: null, cacheRead: null, cacheWrite: null },
      commits: [],
      findings: [],
    });
  });

  it("records the retro skipped when it is turned off in the config, and runs no retro", async () => {
    mkdirSync(join(dir, ".isengard"), { recursive: true });
    writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify({ retro: false }));
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "config");
    const { calls } = await runWith({
      implementer: [workStep("s-impl", setStatus("done"))],
      reviewer: [reviewStep()],
    });
    expect(calls.implementer).toHaveLength(1);
    expect(runRecord("implementer").retro).toMatchObject({ outcome: "skipped", reason: expect.stringContaining("retro") });
  });

  it("requires the retro setting to be a boolean", async () => {
    mkdirSync(join(dir, ".isengard"), { recursive: true });
    writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify({ retro: "yes" }));
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "config");
    await expect(runWith({})).rejects.toThrow(/"retro" must be a boolean/);
  });
});

describe("where findings go", () => {
  const ROLE_RETRO = {
    findings: [
      { kind: "role-lesson", summary: "Read the ticket's blockers first", detail: "Check Blocked by before starting.", command: "cat ticket.md" },
      { kind: "setup-issue", summary: "No docker in the sandbox", detail: "The sandbox has no docker.", command: "docker ps" },
      { kind: "project-lesson", summary: "Tests run with vitest", detail: "Use npm test." },
    ],
    failedCommands: [],
  };
  const empty = retroText({ findings: [], failedCommands: [] });
  const commitLesson = `echo "Use npm test." >> CLAUDE.md && git add -A && git commit -qm "Add lesson"`;
  const files = (folder: string) => (existsSync(join(home, folder)) ? readdirSync(join(home, folder)).sort() : []);

  it("lists the reviewer's retro lesson after the commit the report covers", async () => {
    const review = reviewStep("git commit --allow-empty -qm refine");
    const { requests } = await runWith({
      implementer: [workStep("s-impl", setStatus("done")), retroStep("s-impl-2", empty)],
      reviewer: [review, retroStep("s-rev-2", retroText(RETRO_JSON), `git tag ${BRANCH} && ${commitLesson}`)],
    });
    const covered = git(dir, "rev-parse", `refs/heads/${BRANCH}^`);
    const coveredShort = git(dir, "rev-parse", "--short", covered);
    const later = git(dir, "rev-parse", "--short", `refs/heads/${BRANCH}`);
    expect(runRecord("reviewer")).toMatchObject({ report: { commit: covered } });
    expect(requests.at(0)?.body).toContain(`*Written by the reviewer at \`${coveredShort}\`.*\nCommits after the review: \`${later}\` Add lesson.\n\nImplements`);
  });

  it("writes role lessons and setup issues as one file each under Isengard's home", async () => {
    await runWith({
      implementer: [workStep("s-impl", setStatus("done")), retroStep("s-impl-2", retroText(ROLE_RETRO), commitLesson)],
      reviewer: [reviewStep(), retroStep("s-rev-2", empty)],
    });
    const started: string = runRecord("implementer").startedAt;
    const date = started.slice(0, 10);
    const lessonName = `${date}-implementer-read-the-ticket-s-blockers-first.md`;
    expect(files("lessons/inbox")).toEqual([lessonName]);
    expect(files("setup-issues")).toEqual([`${date}-implementer-no-docker-in-the-sandbox.md`]);
    const lesson = readFileSync(join(home, "lessons/inbox", lessonName), "utf8");
    expect(lesson).toBe(
      [
        "---",
        "kind: role-lesson",
        `role: "implementer"`,
        `project: "${dir.split("/").pop()}"`,
        `ticket: "${runRecord("implementer").ticket}"`,
        `session: "${runRecord("implementer").session}"`,
        `started: "${started}"`,
        "---",
        "",
        "# Read the ticket's blockers first",
        "",
        "Check Blocked by before starting.",
        "",
        "Command:",
        "",
        "```",
        "cat ticket.md",
        "```",
        "",
      ].join("\n"),
    );
  });

  it("never writes anything from Isengard's home into the project or the branch", async () => {
    await runWith({
      implementer: [workStep("s-impl", setStatus("done")), retroStep("s-impl-2", retroText(ROLE_RETRO), commitLesson)],
      reviewer: [reviewStep(), retroStep("s-rev-2", empty)],
    });
    expect(git(dir, "ls-tree", "-r", "--name-only", BRANCH)).not.toMatch(/lessons|setup-issues/);
    expect(git(dir, "status", "--porcelain")).not.toMatch(/lessons|setup-issues/);
  });

  it("keeps a project lesson out of the inbox when the branch stays", async () => {
    await runWith({
      implementer: [workStep("s-impl", setStatus("done")), retroStep("s-impl-2", retroText(ROLE_RETRO), commitLesson)],
      reviewer: [reviewStep(), retroStep("s-rev-2", empty)],
    });
    expect(files("lessons/inbox")).toHaveLength(1);
  });

  it("sends a project lesson the retro only reported to the inbox, though the branch stays", async () => {
    await runWith({
      implementer: [workStep("s-impl", setStatus("done")), retroStep("s-impl-2", retroText(ROLE_RETRO))],
      reviewer: [reviewStep(), retroStep("s-rev-2", empty)],
    });
    expect(git(dir, "branch", "--list", BRANCH)).not.toBe("");
    const inbox = files("lessons/inbox");
    expect(inbox).toHaveLength(2);
    const lesson = inbox.map((f) => readFileSync(join(home, "lessons/inbox", f), "utf8")).find((t) => t.includes("kind: project-lesson"));
    expect(lesson).toContain("# Tests run with vitest");
  });

  it("sends a project lesson to the inbox, marked project-lesson, when the branch is removed", async () => {
    await runWith({ implementer: [workStep("s-impl", "true"), retroStep("s-impl-2", retroText(ROLE_RETRO))] });
    expect(git(dir, "branch", "--list", BRANCH)).toBe("");
    const inbox = files("lessons/inbox");
    expect(inbox).toHaveLength(2);
    const lesson = inbox.map((f) => readFileSync(join(home, "lessons/inbox", f), "utf8")).find((t) => t.includes("kind: project-lesson"));
    expect(lesson).toContain(`project: "${dir.split("/").pop()}"`);
    expect(lesson).toContain("# Tests run with vitest");
  });

  it("does the same for a run that threw", async () => {
    await runWith({
      implementer: [{ lines: [init("s-crash")], fail: true }, retroStep("s-crash-2", retroText(ROLE_RETRO))],
    });
    expect(files("lessons/inbox")).toHaveLength(2);
    expect(files("setup-issues")).toHaveLength(1);
  });

  it("lists the session's setup issues, with their files, in the summary", async () => {
    const { logs, results } = await runWith({
      implementer: [workStep("s-impl", setStatus("done")), retroStep("s-impl-2", retroText(ROLE_RETRO))],
      reviewer: [reviewStep(), retroStep("s-rev-2", empty)],
    });
    const issueName = files("setup-issues").at(0);
    assert.isDefined(issueName, "Expected a setup issue file");
    const file = join(home, "setup-issues", issueName);
    const summary = logs.find((l) => l.includes("=== Summary"))!;
    expect(summary).toContain(`Setup issues:\n  No docker in the sandbox: ${file}`);
    expect(results.setupIssues).toEqual([{ summary: "No docker in the sandbox", file }]);
  });

  it("says none when the session found no setup issue", async () => {
    const { logs } = await runWith({
      implementer: [workStep("s-impl", setStatus("done")), retroStep("s-impl-2", empty)],
      reviewer: [reviewStep(), retroStep("s-rev-2", empty)],
    });
    expect(logs.find((l) => l.includes("=== Summary"))).toMatch(/Setup issues:\n  none/);
  });
});

const INBOX_RETRO = {
  findings: [{ kind: "project-lesson", summary: "Tests run with vitest", detail: "Use npm test." }],
  failedCommands: [],
};
const EMPTY_RETRO = retroText({ findings: [], failedCommands: [] });
const COMMIT_LESSON = `echo "Use npm test." >> CLAUDE.md && git add -A && git commit -qm "Add lesson"`;

const writeProjectConfig = (config: unknown): void => {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify(config));
};
const inboxFiles = (): string[] => {
  const folder = join(home, "lessons/inbox");
  return existsSync(folder) ? readdirSync(folder) : [];
};
const inboxTexts = (): string[] => inboxFiles().map((f) => readFileSync(join(home, "lessons/inbox", f), "utf8"));

describe('"projectLessons": "inbox"', () => {
  beforeEach(() => {
    writeProjectConfig({ projectLessons: "inbox" });
  });

  it("ends every role's retro prompt with the instruction not to edit project files", async () => {
    const { calls } = await runWith({
      implementer: [workStep("s-impl", setStatus("done")), retroStep("s-impl-2", EMPTY_RETRO)],
      reviewer: [reviewStep(), retroStep("s-rev-2", EMPTY_RETRO)],
    });
    const expected = `${retroPrompt()}\n\n${INBOX_RETRO_EXTRA}`;
    expect(Object.values(calls).map((roleCalls) => roleCalls.at(1)?.prompt)).toEqual([expected, expected]);
  });

  it("sends a reported project lesson to the inbox while the branch stays", async () => {
    const { logs } = await runWith({
      implementer: [workStep("s-impl", setStatus("done")), retroStep("s-impl-2", retroText(INBOX_RETRO))],
      reviewer: [reviewStep(), retroStep("s-rev-2", EMPTY_RETRO)],
    });
    expect(git(dir, "branch", "--list", BRANCH)).not.toBe("");
    expect(inboxTexts().join("\n")).toContain("# Tests run with vitest");
    expect(logs.join("\n")).not.toContain("retro commit");
  });

  it("sends the lessons of a retro that commits anyway to the inbox, and warns without removing the commit", async () => {
    const { logs, results } = await runWith({
      implementer: [workStep("s-impl", setStatus("done")), retroStep("s-impl-2", retroText(INBOX_RETRO), COMMIT_LESSON)],
      reviewer: [reviewStep(), retroStep("s-rev-2", EMPTY_RETRO)],
    });
    const retroCommit = git(dir, "log", "-1", "--format=%H", "--grep=Add lesson", BRANCH);
    expect(retroCommit).not.toBe("");
    expect(inboxTexts().join("\n")).toContain("kind: project-lesson");
    const warning = logs.find((l) => l.includes("retro commit"));
    expect(warning).toContain(BRANCH);
    expect(warning).toContain(retroCommit.slice(0, 12));
    expect(results.results.map((r) => r.outcome)).toEqual(["done"]);
  });
});
