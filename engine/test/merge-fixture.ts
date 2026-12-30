import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeCode, type AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, vi } from "vitest";
import { merge } from "../src/merge.ts";
import type { OpenPullRequest, Publisher } from "../src/publisher.ts";
import type { ProviderQuota } from "../src/quota.ts";
import type { AnalysisRecord } from "../src/core/analysis.ts";
import type { AnswerRecord, RetryRecord, RunRecord, TicketRecord } from "../src/records.ts";
import { answer } from "../src/answer.ts";
import type { AgentSettings } from "../src/roles.ts";
import { declareClaudeToken } from "./claude-token-fixture.ts";
import { CODEX_ENTRY } from "./codex-hold-fixture.ts";

export let dir: string;

export let remote: string;

export const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

export const TICKET = ".scratch/f/issues/01-first.md";

export const BRANCH = "sandcastle/f/01-first";

export const ticketText = (status: string) =>
  `# 01: First\n\n**What to build:** a\n\n**Blocked by:** None\n\n**Status:** ${status}\n`;

export function fakePublisher(overrides: Partial<OpenPullRequest> | null = {}, refuse?: string) {
  const merges: { number: number; head: string }[] = [];
  const comments: { number: number; body: string }[] = [];
  const readies: number[] = [];
  const bodyUpdates: number[] = [];
  const publisher: Publisher = {
    openPullRequest: () => Promise.reject(new Error("not used")),
    async findOpenPullRequest({ cwd, branch }) {
      if (overrides === null) return Promise.resolve(null);
      return Promise.resolve({
        number: 7,
        url: "https://example.test/pull/7",
        head: git(cwd, "rev-parse", `origin/${branch}`),
        draft: false,
        checks: [],
        ...overrides,
      });
    },
    commentOnPullRequest({ number, body }) {
      comments.push({ number, body });
      return Promise.resolve();
    },
    markPullRequestReady({ number }) {
      readies.push(number);
      return Promise.resolve();
    },
    readReviewComments: () =>
      Promise.resolve({ account: "dev", threads: [], reviews: [], comments: [] }),
    convertToDraft: () => Promise.resolve(),
    readPullRequestBody: () => Promise.resolve(""),
    updatePullRequestBody: ({ number }) => {
      bodyUpdates.push(number);
      return Promise.resolve();
    },
    readEarlierChecks: () => Promise.resolve([]),
    readVisibility: () => Promise.resolve("public"),
    mergePullRequest({ number, head }) {
      if (refuse) return Promise.reject(new Error(refuse));
      merges.push({ number, head });
      return Promise.resolve();
    },
  };
  return { merges, comments, readies, bodyUpdates, publisher };
}

export const records = (): (RunRecord | TicketRecord | AnswerRecord | RetryRecord)[] =>
  readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as RunRecord | TicketRecord | AnswerRecord | RetryRecord);

export const hasRecords = () => {
  try {
    readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8");
    return true;
  } catch {
    return false;
  }
};

/** Publishes the ticket branch as an agent would have: done on the branch, pushed to origin, no local branch. */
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

/** Wraps a publisher so that `inspect` runs just before the pull request is merged. */
export const beforeMerge = (publisher: Publisher, inspect: () => void): Publisher => ({
  ...publisher,
  async mergePullRequest(request) {
    inspect();
    return publisher.mergePullRequest(request);
  },
});

export const go = (publisher: Publisher, extra: Partial<Parameters<typeof merge>[0]> = {}) =>
  merge({ cwd: dir, ticket: "f/01", publisher, log: quiet, warn: quiet, ...extra });

export const passedBuild = { name: "build", state: "passed" } as const;

export function githubChecks(
  poll: () => Partial<OpenPullRequest> | Error | null,
  before: Partial<OpenPullRequest> = { checks: [passedBuild] },
) {
  const fake = fakePublisher(before);
  const lookup = vi
    .fn<Publisher["findOpenPullRequest"]>((request) => {
      const answer = poll();
      if (answer instanceof Error) return Promise.reject(answer);
      if (answer === null) return Promise.resolve(null);
      return fakePublisher({
        ...before,
        head: remoteHead(),
        ...answer,
      }).publisher.findOpenPullRequest(request);
    })
    .mockImplementationOnce((request) => fake.publisher.findOpenPullRequest(request));
  let elapsed = 0;
  const sleep = vi.fn((ms: number) => {
    elapsed += ms;
    return Promise.resolve();
  });
  return {
    ...fake,
    publisher: { ...fake.publisher, findOpenPullRequest: lookup },
    lookup,
    clock: { now: () => new Date(elapsed), sleep },
    elapsed: () => elapsed,
  };
}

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

