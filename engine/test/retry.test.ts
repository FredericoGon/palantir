import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tickets } from "../src/overview.ts";
import type { Publisher } from "../src/publisher.ts";
import type { ProviderQuota } from "../src/quota.ts";
import { RECORDS_DIR, RECORDS_FILE } from "../src/records.ts";
import { retry } from "../src/retry.ts";
import { run } from "../src/session.ts";
import { watch } from "../src/watch.ts";

let dir: string;
let remote: string;

const T1 = ".scratch/f/issues/01-a.md";
const B1 = "sandcastle/f/01-a";
const NOW = new Date("2026-12-15T15:00:00.000Z");
const RESET = "2026-12-15T18:30:00.000Z";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const markDone = `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** done/' ${T1} && git add -A && git commit -qm work`;
const askQuestion = [
  `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** needs-info/' ${T1}`,
  `printf '\\n## Questions\\n\\n### Question 1\\n\\n- **What**: Pick A or B.\\n- **Why**: Ambiguous.\\n- **Options**: A or B.\\n' >> ${T1}`,
  `git add -A && git commit -qm ask`,
].join(" && ");

const fakeAgent = (script: string): AgentProvider => ({
  name: "antigravity",
  env: {},
  captureSessions: false,
  buildPrintCommand: () => ({ command: `sh -c '${script.replaceAll("'", "'\\''")}'` }),
  parseStreamLine: () => [],
});

const publisher: Publisher = {
  openPullRequest(request) {
    git(request.cwd, "push", "-u", "origin", request.branch);
    return Promise.resolve("https://example.test/pull/1");
  },
  findOpenPullRequest: () => Promise.resolve(null),
  mergePullRequest: () => Promise.resolve(),
  markPullRequestReady: () => Promise.resolve(),
  readReviewComments: () =>
    Promise.resolve({ account: "dev", threads: [], reviews: [], comments: [] }),
  convertToDraft: () => Promise.resolve(),
  commentOnPullRequest: () => Promise.resolve(),
  readPullRequestBody: () => Promise.resolve(""),
  updatePullRequestBody: () => Promise.resolve(),
  readEarlierChecks: () => Promise.resolve([]),
  readVisibility: () => Promise.resolve("public"),
};

const quota = (gemini: number): ProviderQuota => ({
  provider: "antigravity",
  limits: [
    {
      label: "Gemini Models: Five Hour Limit Remaining",
      group: "Gemini Models",
      remaining: gemini,
      resetsAt: RESET,
      readAt: NOW.toISOString(),
    },
    {
      label: "Claude and GPT models: Five Hour Limit Remaining",
      group: "Claude and GPT models",
      remaining: 0.9,
      resetsAt: RESET,
      readAt: NOW.toISOString(),
    },
  ],
});

const quiet = (): void => undefined;

const runWith = (
  agent: (role: string) => AgentProvider,
  extra: { readQuota?: () => ProviderQuota } = {},
) =>
  run({
    cwd: dir,
    dryRun: false,
    providerRefusal: () => undefined,
    now: () => NOW,
    log: quiet,
    warn: quiet,
    agent,
    sandbox: noSandbox(),
    publisher,
    ...extra,
  });

const writeConfig = (config: unknown) => {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify(config));
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "config");
  git(dir, "push", "-q", "origin", "main");
};

const branches = () => git(dir, "branch", "--format=%(refname:short)").split("\n").filter(Boolean);
const worktrees = () =>
  git(dir, "worktree", "list", "--porcelain")
    .split("\n")
    .filter((l) => l.startsWith("worktree "));
const failedRefs = () => git(dir, "for-each-ref", "--format=%(refname)", "refs/isengard/failed/");
const kinds = () =>
  readFileSync(join(dir, RECORDS_DIR, RECORDS_FILE), "utf8")
    .trim()
    .split("\n")
    .map((l) => (JSON.parse(l) as { kind: string }).kind);
