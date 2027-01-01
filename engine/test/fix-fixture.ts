import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeCode, type AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, expect } from "vitest";
import { fix, type FixOptions } from "../src/adapters/fix.ts";
import { listFix } from "../src/adapters/fix-list.ts";
import { answer } from "../src/answer.ts";
import { antigravity } from "../src/antigravity.ts";
import { ISENGARD_MARKER } from "../src/core/pull-request-marker.ts";
import type { OpenPullRequest, Publisher } from "../src/publisher.ts";
import type { ReviewComments } from "../src/core/fix-comments.ts";
import { declareClaudeToken } from "./claude-token-fixture.ts";
import { restoreCodexPath, signInCodexForTest } from "./codex-hold-fixture.ts";

export let dir: string;

export let remote: string;

export let home: string;

const agentFolders: string[] = [];

export const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

export const TICKET = ".scratch/f/issues/01-first.md";

export const BRANCH = "sandcastle/f/01-first";

export const PR_URL = "https://example.test/pull/7";

export const NOTE = "Rename the helper to something that says what it does";

export const ticketText = (status: string) =>
  `# 01: First\n\n**What to build:** a\n\n**Blocked by:** None\n\n**Status:** ${status}\n`;

interface Comment {
  number: number;
  body: string;
}

export function fakePublisher(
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

export const records = (): Rec[] =>
  readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as Rec);

export const quiet = (): void => undefined;

export const hasRecords = () => existsSync(join(dir, ".isengard/runs.jsonl"));

export const remoteGit = (...args: string[]) => git(remote, "--git-dir", remote, ...args);

export const remoteHead = () => remoteGit("rev-parse", BRANCH);

/** Publishes the ticket branch as an agent would have: on origin, no local branch. */
export function pushBranch(status = "done") {
  git(dir, "checkout", "-q", "-b", BRANCH);
  writeFileSync(join(dir, TICKET), ticketText(status));
  writeFileSync(join(dir, "work.txt"), "work\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "work");
  git(dir, "push", "-q", "origin", BRANCH);
  git(dir, "checkout", "-q", "main");
  git(dir, "branch", "-q", "-D", BRANCH);
}

export const writeConfig = (config: object) => {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify(config));
};

// Lines shaped like the real `claude -p --output-format stream-json --verbose` output (Claude Code 2.1.330).
export const streamLines = (session: string, text: string) => [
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

export const report = (entries: Record<string, { result: string; explanation: string }>) =>
  `Done.\n<fix-report>\n${JSON.stringify(entries)}\n</fix-report>`;

export const NOTE_DONE = report({ N: { result: "changed", explanation: "Renamed the helper." } });

const NO_FINDINGS = `<retro>\n${JSON.stringify({ findings: [], failedCommands: [] })}\n</retro>`;

export const COMMIT =
  "echo changed > fixed.txt; git add fixed.txt; git commit -qm 'Rename the helper'";

export interface Script {
  /** Shell run by the fixer's work step, then the text it ends with. */
  work?: string;
  text?: string;
  fail?: boolean;
  /** The reply to being asked for the report again. */
  ask?: string;
  retro?: { shell?: string; text: string };
  fixUp?: string;
  analysisFixUp?: () => string;
}

export interface Calls {
  kinds: string[];
  prompts: string[];
}

const kindOf = (prompt: string, resumed: boolean): string => {
  if (!resumed) return "work";
  if (prompt.includes("The analyzer refused the change.")) return "analysis";
  if (prompt.startsWith("A human answered Question")) return "work";
  if (prompt.startsWith("Your report is incomplete")) return "ask";
  return prompt.includes("Isengard ran the project's check") ? "fixup" : "retro";
};

const stepsOf = (script: Script, kind: string) => ({
  work: { shell: script.work ?? COMMIT, text: script.text ?? NOTE_DONE },
  ask: { shell: "true", text: script.ask ?? "" },
  retro: { shell: script.retro?.shell ?? "true", text: script.retro?.text ?? NO_FINDINGS },
  fixup: { shell: script.fixUp ?? "true", text: "fixed the check" },
  analysis: {
    shell: kind === "analysis" ? (script.analysisFixUp?.() ?? "true") : "true",
    text: "",
  },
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
export function fakeFixer(
  script: Script,
  calls: Calls = { kinds: [], prompts: [] },
): (role: string) => AgentProvider {
  const scratch = mkdtempSync(join(tmpdir(), "isengard-fix-agent-"));
  agentFolders.push(scratch);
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
      const steps = stepsOf(script, kind);
      const step = new Map(Object.entries(steps)).get(kind) ?? steps.work;
      const file = join(scratch, `stream-${String(count++)}`);
      const lines = streamLines(`s-${kind}`, step.text);
      const failed = kind === "work" && script.fail;
      const emitted = failed ? lines.slice(0, -1) : lines;
      writeFileSync(file, emitted.map((l) => `${l}\n`).join(""));
      const exit = failed ? "; exit 1" : "";
      const run = `${step.shell}; cat '${file}'${exit}`;
      return { command: `sh -c '${run.replaceAll("'", "'\\''")}'` };
    },
  });
}