export const RETRO_LESSON = {
  findings: [
    {
      kind: "project-lesson",
      summary: "Tests run with vitest",
      detail: "Use npm test.",
      command: "npx jest",
      cause: "wrong runner",
    },
  ],
  failedCommands: [],
};

export interface MergerStep {
  /** A shell command run in the worktree; `$BASE` is the commit the prompt names. */
  shell: string;
  fail?: boolean;
}

export const makeSessionStorage = () => ({
  captureToHost: () => Promise.resolve(),
  resumeIntoSandbox: () => Promise.resolve(),
  readHostSession: () => Promise.resolve(undefined),
  existsOnHost: () => Promise.resolve(true),
  hostSessionFilePath: () => undefined,
  findByIdOnHost: () => Promise.resolve({ path: "/fake", searchedRoot: "/fake" }),
});

const agentFolders: string[] = [];

export function makeAgentFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "isengard-merge-agent-"));
  agentFolders.push(folder);
  return folder;
}

/** A fake merger: one scripted work step, then one retro step when the session is resumed. */
export function fakeMerger(
  work: MergerStep,
  retro: { shell?: string; text: string } | null,
  prompts: string[] = [],
): (role: string) => AgentProvider {
  let dirCount = 0;
  const scratch = makeAgentFolder();
  return () => ({
    ...claudeCode("opus"),
    name: "claude-code",
    env: {},
    captureSessions: false,
    sessionStorage: makeSessionStorage(),
    buildPrintCommand: ({ prompt }) => {
      prompts.push(prompt);
      const base = /Merge the commit `([0-9a-f]{40})`/.exec(prompt)?.[1] ?? "";
      const isRetro = prompt.includes("<retro>");
      const step = isRetro
        ? { shell: retro?.shell ?? "true", fail: false }
        : { shell: work.shell.replaceAll("$BASE", base), fail: work.fail };
      const file = join(scratch, `stream-${String(dirCount++)}`);
      const lines = streamLines(
        isRetro ? "s-retro" : "s-merge",
        isRetro ? (retro?.text ?? "") : "merged",
      );
      const emitted = step.fail ? lines.slice(0, -1) : lines;
      writeFileSync(file, emitted.map((l) => `${l}\n`).join(""));
      const script = `${step.shell}; cat '${file}'${step.fail ? "; exit 1" : ""}`;
      return { command: `sh -c '${script.replaceAll("'", "'\\''")}'` };
    },
  });
}

export const NO_FINDINGS = {
  text: `<retro>\n${JSON.stringify({ findings: [], failedCommands: [] })}\n</retro>`,
};

export const MERGE = "git merge -q --no-edit $BASE";

/** The base gains a commit locally and on origin; returns its sha. */
export function moveBase(file: string, content: string, message = "base moves") {
  writeFileSync(join(dir, file), content);
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", message);
  git(dir, "push", "-q", "origin", "main");
  return git(dir, "rev-parse", "HEAD");
}

export const remoteHead = () => git(remote, "--git-dir", remote, "rev-parse", BRANCH);

export const PLAN_BRANCH = "sandcastle/f/plan";

export const SPEC = ".scratch/f/spec.md";

/** Publishes the plan branch as the planner would have: the spec at `status` and a ticket file, pushed, no local branch. */
export function pushPlan(status = "planned") {
  git(dir, "checkout", "-q", "-b", PLAN_BRANCH);
  writeFileSync(join(dir, SPEC), `# Spec\n\n**Status:** ${status}\n`);
  writeFileSync(join(dir, ".scratch/f/issues/02-second.md"), ticketText("ready-for-agent"));
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "plan");
  git(dir, "push", "-q", "origin", PLAN_BRANCH);
  git(dir, "checkout", "-q", "main");
  git(dir, "branch", "-q", "-D", PLAN_BRANCH);
}

export const quiet = (): void => undefined;

export const MERGER_ASKS = `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** needs-info/' ${TICKET}; printf '\\n## Questions\\n\\n### Question 1\\n\\n**What:** Which side?\\n' >> ${TICKET}; git add -A; git commit -qm 'Ask question 1'`;

interface LoggedRecord {
  kind?: string;
}

export const loggedRecords = (): LoggedRecord[] =>
  readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as LoggedRecord);

export const NO_AGENT = (): AgentProvider => {
  throw new Error("no agent expected");
};

export const REFUSING = (): string => "the provider can't run here";

export const QUOTA_NOW = (): Date => new Date("2026-12-24T12:00:00.000Z");