const stateOf = () =>
  tickets({ cwd: dir })
    .features.flatMap((f) => f.tickets)
    .find((t) => t.id === "f/01")?.state;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-retry-"));
  remote = mkdtempSync(join(tmpdir(), "isengard-retry-remote-"));
  git(remote, "init", "--bare", "-b", "main");
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "Test");
  git(dir, "remote", "add", "origin", remote);
  mkdirSync(join(dir, ".scratch/f/issues"), { recursive: true });
  writeFileSync(join(dir, ".scratch/f/spec.md"), "# Spec\n");
  writeFileSync(join(dir, T1), "# First\n\n**Blocked by:** None\n\n**Status:** ready-for-agent\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
  git(dir, "push", "-u", "-q", "origin", "main");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(remote, { recursive: true, force: true });
});

describe("isengard retry on a kept branch", () => {
  it("keeps the commits in a failed-branch ref, removes the branch and worktrees, records the retry, and the next run starts from the first role", async () => {
    const first = await runWith((role) => fakeAgent(role === "implementer" ? markDone : "exit 1"));
    expect(first.results.map((r) => r.outcome)).toEqual(["failed"]);
    expect(stateOf()).toBe("branch-kept");
    const tip = git(dir, "rev-parse", B1);
    const before = kinds();

    const logs: string[] = [];
    retry({ cwd: dir, ticket: "f/01", log: (l) => logs.push(l) });

    const ref = failedRefs();
    expect(ref).toMatch(new RegExp(`^refs/isengard/failed/${B1}/`));
    expect(git(dir, "rev-parse", ref)).toBe(tip);
    expect(branches()).toEqual(["main"]);
    expect(worktrees()).toHaveLength(1);
    expect(kinds()).toEqual([...before, "retry"]);
    expect(logs).toEqual([`Started f/01 over: its 1 commit is kept in \`${ref}\`.`]);
    expect(readFileSync(join(dir, T1), "utf8")).toContain("ready-for-agent");

    const roles: string[] = [];
    const second = await runWith((role) => {
      roles.push(role);
      return fakeAgent(role === "implementer" ? markDone : "true");
    });
    expect(roles[0]).toBe("implementer");
    expect(second.results.map((r) => r.outcome)).toEqual(["done"]);
  });
});

const remoteBranches = () => git(dir, "ls-remote", "--heads", "origin", B1);
const keepPushedBranch = async () => {
  await runWith((role) => fakeAgent(role === "implementer" ? markDone : "exit 1"));
  git(dir, "push", "-q", "origin", B1);
  expect(stateOf()).toBe("branch-kept");
};

describe("isengard retry on a kept branch that was pushed", () => {
  it("deletes it from origin, says so, and a watch check then runs the ticket from its first role", async () => {
    await keepPushedBranch();
    const logs: string[] = [];
    retry({ cwd: dir, ticket: "f/01", log: (l) => logs.push(l) });

    expect(remoteBranches()).toBe("");
    expect(logs).toEqual([
      `Started f/01 over: its 1 commit is kept in \`${failedRefs()}\`; removed the remote branch too.`,
    ]);

    const roles: string[] = [];
    const result = await watch({
      cwd: dir,
      maxChecks: 1,
      sleep: () => Promise.resolve(),
      log: quiet,
      warn: quiet,
      providerRefusal: () => undefined,
      agent: (role) => {
        roles.push(role);
        return fakeAgent(role === "implementer" ? markDone : "true");
      },
      sandbox: noSandbox(),
      publisher,
    });
    expect(roles[0]).toBe("implementer");
    expect(result.sessions.flatMap((s) => s.results.map((r) => r.outcome))).toEqual(["done"]);
  });

  it("reports a refused remote delete, writes no record and keeps the commits in the failed-branch ref", async () => {
    await keepPushedBranch();
    const tip = git(dir, "rev-parse", B1);
    const before = kinds();
    const hook = join(remote, "hooks/pre-receive");
    writeFileSync(hook, "#!/bin/sh\necho 'deletes are refused' >&2\nexit 1\n");
    chmodSync(hook, 0o755);

    expect(() => retry({ cwd: dir, ticket: "f/01", log: quiet })).toThrow(
      new RegExp(`Could not delete the remote branch ${B1}.*deletes are refused`, "s"),
    );

    expect(kinds()).toEqual(before);
    expect(git(dir, "rev-parse", failedRefs())).toBe(tip);
    expect(remoteBranches()).not.toBe("");
  });
});