export const noAgent = (): AgentProvider => {
  throw new Error("no agent expected");
};

export interface AgyFixTurn {
  readonly shell: string;
  readonly text?: string;
  readonly limit?: boolean;
}

export function fakeAgyFixer(
  turns: readonly AgyFixTurn[],
  calls: { model: string; resumeSession: string | undefined; prompt: string }[],
): NonNullable<FixOptions["agent"]> {
  return (_role, { model }) => ({
    ...antigravity(model),
    env: {},
    captureSessions: false,
    sessionStorage,
    buildPrintCommand: ({ prompt, resumeSession }) => {
      const index = calls.length;
      calls.push({ model, resumeSession, prompt });
      const turn = turns.at(index);
      if (!turn) throw new Error("Unexpected fixer run");
      const text = turn.text ?? NOTE_DONE;
      const lines = turn.limit
        ? [
            {
              event: "result",
              result: { status: "ERROR", error: "5-hour usage limit reached. Resets in 1h." },
            },
          ]
        : [
            { event: "init", conversation_id: `fix-${String(index)}` },
            { event: "result", result: { status: "SUCCESS", response: text } },
          ];
      const file = join(home, `agy-fix-${String(index)}.jsonl`);
      writeFileSync(file, lines.map((line) => JSON.stringify(line)).join("\n") + "\n");
      const shell = `(${turn.shell}) && cat '${file}'${turn.limit ? " && exit 1" : ""}`;
      return { command: `sh -c '${shell.replaceAll("'", "'\\''")}'` };
    },
  });
}

export const go = (publisher: Publisher, extra: Partial<FixOptions> = {}) =>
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

export const refuses = async (
  message: RegExp,
  extra: Partial<FixOptions> = {},
  pr: { pr?: Partial<OpenPullRequest> | null; review?: ReviewComments | Error } = {},
) => {
  const { comments, publisher } = fakePublisher(pr);
  await expect(go(publisher, { agent: noAgent, ...extra })).rejects.toThrow(message);
  expect(hasRecords()).toBe(false);
  expect(comments).toEqual([]);
};

export const LOW_QUOTA = {
  readQuota: () => ({
    provider: "claude-code",
    limits: [
      { label: "5-hour", remaining: 0.02, resetsAt: null, readAt: "2026-12-15T14:55:00.000Z" },
    ],
  }),
  now: () => new Date("2026-12-15T15:00:00Z"),
};

export const failedRefs = () =>
  git(dir, "for-each-ref", "--format=%(refname)", "refs/isengard/failed/");

/** The local branch is back on origin's commit, the worktree is gone and the branch still exists. */
export const putBack = (before: string) => {
  expect(remoteHead()).toBe(before);
  expect(git(dir, "rev-parse", `refs/heads/${BRANCH}`)).toBe(before);
  expect(git(dir, "worktree", "list")).not.toContain("sandcastle");
};

export const lastTicket = () =>
  records()
    .filter((r) => r.kind === "ticket")
    .at(-1);