export const LOW_QUOTA = (provider: string): ProviderQuota => ({
  provider,
  limits: [
    {
      label: "5-hour",
      remaining: 0.01,
      resetsAt: "2026-12-24T18:00:00.000Z",
      readAt: "2026-12-24T11:59:00.000Z",
    },
  ],
});

export const writeConfig = (config: object) => {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify(config));
};

export const useScratchHome = () => {
  const home = mkdtempSync(join(tmpdir(), "isengard-merge-home-"));
  process.env.ISENGARD_HOME = home;
  return () => {
    delete process.env.ISENGARD_HOME;
    rmSync(home, { recursive: true, force: true });
  };
};

interface CheckedCommand {
  command: string;
  output?: string;
}

interface CheckedRecord {
  outcome: string;
  attempts: { commands: CheckedCommand[] }[];
}

interface CheckedTicketRecord {
  kind?: string;
  outcome?: string;
  reason?: string;
  merge?: { agent: boolean; check?: CheckedRecord; baseCheck?: CheckedRecord; pushed?: true };
  analysis?: AnalysisRecord;
}

export const lastTicketRecord = (): CheckedTicketRecord => {
  const all = readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8").trim().split("\n");
  const last = all
    .map((l) => JSON.parse(l) as CheckedTicketRecord)
    .filter((r) => r.kind === "ticket")
    .at(-1);
  if (!last) throw new Error("no ticket record");
  return last;
};

export const runRecords = () => loggedRecords().filter((r) => r.kind === "run");

export const sandcastleWorktrees = () =>
  git(dir, "worktree", "list", "--porcelain")
    .split("\n")
    .filter((l) => l.includes(".sandcastle/worktrees"));

export const localHead = () => git(dir, "rev-parse", `refs/heads/${BRANCH}`);

/** A merge that may start no agent, with a provider that can't run and a low quota. */
export const goChecked = (publisher: Publisher, extra: Partial<Parameters<typeof merge>[0]> = {}) =>
  go(publisher, {
    agent: NO_AGENT,
    sandbox: noSandbox(),
    providerRefusal: REFUSING,
    readQuota: LOW_QUOTA,
    now: QUOTA_NOW,
    log: quiet,
    warn: quiet,
    ...extra,
  });

export const FAILING = "printf 'fail%s' -secret; exit 1";

/** Fails only on the merge of the branch (work.txt) and the base (base.txt), until fixed.txt is committed. */
export const BROKEN_BY_MERGE =
  "test ! -f base.txt || test ! -f work.txt || test -f fixed.txt || { printf 'broke%s' -here; exit 1; }";

export const FIX_CHECK = "echo ok > fixed.txt; git add fixed.txt; git commit -qm 'Fix the check'";

/** A merge whose merger fixes the check with `shell`; its prompts are kept in `prompts`. */
export const goFixing = (
  publisher: Publisher,
  shell: string,
  prompts: string[] = [],
  extra: Partial<Parameters<typeof merge>[0]> = {},
) =>
  go(publisher, {
    agent: fakeMerger({ shell }, NO_FINDINGS, prompts),
    sandbox: noSandbox(),
    log: quiet,
    warn: quiet,
    ...extra,
  });

export const mergerRuns = () => loggedRecords().filter((r) => r.kind === "run");

export const RESOLVE_CONFLICT = `${MERGE}; echo resolved > work.txt; git add work.txt; git commit -qm 'Resolve work.txt'`;

export const FAILS_ON_RESOLUTION =
  "test \"$(cat work.txt)\" != resolved || test -f fixed.txt || { printf 'resolution%s' -failed; exit 1; }";

export function conflictMerger(
  shell: string,
  { missing = false, prompts = [] }: { missing?: boolean; prompts?: string[] } = {},
) {
  const first = fakeMerger({ shell: RESOLVE_CONFLICT }, NO_FINDINGS, prompts);
  const fixUp = fakeMerger({ shell }, NO_FINDINGS, prompts);
  let firstRun = true;
  return (role: string): AgentProvider => {
    if (firstRun) {
      firstRun = false;
      return first(role);
    }
    const agent = fixUp(role);
    if (missing && agent.sessionStorage) {
      agent.sessionStorage.findByIdOnHost = () => {
        const path = missing ? undefined : "/fake";
        missing = false;
        return Promise.resolve({ path, searchedRoot: "/fake" });
      };
    }
    return agent;
  };
}

interface NoSandboxRuntime {
  create(options: { worktreePath: string; env: Record<string, string> }): Promise<{
    worktreePath: string;
    close(): Promise<void>;
  }>;
}