describe("a second retry after a refused remote delete", () => {
  it("names the failed-branch ref the first one wrote", async () => {
    await keepPushedBranch();
    const hook = join(remote, "hooks/pre-receive");
    writeFileSync(hook, "#!/bin/sh\nexit 1\n");
    chmodSync(hook, 0o755);
    expect(() => retry({ cwd: dir, ticket: "f/01", log: quiet })).toThrow(/Could not delete/);
    rmSync(hook);

    const logs: string[] = [];
    retry({ cwd: dir, ticket: "f/01", log: (l) => logs.push(l) });

    expect(logs).toEqual([
      `Started f/01 over: its commits are kept in \`${failedRefs()}\`; removed the remote branch too.`,
    ]);
    expect(remoteBranches()).toBe("");
  });
});

const writeStatus = (state: string, ticket: string | null, pid: number) => {
  mkdirSync(join(dir, RECORDS_DIR), { recursive: true });
  const current = ticket && {
    ticket,
    path: T1,
    title: "First",
    role: null,
    startedAt: NOW.toISOString(),
    pipeline: [],
  };
  writeFileSync(
    join(dir, RECORDS_DIR, "status.json"),
    JSON.stringify({
      schemaVersion: 2,
      session: "s",
      pid,
      state,
      current: current ?? null,
      queue: [],
      skipped: [],
      finished: [],
    }),
  );
};

describe("isengard retry while a session is live", () => {
  const keep = async () => {
    await runWith((role) => fakeAgent(role === "implementer" ? markDone : "exit 1"));
    expect(stateOf()).toBe("branch-kept");
  };

  it("refuses when a live session works on the ticket, and changes nothing", async () => {
    await keep();
    writeStatus("running", "f/01", process.pid);
    const before = kinds();
    expect(() => retry({ cwd: dir, ticket: "f/01", log: quiet })).toThrow(
      "f/01 is being worked on by a running session; stop it first or wait.",
    );
    expect(branches()).toContain(B1);
    expect(failedRefs()).toBe("");
    expect(kinds()).toEqual(before);
  });

  it("goes ahead when the live session works on another ticket", async () => {
    await keep();
    writeStatus("running", "f/02", process.pid);
    retry({ cwd: dir, ticket: "f/01", log: quiet });
    expect(branches()).toEqual(["main"]);
  });

  it.each([
    ["an ended status", "ended", () => process.pid],
    ["a stale status", "running", () => 2 ** 22 + 12345],
  ])("is not blocked by %s", async (_name, state, pid) => {
    await keep();
    writeStatus(state, "f/01", pid());
    retry({ cwd: dir, ticket: "f/01", log: quiet });
    expect(branches()).toEqual(["main"]);
  });
});

describe("isengard retry on every other state", () => {
  const untouched = (state: string) => {
    expect(stateOf()).toBe(state);
    const tip = git(dir, "rev-parse", B1);
    const before = kinds();
    const logs: string[] = [];
    retry({ cwd: dir, ticket: "f/01", log: (l) => logs.push(l) });
    expect(git(dir, "rev-parse", B1)).toBe(tip);
    expect(failedRefs()).toBe("");
    expect(kinds()).toEqual([...before, "retry"]);
    expect(logs).toEqual([
      "Recorded a retry of f/01. The next watch check, or the next `isengard run`, may start it.",
    ]);
  };

  it("leaves a branch awaiting review alone", async () => {
    await runWith((role) => fakeAgent(role === "implementer" ? markDone : "true"));
    untouched("awaiting-review");
  });

  it("leaves a branch waiting for an answer alone", async () => {
    await runWith(() => fakeAgent(askQuestion));
    untouched("waiting-for-answer");
  });

  it("leaves a paused branch alone", async () => {
    writeConfig({
      providers: [
        {
          name: "antigravity",
          agents: { reviewer: { model: "gemini-4-neon-high", secondModel: false } },
        },
      ],
    });
    await runWith(() => fakeAgent(markDone), { readQuota: () => quota(0.04) });
    untouched("paused");
  });

  it("leaves a check-failed branch alone", async () => {
    writeConfig({ check: ["exit 1"] });
    await runWith((role) => fakeAgent(role === "implementer" ? markDone : "true"));
    untouched("check-failed");
  });
});