export const CHECK_FAILED_LINE = (output: string, extra: object = {}) => ({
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

export const seed = (...lines: object[]) => {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(
    join(dir, ".isengard/runs.jsonl"),
    lines.map((l) => `${JSON.stringify(l)}\n`).join(""),
  );
};

export const K_DONE = report({ K: { result: "changed", explanation: "Made the check pass." } });

export const MAKE_PASS = "touch ok.txt; git add ok.txt; git commit -qm 'Make the check pass'";

export const ASK_FIX_QUESTION = `printf '\\n## Questions\\n\\n### Question 1\\n\\n**What**: which name?\\n' >> ${TICKET}; perl -pi -e 's/done/needs-info/' ${TICKET}; git commit -qam ask`;

export const BREAK_CHECK = "touch broken; git add broken; git commit -qm broken";
export const CHECK_FOR_BREAK =
  "if test -f broken; then echo 'The check found a broken file'; exit 1; fi";

export const answerFix = (publisher: Publisher, agent: ReturnType<typeof fakeFixer>) =>
  answer({
    cwd: dir,
    ticket: "f/01",
    text: "Use the existing name.",
    agent,
    sandbox: noSandbox(),
    publisher,
    log: quiet,
    warn: quiet,
  });

export const ANALYSIS_TOKEN = "dummy-analysis-token";
export const ANALYSIS_FINDINGS = "Private analyzer finding";

/** Drive real analysis with a local script and keep its observations outside the repo. */
export function writeAnalysis(exit: number, check?: string): string {
  const command = `sh '${join(home, "analyze-private.sh")}'`;
  const trace = join(home, "analysis-trace");
  writeFileSync(
    join(home, "analyze-private.sh"),
    [
      `printf 'analysis %s\\n' "$ISENGARD_COMMIT" >> '${trace}'`,
      `printf '%s %s\\n' '${ANALYSIS_FINDINGS}' "$FIX_ANALYZER_TOKEN"`,
      "test ! -f ok.txt || exit 0",
      `exit ${String(exit)}`,
    ].join("\n"),
  );
  writeConfig({
    analysis: { commands: [command], env: ["FIX_ANALYZER_TOKEN"], unreachableExitCode: 75 },
    ...(check === undefined
      ? {}
      : { check: [`printf 'check %s\\n' "$(git rev-parse HEAD)" >> '${trace}'; ${check}`] }),
  });
  return trace;
}

export const plain = (id: string, body: string, extra: object = {}) => ({
  id,
  author: "dev",
  body,
  url: `https://example.test/c/${id}`,
  createdAt: "2026-01-01T00:00:00Z",
  viewerDidAuthor: true,
  ...extra,
});

export const threadComment = (id: string, body: string, extra: object = {}) => ({
  ...plain(id, body, extra),
  reviewId: null,
  reviewState: null,
  diffHunk: "@@ -1 +1 @@\n-old line\n+new line",
});

export const threadOf = (id: string, ...comments: ReturnType<typeof threadComment>[]) => ({
  id,
  path: "src/a.ts",
  line: 10,
  originalLine: 10,
  isResolved: false,
  isOutdated: false,
  comments,
});

export const reviewOf = (...items: ReturnType<typeof plain>[]): ReviewComments => ({
  account: "dev",
  threads: [],
  reviews: [],
  comments: items,
});

export const LISTED: ReviewComments = {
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

export const listIt = (
  review: ReviewComments | Error = LISTED,
  pr: Partial<OpenPullRequest> | null = {},
) => listFix({ cwd: dir, ticket: "f/01", publisher: fakePublisher({ review, pr }).publisher });

export function useFixFixture(): void {
  let savedHome: string | undefined;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "isengard-fix-"));
    remote = mkdtempSync(join(tmpdir(), "isengard-fix-remote-"));
    home = mkdtempSync(join(tmpdir(), "isengard-fix-home-"));
    savedHome = process.env.ISENGARD_HOME;
    process.env.ISENGARD_HOME = home;
    signInCodexForTest();
    git(remote, "init", "-q", "--bare", "-b", "main");
    git(dir, "init", "-q", "-b", "main");
    declareClaudeToken(dir);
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
    if (savedHome === undefined) delete process.env.ISENGARD_HOME;
    else process.env.ISENGARD_HOME = savedHome;
    for (const path of [dir, remote, home, ...agentFolders.splice(0)]) {
      rmSync(path, { recursive: true, force: true });
    }
  });
}