/** Sandcastle dispatches to `create`, but omits it from the public no-sandbox type. */
const hasSandboxFactory = (provider: object): provider is NoSandboxRuntime =>
  "create" in provider && typeof provider.create === "function";

export function sandboxWithClose(onClose: (worktreePath: string) => void) {
  const sandbox = noSandbox();
  if (!hasSandboxFactory(sandbox)) throw new Error("no-sandbox provider is missing its factory");
  return {
    ...sandbox,
    async create(options: Parameters<NoSandboxRuntime["create"]>[0]) {
      const handle = await sandbox.create(options);
      return {
        ...handle,
        async close() {
          await handle.close();
          onClose(handle.worktreePath);
        },
      };
    },
  };
}

/** Pushes a new commit to `origin`'s `main` from a separate clone, so `dir`'s `origin/main` stays stale until fetched. */
export function moveBaseOnRemote(
  file: string,
  content: string,
  message = "base moves on origin",
): string {
  const clone = mkdtempSync(join(tmpdir(), "isengard-merge-base-"));
  try {
    git(clone, "clone", "-q", remote, ".");
    git(clone, "config", "user.email", "t@example.com");
    git(clone, "config", "user.name", "Test");
    writeFileSync(join(clone, file), content);
    git(clone, "add", "-A");
    git(clone, "commit", "-qm", message);
    git(clone, "push", "-q", "origin", "main");
    return git(clone, "rev-parse", "HEAD");
  } finally {
    rmSync(clone, { recursive: true, force: true });
  }
}

interface ProviderRun {
  kind?: string;
  role?: string;
  provider?: string;
}

export const mergerRunProviders = (): (string | undefined)[] =>
  readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as ProviderRun)
    .filter((r) => r.kind === "run" && r.role === "merger")
    .map((r) => r.provider);

/** A fake merger per run, named after the provider it was given, that runs the next shell in `shells`. */
export function onGivenProvider(seen: string[], shells: string[] = [RESOLVE_CONFLICT]) {
  return (role: string, settings: AgentSettings): AgentProvider => {
    seen.push(settings.provider);
    return {
      ...fakeMerger({ shell: shells.shift() ?? MERGE }, NO_FINDINGS)(role),
      name: settings.provider,
    };
  };
}

export const RESERVE_PRIMARY = [{ name: "claude-code", reserve: true }, { name: "antigravity" }];

export const CODEX_FIRST = [CODEX_ENTRY, { name: "claude-code" }];

export const UNKNOWN_QUOTA = (): undefined => undefined;

export const CODEX_LOW = (provider: string): ProviderQuota | undefined =>
  provider === "codex" ? LOW_QUOTA(provider) : undefined;

export const choiceLines = (lines: string[]) =>
  lines.filter((l) => l.startsWith("The merger runs on"));

/** A conflicting ticket in a project with these providers; returns the providers given to the merger and the log. */
export function conflictOn(providers: object[]): {
  seen: string[];
  lines: string[];
  extra: Partial<Parameters<typeof merge>[0]>;
} {
  pushBranch();
  moveBase("work.txt", "base version\n");
  writeConfig({ sandbox: "bwrap", providers });
  const seen: string[] = [];
  const lines: string[] = [];
  const extra = {
    sandbox: noSandbox(),
    providerRefusal: (): undefined => undefined,
    agent: onGivenProvider(seen),
    log: (line: string) => {
      lines.push(line);
    },
    warn: quiet,
    now: QUOTA_NOW,
    readQuota: UNKNOWN_QUOTA,
  };
  return { seen, lines, extra };
}

/**
 * A ticket whose clean Git merge fails `check` until the merger fixes it, in a project with these providers; the
 * merger runs `shells` in turn. Returns the providers given to the merger, the log and the quota reads, each noting
 * whether the check had run by then.
 */
export function lateMergerOn(providers: object[], check: string, shells: string[] = [FIX_CHECK]) {
  pushBranch();
  moveBase("base.txt", "base moved\n");
  const flags = mkdtempSync(join(tmpdir(), "isengard-merge-late-"));
  const checked = join(flags, "checked");
  writeConfig({ sandbox: "bwrap", providers, check: [`touch '${checked}'; ${check}`] });
  const seen: string[] = [];
  const lines: string[] = [];
  const reads: boolean[] = [];
  const quota =
    (read: (provider: string) => ProviderQuota | undefined) =>
    (provider: string): ProviderQuota | undefined => {
      reads.push(existsSync(checked));
      return read(provider);
    };
  const extra = {
    sandbox: noSandbox(),
    providerRefusal: (): undefined => undefined,
    agent: onGivenProvider(seen, shells),
    log: (line: string) => {
      lines.push(line);
    },
    warn: quiet,
    now: QUOTA_NOW,
    readQuota: quota(UNKNOWN_QUOTA),
  };
  return { seen, lines, reads, quota, extra, flags };
}

export const CHECK_WRITES = [
  "echo junk > check-wrote.txt",
  "echo c > check-committed.txt && git add check-committed.txt && git commit -qm 'check commits'",
];

export const baseCheckBranches = () =>
  git(dir, "for-each-ref", "--format=%(refname)", "refs/heads/isengard");

export function answerWithMerger(publisher: Publisher, shell: string, prompts: string[] = []) {
  return answer({
    cwd: dir,
    ticket: "f/01",
    text: "Go on.",
    publisher,
    sandbox: noSandbox(),
    agent: fakeMerger({ shell }, NO_FINDINGS, prompts),
    log: quiet,
    warn: quiet,
  });
}

export const ANALYSIS_TOKEN = "merge-analyzer-token-54321";

export const ANALYSIS_FINDING = "private-merger-analysis-finding";

export const ANALYSIS_NOTICE =
  "After your work, Isengard runs the project's analysis to have a code analyzer judge the change. You cannot run it yourself, so follow the project's written standards, including any coverage target, from the start.";

export interface MergeAnalysisFixture {
  readonly command: string;
  readonly tracePath: string;
  readonly reportPath: string;
  readonly statusCopyPath: string;
}

/** Writes a local analysis script outside the repo and configures `analysis` (plus optional `check` and extras). */
export function writeMergeAnalysis(opts: {
  exitCode: number;
  check?: string;
  extraConfig?: Record<string, unknown>;
  copyStatus?: boolean;
}): MergeAnalysisFixture {
  const folder = makeAgentFolder();
  const scriptPath = join(folder, "analyze-private.sh");
  const tracePath = join(folder, "trace.log");
  const reportPath = join(folder, "report.txt");
  const statusCopyPath = join(folder, "status-during-analysis.json");
  const command = `sh '${scriptPath}'`;
  const copyStatus =
    opts.copyStatus === true
      ? `cp '${join(dir, ".isengard/status.json")}' '${statusCopyPath}'`
      : ":";
  const remoteSha = 'git ls-remote --heads origin "$ISENGARD_BRANCH" | cut -f1';
  const script = [
    "#!/bin/sh",
    copyStatus,
    `printf 'analysis %s\\n' "$ISENGARD_COMMIT" >> '${tracePath}'`,
    `printf '%s\\n' "$ISENGARD_BRANCH" "$ISENGARD_BASE" "$ISENGARD_COMMIT" "$(git rev-parse HEAD)" "$MERGE_ANALYZER_TOKEN" "$(${remoteSha})" > '${reportPath}'`,
    `printf 'stdout %s %s\\n' '${ANALYSIS_FINDING}' "$MERGE_ANALYZER_TOKEN"`,
    `printf 'stderr %s %s\\n' '${ANALYSIS_FINDING}' "$MERGE_ANALYZER_TOKEN" >&2`,
    `exit ${String(opts.exitCode)}`,
  ].join("\n");
  writeFileSync(scriptPath, `${script}\n`);
  writeConfig({
    analysis: { commands: [command], env: ["MERGE_ANALYZER_TOKEN"], unreachableExitCode: 75 },
    ...(opts.check === undefined
      ? {}
      : {
          check: [`printf 'check %s\\n' "$(git rev-parse HEAD)" >> '${tracePath}'; ${opts.check}`],
        }),
    ...opts.extraConfig,
  });
  return { command, tracePath, reportPath, statusCopyPath };
}

export function useMergeFixture(): void {
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "isengard-merge-"));
    remote = mkdtempSync(join(tmpdir(), "isengard-merge-remote-"));
    git(remote, "init", "-q", "--bare", "-b", "main");
    git(dir, "init", "-q", "-b", "main");
    declareClaudeToken(dir);
    git(dir, "config", "user.email", "t@example.com");
    git(dir, "config", "user.name", "Test");
    git(dir, "remote", "add", "origin", remote);
    mkdirSync(join(dir, ".scratch/f/issues"), { recursive: true });
    writeFileSync(join(dir, TICKET), ticketText("ready-for-agent"));
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "ticket");
    git(dir, "push", "-q", "-u", "origin", "main");
  });

  afterEach(() => {
    for (const folder of [dir, remote, ...agentFolders.splice(0)]) {
      rmSync(folder, { recursive: true, force: true });
    }
  });
}
