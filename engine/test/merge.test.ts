import { ISENGARD_MARKER } from "../src/core/pull-request-marker.ts";
import { MERGE_CHECK_SANDBOX_NOTE } from "../src/core/check.ts";
import { STALE_REVIEW_REPORT_NOTE } from "../src/core/merge-check.ts";
import { NO_REVIEW_REPORT, renderReviewReport } from "../src/core/review-report.ts";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeCode, type AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answer } from "../src/answer.ts";
import { ChoiceError } from "../src/choice.ts";
import { merge } from "../src/merge.ts";
import { run } from "../src/session.ts";
import { watch } from "../src/watch.ts";
import { appendRecord, latestTicketProvider, RECORD_SCHEMA_VERSION, UNKNOWN_TOKENS } from "../src/records.ts";
import { readStatus, STATUS_SCHEMA_VERSION, type LiveStatus } from "../src/status.ts";
import type { OpenPullRequest, Publisher } from "../src/publisher.ts";
import { tickets } from "../src/overview.ts";
import { retry } from "../src/retry.ts";
import { watchSkip } from "../src/session.ts";
import { holdClaim } from "./hold-claim.ts";
import {
  CODEX_ENTRY,
  holderNow,
  holdForOtherProject,
  leaveStaleHold,
  OTHER_REFUSAL,
  restoreIsengardHome,
  useScratchIsengardHome,
} from "./codex-hold-fixture.ts";
import { claimHolder } from "../src/adapters/project-claim.ts";
import { INBOX_RETRO_EXTRA } from "../src/core/project-lessons.ts";
import type { ProviderQuota } from "../src/quota.ts";
import { formatLocalDateTime } from "../src/core/quota.ts";
import type { AgentSettings } from "../src/roles.ts";

let dir: string;
let remote: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const TICKET = ".scratch/f/issues/01-first.md";
const BRANCH = "sandcastle/f/01-first";
const ticketText = (status: string) => `# 01: First\n\n**What to build:** a\n\n**Blocked by:** None\n\n**Status:** ${status}\n`;

function fakePublisher(overrides: Partial<OpenPullRequest> | null = {}, refuse?: string) {
  const merges: { number: number; head: string }[] = [];
  const comments: { number: number; body: string }[] = [];
  const readies: number[] = [];
  const bodyUpdates: number[] = [];
  const publisher: Publisher = {
    async openPullRequest() {
      throw new Error("not used");
    },
    async findOpenPullRequest({ cwd, branch }) {
      if (overrides === null) return null;
      return {
        number: 7,
        url: "https://example.test/pull/7",
        head: git(cwd, "rev-parse", `origin/${branch}`),
        draft: false,
        checks: [],
        ...overrides,
      };
    },
    async commentOnPullRequest({ number, body }) {
      comments.push({ number, body });
    },
    async markPullRequestReady({ number }) {
      readies.push(number);
    },
    readReviewComments: () => Promise.resolve({ account: "dev", threads: [], reviews: [], comments: [] }),
    convertToDraft: () => Promise.resolve(),
    readPullRequestBody: () => Promise.resolve(""),
    updatePullRequestBody: ({ number }) => {
      bodyUpdates.push(number);
      return Promise.resolve();
    },
    readEarlierChecks: () => Promise.resolve([]),
    readVisibility: () => Promise.resolve("public"),
    async mergePullRequest({ number, head }) {
      if (refuse) throw new Error(refuse);
      merges.push({ number, head });
    },
  };
  return { merges, comments, readies, bodyUpdates, publisher };
}

const records = () =>
  readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const hasRecords = () => {
  try {
    readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8");
    return true;
  } catch {
    return false;
  }
};

/** Publishes the ticket branch as an agent would have: done on the branch, pushed to origin, no local branch. */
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

/** Wraps a publisher so that `inspect` runs just before the pull request is merged. */
const beforeMerge = (publisher: Publisher, inspect: () => void): Publisher => ({
  ...publisher,
  async mergePullRequest(request) {
    inspect();
    return publisher.mergePullRequest(request);
  },
});

const go = (publisher: Publisher, extra: Partial<Parameters<typeof merge>[0]> = {}) =>
  merge({ cwd: dir, ticket: "f/01", publisher, log: () => {}, warn: () => {}, ...extra });

const passedBuild = { name: "build", state: "passed" } as const;
const passedLint = { name: "lint", state: "passed" } as const;

function githubChecks(
  poll: () => Partial<OpenPullRequest> | Error | null,
  before: Partial<OpenPullRequest> = { checks: [passedBuild] },
) {
  const fake = fakePublisher(before);
  const lookup = vi.fn<Publisher["findOpenPullRequest"]>((request) => {
    const answer = poll();
    if (answer instanceof Error) return Promise.reject(answer);
    if (answer === null) return Promise.resolve(null);
    return fakePublisher({ ...before, head: remoteHead(), ...answer }).publisher.findOpenPullRequest(request);
  }).mockImplementationOnce((request) => fake.publisher.findOpenPullRequest(request));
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

describe("isengard merge waits for GitHub checks", () => {
  beforeEach(() => {
    pushBranch("ready-for-human");
  });

  it("waits through empty, partial and pending results", async () => {
    const reports = [[], [passedBuild], [passedBuild, { name: "lint", state: "pending" } as const], [passedBuild, passedLint]];
    const { merges, publisher, clock, elapsed } = githubChecks(
      () => ({ checks: reports.shift() ?? [] }),
      { checks: [passedBuild, passedLint] },
    );
    expect((await go(publisher, { ...clock, checked: true })).outcome).toBe("merged");
    expect(elapsed()).toBe(60_000);
    expect(merges).toHaveLength(1);
  });

  it("names a newly reported failure and keeps the push for another Merge", async () => {
    const before = remoteHead();
    const { merges, publisher, clock } = githubChecks(() => ({ checks: [{ name: "deploy", state: "failed" }] }));
    const result = await go(publisher, { ...clock, checked: true });
    expect(result.outcome).toBe("not-merged");
    expect(result.reason).toMatch(/deploy.*failed/);
    expect(merges).toEqual([]);
    const pushed = remoteHead();
    expect(pushed).not.toBe(before);
    expect(git(dir, "rev-parse", BRANCH)).toBe(pushed);
    const retry = fakePublisher({ checks: [passedBuild] });
    expect((await go(retry.publisher)).outcome).toBe("merged");
    expect(retry.merges).toEqual([{ number: 7, head: pushed }]);
  });

  it("names the missing check after 20 minutes", async () => {
    const { merges, publisher, clock, elapsed } = githubChecks(() => ({ checks: [] }));
    const result = await go(publisher, { ...clock, checked: true });
    expect(result.outcome).toBe("not-merged");
    expect(result.reason).toContain("20 minutes");
    expect(result.reason).toContain("build");
    expect(elapsed()).toBe(20 * 60_000);
    expect(merges).toEqual([]);
  });

  it.each([
    ["the pull request closed", "closed", null],
    ["another pull request replaced it", "closed", { number: 8 }],
    ["its head changed", "head changed", { head: "another-commit" }],
  ] as const)("stops when %s", async (_scenario, reason, answer) => {
    const { merges, publisher, clock } = githubChecks(() => answer);
    const result = await go(publisher, { ...clock, checked: true });
    expect(result.outcome).toBe("not-merged");
    expect(result.reason).toContain(reason);
    expect(merges).toEqual([]);
  });

  it("tries again after a failed GitHub request", async () => {
    const reports = [new Error("HTTP 502"), { checks: [passedBuild] }];
    const { merges, publisher, clock, elapsed } = githubChecks(() => reports.shift() ?? null);
    expect((await go(publisher, { ...clock, checked: true })).outcome).toBe("merged");
    expect(elapsed()).toBe(30_000);
    expect(merges).toHaveLength(1);
  });

  it("holds the claim and stops on SIGINT during the wait", async () => {
    const before = remoteHead();
    const { merges, publisher, clock, lookup } = githubChecks(() => ({ checks: [passedBuild] }));
    let holder: ReturnType<typeof claimHolder>;
    clock.sleep.mockImplementationOnce(() => {
      holder = claimHolder(dir);
      process.emit("SIGINT");
      return Promise.resolve();
    });
    const result = await go(publisher, { ...clock, checked: true });
    expect(holder).toMatchObject({ command: "merge", pid: process.pid });
    expect(result.outcome).toBe("not-merged");
    expect(result.reason).toContain("stopped");
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(merges).toEqual([]);
    expect(remoteHead()).not.toBe(before);
    expect(claimHolder(dir)).toBeUndefined();
  });
});

describe("isengard merge when GitHub lists no checks yet", () => {
  const PENDING_BUILD = { name: "build", state: "pending" } as const;

  function noChecksYet(poll: Parameters<typeof githubChecks>[0]) {
    const fake = githubChecks(poll, { checks: [] });
    const readEarlierChecks = vi.fn<Publisher["readEarlierChecks"]>(() => Promise.resolve([{ name: "build" }]));
    return { ...fake, readEarlierChecks, publisher: { ...fake.publisher, readEarlierChecks } };
  }

  it("waits for an earlier commit's checks on a branch that is up to date", async () => {
    pushBranch();
    const reports = [[], [PENDING_BUILD], [passedBuild]];
    const { merges, publisher, clock, elapsed, readEarlierChecks } = noChecksYet(() => ({ checks: reports.shift() ?? [] }));
    expect((await go(publisher, clock)).outcome).toBe("merged");
    expect(readEarlierChecks).toHaveBeenCalledWith({ cwd: dir, number: 7, head: merges[0]?.head });
    expect(elapsed()).toBe(45_000);
  });

  it("does not merge when the check then fails", async () => {
    pushBranch();
    const { merges, publisher, clock } = noChecksYet(() => ({ checks: [{ name: "build", state: "failed" }] }));
    const result = await go(publisher, clock);
    expect(result.outcome).toBe("not-merged");
    expect(result.reason).toMatch(/build.*failed/);
    expect(merges).toEqual([]);
  });

  it("merges after 2 minutes when GitHub runs no check on a commit that was already there", async () => {
    pushBranch();
    const { merges, publisher, clock, elapsed } = noChecksYet(() => ({ checks: [] }));
    expect((await go(publisher, clock)).outcome).toBe("merged");
    expect(elapsed()).toBe(2 * 60_000);
    expect(merges).toHaveLength(1);
  });

  it("waits the full 20 minutes for the checks of a commit it pushed", async () => {
    pushBranch("ready-for-human");
    const { merges, publisher, clock, elapsed } = noChecksYet(() => ({ checks: [] }));
    const result = await go(publisher, { ...clock, checked: true });
    expect(result.outcome).toBe("not-merged");
    expect(result.reason).toContain("build");
    expect(elapsed()).toBe(20 * 60_000);
    expect(merges).toEqual([]);
  });

  it("does not merge when the earlier checks can't be read", async () => {
    pushBranch();
    const { merges, publisher, clock, readEarlierChecks } = noChecksYet(() => ({ checks: [] }));
    readEarlierChecks.mockRejectedValueOnce(new Error("HTTP 502"));
    const result = await go(publisher, clock);
    expect(result.outcome).toBe("not-merged");
    expect(result.reason).toMatch(/merge again to retry: HTTP 502/);
    expect(merges).toEqual([]);
  });
});

it("stops when a GitHub lookup is interrupted after the push", async () => {
  pushBranch("ready-for-human");
  const { merges, publisher, clock, lookup } = githubChecks(() => {
    process.emit("SIGINT");
    return { checks: [passedBuild] };
  });
  const result = await go(publisher, { ...clock, checked: true });
  expect(result.outcome).toBe("not-merged");
  expect(result.reason).toContain("stopped");
  expect(lookup).toHaveBeenCalledTimes(2);
  expect(merges).toEqual([]);
});

it("waits for the original workflow when another workflow reports a job with the same name", async () => {
  pushBranch("ready-for-human");
  const original = { ...passedBuild, workflow: "Tests" };
  const other = { ...passedBuild, workflow: "Packaging" };
  const reports = [[other], [other, original]];
  const { merges, publisher, clock, elapsed } = githubChecks(
    () => ({ checks: reports.shift() ?? [] }),
    { checks: [original] },
  );
  expect((await go(publisher, { ...clock, checked: true })).outcome).toBe("merged");
  expect(elapsed()).toBe(30_000);
  expect(merges).toHaveLength(1);
});

it("merges when a previously repeated workflow job passes once after the push", async () => {
  pushBranch("ready-for-human");
  const build = { ...passedBuild, workflow: "Tests" };
  const { merges, publisher, clock, elapsed } = githubChecks(
    () => ({ checks: [build] }),
    { checks: [build, build, build] },
  );
  expect((await go(publisher, { ...clock, checked: true })).outcome).toBe("merged");
  expect(elapsed()).toBe(15_000);
  expect(merges).toHaveLength(1);
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-merge-"));
  remote = mkdtempSync(join(tmpdir(), "isengard-merge-remote-"));
  git(remote, "init", "-q", "--bare", "-b", "main");
  git(dir, "init", "-q", "-b", "main");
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
  rmSync(dir, { recursive: true, force: true });
  rmSync(remote, { recursive: true, force: true });
});

describe("isengard merge", () => {
  it("merges an up-to-date branch with the expected head, creating the local branch, and writes a ticket record", async () => {
    pushBranch();
    const { merges, bodyUpdates, publisher } = fakePublisher();
    const head = git(dir, "rev-parse", `origin/${BRANCH}`);
    const result = await go(publisher, { head: head.slice(0, 10) });
    expect(result).toMatchObject({ outcome: "merged", pullRequest: "https://example.test/pull/7" });
    expect(merges).toEqual([{ number: 7, head }]);
    expect(bodyUpdates).toEqual([]);
    const all = records();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      schemaVersion: RECORD_SCHEMA_VERSION,
      kind: "ticket",
      ticket: "f/01",
      branch: BRANCH,
      startedBy: "merge",
      outcome: "merged",
      pullRequest: "https://example.test/pull/7",
    });
    expect(RECORD_SCHEMA_VERSION).toBe(11);
    expect(all.at(0)).not.toHaveProperty("review");
  });

  it("brings an old local branch to origin's while the developer's checkout is on another branch with changes", async () => {
    pushBranch();
    git(dir, "branch", BRANCH, `origin/${BRANCH}~1`);
    writeFileSync(join(dir, "scratch.txt"), "mine\n");
    writeFileSync(join(dir, TICKET), "changed locally\n");
    const { publisher } = fakePublisher();
    const head = git(dir, "rev-parse", `origin/${BRANCH}`);
    let local = "";
    await go(beforeMerge(publisher, () => (local = git(dir, "rev-parse", BRANCH))));
    expect(local).toBe(head);
    expect(readFileSync(join(dir, TICKET), "utf8")).toBe("changed locally\n");
    expect(git(dir, "branch", "--show-current")).toBe("main");
  });

  it("refuses with a reason, changing no branch and writing no record", async () => {
    pushBranch();
    const refused = async (publisher: Publisher, message: RegExp, extra: Partial<Parameters<typeof merge>[0]> = {}) => {
      const before = git(dir, "for-each-ref", "refs/heads");
      await expect(go(publisher, extra)).rejects.toThrow(message);
      expect(git(dir, "for-each-ref", "refs/heads")).toBe(before);
      expect(hasRecords()).toBe(false);
    };
    await refused(fakePublisher(null).publisher, /no open pull request/);
    await refused(fakePublisher({ checks: [{ name: "build", state: "failed" }] }).publisher, /check build .*failed/);
    await refused(fakePublisher({ checks: [{ name: "lint", state: "pending" }] }).publisher, /check lint .*still running/);
    const { merges, publisher } = fakePublisher();
    await refused(publisher, /changed since you looked/, { head: "deadbeefdead" });
    expect(merges).toEqual([]);
  });

  it("refuses a ticket whose status on the branch is not done, and a ready-for-human one without --checked", async () => {
    pushBranch("ready-for-agent");
    await expect(go(fakePublisher().publisher)).rejects.toThrow(/status ready-for-agent .*not done/);
    git(dir, "push", "-q", "origin", "--delete", BRANCH);
    pushBranch("ready-for-human");
    await expect(go(fakePublisher().publisher)).rejects.toThrow(/ready-for-human.*--checked/);
    expect(hasRecords()).toBe(false);
  });

  it("refuses with an open Question, a running session, and local commits origin lacks", async () => {
    pushBranch();
    appendRecord(dir, {
      schemaVersion: RECORD_SCHEMA_VERSION,
      kind: "ticket",
      session: "s",
      project: "p",
      ticket: "f/01",
      ticketPath: TICKET,
      branch: BRANCH,
      startedAt: "2026-01-01T00:00:00Z",
      ticketBlob: null,
      startedBy: "run",
      endedAt: "2026-01-01T00:00:00Z",
      outcome: "asked",
      pullRequest: null,
      question: { number: 1, text: "q", role: "implementer" },
    });
    await expect(go(fakePublisher().publisher)).rejects.toThrow(/open Question/);
    expect(existsSync(join(dir, ".isengard/claim.json"))).toBe(false);
    rmSync(join(dir, ".isengard"), { recursive: true });

    holdClaim(dir, "run");
    await expect(go(fakePublisher().publisher)).rejects.toThrow(/session is running/);
    expect(existsSync(join(dir, ".isengard/claim.json"))).toBe(true);
    rmSync(join(dir, ".isengard"), { recursive: true });

    git(dir, "branch", BRANCH, `origin/${BRANCH}`);
    git(dir, "checkout", "-q", BRANCH);
    writeFileSync(join(dir, "extra.txt"), "x\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "local only");
    await expect(go(fakePublisher().publisher)).rejects.toThrow(/local branch .* has commits that origin's doesn't/);
    git(dir, "reset", "-q", "--hard", `origin/${BRANCH}`);
    await expect(go(fakePublisher().publisher)).rejects.toThrow(/checked out in/);
  });

  it("refuses when the branch is checked out in a Sandcastle worktree with uncommitted changes, and updates it when clean", async () => {
    pushBranch();
    git(dir, "branch", BRANCH, `origin/${BRANCH}~1`);
    const tree = join(dir, ".sandcastle/worktrees/sandcastle-f-01-first");
    mkdirSync(join(dir, ".sandcastle/worktrees"), { recursive: true });
    git(dir, "worktree", "add", "-q", tree, BRANCH);
    writeFileSync(join(tree, TICKET), "dirty\n");
    await expect(go(fakePublisher().publisher)).rejects.toThrow(/uncommitted changes/);
    git(tree, "checkout", "--", TICKET);
    const head = git(dir, "rev-parse", `origin/${BRANCH}`);
    let at = "";
    await go(beforeMerge(fakePublisher().publisher, () => (at = git(tree, "rev-parse", "HEAD"))));
    expect(at).toBe(head);
  });

  it("ends not-merged with GitHub's reason when it refuses the merge", async () => {
    pushBranch();
    const result = await go(fakePublisher({}, "At least 1 approving review is required").publisher);
    expect(result).toMatchObject({ outcome: "not-merged", reason: expect.stringContaining("At least 1 approving review is required") });
    expect(records()[0]).toMatchObject({ outcome: "not-merged", reason: expect.stringContaining("approving review") });
  });

  it("shows a live status while it runs, and merged and not-merged records change nothing in the tickets overview or the watch's skip", async () => {
    pushBranch();
    let during: unknown;
    const { publisher } = fakePublisher();
    const spying: Publisher = {
      ...publisher,
      async mergePullRequest(request) {
        during = JSON.parse(readFileSync(join(dir, ".isengard/status.json"), "utf8"));
        return publisher.mergePullRequest(request);
      },
    };
    await go(spying);
    expect(during).toMatchObject({ state: "running", pid: process.pid, current: { ticket: "f/01" } });
    expect(JSON.parse(readFileSync(join(dir, ".isengard/status.json"), "utf8"))).toMatchObject({
      state: "ended",
      finished: [{ ticket: "f/01", outcome: "merged", pullRequest: "https://example.test/pull/7" }],
    });
    const skip = watchSkip(dir, dir, "origin/main");
    const entry = tickets({ cwd: dir }).features.flatMap((f) => f.tickets).find((t) => t.id === "f/01");
    expect(entry).toBeDefined();
    expect(skip({ id: "f/01", path: TICKET } as never)).toBeUndefined();
  });
});

describe("cleanup after a merge", () => {
  /** What the pull request's merge on GitHub does: the base gains a merge commit of the branch. */
  function mergeOnRemote(): string {
    const work = mkdtempSync(join(tmpdir(), "isengard-merge-work-"));
    git(work, "clone", "-q", remote, ".");
    git(work, "config", "user.email", "t@example.com");
    git(work, "config", "user.name", "Test");
    git(work, "merge", "-q", "--no-ff", "-m", "Merge pull request", `origin/${BRANCH}`);
    git(work, "push", "-q", "origin", "main");
    rmSync(work, { recursive: true, force: true });
    return git(dir, "rev-parse", "--verify", `refs/remotes/origin/${BRANCH}`);
  }
  const merging = (publisher: Publisher, whenMerging?: () => void): Publisher => ({
    ...publisher,
    async mergePullRequest(request) {
      await publisher.mergePullRequest(request);
      mergeOnRemote();
      whenMerging?.();
    },
  });
  const remoteHas = () => git(remote, "--git-dir", remote, "branch", "--list", BRANCH) !== "";
  const localHas = () => git(dir, "branch", "--list", BRANCH) !== "";

  it("deletes the branch on both sides and fast-forwards a checked-out clean base", async () => {
    pushBranch();
    const before = git(dir, "rev-parse", "main");
    const result = await go(merging(fakePublisher().publisher));
    expect(result.outcome).toBe("merged");
    expect(remoteHas()).toBe(false);
    expect(localHas()).toBe(false);
    expect(git(dir, "rev-parse", "main")).toBe(git(dir, "rev-parse", "origin/main"));
    expect(git(dir, "rev-parse", "main")).not.toBe(before);
    expect(readFileSync(join(dir, "work.txt"), "utf8")).toBe("work\n");
  });

  it("fast-forwards the base when it is checked out nowhere, and removes a clean Sandcastle worktree", async () => {
    pushBranch();
    const tree = join(dir, ".sandcastle/worktrees/sandcastle-f-01-first");
    mkdirSync(join(dir, ".sandcastle/worktrees"), { recursive: true });
    git(dir, "worktree", "add", "-q", tree, "-b", BRANCH, `origin/${BRANCH}`);
    git(dir, "checkout", "-q", "--detach");
    await go(merging(fakePublisher().publisher));
    expect(git(dir, "rev-parse", "main")).toBe(git(dir, "rev-parse", "origin/main"));
    expect(git(dir, "worktree", "list")).not.toContain("sandcastle-f-01-first");
    expect(localHas()).toBe(false);
  });

  it("leaves a base checked out with changes to tracked files alone, says to pull, and keeps the local branch", async () => {
    pushBranch();
    writeFileSync(join(dir, TICKET), "edited\n");
    const before = git(dir, "rev-parse", "main");
    const lines: string[] = [];
    const result = await go(merging(fakePublisher().publisher), { log: (l) => lines.push(l) });
    expect(result.outcome).toBe("merged");
    expect(git(dir, "rev-parse", "main")).toBe(before);
    expect(lines.join("\n")).toMatch(/pull/);
    expect(localHas()).toBe(true);
    expect(remoteHas()).toBe(false);
  });

  it("leaves a diverged base alone and keeps the local branch", async () => {
    pushBranch();
    writeFileSync(join(dir, "mine.txt"), "mine\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "local only");
    const before = git(dir, "rev-parse", "main");
    const lines: string[] = [];
    await go(merging(fakePublisher().publisher), { log: (l) => lines.push(l) });
    expect(git(dir, "rev-parse", "main")).toBe(before);
    expect(lines.join("\n")).toMatch(/pull/);
    expect(localHas()).toBe(true);
  });

  it("warns for a failing cleanup step and the outcome stays merged", async () => {
    pushBranch();
    const warnings: string[] = [];
    const publisher = merging(fakePublisher().publisher, () => git(dir, "remote", "set-url", "origin", "/nonexistent/remote"));
    const result = await go(publisher, { warn: (l) => warnings.push(l) });
    expect(result.outcome).toBe("merged");
    expect(warnings.join("\n")).toMatch(/could not delete .* on origin/);
    expect(records()[0]).toMatchObject({ outcome: "merged" });
  });

  it("stays merged, with a warning, when the worktree holding the base is gone from disk", async () => {
    pushBranch();
    git(dir, "checkout", "-q", "--detach");
    const gone = mkdtempSync(join(tmpdir(), "isengard-merge-base-"));
    git(dir, "worktree", "add", "-q", gone, "main");
    rmSync(gone, { recursive: true, force: true });
    const warnings: string[] = [];
    const result = await go(merging(fakePublisher().publisher), { warn: (l) => warnings.push(l) });
    expect(result).toEqual({ ticket: "f/01", outcome: "merged", pullRequest: "https://example.test/pull/7" });
    expect(records()[0]).toMatchObject({ outcome: "merged" });
    expect(records()[0]).not.toHaveProperty("reason");
    expect(warnings.join("\n")).toMatch(/could not finish cleaning up/);
  });
});

// Lines shaped like the real `claude -p --output-format stream-json --verbose` output (Claude Code 2.1.330).
const streamLines = (session: string, text: string) => [
  JSON.stringify({ type: "system", subtype: "init", cwd: "/work", session_id: session, model: "claude-opus-5-5", permissionMode: "default" }),
  JSON.stringify({
    type: "assistant",
    message: { role: "assistant", type: "message", content: [{ type: "text", text }], usage: { input_tokens: 1, output_tokens: 1 } },
    parent_tool_use_id: null,
    session_id: session,
  }),
  JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    session_id: session,
    usage: { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 3, cache_creation_input_tokens: 4 },
    result: text,
  }),
];

const RETRO_LESSON = {
  findings: [{ kind: "project-lesson", summary: "Tests run with vitest", detail: "Use npm test.", command: "npx jest", cause: "wrong runner" }],
  failedCommands: [],
};

interface MergerStep {
  /** A shell command run in the worktree; `$BASE` is the commit the prompt names. */
  shell: string;
  fail?: boolean;
}

/** A fake merger: one scripted work step, then one retro step when the session is resumed. */
function fakeMerger(work: MergerStep, retro: { shell?: string; text: string } | null, prompts: string[] = []): (role: string) => AgentProvider {
  let dirCount = 0;
  const scratch = mkdtempSync(join(tmpdir(), "isengard-merge-agent-"));
  return () => ({
    ...claudeCode("opus"),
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
    buildPrintCommand: ({ prompt }) => {
      prompts.push(prompt);
      const base = prompt.match(/Merge the commit `([0-9a-f]{40})`/)?.[1] ?? "";
      const isRetro = prompt.includes("<retro>");
      const step = isRetro ? { shell: retro?.shell ?? "true" } : { shell: work.shell.replaceAll("$BASE", base), fail: work.fail };
      const file = join(scratch, `stream-${dirCount++}`);
      const lines = streamLines(isRetro ? "s-retro" : "s-merge", isRetro ? (retro?.text ?? "") : "merged");
      writeFileSync(file, lines.map((l) => `${l}\n`).join(""));
      const script = `${step.shell}; cat '${file}'${"fail" in step && step.fail ? "; exit 1" : ""}`;
      return { command: `sh -c '${script.replaceAll("'", "'\\''")}'` };
    },
  });
}

const NO_FINDINGS = { text: `<retro>\n${JSON.stringify({ findings: [], failedCommands: [] })}\n</retro>` };
const MERGE = "git merge -q --no-edit $BASE";

/** The base gains a commit on origin (and, unless `onlyRemote`, locally); returns its sha. */
function moveBase(file: string, content: string, message = "base moves") {
  writeFileSync(join(dir, file), content);
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", message);
  git(dir, "push", "-q", "origin", "main");
  return git(dir, "rev-parse", "HEAD");
}

const remoteHead = () => git(remote, "--git-dir", remote, "rev-parse", BRANCH);

describe("isengard merge with the merger", () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "isengard-merge-home-"));
    process.env.ISENGARD_HOME = home;
  });
  afterEach(() => {
    delete process.env.ISENGARD_HOME;
    rmSync(home, { recursive: true, force: true });
  });
  const withAgent = (agent: (role: string) => AgentProvider) => ({ agent, sandbox: noSandbox() });

  it("runs the merger on origin's base commit even when the local base differs, pushes and merges, leaving the base's commits out of the run record", async () => {
    pushBranch();
    const baseCommit = moveBase("base.txt", "base moved\n");
    git(dir, "reset", "-q", "--hard", "HEAD~1");
    const before = remoteHead();
    const prompts: string[] = [];
    const { merges, comments, publisher } = fakePublisher();
    const result = await go(publisher, withAgent(fakeMerger({ shell: MERGE }, NO_FINDINGS, prompts)));
    expect(result.outcome).toBe("merged");
    expect(prompts[0]).toContain(`Merge the commit \`${baseCommit}\``);
    expect(prompts[0]).toContain("# Role: merger");
    expect(prompts[0]).toContain("**What to build:** a");
    expect(merges).toHaveLength(1);
    expect(merges[0].head).not.toBe(before);
    expect(git(dir, "merge-base", "--is-ancestor", baseCommit, merges[0].head)).toBe("");
    expect(comments).toEqual([]);
    const run = records().find((r) => r.kind === "run");
    expect(run).toMatchObject({ role: "merger", roleHash: expect.stringMatching(/^[0-9a-f]{12}$/), outcome: "committed", retro: { outcome: "done" } });
    expect(run.commits).toHaveLength(1);
    expect(run.commits).not.toContain(baseCommit);
    expect(git(dir, "log", "-1", "--format=%P", run.commits[0]).split(" ")).toContain(baseCommit);
    expect(records().at(-1)).toMatchObject({ kind: "ticket", outcome: "merged", startedBy: "merge" });
  });

  it("ends look-again for a resolved conflict: pushed, one comment with the merge message, not merged; a second merge needs no agent", async () => {
    pushBranch();
    moveBase("work.txt", "base version\n");
    const { merges, comments, publisher } = fakePublisher();
    const resolve = `git merge --no-edit $BASE >/dev/null; echo resolved > work.txt; git add work.txt; git commit -q -m 'Merge base

Conflicted files:
- work.txt: kept both ideas'`;
    const result = await go(publisher, withAgent(fakeMerger({ shell: resolve }, NO_FINDINGS)));
    expect(result).toMatchObject({ outcome: "look-again", pullRequest: "https://example.test/pull/7" });
    expect(merges).toEqual([]);
    expect(comments).toHaveLength(1);
    expect(comments[0].body).toContain("Conflicted files:\n- work.txt: kept both ideas");
    expect(comments[0].body).toMatch(/merge once more/);
    expect(remoteHead()).toBe(git(dir, "rev-parse", BRANCH));
    expect(records().at(-1)).toMatchObject({ kind: "ticket", outcome: "look-again" });

    const second = fakePublisher();
    const again = await go(second.publisher, { agent: () => { throw new Error("no agent expected"); } });
    expect(again.outcome).toBe("merged");
    expect(second.merges).toHaveLength(1);
    expect(records().filter((r) => r.kind === "run")).toHaveLength(1);
  });

  it("ends the look-again comment with Isengard's hidden marker", async () => {
    pushBranch();
    moveBase("work.txt", "base version\n");
    const { comments, publisher } = fakePublisher();
    const resolve = "git merge --no-edit $BASE >/dev/null; echo resolved > work.txt; git add work.txt; git commit -q -m 'Merge base'";
    const result = await go(publisher, withAgent(fakeMerger({ shell: resolve }, NO_FINDINGS)));
    expect(result.outcome).toBe("look-again");
    expect(comments).toHaveLength(1);
    expect(comments.map((c) => c.body.endsWith(`\n\n${ISENGARD_MARKER}`))).toEqual([true]);
  });

  it("ends look-again when the agent also changes a file in a clean merge, and lists the later commit", async () => {
    pushBranch();
    moveBase("base.txt", "base moved\n");
    const { merges, comments, publisher } = fakePublisher();
    const result = await go(publisher, withAgent(fakeMerger({ shell: `${MERGE}; echo fix > fix.txt; git add fix.txt; git commit -qm 'Fix the tests'` }, NO_FINDINGS)));
    expect(result.outcome).toBe("look-again");
    expect(merges).toEqual([]);
    expect(comments[0].body).toContain("Other commits in this update:");
    expect(comments[0].body).toContain("Fix the tests");
  });

  it("ends look-again when the retro commits a lesson in a clean merge", async () => {
    pushBranch();
    moveBase("base.txt", "base moved\n");
    const { merges, comments, publisher } = fakePublisher();
    const retro = { shell: "echo lesson > lesson.md; git add lesson.md; git commit -qm 'Add a lesson'", text: `<retro>\n${JSON.stringify(RETRO_LESSON)}\n</retro>` };
    const result = await go(publisher, withAgent(fakeMerger({ shell: MERGE }, retro)));
    expect(result.outcome).toBe("look-again");
    expect(merges).toEqual([]);
    expect(comments).toHaveLength(1);
    expect(comments[0].body).toContain("Add a lesson");
  });

  it("reads the merger's commits when .git/commondir became a directory", async () => {
    pushBranch();
    moveBase("base.txt", "base moved\n");
    await go(fakePublisher().publisher, withAgent(fakeMerger({ shell: `${MERGE}; mkdir "${dir}/.git/commondir"` }, NO_FINDINGS)));
    expect(records()).toContainEqual(expect.objectContaining({ kind: "run", role: "merger", outcome: "committed" }));
    expect(existsSync(join(dir, ".git/commondir"))).toBe(false);
  });

  it("fails the run when the result lacks the base commit, leaving both branches where they were", async () => {
    pushBranch();
    moveBase("base.txt", "base moved\n");
    const before = remoteHead();
    const { merges, comments, publisher } = fakePublisher();
    const result = await go(publisher, withAgent(fakeMerger({ shell: "echo x > x.txt; git add x.txt; git commit -qm 'not a merge'" }, NO_FINDINGS)));
    expect(result).toMatchObject({ outcome: "not-merged", reason: expect.stringContaining("does not contain") });
    expect(remoteHead()).toBe(before);
    expect(git(dir, "rev-parse", BRANCH)).toBe(before);
    expect(merges).toEqual([]);
    expect(comments).toEqual([]);
    expect(git(dir, "worktree", "list")).not.toContain("sandcastle");
  });

  it("pushes nothing and restores the local branch after a failing run, a run that commits nothing, and a stopped run", async () => {
    pushBranch();
    moveBase("base.txt", "base moved\n");
    const before = remoteHead();
    const check = (result: { outcome: string }) => {
      expect(result.outcome).toBe("not-merged");
      expect(remoteHead()).toBe(before);
      expect(git(dir, "rev-parse", BRANCH)).toBe(before);
      expect(git(dir, "worktree", "list")).not.toContain("sandcastle");
    };
    const { merges, publisher } = fakePublisher();
    check(await go(publisher, withAgent(fakeMerger({ shell: `${MERGE}; echo dirty > d.txt`, fail: true }, null))));
    expect(records().filter((r) => r.kind === "run").at(-1)).toMatchObject({ outcome: "failed" });
    check(await go(publisher, withAgent(fakeMerger({ shell: "true" }, NO_FINDINGS))));
    expect(records().filter((r) => r.kind === "run").at(-1)).toMatchObject({ outcome: "no-commits" });
    const stopping = go(publisher, withAgent(fakeMerger({ shell: "sleep 30" }, null)));
    await new Promise((resolve) => setTimeout(resolve, 1500));
    process.emit("SIGINT");
    check(await stopping);
    expect(merges).toEqual([]);
  }, 60_000);

  it("pushes nothing and restores the local branch when stopped during the retro, after the merger committed", async () => {
    pushBranch();
    moveBase("base.txt", "base moved\n");
    const before = remoteHead();
    const { merges, publisher } = fakePublisher();
    const retroStarted = join(home, "retro-started");
    const stopping = go(publisher, withAgent(fakeMerger({ shell: MERGE }, { shell: `touch ${retroStarted}; sleep 30`, text: NO_FINDINGS.text })));
    await vi.waitFor(() => expect(existsSync(retroStarted)).toBe(true), { timeout: 20_000, interval: 50 });
    process.emit("SIGINT");
    expect(await stopping).toMatchObject({ outcome: "not-merged", reason: expect.stringContaining("stopped") });
    expect(merges).toEqual([]);
    expect(remoteHead()).toBe(before);
    expect(git(dir, "rev-parse", BRANCH)).toBe(before);
    expect(git(dir, "worktree", "list")).not.toContain("sandcastle");
  }, 60_000);

  it("merges after the checks pass on the pushed commit", async () => {
    pushBranch();
    moveBase("base.txt", "base moved\n");
    const { merges, publisher, clock, lookup } = githubChecks(() => ({ checks: [passedBuild] }));
    const before = remoteHead();
    const result = await go(publisher, { ...clock, ...withAgent(fakeMerger({ shell: MERGE }, NO_FINDINGS)) });
    expect(result.outcome).toBe("merged");
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(clock.sleep).toHaveBeenCalledWith(15_000, expect.any(AbortSignal));
    expect(merges).toHaveLength(1);
    expect(merges.at(0)?.head).not.toBe(before);
  });

  it.each([
    "Pull request is not mergeable: the merge commit cannot be cleanly created, try again",
    "GraphQL: Head branch was modified. Review and try the merge again. (mergePullRequest)",
  ])("retries the merge while GitHub is still catching up with the push: %s", async (message) => {
    pushBranch();
    moveBase("base.txt", "base moved\n");
    const { merges, publisher } = fakePublisher();
    let attempts = 0;
    const flaky: Publisher = {
      ...publisher,
      async mergePullRequest(request) {
        if (attempts++ === 0) throw new Error(message);
        return publisher.mergePullRequest(request);
      },
    };
    const result = await go(flaky, withAgent(fakeMerger({ shell: MERGE }, NO_FINDINGS)));
    expect(result.outcome).toBe("merged");
    expect(attempts).toBe(2);
    expect(merges).toHaveLength(1);
  });

  it("refuses Git older than 2.38 up front, changing nothing", async () => {
    pushBranch();
    const stubs = mkdtempSync(join(tmpdir(), "isengard-merge-git-"));
    const real = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
    writeFileSync(join(stubs, "git"), `#!/bin/sh\nif [ "$1" = version ]; then echo 'git version 2.30.2'; exit 0; fi\nexec ${real} "$@"\n`, { mode: 0o755 });
    const path = process.env.PATH;
    process.env.PATH = `${stubs}:${path}`;
    try {
      await expect(go(fakePublisher().publisher)).rejects.toThrow(/Git 2\.38 or newer is needed to merge \(this is 2\.30\)/);
    } finally {
      process.env.PATH = path;
      rmSync(stubs, { recursive: true, force: true });
    }
    expect(hasRecords()).toBe(false);
  });
});

const PLAN_BRANCH = "sandcastle/f/plan";
const SPEC = ".scratch/f/spec.md";

/** Publishes the plan branch as the planner would have: the spec at `status` and a ticket file, pushed, no local branch. */
function pushPlan(status = "planned") {
  git(dir, "checkout", "-q", "-b", PLAN_BRANCH);
  writeFileSync(join(dir, SPEC), `# Spec\n\n**Status:** ${status}\n`);
  writeFileSync(join(dir, ".scratch/f/issues/02-second.md"), ticketText("ready-for-agent"));
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "plan");
  git(dir, "push", "-q", "origin", PLAN_BRANCH);
  git(dir, "checkout", "-q", "main");
  git(dir, "branch", "-q", "-D", PLAN_BRANCH);
}

describe("isengard merge with --checked", () => {
  it("refuses a ready-for-human ticket without --checked and changes nothing", async () => {
    pushBranch("ready-for-human");
    const before = remoteHead();
    const { merges, readies, publisher } = fakePublisher({ draft: true });
    await expect(go(publisher)).rejects.toThrow(/ready-for-human.*--checked/);
    expect(merges).toEqual([]);
    expect(readies).toEqual([]);
    expect(remoteHead()).toBe(before);
    expect(hasRecords()).toBe(false);
  });

  it("marks the ticket done on its branch, takes the draft out of draft and merges it", async () => {
    pushBranch("ready-for-human");
    const { merges, readies, publisher } = fakePublisher({ draft: true });
    const seen: string[] = [];
    const result = await go(
      beforeMerge(publisher, () => seen.push(git(remote, "--git-dir", remote, "show", `${BRANCH}:${TICKET}`))),
      { checked: true },
    );
    expect(result.outcome).toBe("merged");
    expect(readies).toEqual([7]);
    expect(seen[0]).toContain("**Status:** done");
    expect(merges).toHaveLength(1);
    expect(merges[0].head).not.toBe(git(dir, "rev-parse", "main"));
  });

  it("takes the pull request out of draft on the next merge when that failed after the ticket was marked done", async () => {
    pushBranch("ready-for-human");
    const first = fakePublisher({ draft: true });
    const failing: Publisher = { ...first.publisher, markPullRequestReady: async () => { throw new Error("HTTP 502"); } };
    const stuck = await go(failing, { checked: true });
    expect(stuck).toMatchObject({ outcome: "not-merged", reason: expect.stringMatching(/out of draft; merge again.*HTTP 502/) });
    expect(first.merges).toEqual([]);
    expect(git(remote, "--git-dir", remote, "show", `${BRANCH}:${TICKET}`)).toContain("**Status:** done");

    const second = fakePublisher({ draft: true });
    expect((await go(second.publisher)).outcome).toBe("merged");
    expect(second.readies).toEqual([7]);
    expect(second.merges).toHaveLength(1);
  });

  it("waits for checks after pushing the ticket's done status", async () => {
    pushBranch("ready-for-human");
    const { merges, readies, publisher, clock, lookup } = githubChecks(() => ({}), { draft: true, checks: [passedBuild] });
    const inspecting = beforeMerge(publisher, () => {
      expect(git(remote, "--git-dir", remote, "show", `${BRANCH}:${TICKET}`)).toContain("**Status:** done");
    });
    expect((await go(inspecting, { ...clock, checked: true })).outcome).toBe("merged");
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(readies).toEqual([7]);
    expect(merges).toHaveLength(1);
  });

  it("ends look-again for a draft whose branch was behind, leaving it ready-for-human, and a second merge with --checked finishes it", async () => {
    pushBranch("ready-for-human");
    moveBase("work.txt", "base version\n");
    const first = fakePublisher({ draft: true });
    const resolve = `git merge --no-edit $BASE >/dev/null; echo resolved > work.txt; git add work.txt; git commit -q -m 'Merge base'`;
    const home = mkdtempSync(join(tmpdir(), "isengard-merge-home-"));
    process.env.ISENGARD_HOME = home;
    try {
      const result = await go(first.publisher, {
        checked: true,
        agent: fakeMerger({ shell: resolve }, NO_FINDINGS),
        sandbox: noSandbox(),
      });
      expect(result.outcome).toBe("look-again");
      expect(first.readies).toEqual([]);
      expect(first.merges).toEqual([]);
      expect(git(remote, "--git-dir", remote, "show", `${BRANCH}:${TICKET}`)).toContain("**Status:** ready-for-human");
      await expect(go(fakePublisher({ draft: true }).publisher)).rejects.toThrow(/--checked/);

      const second = fakePublisher({ draft: true });
      const seen: string[] = [];
      const again = await go(beforeMerge(second.publisher, () => seen.push(git(remote, "--git-dir", remote, "show", `${BRANCH}:${TICKET}`))), { checked: true, agent: () => { throw new Error("no agent expected"); } });
      expect(again.outcome).toBe("merged");
      expect(second.readies).toEqual([7]);
      expect(second.merges).toHaveLength(1);
      expect(seen[0]).toContain("**Status:** done");
    } finally {
      delete process.env.ISENGARD_HOME;
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("isengard merge of a plan", () => {
  const goPlan = (publisher: Publisher, extra: Partial<Parameters<typeof merge>[0]> = {}) =>
    merge({ cwd: dir, ticket: "f/plan", publisher, log: () => {}, warn: () => {}, ...extra });

  it("merges a plan whose spec is planned", async () => {
    pushPlan();
    const { merges, publisher } = fakePublisher();
    const result = await goPlan(publisher);
    expect(result.outcome).toBe("merged");
    expect(merges).toHaveLength(1);
    expect(records().at(-1)).toMatchObject({ kind: "ticket", ticket: "f/plan", branch: PLAN_BRANCH, outcome: "merged" });
  });

  it("refuses a plan whose spec is not planned, with the reason", async () => {
    pushPlan("ready-for-planner");
    const { merges, publisher } = fakePublisher();
    await expect(goPlan(publisher)).rejects.toThrow(/status ready-for-planner .*not planned/);
    expect(merges).toEqual([]);
    expect(hasRecords()).toBe(false);
  });

  it("runs the merger on a plan branch that conflicts with the base", async () => {
    pushPlan();
    moveBase(SPEC, "# Base spec\n");
    writeConfig({ check: [FAILING] });
    const home = mkdtempSync(join(tmpdir(), "isengard-merge-home-"));
    process.env.ISENGARD_HOME = home;
    try {
      const prompts: string[] = [];
      const { merges, publisher } = fakePublisher();
      const resolve = `git merge --no-edit $BASE >/dev/null; printf '# Spec\\n\\n**Status:** planned\\n' > ${SPEC}; git add ${SPEC}; git commit -qm 'Merge base'`;
      const result = await goPlan(publisher, { agent: fakeMerger({ shell: resolve }, NO_FINDINGS, prompts), sandbox: noSandbox() });
      expect(result.outcome).toBe("look-again");
      expect(prompts[0]).toContain("# Role: merger");
      expect(merges).toEqual([]);
      expect(records().find((r) => r.kind === "run")).toMatchObject({ role: "merger", ticket: "f/plan" });
      expect(lastTicketRecord().merge?.check).toBeUndefined();
    } finally {
      delete process.env.ISENGARD_HOME;
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("the merger's Questions", () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "isengard-merge-home-"));
    process.env.ISENGARD_HOME = home;
  });
  afterEach(() => {
    delete process.env.ISENGARD_HOME;
    rmSync(home, { recursive: true, force: true });
  });

  /** A fake merger whose work step depends on the prompt: the first run, the one resumed after an answer, or the retro. */
  function scripted(work: (prompt: string) => string, prompts: string[] = []): (role: string) => AgentProvider {
    const scratch = mkdtempSync(join(tmpdir(), "isengard-merge-agent-"));
    let count = 0;
    return () => ({
      ...claudeCode("opus"),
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
        prompts.push(prompt);
        const retro = prompt.includes("<retro>");
        const base = prompt.match(/Merge the commit `([0-9a-f]{40})`/)?.[1] ?? "";
        const file = join(scratch, `stream-${count++}`);
        writeFileSync(file, streamLines(resumeSession ? "s-resumed" : "s-merge", retro ? NO_FINDINGS.text : "ok").map((l) => `${l}\n`).join(""));
        const shell = retro ? "true" : work(prompt).replaceAll("$BASE", base);
        return { command: `sh -c '${`${shell}; cat '${file}'`.replaceAll("'", "'\\''")}'` };
      },
    });
  }

  const asking = (path: string) =>
    `git merge --no-commit --no-edit $BASE >/dev/null || true; git merge --abort; perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** needs-info/' ${path}; printf '\\n## Questions\\n\\n### Question 1\\n\\n**What:** Which side?\\n' >> ${path}; git add -A; git commit -qm 'Ask question 1'`;
  const finishing = `git merge --no-commit --no-edit $BASE >/dev/null || true; echo resolved > work.txt; git add work.txt; git commit -qm 'Merge base

Conflicted files:
- work.txt: kept both'`;
  const merger = (path: string, prompts?: string[]) =>
    scripted((prompt) => (prompt.includes("A human answered") ? finishing : asking(path)), prompts);
  const options = (agent: (role: string) => AgentProvider, publisher: Publisher) => ({ agent, sandbox: noSandbox(), publisher, log: () => {}, warn: () => {} });

  async function asked(path: string, publisher: Publisher, prompts?: string[]) {
    return go(publisher, { agent: merger(path, prompts), sandbox: noSandbox() });
  }

  it("pushes nothing, leaves the pull request alone, and records asked with the run's agent session", async () => {
    pushBranch();
    moveBase("work.txt", "base version\n");
    const before = remoteHead();
    const { merges, comments, readies, publisher } = fakePublisher();
    const result = await asked(TICKET, publisher);
    expect(result).toMatchObject({ outcome: "asked", question: { number: 1, role: "merger" } });
    expect([merges, comments, readies]).toEqual([[], [], []]);
    expect(remoteHead()).toBe(before);
    expect(git(dir, "show", `${BRANCH}:${TICKET}`)).toContain("**Status:** needs-info");
    expect(records().find((r) => r.kind === "run")).toMatchObject({ role: "merger", outcome: "asked", question: 1, agentSession: "s-merge", retro: { outcome: "skipped" } });
    expect(records().at(-1)).toMatchObject({ kind: "ticket", outcome: "asked", startedBy: "merge", question: { number: 1, role: "merger" } });
    await expect(go(fakePublisher().publisher)).rejects.toThrow(/open Question/);
  });

  it("is resumed by isengard answer as a merge: the merger's session, the earlier status back, look-again, pushed with its comment", async () => {
    pushBranch();
    moveBase("work.txt", "base version\n");
    await asked(TICKET, fakePublisher().publisher);
    const second = fakePublisher();
    const prompts: string[] = [];
    const result = await answer({ cwd: dir, ticket: "f/01", text: "Keep both.", ...options(merger(TICKET, prompts), second.publisher) });
    expect(result.resumed).toBe(true);
    expect(prompts.find((p) => p.includes("A human answered"))).toContain("`done`");
    expect(second.merges).toEqual([]);
    expect(second.comments).toHaveLength(1);
    expect(second.comments[0].body).toContain("Conflicted files:\n- work.txt: kept both");
    expect(remoteHead()).toBe(git(dir, "rev-parse", BRANCH));
    expect(git(remote, "--git-dir", remote, "show", `${BRANCH}:${TICKET}`)).toContain("**Status:** done");
    expect(git(remote, "--git-dir", remote, "show", `${BRANCH}:${TICKET}`)).toContain("Keep both.");
    expect(records().filter((r) => r.kind === "run").at(-1)).toMatchObject({ role: "merger", start: "resumed", outcome: "committed", agentSession: "s-resumed" });
    expect(records().at(-1)).toMatchObject({ kind: "ticket", outcome: "look-again", startedBy: "answer" });
    expect(records().some((r) => r.kind === "run" && r.role === "implementer")).toBe(false);

    const third = fakePublisher();
    const again = await go(third.publisher, { agent: () => { throw new Error("no agent expected"); } });
    expect(again.outcome).toBe("merged");
  });

  it("starts fresh on the primary, saying why, when the provider that asked is no longer listed", async () => {
    pushBranch();
    moveBase("work.txt", "base version\n");
    await asked(TICKET, fakePublisher().publisher);
    const file = join(dir, ".isengard/runs.jsonl");
    writeFileSync(file, readFileSync(file, "utf8").replaceAll('"provider":"claude-code"', '"provider":"antigravity"'));
    const prompts: string[] = [];
    await answer({ cwd: dir, ticket: "f/01", text: "Keep both.", ...options(merger(TICKET, prompts), fakePublisher().publisher) });
    expect(records().filter((r) => r.kind === "run").at(-1)).toMatchObject({
      role: "merger",
      provider: "claude-code",
      start: "fresh",
      startReason: expect.stringMatching(/provider that asked \(antigravity\) is no longer listed/),
    });
  });

  it("still records why it started fresh when that fresh run fails", async () => {
    pushBranch();
    moveBase("work.txt", "base version\n");
    await asked(TICKET, fakePublisher().publisher);
    const file = join(dir, ".isengard/runs.jsonl");
    writeFileSync(file, readFileSync(file, "utf8").replaceAll('"provider":"claude-code"', '"provider":"antigravity"'));
    await answer({ cwd: dir, ticket: "f/01", text: "Keep both.", ...options(scripted(() => "exit 1"), fakePublisher().publisher) }).catch(() => undefined);
    const last = (records() as { kind: string; startReason?: string }[]).filter((r) => r.kind === "run").at(-1);
    expect(last).toMatchObject({ role: "merger", outcome: "failed", start: "fresh" });
    expect(String(last?.startReason)).toMatch(/no longer listed/);
  });

  it("is resumed by isengard run, and never merges even when the result is clean", async () => {
    pushBranch();
    moveBase("base.txt", "base moved\n");
    await asked(TICKET, fakePublisher().publisher);
    await answer({ cwd: dir, ticket: "f/01", text: "Go on.", noResume: true, ...options(merger(TICKET), fakePublisher().publisher) });
    const second = fakePublisher();
    const clean = scripted(() => "git merge --no-edit $BASE >/dev/null");
    const held: (string | undefined)[] = [];
    const log = () => {
      held.push(claimHolder(dir)?.command);
    };
    await run({ cwd: dir, dryRun: false, ...options(clean, second.publisher), log });
    expect(new Set(held)).toEqual(new Set(["run"]));
    expect(claimHolder(dir)).toBeUndefined();
    expect(second.merges).toEqual([]);
    expect(second.comments).toHaveLength(1);
    expect(records().at(-1)).toMatchObject({ kind: "ticket", outcome: "look-again", startedBy: "run" });
    expect(git(remote, "--git-dir", remote, "show", `${BRANCH}:${TICKET}`)).toContain("**Status:** done");
    expect(records().some((r) => r.kind === "run" && r.role === "implementer")).toBe(false);
  });

  it("is resumed by the watch, which keeps its section in the live status", async () => {
    pushBranch();
    moveBase("work.txt", "base version\n");
    await asked(TICKET, fakePublisher().publisher);
    await answer({ cwd: dir, ticket: "f/01", text: "Keep both.", noResume: true, ...options(merger(TICKET), fakePublisher().publisher) });
    const second = fakePublisher();
    let heldAfterMerge: string | undefined;
    const sleep = () => {
      heldAfterMerge = claimHolder(dir)?.command;
      return Promise.resolve();
    };
    await watch({ cwd: dir, maxChecks: 2, sleep, intervalMinutes: 1, ...options(merger(TICKET), second.publisher) });
    expect(heldAfterMerge).toBe("watch");
    expect(second.merges).toEqual([]);
    expect(second.comments).toHaveLength(1);
    expect(records().at(-1)).toMatchObject({ kind: "ticket", outcome: "look-again", startedBy: "watch" });
    expect(git(remote, "--git-dir", remote, "show", `${BRANCH}:${TICKET}`)).toContain("**Status:** done");
  });

  it("is not resumed again by the watch after a failed resume, until a retry", async () => {
    pushBranch();
    moveBase("work.txt", "base version\n");
    await asked(TICKET, fakePublisher().publisher);
    await answer({ cwd: dir, ticket: "f/01", text: "Keep both.", noResume: true, ...options(merger(TICKET), fakePublisher().publisher) });
    const watched = () => records().filter((r) => r.kind === "ticket" && r.startedBy === "watch").map((r) => r.outcome);
    const logs: string[] = [];
    const sleep = async () => {};
    await watch({ cwd: dir, maxChecks: 3, sleep, ...options(scripted(() => "exit 1"), fakePublisher().publisher), log: (l) => logs.push(l) });
    expect(watched()).toEqual(["not-merged"]);
    expect(logs.join("\n")).toContain("needs a human after not-merged; change the ticket or run `isengard retry f/01`");

    retry({ cwd: dir, ticket: "f/01", log: () => {} });
    await watch({ cwd: dir, maxChecks: 1, sleep, ...options(merger(TICKET), fakePublisher().publisher) });
    expect(watched()).toEqual(["not-merged", "look-again"]);
  }, 60_000);

  it("holds back the tickets after it when isengard run is stopped during the resumed merge", async () => {
    pushBranch();
    moveBase("work.txt", "base version\n");
    await asked(TICKET, fakePublisher().publisher);
    await answer({ cwd: dir, ticket: "f/01", text: "Keep both.", noResume: true, ...options(merger(TICKET), fakePublisher().publisher) });
    moveBase(".scratch/f/issues/02-second.md", ticketText("ready-for-agent").replace("01: First", "02: Second"));
    const started = join(home, "started");
    const agent = scripted((prompt) => (prompt.includes("A human answered") ? `touch ${started}; sleep 2; ${finishing}` : "true"));
    const listeners = process.listenerCount("SIGINT");
    const running = run({ cwd: dir, dryRun: false, ...options(agent, fakePublisher().publisher) });
    await vi.waitFor(() => expect(existsSync(started)).toBe(true), { timeout: 20_000, interval: 50 });
    process.emit("SIGINT");
    await running;
    // The first stop lets the merge at work finish, as it does for a ticket.
    expect(records().at(-1)).toMatchObject({ kind: "ticket", ticket: "f/01", outcome: "look-again" });
    expect(records().filter((r) => r.ticket === "f/02")).toEqual([]);
    expect(process.listenerCount("SIGINT")).toBe(listeners);
  }, 60_000);

  it("is resumed for a plan whose merger asked on the spec, restoring the spec's status", async () => {
    moveBase(SPEC, "# Spec\n\n**Status:** ready-for-planner\n");
    pushPlan();
    moveBase(".scratch/f/issues/02-second.md", "the base's own second ticket\n");
    const first = await goPlanWith(fakePublisher().publisher, { agent: merger(SPEC), sandbox: noSandbox() });
    expect(first).toMatchObject({ outcome: "asked", question: { number: 1, role: "merger" } });
    const second = fakePublisher();
    const resumeShell = "git merge --no-edit $BASE >/dev/null; git checkout --ours .scratch/f/issues/02-second.md; git add -A; git commit -qm 'Merge base'";
    const result = await answer({ cwd: dir, ticket: "f", text: "Go on.", ...options(scripted(() => resumeShell), second.publisher) });
    expect(result.resumed).toBe(true);
    expect(second.merges).toEqual([]);
    expect(git(remote, "--git-dir", remote, "show", `${PLAN_BRANCH}:${SPEC}`)).toContain("**Status:** planned");
    expect(records().at(-1)).toMatchObject({ kind: "ticket", ticket: "f/plan", outcome: "look-again", startedBy: "answer" });
  });
});

const goPlanWith = (publisher: Publisher, extra: Partial<Parameters<typeof merge>[0]> = {}) =>
  merge({ cwd: dir, ticket: "f/plan", publisher, log: () => {}, warn: () => {}, ...extra });

const LESSON_RETRO = { text: `<retro>\n${JSON.stringify(RETRO_LESSON)}\n</retro>` };
const COMMITTING_RETRO = { ...LESSON_RETRO, shell: "echo lesson > lesson.md; git add lesson.md; git commit -qm 'Add a lesson'" };
const quiet = (): void => undefined;

describe("the merger's retro with projectLessons", () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "isengard-merge-home-"));
    process.env.ISENGARD_HOME = home;
    pushBranch();
    moveBase("base.txt", "base moved\n");
  });
  afterEach(() => {
    delete process.env.ISENGARD_HOME;
    rmSync(home, { recursive: true, force: true });
  });
  const inbox = (): string => {
    const folder = join(home, "lessons/inbox");
    if (!existsSync(folder)) return "";
    return readdirSync(folder).map((f) => readFileSync(join(folder, f), "utf8")).join("\n");
  };
  const inboxConfig = (): void => {
    mkdirSync(join(dir, ".isengard"), { recursive: true });
    writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify({ projectLessons: "inbox" }));
  };
  const mergeWith = async (retro: { shell?: string; text: string }) => {
    const prompts: string[] = [];
    const warnings: string[] = [];
    const result = await go(fakePublisher().publisher, {
      agent: fakeMerger({ shell: MERGE }, retro, prompts),
      sandbox: noSandbox(),
      log: quiet,
      warn: (line) => warnings.push(line),
    });
    return { result, prompts, warnings };
  };

  it("keeps the default: no extra in the retro prompt, and a lesson on a changed branch stays out of the inbox", async () => {
    const { prompts } = await mergeWith(LESSON_RETRO);
    expect(prompts[1]).not.toContain(INBOX_RETRO_EXTRA);
    expect(inbox()).toBe("");
  });

  it("with inbox, ends the retro prompt with the instruction and sends the lesson to the inbox", async () => {
    inboxConfig();
    const { prompts, warnings, result } = await mergeWith(LESSON_RETRO);
    expect(prompts[1]?.endsWith(INBOX_RETRO_EXTRA)).toBe(true);
    expect(inbox()).toContain("# Tests run with vitest");
    expect(warnings.join("\n")).not.toContain("retro commit");
    expect(result.outcome).toBe("merged");
  });

  it("with inbox, sends the lessons of a retro that commits anyway to the inbox and warns, keeping the commit", async () => {
    inboxConfig();
    const { warnings, result } = await mergeWith(COMMITTING_RETRO);
    expect(inbox()).toContain("# Tests run with vitest");
    const retroCommit = git(dir, "log", "-1", "--format=%H", "--grep=Add a lesson", BRANCH);
    expect(retroCommit).not.toBe("");
    const warning = warnings.find((l) => l.includes("retro commit"));
    expect(warning).toContain(BRANCH);
    expect(warning).toContain(retroCommit.slice(0, 12));
    expect(result.outcome).toBe("look-again");
  });
});

const KEY_LINE = "Start every commit message on this branch with `F: `, retro commits included.";
const keyWarning = (warnings: string[]) => warnings.filter((l) => l.includes("not start with"));

describe("the merger with ticketKey", () => {
  let home: string;
  let baseCommit: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "isengard-merge-home-"));
    process.env.ISENGARD_HOME = home;
    pushBranch();
    baseCommit = moveBase("base.txt", "base moved\n");
  });
  afterEach(() => {
    delete process.env.ISENGARD_HOME;
    rmSync(home, { recursive: true, force: true });
  });
  const mergeWith = async (config: object, shell: string) => {
    mkdirSync(join(dir, ".isengard"), { recursive: true });
    writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify(config));
    const prompts: string[] = [];
    const warnings: string[] = [];
    const result = await go(fakePublisher().publisher, {
      agent: fakeMerger({ shell }, NO_FINDINGS, prompts),
      sandbox: noSandbox(),
      log: quiet,
      warn: (line) => warnings.push(line),
    });
    return { result, prompts, warnings };
  };

  it("asks for the key, and names neither its merge commit nor the base's commits", async () => {
    const { prompts, warnings, result } = await mergeWith({ ticketKey: "f" }, MERGE);
    expect(prompts[0]).toContain(KEY_LINE);
    expect(keyWarning(warnings)).toEqual([]);
    expect(result.outcome).toBe("merged");
    expect(baseCommit).not.toBe("");
  });

  it("warns once about its own commit that misses the key, with the same outcome as without the warning", async () => {
    const extra = `${MERGE} && echo extra > extra.txt && git add -A && git commit -qm 'Tidy up'`;
    const { warnings, result } = await mergeWith({ ticketKey: "f" }, extra);
    const tidy = git(dir, "log", "-1", "--format=%H", "--grep=Tidy up", BRANCH);
    expect(keyWarning(warnings)).toHaveLength(1);
    expect(keyWarning(warnings)[0]).toContain(`${tidy.slice(0, 12)} Tidy up`);
    expect(keyWarning(warnings)[0]).not.toContain(baseCommit.slice(0, 12));
    expect(result.outcome).toBe("look-again");
  });

  it("leaves the prompt and the warnings as they are without ticketKey", async () => {
    const extra = `${MERGE} && echo extra > extra.txt && git add -A && git commit -qm 'Tidy up'`;
    const { prompts, warnings } = await mergeWith({}, extra);
    expect(prompts[0]).not.toContain("Start every commit message");
    expect(keyWarning(warnings)).toEqual([]);
  });
});

/** Options for a command on a project whose primary is Codex, noting for each agent command its provider and who held Codex. */
function onCodex(publisher: Publisher, work: MergerStep, seen: unknown[][] = [], lines: string[] = []) {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify({ providers: [CODEX_ENTRY] }));
  const merger = fakeMerger(work, NO_FINDINGS);
  const note = (line: string): void => {
    lines.push(line);
  };
  return {
    cwd: dir,
    publisher,
    log: note,
    warn: note,
    sandbox: noSandbox(),
    agent: (role: string, settings: { provider: string }): AgentProvider => {
      const agent = merger(role);
      return {
        ...agent,
        name: settings.provider,
        buildPrintCommand: (options) => {
          seen.push([settings.provider, holderNow()]);
          return agent.buildPrintCommand(options);
        },
      };
    },
  };
}

/** Merges f/01 with Codex as the primary provider. */
const mergeOnCodex = (publisher: Publisher, work: MergerStep, seen: unknown[][] = []) =>
  merge({ ...onCodex(publisher, work, seen), ticket: "f/01" });

describe("isengard merge on Codex: the hold", () => {
  let savedHome: string | undefined;
  beforeEach(() => {
    savedHome = useScratchIsengardHome();
  });
  afterEach(() => {
    restoreIsengardHome(savedHome);
  });
  const own = () => ["codex", [dir.split("/").at(-1), "f/01", true]];

  it("runs the merger on Codex when it is primary, holding it through the merger and its retro, then frees it", async () => {
    pushBranch();
    moveBase("base.txt", "base moved\n");
    const seen: unknown[][] = [];
    const result = await mergeOnCodex(fakePublisher().publisher, { shell: MERGE }, seen);
    expect(result.outcome).toBe("merged");
    expect(seen).toEqual([own(), own()]);
    expect(holderNow()).toBeUndefined();
  });

  it("is refused at once while another project holds Codex, starting nothing", async () => {
    pushBranch();
    moveBase("base.txt", "base moved\n");
    const before = remoteHead();
    const seen: unknown[][] = [];
    const other = holdForOtherProject();
    try {
      await expect(mergeOnCodex(fakePublisher().publisher, { shell: MERGE }, seen)).rejects.toThrow(OTHER_REFUSAL);
    } finally {
      other.release();
    }
    expect(seen).toEqual([]);
    expect(hasRecords()).toBe(false);
    expect(remoteHead()).toBe(before);
  });

  it("merges an up-to-date branch, which needs no agent, while another project holds Codex", async () => {
    pushBranch();
    const other = holdForOtherProject();
    try {
      const { merges, publisher } = fakePublisher();
      expect((await mergeOnCodex(publisher, { shell: MERGE })).outcome).toBe("merged");
      expect(merges).toHaveLength(1);
    } finally {
      other.release();
    }
  });

  it("frees Codex when the merger fails, and takes over a crashed holder's hold", async () => {
    pushBranch();
    moveBase("base.txt", "base moved\n");
    const failed = await mergeOnCodex(fakePublisher().publisher, { shell: "true", fail: true });
    expect(failed.outcome).toBe("not-merged");
    expect(holderNow()).toBeUndefined();
    await leaveStaleHold();
    const seen: unknown[][] = [];
    const merged = await mergeOnCodex(fakePublisher().publisher, { shell: MERGE }, seen);
    expect(merged.outcome).toBe("merged");
    expect(seen.at(0)).toEqual(own());
    expect(holderNow()).toBeUndefined();
  });
});

const MERGER_ASKS = `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** needs-info/' ${TICKET}; printf '\\n## Questions\\n\\n### Question 1\\n\\n**What:** Which side?\\n' >> ${TICKET}; git add -A; git commit -qm 'Ask question 1'`;

describe("resuming a merger's Question on Codex: the hold", () => {
  let savedHome: string | undefined;
  beforeEach(async () => {
    savedHome = useScratchIsengardHome();
    pushBranch();
    moveBase("base.txt", "base moved\n");
    expect((await mergeOnCodex(fakePublisher().publisher, { shell: MERGER_ASKS })).outcome).toBe("asked");
  });
  afterEach(() => {
    restoreIsengardHome(savedHome);
  });
  const own = () => ["codex", [dir.split("/").at(-1), "f/01", true]];
  const resuming = (seen: unknown[][], lines: string[] = []) =>
    onCodex(fakePublisher().publisher, { shell: MERGE }, seen, lines);
  const answered = () => answer({ ...resuming([]), ticket: "f/01", text: "Keep both.", noResume: true });

  it("is handed from the answer to the merge, which doesn't refuse itself", async () => {
    const seen: unknown[][] = [];
    const result = await answer({ ...resuming(seen), ticket: "f/01", text: "Keep both." });
    expect(result.resumed).toBe(true);
    expect(seen).toEqual([own(), own()]);
    expect(records().at(-1)).toMatchObject({ kind: "ticket", outcome: "look-again", startedBy: "answer" });
    expect(holderNow()).toBeUndefined();
  });

  it("refuses the named ticket and skips it in a session while another project holds Codex, then resumes it", async () => {
    await answered();
    const seen: unknown[][] = [];
    const lines: string[] = [];
    const other = holdForOtherProject();
    try {
      await expect(run({ ...resuming(seen), dryRun: false, ticket: "f/01" })).rejects.toThrow(OTHER_REFUSAL);
      const session = await run({ ...resuming(seen, lines), dryRun: false });
      expect(session.skipped.map((s) => [s.ticket.id, s.reason])).toEqual([["f/01", OTHER_REFUSAL]]);
    } finally {
      other.release();
    }
    expect(seen).toEqual([]);
    expect(lines).toContain(`Skipping ${TICKET}: ${OTHER_REFUSAL}`);
    expect(lines.join("\n")).not.toContain("failed");
    await run({ ...resuming(seen), dryRun: false });
    expect(seen).toEqual([own(), own()]);
    expect(holderNow()).toBeUndefined();
  });

  it("is skipped by a watch without using up its daily cap, and tried again at the next check", async () => {
    await answered();
    moveBase(".scratch/f/issues/02-second.md", ticketText("ready-for-agent").replace("01: First", "02: Second"));
    const seen: unknown[][] = [];
    const lines: string[] = [];
    const other = holdForOtherProject();
    const firstCheck: string[] = [];
    const sleep = (): Promise<void> => {
      firstCheck.push(...lines);
      other.release();
      return Promise.resolve();
    };
    await watch({ ...resuming(seen, lines), maxChecks: 2, maxTicketsPerDay: 1, sleep });
    expect(firstCheck).toContain(`Skipping ${TICKET}: ${OTHER_REFUSAL}`);
    expect(firstCheck).toContain(`Skipping .scratch/f/issues/02-second.md: ${OTHER_REFUSAL}`);
    expect(firstCheck.join("\n")).not.toContain("daily cap");
    expect(seen).toEqual([own(), own()]);
    expect(records().at(-1)).toMatchObject({ kind: "ticket", ticket: "f/01", startedBy: "watch" });
  });
});

interface LoggedRecord {
  kind?: string;
}
const loggedRecords = (): LoggedRecord[] =>
  readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as LoggedRecord);
const NO_AGENT = (): AgentProvider => {
  throw new Error("no agent expected");
};
const REFUSING = (): string => "the provider can't run here";
const QUOTA_NOW = (): Date => new Date("2026-12-24T12:00:00.000Z");
const LOW_QUOTA = (provider: string): ProviderQuota => ({
  provider,
  limits: [{ label: "5-hour", remaining: 0.01, resetsAt: "2026-12-24T18:00:00.000Z", readAt: "2026-12-24T11:59:00.000Z" }],
});
const goPlanGit = (publisher: Publisher, extra: Partial<Parameters<typeof merge>[0]> = {}) =>
  merge({ cwd: dir, ticket: "f/plan", publisher, log: quiet, warn: quiet, agent: NO_AGENT, ...extra });
const remotePlanHead = () => git(remote, "--git-dir", remote, "rev-parse", PLAN_BRANCH);
const writeConfig = (config: object) => {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify(config));
};
const useScratchHome = () => {
  const home = mkdtempSync(join(tmpdir(), "isengard-merge-home-"));
  process.env.ISENGARD_HOME = home;
  return () => {
    delete process.env.ISENGARD_HOME;
    rmSync(home, { recursive: true, force: true });
  };
};

describe("isengard merge of a behind plan, with Git", () => {
  let restoreHome: () => void;
  let baseCommit: string;
  beforeEach(() => {
    restoreHome = useScratchHome();
    pushPlan();
    baseCommit = moveBase("base.txt", "base moved\n");
  });
  afterEach(() => {
    restoreHome();
  });

  it("pushes Git's own merge, with both parents and its message, and merges it with no agent", async () => {
    const before = remotePlanHead();
    const { merges, comments, publisher } = fakePublisher();
    const result = await goPlanGit(publisher);
    expect(result.outcome).toBe("merged");
    const pushed = merges.at(0)?.head ?? "";
    expect(git(dir, "log", "-1", "--format=%P", pushed)).toBe(`${before} ${baseCommit}`);
    expect(git(dir, "rev-parse", `${pushed}^{tree}`)).toBe(git(dir, "merge-tree", "--write-tree", before, baseCommit));
    expect(git(dir, "log", "-1", "--format=%B", pushed)).toBe(`Merge main into ${PLAN_BRANCH}`);
    expect(comments).toEqual([]);
    expect(loggedRecords().filter((r) => r.kind === "run")).toEqual([]);
    expect(loggedRecords().at(-1)).toMatchObject({ kind: "ticket", ticket: "f/plan", outcome: "merged" });
  });

  it("starts the merge commit's message with the ticket key when the project sets one", async () => {
    writeConfig({ ticketKey: "f" });
    const { merges, publisher } = fakePublisher();
    expect((await goPlanGit(publisher)).outcome).toBe("merged");
    expect(git(dir, "log", "-1", "--format=%B", merges.at(0)?.head ?? "")).toBe(`F: Merge main into ${PLAN_BRANCH}`);
  });

  it("merges when the primary provider can't run and the quota is low, writing no run record", async () => {
    const { merges, publisher } = fakePublisher();
    const result = await goPlanGit(publisher, { providerRefusal: REFUSING, readQuota: LOW_QUOTA, now: QUOTA_NOW });
    expect(result.outcome).toBe("merged");
    expect(merges).toHaveLength(1);
    expect(loggedRecords().filter((r) => r.kind === "run")).toEqual([]);
  });

  it("ends not-merged when the push is rejected, with the local branch where it was", async () => {
    const before = remotePlanHead();
    writeFileSync(join(remote, "hooks/pre-receive"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const { merges, publisher } = fakePublisher();
    const result = await goPlanGit(publisher);
    expect(result).toMatchObject({ outcome: "not-merged" });
    expect(result.reason).toMatch(/Pushing sandcastle\/f\/plan was rejected/);
    expect(merges).toEqual([]);
    expect(remotePlanHead()).toBe(before);
    expect(git(dir, "rev-parse", `refs/heads/${PLAN_BRANCH}`)).toBe(before);
    expect(loggedRecords().at(-1)).toMatchObject({ kind: "ticket", outcome: "not-merged" });
  });

  it("does not print the line about check", async () => {
    const lines: string[] = [];
    await goPlanGit(fakePublisher().publisher, { log: (line) => lines.push(line) });
    expect(lines.join("\n")).not.toContain("`check`");
  });
});

describe("isengard merge of an up-to-date branch", () => {
  it("merges with no agent even when the provider can't run and the quota is low", async () => {
    pushBranch();
    const { merges, publisher } = fakePublisher();
    const result = await go(publisher, { agent: NO_AGENT, providerRefusal: REFUSING, readQuota: LOW_QUOTA, now: QUOTA_NOW });
    expect(result.outcome).toBe("merged");
    expect(merges).toHaveLength(1);
    expect(loggedRecords().filter((r) => r.kind === "run")).toEqual([]);
  });
});

/** Each way into the merger: a conflicting ticket, a behind ticket, and a plan that conflicts. */
const MERGER_ROUTES: [string, () => void, string][] = [
  ["a conflicting ticket", () => (pushBranch(), moveBase("work.txt", "base version\n")), "f/01"],
  ["a behind ticket with no check", () => (pushBranch(), moveBase("base.txt", "base moved\n")), "f/01"],
  ["a plan that conflicts", () => (pushPlan(), moveBase(SPEC, "# Base spec\n")), "f/plan"],
];

describe("isengard merge refuses up front a merge that needs the merger", () => {
  let restoreHome: () => void;
  beforeEach(() => {
    restoreHome = useScratchHome();
  });
  afterEach(() => {
    restoreHome();
  });
  const goRefused = (ticket: string, extra: Partial<Parameters<typeof merge>[0]>) =>
    merge({ cwd: dir, ticket, publisher: fakePublisher().publisher, log: quiet, warn: quiet, agent: NO_AGENT, ...extra });

  it.each(MERGER_ROUTES)("refuses %s when the provider can't run, with no record", async (_, setUp, ticket) => {
    setUp();
    await expect(goRefused(ticket, { providerRefusal: REFUSING })).rejects.toThrow(/can't run here/);
    expect(hasRecords()).toBe(false);
  });

  it.each(MERGER_ROUTES)("refuses %s when the quota is low, with no record", async (_, setUp, ticket) => {
    setUp();
    await expect(goRefused(ticket, { readQuota: LOW_QUOTA, now: QUOTA_NOW })).rejects.toThrow(/at 1% \(minimum 10%\)/);
    expect(hasRecords()).toBe(false);
  });

  it("runs the merger with a low quota and --ignore-quota", async () => {
    pushBranch();
    moveBase("base.txt", "base moved\n");
    const result = await go(fakePublisher().publisher, {
      agent: fakeMerger({ shell: MERGE }, NO_FINDINGS),
      sandbox: noSandbox(),
      readQuota: LOW_QUOTA,
      now: QUOTA_NOW,
      ignoreQuota: true,
    });
    expect(result.outcome).toBe("merged");
    expect(loggedRecords().find((r) => r.kind === "run")).toMatchObject({ role: "merger" });
  });
});

describe("isengard merge refuses up front an answered Question of the merger", () => {
  let restoreHome: () => void;
  beforeEach(async () => {
    restoreHome = useScratchHome();
    pushBranch();
    moveBase("base.txt", "base moved\n");
    const options = { agent: fakeMerger({ shell: MERGER_ASKS }, NO_FINDINGS), sandbox: noSandbox() };
    expect((await go(fakePublisher().publisher, options)).outcome).toBe("asked");
    await answer({ cwd: dir, ticket: "f/01", text: "Go on.", noResume: true, log: quiet });
  });
  afterEach(() => {
    restoreHome();
  });
  const recordCount = () => loggedRecords().length;

  it("when the provider can't run, adding no record", async () => {
    const count = recordCount();
    await expect(go(fakePublisher().publisher, { agent: NO_AGENT, providerRefusal: REFUSING })).rejects.toThrow(/can't run here/);
    expect(recordCount()).toBe(count);
  });

  it("when the quota is low, adding no record", async () => {
    const count = recordCount();
    const extra = { agent: NO_AGENT, readQuota: LOW_QUOTA, now: QUOTA_NOW };
    await expect(go(fakePublisher().publisher, extra)).rejects.toThrow(/at 1% \(minimum 10%\)/);
    expect(recordCount()).toBe(count);
  });
});

describe("the line about check", () => {
  let restoreHome: () => void;
  beforeEach(() => {
    restoreHome = useScratchHome();
  });
  afterEach(() => {
    restoreHome();
  });
  const linesOf = async () => {
    const lines: string[] = [];
    const result = await go(fakePublisher().publisher, {
      agent: fakeMerger({ shell: MERGE }, NO_FINDINGS),
      sandbox: noSandbox(),
      log: (line) => lines.push(line),
    });
    expect(result.outcome).toBe("merged");
    return lines;
  };
  const CHECK_LINE = "Setting `check` in `.isengard/config.json` lets Isengard merge a branch that is behind without an agent.";

  it("is printed for a behind ticket in a project with no check, which still runs the merger", async () => {
    pushBranch();
    moveBase("base.txt", "base moved\n");
    expect(await linesOf()).toContain(CHECK_LINE);
    expect(loggedRecords().find((r) => r.kind === "run")).toMatchObject({ role: "merger" });
  });

  it("is not printed when the project sets check, and Isengard checks the update with no agent", async () => {
    pushBranch();
    moveBase("base.txt", "base moved\n");
    writeConfig({ check: ["true"] });
    expect(await linesOf()).not.toContain(CHECK_LINE);
    expect(loggedRecords().filter((r) => r.kind === "run")).toEqual([]);
  });

  it("is not printed for an up-to-date ticket", async () => {
    pushBranch();
    expect(await linesOf()).not.toContain(CHECK_LINE);
  });
});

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
  merge?: { agent: boolean; check?: CheckedRecord; baseCheck?: CheckedRecord };
}
const lastTicketRecord = (): CheckedTicketRecord => {
  const all = readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8").trim().split("\n");
  const last = all.map((l) => JSON.parse(l) as CheckedTicketRecord).filter((r) => r.kind === "ticket").at(-1);
  if (!last) throw new Error("no ticket record");
  return last;
};
const runRecords = () => loggedRecords().filter((r) => r.kind === "run");
const sandcastleWorktrees = () => git(dir, "worktree", "list", "--porcelain").split("\n").filter((l) => l.includes(".sandcastle/worktrees"));
const localHead = () => git(dir, "rev-parse", `refs/heads/${BRANCH}`);
/** A merge that may start no agent, with a provider that can't run and a low quota. */
const goChecked = (publisher: Publisher, extra: Partial<Parameters<typeof merge>[0]> = {}) =>
  go(publisher, { agent: NO_AGENT, sandbox: noSandbox(), providerRefusal: REFUSING, readQuota: LOW_QUOTA, now: QUOTA_NOW, log: quiet, warn: quiet, ...extra });
const CHECK_WRITES = ["echo junk > check-wrote.txt", "echo c > check-committed.txt && git add check-committed.txt && git commit -qm 'check commits'"];
const FAILING = "printf 'fail%s' -secret; exit 1";

describe("isengard merge of a behind ticket with check, with no agent", () => {
  let restoreHome: () => void;
  let before: string;
  let baseCommit: string;
  beforeEach(() => {
    restoreHome = useScratchHome();
    pushBranch();
    before = remoteHead();
    baseCommit = moveBase("base.txt", "base moved\n");
  });
  afterEach(() => {
    restoreHome();
  });

  it("checks Git's own merge and pushes that commit, without what the check wrote or committed", async () => {
    writeConfig({ check: [...CHECK_WRITES, "test -f base.txt"] });
    const { merges, comments, publisher } = fakePublisher();
    let onOrigin = "";
    const result = await goChecked(beforeMerge(publisher, () => (onOrigin = remoteHead())));
    expect(result.outcome).toBe("merged");
    const pushed = merges.at(0)?.head ?? "";
    expect(git(dir, "log", "-1", "--format=%P", pushed)).toBe(`${before} ${baseCommit}`);
    expect(git(dir, "rev-parse", `${pushed}^{tree}`)).toBe(git(dir, "merge-tree", "--write-tree", before, baseCommit));
    expect(onOrigin).toBe(pushed);
    expect(git(dir, "ls-tree", "-r", "--name-only", pushed)).not.toMatch(/check-(wrote|committed)/);
    expect(comments).toEqual([]);
    expect(runRecords()).toEqual([]);
    expect(lastTicketRecord()).toMatchObject({ outcome: "merged", merge: { agent: false, check: { outcome: "passed" } } });
    expect(sandcastleWorktrees()).toEqual([]);
  });

  it("pushes nothing when the check fails on the base too, starts no agent and keeps the output in the record only", async () => {
    writeConfig({ check: [...CHECK_WRITES, FAILING, "true"] });
    const { merges, publisher } = fakePublisher();
    const result = await goChecked(publisher);
    expect(result.outcome).toBe("not-merged");
    expect(merges).toEqual([]);
    expect(remoteHead()).toBe(before);
    expect(localHead()).toBe(before);
    expect(runRecords()).toEqual([]);
    const record = lastTicketRecord();
    expect(record).toMatchObject({ outcome: "not-merged", merge: { agent: false, check: { outcome: "failed" }, baseCheck: { outcome: "failed" } } });
    const commands = record.merge?.check?.attempts.at(0)?.commands ?? [];
    expect(commands.map((c) => c.command)).toEqual([...CHECK_WRITES, FAILING, "true"]);
    expect(commands.find((c) => c.command === FAILING)?.output).toContain("fail-secret");
    for (const reason of [result.reason, record.reason]) {
      expect(reason).toMatch(/base itself is broken/);
      expect(reason).toContain(`\`${FAILING}\``);
      expect(reason).toContain(".isengard/runs.jsonl");
      expect(reason).not.toContain("fail-secret");
    }
  });

  it("is not blocked by anything a failed check left behind", async () => {
    writeConfig({ check: [...CHECK_WRITES, FAILING] });
    expect((await goChecked(fakePublisher().publisher)).outcome).toBe("not-merged");
    expect(sandcastleWorktrees()).toEqual([]);
    writeConfig({ check: ["test ! -e check-wrote.txt", "test ! -e check-committed.txt"] });
    const { merges, publisher } = fakePublisher();
    expect((await goChecked(publisher)).outcome).toBe("merged");
    expect(git(dir, "log", "-1", "--format=%P", merges.at(0)?.head ?? "")).toBe(`${before} ${baseCommit}`);
  });
});

describe("isengard merge with check, when the check can't finish", () => {
  let restoreHome: () => void;
  let before: string;
  beforeEach(() => {
    restoreHome = useScratchHome();
    pushBranch();
    before = remoteHead();
    moveBase("base.txt", "base moved\n");
  });
  afterEach(() => {
    restoreHome();
  });

  it("ends not-merged with the reason when setup fails, starting no agent", async () => {
    writeConfig({ check: ["true"], setup: ["exit 3"] });
    const { merges, publisher } = fakePublisher();
    const result = await goChecked(publisher);
    expect(result.outcome).toBe("not-merged");
    expect(result.reason).toMatch(/sandbox could not start.*exit 3/);
    expect(merges).toEqual([]);
    expect(remoteHead()).toBe(before);
    expect(localHead()).toBe(before);
    expect(runRecords()).toEqual([]);
    expect(lastTicketRecord()).not.toHaveProperty("merge");
  });

  it("ends not-merged when stopped during the check, with the local branch back where it was", async () => {
    writeConfig({ check: ["true"] });
    const controller = new AbortController();
    const log = (line: string): void => {
      if (line.startsWith("Running check")) controller.abort();
    };
    const { merges, publisher } = fakePublisher();
    const result = await goChecked(publisher, { log, signal: controller.signal });
    expect(result).toMatchObject({ outcome: "not-merged" });
    expect(result.reason).toMatch(/stopped during the check/);
    expect(merges).toEqual([]);
    expect(remoteHead()).toBe(before);
    expect(localHead()).toBe(before);
    expect(sandcastleWorktrees()).toEqual([]);
  });

  it("runs no check for a ticket that is up to date", async () => {
    git(dir, "reset", "-q", "--hard", "HEAD~1");
    git(dir, "push", "-q", "--force", "origin", "main");
    writeConfig({ check: ["exit 1"] });
    const result = await goChecked(fakePublisher().publisher);
    expect(result.outcome).toBe("merged");
    expect(lastTicketRecord()).not.toHaveProperty("merge");
  });
});

/** Fails only on the merge of the branch (work.txt) and the base (base.txt), until fixed.txt is committed. */
const BROKEN_BY_MERGE = "test ! -f base.txt || test ! -f work.txt || test -f fixed.txt || { printf 'broke%s' -here; exit 1; }";
/** Passes on the branch and its merge, fails on the base alone. */
const FAILS_ON_BASE_ONLY = "test -f work.txt";
const FIX_CHECK = "echo ok > fixed.txt; git add fixed.txt; git commit -qm 'Fix the check'";
const baseCheckBranches = () => git(dir, "for-each-ref", "--format=%(refname)", "refs/heads/isengard");
/** A merge whose merger fixes the check with `shell`; its prompts are kept in `prompts`. */
const goFixing = (publisher: Publisher, shell: string, prompts: string[] = [], extra: Partial<Parameters<typeof merge>[0]> = {}) =>
  go(publisher, { agent: fakeMerger({ shell }, NO_FINDINGS, prompts), sandbox: noSandbox(), log: quiet, warn: quiet, ...extra });
const mergerRuns = () => loggedRecords().filter((r) => r.kind === "run");

const RESOLVE_CONFLICT = `${MERGE}; echo resolved > work.txt; git add work.txt; git commit -qm 'Resolve work.txt'`;
const FAILS_ON_RESOLUTION = "test \"$(cat work.txt)\" != resolved || test -f fixed.txt || { printf 'resolution%s' -failed; exit 1; }";

describe("the merger's Questions when a ticket has a check", () => {
  let restoreHome: () => void;
  beforeEach(() => {
    restoreHome = useScratchHome();
    pushBranch();
  });
  afterEach(() => {
    restoreHome();
  });

  it("keeps the clean merge and the Question local and leaves the pull request untouched", async () => {
    writeConfig({ check: [BROKEN_BY_MERGE] });
    const before = remoteHead();
    const base = moveBase("base.txt", "base moved\n");
    const { publisher, merges, comments, readies } = fakePublisher();
    expect(await goFixing(publisher, MERGER_ASKS)).toMatchObject({ outcome: "asked" });
    expect(git(dir, "show", "-s", "--format=%P", `${BRANCH}^`)).toBe(`${before} ${base}`);
    expect(git(dir, "show", `${BRANCH}:${TICKET}`)).toContain("Which side?");
    expect(remoteHead()).toBe(before);
    expect([merges, comments, readies]).toEqual([[], [], []]);
    expect(lastTicketRecord()).toMatchObject({ outcome: "asked", merge: { check: { outcome: "failed" } } });
  });

  it("resumes a failed check on top of the local merge and includes the latest base", async () => {
    writeConfig({ check: [BROKEN_BY_MERGE] });
    moveBase("base.txt", "base moved\n");
    expect((await goFixing(fakePublisher().publisher, MERGER_ASKS)).outcome).toBe("asked");
    const originalMerge = git(dir, "rev-parse", `${BRANCH}^`);
    const latest = moveBase("later.txt", "base moved again\n");
    const { publisher, merges, comments } = fakePublisher();
    const prompts: string[] = [];
    await answerWithMerger(publisher, `${MERGE}; ${FIX_CHECK}`, prompts);
    expect(prompts.at(0)).toContain(BROKEN_BY_MERGE);
    expect(prompts.at(0)).toContain("already committed");
    expect(git(dir, "merge-base", "--is-ancestor", originalMerge, remoteHead())).toBe("");
    expect(git(dir, "merge-base", "--is-ancestor", latest, remoteHead())).toBe("");
    expect(lastTicketRecord()).toMatchObject({ outcome: "look-again", merge: { check: { outcome: "passed" } } });
    expect(merges).toEqual([]);
    expect(comments.at(0)?.body).toContain("Fix the check");
  });

  it("checks a resumed conflict resolution after restoring the ticket status", async () => {
    moveBase("work.txt", "base version\n");
    writeConfig({ check: ["grep -qx resolved work.txt", `grep -Fx '**Status:** done' ${TICKET}`] });
    const { publisher, merges, comments } = fakePublisher();
    expect((await goFixing(publisher, `${MERGE}; git merge --abort; ${MERGER_ASKS}`)).outcome).toBe("asked");
    await answerWithMerger(publisher, RESOLVE_CONFLICT);
    expect(lastTicketRecord()).toMatchObject({ outcome: "look-again", merge: { check: { outcome: "passed" } } });
    expect(merges).toEqual([]);
    expect(comments).toHaveLength(1);
  });

  it("keeps the Question and answer local when the resumed merge fails its check", async () => {
    const before = remoteHead();
    moveBase("work.txt", "base version\n");
    writeConfig({ check: [FAILING] });
    const { publisher, merges, comments } = fakePublisher();
    expect((await goFixing(publisher, `${MERGE}; git merge --abort; ${MERGER_ASKS}`)).outcome).toBe("asked");
    const answered = await answerWithMerger(publisher, RESOLVE_CONFLICT);
    expect(localHead()).toBe(answered.commit);
    expect(git(dir, "show", `${BRANCH}:${TICKET}`)).toContain("Go on.");
    expect(remoteHead()).toBe(before);
    expect([merges, comments]).toEqual([[], []]);
    expect(lastTicketRecord()).toMatchObject({ outcome: "not-merged", merge: { baseCheck: { outcome: "failed" } } });
    expect(lastTicketRecord().reason).toContain("base itself is broken");
    expect(mergerRuns()).toHaveLength(2);
  });
});

function answerWithMerger(publisher: Publisher, shell: string, prompts: string[] = []) {
  return answer({
    cwd: dir, ticket: "f/01", text: "Go on.", publisher, sandbox: noSandbox(),
    agent: fakeMerger({ shell }, NO_FINDINGS, prompts), log: quiet, warn: quiet,
  });
}

it("keeps a follow-up Question local after the resumed merger includes the latest base", async () => {
  const restoreHome = useScratchHome();
  try {
    pushBranch();
    writeConfig({ check: [BROKEN_BY_MERGE] });
    const before = remoteHead();
    moveBase("base.txt", "base moved\n");
    const { publisher, merges, comments, readies } = fakePublisher();
    expect((await goFixing(publisher, MERGER_ASKS)).outcome).toBe("asked");
    const latest = moveBase("later.txt", "base moved again\n");
    const askAgain = MERGER_ASKS.replaceAll("Question 1", "Question 2").replace("Which side?", "What about the new change?");
    const answered = await answerWithMerger(publisher, `${MERGE}; ${askAgain}`);
    expect(lastTicketRecord()).toMatchObject({ outcome: "asked", question: { number: 2 } });
    expect(git(dir, "show", "-s", "--format=%P", `${BRANCH}^`)).toBe(`${answered.commit} ${latest}`);
    expect(remoteHead()).toBe(before);
    expect([merges, comments, readies]).toEqual([[], [], []]);
  } finally {
    restoreHome();
  }
});

it("refuses an edited Question number after an answer on a conflict", async () => {
  const restoreHome = useScratchHome();
  try {
    pushBranch();
    moveBase("work.txt", "base version\n");
    const { publisher } = fakePublisher();
    expect((await goFixing(publisher, `${MERGE}; git merge --abort; ${MERGER_ASKS}`)).outcome).toBe("asked");
    await answer({ cwd: dir, ticket: "f/01", text: "Go on.", noResume: true, log: quiet });
    git(dir, "checkout", "-q", BRANCH);
    const file = join(dir, TICKET);
    writeFileSync(file, readFileSync(file, "utf8").replace("### Question 1", "### Question 2"));
    git(dir, "commit", "-qam", "Change Question number");
    git(dir, "checkout", "-q", "main");
    await expect(go(publisher, { agent: NO_AGENT })).rejects.toThrow(/has commits that origin's doesn't/);
  } finally {
    restoreHome();
  }
});

describe("resuming the Question from a conflict's check fix-up", () => {
  let restoreHome: () => void;
  beforeEach(() => {
    restoreHome = useScratchHome();
    pushBranch();
    moveBase("work.txt", "base version\n");
    writeConfig({ check: [FAILS_ON_RESOLUTION] });
  });
  afterEach(() => {
    restoreHome();
  });

  it("keeps the resolution local while asking, then checks the fix after the answer", async () => {
    const before = remoteHead();
    const { publisher, merges, comments } = fakePublisher();
    const first = await goFixing(publisher, RESOLVE_CONFLICT, [], { agent: conflictMerger(MERGER_ASKS) });
    expect(first.outcome).toBe("asked");
    expect(remoteHead()).toBe(before);
    expect(comments).toEqual([]);
    expect(git(dir, "show", `${BRANCH}^:work.txt`)).toBe("resolved");
    const prompts: string[] = [];
    await answerWithMerger(publisher, FIX_CHECK, prompts);
    expect(prompts.at(0)).toContain(FAILS_ON_RESOLUTION);
    expect(lastTicketRecord()).toMatchObject({ outcome: "look-again", merge: { check: { outcome: "passed" } } });
    expect(merges).toEqual([]);
    expect(comments).toHaveLength(1);
  });

  it("refuses an extra local commit even when the merger's Question was answered", async () => {
    const { publisher } = fakePublisher();
    const first = await goFixing(publisher, RESOLVE_CONFLICT, [], { agent: conflictMerger(MERGER_ASKS) });
    expect(first.outcome).toBe("asked");
    await answer({ cwd: dir, ticket: "f/01", text: "Go on.", noResume: true, log: quiet });
    git(dir, "checkout", "-q", BRANCH);
    git(dir, "commit", "--allow-empty", "-qm", "extra local commit");
    git(dir, "checkout", "-q", "main");
    await expect(go(publisher, { agent: NO_AGENT })).rejects.toThrow(/has commits that origin's doesn't/);
  });

  it("refuses a local commit that replaces the recorded answer", async () => {
    const { publisher } = fakePublisher();
    const first = await goFixing(publisher, RESOLVE_CONFLICT, [], { agent: conflictMerger(MERGER_ASKS) });
    expect(first.outcome).toBe("asked");
    await answer({ cwd: dir, ticket: "f/01", text: "Go on.", noResume: true, log: quiet });
    git(dir, "checkout", "-q", BRANCH);
    git(dir, "commit", "--amend", "-qm", "Replace the answer commit");
    git(dir, "checkout", "-q", "main");
    await expect(go(publisher, { agent: NO_AGENT })).rejects.toThrow(/has commits that origin's doesn't/);
  });
});

describe("resuming a failed check without a new base commit", () => {
  let restoreHome: () => void;
  let before: string;
  beforeEach(async () => {
    restoreHome = useScratchHome();
    pushBranch();
    before = remoteHead();
    moveBase("base.txt", "base moved\n");
    writeConfig({ check: [BROKEN_BY_MERGE] });
    expect((await goFixing(fakePublisher().publisher, MERGER_ASKS)).outcome).toBe("asked");
  });
  afterEach(() => {
    restoreHome();
  });

  it("reports the failed check and keeps the answer without another fix-up", async () => {
    const { publisher, merges, comments } = fakePublisher();
    const prompts: string[] = [];
    const answered = await answerWithMerger(publisher, "true", prompts);
    expect(prompts.at(0)).toContain("The latest base commit is already included.");
    expect(lastTicketRecord()).toMatchObject({
      outcome: "not-merged",
      merge: { check: { outcome: "failed" }, baseCheck: { outcome: "passed" } },
    });
    expect(lastTicketRecord().reason).toContain(BROKEN_BY_MERGE);
    expect(localHead()).toBe(answered.commit);
    expect(remoteHead()).toBe(before);
    expect([merges, comments]).toEqual([[], []]);
    expect(mergerRuns()).toHaveLength(2);
  });

  it("restores the answer if the resumed check's setup fails", async () => {
    writeConfig({ check: [BROKEN_BY_MERGE], setup: ["test ! -f fixed.txt"] });
    const { publisher, merges, comments } = fakePublisher();
    const answered = await answerWithMerger(publisher, FIX_CHECK);
    expect(lastTicketRecord()).toMatchObject({ outcome: "not-merged" });
    expect(lastTicketRecord().reason).toContain("The check's sandbox could not start");
    expect(localHead()).toBe(answered.commit);
    expect(remoteHead()).toBe(before);
    expect([merges, comments]).toEqual([[], []]);
    expect(sandcastleWorktrees()).toEqual([]);
  });

  it("restores the answer if the resumed check is stopped", async () => {
    const { publisher, merges, comments } = fakePublisher();
    const answered = await answer({ cwd: dir, ticket: "f/01", text: "Go on.", noResume: true, log: quiet });
    const controller = new AbortController();
    const log = (line: string): void => {
      if (line.startsWith("Running check for")) controller.abort();
    };
    const result = await goFixing(publisher, FIX_CHECK, [], { signal: controller.signal, log });
    expect(result.outcome).toBe("not-merged");
    expect(result.reason).toContain("The merge was stopped during the check");
    expect(localHead()).toBe(answered.commit);
    expect(remoteHead()).toBe(before);
    expect([merges, comments]).toEqual([[], []]);
    expect(sandcastleWorktrees()).toEqual([]);
  });
});

function conflictMerger(shell: string, { missing = false, prompts = [] }: { missing?: boolean; prompts?: string[] } = {}) {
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

function sandboxWithClose(onClose: (worktreePath: string) => void) {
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

describe("isengard merge stops on cleanup of a conflict resolution", () => {
  let restoreHome: () => void;
  let before: string;
  beforeEach(() => {
    restoreHome = useScratchHome();
    pushBranch();
    before = remoteHead();
    moveBase("work.txt", "base version\n");
  });
  afterEach(() => {
    restoreHome();
  });

  it("restores the branch and records failure when the merger sandbox cannot close", async () => {
    writeConfig({ check: ["true"] });
    const sandbox = sandboxWithClose(() => {
      throw new Error("sandbox close failed");
    });
    const { publisher, comments } = fakePublisher();
    const result = await goFixing(publisher, RESOLVE_CONFLICT, [], { sandbox });
    expect(result.outcome).toBe("not-merged");
    expect(result.reason).toContain("Could not close the sandbox");
    expect(mergerRuns().at(0)).toMatchObject({ outcome: "failed" });
    expect(lastTicketRecord().merge?.check).toBeUndefined();
    expect(comments).toEqual([]);
    expect(remoteHead()).toBe(before);
    expect(localHead()).toBe(before);
    expect(sandcastleWorktrees()).toEqual([]);
  });

  it("reports a stop while the failed base check is closing", async () => {
    writeConfig({ check: [FAILING] });
    const controller = new AbortController();
    const sandbox = sandboxWithClose((path) => {
      if (git(path, "branch", "--show-current").startsWith("isengard/base-check-")) controller.abort();
    });
    const { publisher } = fakePublisher();
    const result = await goFixing(publisher, RESOLVE_CONFLICT, [], { sandbox, signal: controller.signal });
    expect(result.outcome).toBe("not-merged");
    expect(result.reason).toContain("The merge was stopped during the check");
    expect(mergerRuns()).toHaveLength(1);
    expect(remoteHead()).toBe(before);
    expect(localHead()).toBe(before);
    expect(baseCheckBranches()).toBe("");
    expect(sandcastleWorktrees()).toEqual([]);
  });
});

describe("isengard merge checks a resolved conflict", () => {
  let restoreHome: () => void;
  let before: string;
  beforeEach(() => {
    restoreHome = useScratchHome();
    pushBranch();
    before = remoteHead();
    moveBase("work.txt", "base version\n");
  });
  afterEach(() => {
    restoreHome();
  });

  it("pushes the passing resolution, comments and ends look-again", async () => {
    writeConfig({ check: ["grep -qx resolved work.txt", ...CHECK_WRITES] });
    const { merges, comments, publisher } = fakePublisher();
    const result = await goFixing(publisher, RESOLVE_CONFLICT);
    expect(result.outcome).toBe("look-again");
    expect(merges).toEqual([]);
    expect(comments.at(0)?.body).toContain("Resolve work.txt");
    const pushed = remoteHead();
    expect(pushed).not.toBe(before);
    expect(localHead()).toBe(pushed);
    expect(git(dir, "ls-tree", "-r", "--name-only", pushed)).not.toMatch(/check-(wrote|committed)/);
    expect(lastTicketRecord()).toMatchObject({ merge: { agent: true, check: { outcome: "passed" } } });
    expect(mergerRuns()).toHaveLength(1);
  });

  it("stops on a broken base without a check fix-up", async () => {
    writeConfig({ check: [FAILING] });
    const { merges, comments, publisher } = fakePublisher();
    const result = await goFixing(publisher, RESOLVE_CONFLICT);
    expect(result.outcome).toBe("not-merged");
    expect(result.reason).toMatch(/base itself is broken.*no check fix-up/);
    expect(result.reason).toContain(FAILING);
    expect(result.reason).not.toContain("fail-secret");
    expect(merges).toEqual([]);
    expect(comments).toEqual([]);
    expect(remoteHead()).toBe(before);
    expect(localHead()).toBe(before);
    expect(mergerRuns()).toHaveLength(1);
    expect(lastTicketRecord()).toMatchObject({ merge: { agent: true, baseCheck: { outcome: "failed" } } });
  });

  it("restores the branch when setup fails in the resolution's check sandbox", async () => {
    writeConfig({ check: ["true"], setup: ["test \"$(cat work.txt)\" != resolved"] });
    const { publisher } = fakePublisher();
    const result = await goFixing(publisher, RESOLVE_CONFLICT);
    expect(result.outcome).toBe("not-merged");
    expect(result.reason).toContain("The check's sandbox could not start");
    expect(remoteHead()).toBe(before);
    expect(localHead()).toBe(before);
    expect(mergerRuns()).toHaveLength(1);
    expect(sandcastleWorktrees()).toEqual([]);
  });

  it("restores the branch when the resumed agent fails during the check fix-up", async () => {
    writeConfig({ check: [FAILS_ON_RESOLUTION] });
    const { publisher } = fakePublisher();
    const result = await goFixing(publisher, RESOLVE_CONFLICT, [], { agent: conflictMerger("exit 1") });
    expect(result.outcome).toBe("not-merged");
    expect(result.reason).toContain("The merger failed");
    expect(remoteHead()).toBe(before);
    expect(localHead()).toBe(before);
    expect(mergerRuns().at(1)).toMatchObject({ checkFixUp: true, start: "resumed", outcome: "failed" });
    expect(lastTicketRecord().merge?.check?.attempts).toHaveLength(1);
    expect(sandcastleWorktrees()).toEqual([]);
  });
});

describe("isengard merge gives a resolved conflict one check fix-up", () => {
  let restoreHome: () => void;
  let before: string;
  beforeEach(() => {
    restoreHome = useScratchHome();
    pushBranch();
    before = remoteHead();
    moveBase("work.txt", "base version\n");
    writeConfig({ check: [FAILS_ON_RESOLUTION] });
  });
  afterEach(() => {
    restoreHome();
  });

  it.each([false, true])("fixes the check and ends look-again with a separate run and retro (session missing: %s)", async (missing) => {
    const prompts: string[] = [];
    const log = vi.fn<(line: string) => void>();
    const { comments, publisher } = fakePublisher();
    const result = await goFixing(publisher, RESOLVE_CONFLICT, [], { agent: conflictMerger(FIX_CHECK, { missing, prompts }), log });
    expect(result.outcome).toBe("look-again");
    expect(git(dir, "log", "-1", "--format=%s", remoteHead())).toBe("Fix the check");
    expect(comments.at(0)?.body).not.toContain("resolution-failed");
    expect(mergerRuns()).toHaveLength(2);
    expect(mergerRuns().at(0)).toMatchObject({ agentSession: "s-merge", retro: { outcome: "done" } });
    expect(mergerRuns().at(1)).toMatchObject({ checkFixUp: true, start: missing ? "fresh" : "resumed", retro: { outcome: "done" } });
    if (missing) expect(mergerRuns().at(1)).toHaveProperty("startReason", 'resumeSession "s-merge" not found under /fake');
    expect(prompts.at(2)).toContain(`### \`${FAILS_ON_RESOLUTION}\``);
    expect(prompts.at(2)).toContain("resolution-failed");
    expect(log.mock.calls.filter(([line]) => line.startsWith("Running check for the base commit"))).toHaveLength(1);
    expect(lastTicketRecord()).toMatchObject({ merge: { agent: true, check: { outcome: "fixed" }, baseCheck: { outcome: "passed" } } });
  });

  it("restores the branch and keeps both check failures local when the fix-up fails the check", async () => {
    const { merges, comments, publisher } = fakePublisher();
    const result = await goFixing(publisher, RESOLVE_CONFLICT, [], { agent: conflictMerger("true") });
    expect(result.outcome).toBe("not-merged");
    expect(remoteHead()).toBe(before);
    expect(localHead()).toBe(before);
    expect(merges).toEqual([]);
    expect(comments).toEqual([]);
    const record = lastTicketRecord();
    expect(record.merge?.check?.attempts.map((attempt) => attempt.commands.at(0))).toEqual([
      expect.objectContaining({ command: FAILS_ON_RESOLUTION, output: "resolution-failed" }),
      expect.objectContaining({ command: FAILS_ON_RESOLUTION, output: "resolution-failed" }),
    ]);
    expect(result.reason).toContain(FAILS_ON_RESOLUTION);
    expect(record.reason).not.toContain("resolution-failed");
    expect(mergerRuns()).toHaveLength(2);
    expect(baseCheckBranches()).toBe("");
    expect(sandcastleWorktrees()).toEqual([]);
  });

  it("checks quota again before the fix-up and restores the branch when it cannot start", async () => {
    const readQuota = vi.fn<(provider: string) => ProviderQuota | undefined>().mockReturnValueOnce(undefined).mockImplementation(LOW_QUOTA);
    const { publisher } = fakePublisher();
    const result = await goFixing(publisher, RESOLVE_CONFLICT, [], { readQuota, now: QUOTA_NOW });
    expect(result.outcome).toBe("not-merged");
    expect(result.reason).toMatch(/at 1% \(minimum 10%\), resets /);
    expect(remoteHead()).toBe(before);
    expect(localHead()).toBe(before);
    expect(mergerRuns()).toHaveLength(1);
  });

  it.each([1, 2, 3])("restores the branch when stopped during check invocation %s", async (stopAt) => {
    const controller = new AbortController();
    let checks = 0;
    const log = (line: string): void => {
      if (line.startsWith("Running check for") && ++checks === stopAt) controller.abort();
    };
    const { comments, merges, publisher } = fakePublisher();
    const result = await goFixing(publisher, RESOLVE_CONFLICT, [], { agent: conflictMerger(FIX_CHECK), log, signal: controller.signal });
    expect(result.outcome).toBe("not-merged");
    expect(result.reason).toContain("The merge was stopped during the check");
    expect(remoteHead()).toBe(before);
    expect(localHead()).toBe(before);
    expect(comments).toEqual([]);
    expect(merges).toEqual([]);
    expect(mergerRuns()).toHaveLength(stopAt === 3 ? 2 : 1);
    expect(baseCheckBranches()).toBe("");
    expect(sandcastleWorktrees()).toEqual([]);
  });
});

describe("isengard merge with check, after a check that the base fails too", () => {
  let restoreHome: () => void;
  let before: string;
  beforeEach(() => {
    restoreHome = useScratchHome();
    pushBranch();
    before = remoteHead();
    moveBase("base.txt", "base moved\n");
  });
  afterEach(() => {
    restoreHome();
  });

  it("ends not-merged naming only the commands that failed on both, with no agent and no temporary branch left", async () => {
    writeConfig({ check: [FAILING, "true"] });
    const { merges, publisher } = fakePublisher();
    const result = await goChecked(publisher);
    expect(result.outcome).toBe("not-merged");
    expect(result.reason).toMatch(/base itself is broken: `printf 'fail%s' -secret; exit 1` also failed on main/);
    expect(result.reason).not.toContain("`true`");
    expect(merges).toEqual([]);
    expect(remoteHead()).toBe(before);
    expect(runRecords()).toEqual([]);
    const baseCommands = lastTicketRecord().merge?.baseCheck?.attempts.at(0)?.commands ?? [];
    expect(baseCommands.map((c) => c.command)).toEqual([FAILING, "true"]);
    expect(baseCheckBranches()).toBe("");
    expect(sandcastleWorktrees()).toEqual([]);
  });

  it("removes the temporary branch when stopped during the check of the base", async () => {
    writeConfig({ check: [FAILING] });
    const controller = new AbortController();
    const log = (line: string): void => {
      if (line.startsWith("Running check for the base commit")) controller.abort();
    };
    const { merges, publisher } = fakePublisher();
    const result = await goChecked(publisher, { log, signal: controller.signal });
    expect(result).toMatchObject({ outcome: "not-merged" });
    expect(result.reason).toMatch(/stopped during the check/);
    expect(merges).toEqual([]);
    expect(localHead()).toBe(before);
    expect(baseCheckBranches()).toBe("");
    expect(sandcastleWorktrees()).toEqual([]);
  });
});

describe("isengard merge with check, when the merger fixes a check that the merge broke", () => {
  let restoreHome: () => void;
  let before: string;
  let baseCommit: string;
  beforeEach(() => {
    restoreHome = useScratchHome();
    pushBranch();
    before = remoteHead();
    baseCommit = moveBase("base.txt", "base moved\n");
  });
  afterEach(() => {
    restoreHome();
  });

  it("pushes the fix on top of Git's merge, comments and ends look-again, with a run record and agent: true", async () => {
    writeConfig({ check: [BROKEN_BY_MERGE, FAILS_ON_BASE_ONLY] });
    const { merges, comments, publisher } = fakePublisher();
    const result = await goFixing(publisher, FIX_CHECK);
    expect(result.outcome).toBe("look-again");
    expect(merges).toEqual([]);
    const pushed = remoteHead();
    expect(localHead()).toBe(pushed);
    expect(git(dir, "log", "-1", "--format=%s", pushed)).toBe("Fix the check");
    expect(git(dir, "log", "-1", "--format=%P", `${pushed}~1`)).toBe(`${before} ${baseCommit}`);
    expect(comments).toHaveLength(1);
    expect(comments.at(0)?.body).toContain("Fix the check");
    expect(comments.at(0)?.body).not.toContain("broke-here");
    expect(mergerRuns()).toEqual([expect.objectContaining({ role: "merger", outcome: "committed" })]);
    expect(lastTicketRecord()).toMatchObject({
      outcome: "look-again",
      merge: { agent: true, check: { outcome: "fixed" }, baseCheck: { outcome: "failed" } },
    });
    expect(baseCheckBranches()).toBe("");
  });

  it("gives the merger the failed commands with the end of their output, saying the merge is committed", async () => {
    writeConfig({ check: [BROKEN_BY_MERGE] });
    const prompts: string[] = [];
    await goFixing(fakePublisher().publisher, FIX_CHECK, prompts);
    const prompt = prompts.at(0) ?? "";
    expect(prompt).toContain("# Role: merger");
    expect(prompt).toContain(`### \`${BROKEN_BY_MERGE}\``);
    expect(prompt).toContain("broke-here");
    expect(prompt).toMatch(/already merged the commit `[0-9a-f]{40}`/);
    expect(prompt).toContain("Do not merge again");
    expect(prompt).not.toContain("before opening the pull request");
    expect(prompt).not.toContain("## The base commit to merge");
  });

  it("merges Git's own merge when the merger changes nothing and the check passes the second time", async () => {
    const flags = mkdtempSync(join(tmpdir(), "isengard-merge-flaky-"));
    writeConfig({ check: [`test -f '${flags}/ran' || { touch '${flags}/ran'; exit 1; }`] });
    const { merges, comments, publisher } = fakePublisher();
    const result = await goFixing(publisher, "true");
    rmSync(flags, { recursive: true, force: true });
    expect(result.outcome).toBe("merged");
    expect(git(dir, "log", "-1", "--format=%P", merges.at(0)?.head ?? "")).toBe(`${before} ${baseCommit}`);
    expect(comments).toEqual([]);
    expect(mergerRuns()).toEqual([expect.objectContaining({ role: "merger", outcome: "no-commits" })]);
    expect(lastTicketRecord()).toMatchObject({ outcome: "merged", merge: { agent: true, check: { outcome: "fixed" }, baseCheck: { outcome: "passed" } } });
  });
});

describe("isengard merge with check, when the check still fails after the merger", () => {
  let restoreHome: () => void;
  let before: string;
  beforeEach(() => {
    restoreHome = useScratchHome();
    pushBranch();
    before = remoteHead();
    moveBase("base.txt", "base moved\n");
  });
  afterEach(() => {
    restoreHome();
  });

  it("pushes nothing and restores the local branch, with the failed commands in merge.check and no output in reason", async () => {
    writeConfig({ check: [BROKEN_BY_MERGE] });
    const { merges, comments, publisher } = fakePublisher();
    const result = await goFixing(publisher, "echo no > other.txt; git add other.txt; git commit -qm 'Not a fix'");
    expect(result.outcome).toBe("not-merged");
    expect(merges).toEqual([]);
    expect(comments).toEqual([]);
    expect(remoteHead()).toBe(before);
    expect(localHead()).toBe(before);
    const record = lastTicketRecord();
    expect(record).toMatchObject({ outcome: "not-merged", merge: { agent: true, check: { outcome: "failed" } } });
    const attempts = record.merge?.check?.attempts ?? [];
    expect(attempts).toHaveLength(2);
    expect(attempts.at(1)?.commands.at(0)?.output).toContain("broke-here");
    for (const reason of [result.reason, record.reason]) {
      expect(reason).toContain(`\`${BROKEN_BY_MERGE}\``);
      expect(reason).toMatch(/still failed after the merger/);
      expect(reason).not.toContain("broke-here");
    }
    expect(sandcastleWorktrees()).toEqual([]);
  });
});

describe("isengard merge with check, when the merger can't start after a failed check", () => {
  let restoreHome: () => void;
  let before: string;
  beforeEach(() => {
    restoreHome = useScratchHome();
    pushBranch();
    before = remoteHead();
    moveBase("base.txt", "base moved\n");
    writeConfig({ check: [BROKEN_BY_MERGE] });
  });
  afterEach(() => {
    restoreHome();
  });

  it("ends not-merged with the reset time on a low quota, pushing nothing and starting no agent", async () => {
    const { merges, publisher } = fakePublisher();
    const result = await go(publisher, { agent: NO_AGENT, sandbox: noSandbox(), readQuota: LOW_QUOTA, now: QUOTA_NOW, log: quiet, warn: quiet });
    expect(result.outcome).toBe("not-merged");
    expect(result.reason).toMatch(/at 1% \(minimum 10%\), resets /);
    expect(result.reason).toContain(`\`${BROKEN_BY_MERGE}\``);
    expect(result.reason).not.toContain("broke-here");
    expect(merges).toEqual([]);
    expect(remoteHead()).toBe(before);
    expect(localHead()).toBe(before);
    expect(mergerRuns()).toEqual([]);
    expect(lastTicketRecord()).toMatchObject({ outcome: "not-merged", merge: { agent: false, baseCheck: { outcome: "passed" } } });
  });

  it("ends not-merged when the provider can't run", async () => {
    const result = await goChecked(fakePublisher().publisher);
    expect(result.outcome).toBe("not-merged");
    expect(result.reason).toMatch(/merger could not start: the provider can't run here/);
    expect(remoteHead()).toBe(before);
    expect(mergerRuns()).toEqual([]);
  });

  it("runs the merger with a low quota and --ignore-quota", async () => {
    const result = await goFixing(fakePublisher().publisher, FIX_CHECK, [], { readQuota: LOW_QUOTA, now: QUOTA_NOW, ignoreQuota: true });
    expect(result.outcome).toBe("look-again");
    expect(mergerRuns()).toEqual([expect.objectContaining({ role: "merger" })]);
  });
});

const SAMPLE_REPORT_BODY = `${renderReviewReport({
  report: {
    verdict: "ready",
    requirements: [{ criterion: 1, text: "First", checked: true, how: "ran tests" }],
    triedOn: "unit tests",
    fixed: [],
    privateDetails: "none",
  },
  commit: "1a2b3c4",
}).markdown}\n\nImplements \`${TICKET}\`.`;

function publisherWithBody(readPullRequestBody: () => Promise<string>) {
  const fake = fakePublisher();
  return { ...fake, publisher: { ...fake.publisher, readPullRequestBody } };
}

describe("the look-again comment", () => {
  let restoreHome: () => void;
  beforeEach(() => {
    restoreHome = useScratchHome();
    pushBranch();
  });
  afterEach(() => {
    restoreHome();
  });

  it("lists each check command as passed and notes Isengard's sandbox in a project with check", async () => {
    moveBase("work.txt", "base version\n");
    writeConfig({ check: ["grep -qx resolved work.txt", "test -f work.txt"] });
    const { comments, publisher } = fakePublisher();
    const result = await goFixing(publisher, RESOLVE_CONFLICT);
    expect(result.outcome).toBe("look-again");
    const body = comments.at(0)?.body ?? "";
    expect(body).toContain("Check commands:\n- `grep -qx resolved work.txt`: passed\n- `test -f work.txt`: passed");
    expect(body).toContain(MERGE_CHECK_SANDBOX_NOTE);
    expect(body).not.toContain("before this pull request opened");
    expect(body).not.toContain(STALE_REVIEW_REPORT_NOTE);
  });

  it("never includes check output after a failed first check, while the ticket record keeps it", async () => {
    moveBase("base.txt", "base moved\n");
    writeConfig({ check: [BROKEN_BY_MERGE, "test -f work.txt"] });
    const { comments, publisher } = fakePublisher();
    const result = await goFixing(publisher, FIX_CHECK);
    expect(result.outcome).toBe("look-again");
    const body = comments.at(0)?.body ?? "";
    expect(body).toContain(`- \`${BROKEN_BY_MERGE}\`: passed`);
    expect(body).toContain("- `test -f work.txt`: passed");
    expect(body).toContain(MERGE_CHECK_SANDBOX_NOTE);
    expect(body).not.toContain("broke-here");
    expect(lastTicketRecord().merge?.check?.attempts.at(0)?.commands.at(0)?.output).toContain("broke-here");
  });

  it("never includes check output after a conflict check fix-up, while the ticket record keeps it", async () => {
    moveBase("work.txt", "base version\n");
    writeConfig({ check: [FAILS_ON_RESOLUTION] });
    const { comments, publisher } = fakePublisher();
    const result = await goFixing(publisher, RESOLVE_CONFLICT, [], { agent: conflictMerger(FIX_CHECK) });
    expect(result.outcome).toBe("look-again");
    const body = comments.at(0)?.body ?? "";
    expect(body).toContain(`- \`${FAILS_ON_RESOLUTION}\`: passed`);
    expect(body).toContain(MERGE_CHECK_SANDBOX_NOTE);
    expect(body).not.toContain("resolution-failed");
    expect(lastTicketRecord().merge?.check?.attempts.at(0)?.commands.at(0)?.output).toContain("resolution-failed");
  });

  it("says Isengard didn't check the update when the project has no check", async () => {
    moveBase("work.txt", "base version\n");
    const { comments, publisher } = fakePublisher();
    const result = await goFixing(publisher, RESOLVE_CONFLICT);
    expect(result.outcome).toBe("look-again");
    const body = comments.at(0)?.body ?? "";
    expect(body).toMatch(/no `check`.*didn't check this update/);
    expect(body).not.toContain("Check commands:");
  });
});

describe("the look-again comment and the reviewer's report", () => {
  let restoreHome: () => void;
  beforeEach(() => {
    restoreHome = useScratchHome();
    pushBranch();
    moveBase("work.txt", "base version\n");
  });
  afterEach(() => {
    restoreHome();
  });

  it("notes the report is from before this update when the pull request description holds one", async () => {
    const { comments, publisher } = publisherWithBody(() => Promise.resolve(SAMPLE_REPORT_BODY));
    const result = await goFixing(publisher, RESOLVE_CONFLICT);
    expect(result.outcome).toBe("look-again");
    expect(comments.at(0)?.body).toContain(STALE_REVIEW_REPORT_NOTE);
  });

  it("omits the report line when the description says the reviewer gave no report", async () => {
    const noReport = `${NO_REVIEW_REPORT}\n\nImplements \`${TICKET}\`.`;
    const { comments, publisher } = publisherWithBody(() => Promise.resolve(noReport));
    const result = await goFixing(publisher, RESOLVE_CONFLICT);
    expect(result.outcome).toBe("look-again");
    expect(comments.at(0)?.body).not.toContain(STALE_REVIEW_REPORT_NOTE);
  });

  it("warns and still posts the comment when reading the pull request description fails", async () => {
    const warnings: string[] = [];
    const { comments, publisher } = publisherWithBody(() => Promise.reject(new Error("gh view failed")));
    const result = await goFixing(publisher, RESOLVE_CONFLICT, [], { warn: (line) => warnings.push(line) });
    expect(result.outcome).toBe("look-again");
    expect(comments).toHaveLength(1);
    expect(comments.at(0)?.body).not.toContain(STALE_REVIEW_REPORT_NOTE);
    expect(warnings.some((line) => line.includes("gh view failed"))).toBe(true);
  });
});

/** Pushes a new commit to `origin`'s `main` from a separate clone, so `dir`'s `origin/main` stays stale until fetched. */
function moveBaseOnRemote(file: string, content: string, message = "base moves on origin"): string {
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

describe("isengard merge starts over once when the base moves before push", () => {
  let restoreHome: () => void;
  let before: string;
  beforeEach(() => {
    restoreHome = useScratchHome();
    pushBranch();
    before = remoteHead();
    moveBase("base1.txt", "first base\n");
  });
  afterEach(() => {
    restoreHome();
  });

  it("starts over once when the base moves during the check, checks against the new base and merges", async () => {
    writeConfig({ check: ["test -f base1.txt", "test -f work.txt"] });
    let closes = 0;
    let base2 = "";
    const sandbox = sandboxWithClose(() => {
      closes++;
      if (closes === 1) base2 = moveBaseOnRemote("base2.txt", "second base\n");
    });
    const { merges, publisher } = fakePublisher();
    const result = await goChecked(publisher, { sandbox });
    expect(result.outcome).toBe("merged");
    expect(closes).toBe(2);
    const pushed = merges.at(0)?.head ?? "";
    expect(git(dir, "log", "-1", "--format=%P", pushed)).toBe(`${before} ${base2}`);
    expect(runRecords()).toEqual([]);
    expect(lastTicketRecord()).toMatchObject({ outcome: "merged", merge: { agent: false, check: { outcome: "passed" } } });
  });

  it("ends not-merged when the base moves twice before push, pushing nothing", async () => {
    writeConfig({ check: ["test -f work.txt"] });
    let closes = 0;
    const sandbox = sandboxWithClose(() => {
      closes++;
      moveBaseOnRemote(`base-${String(closes)}.txt`, `move ${String(closes)}\n`);
    });
    const { merges, publisher } = fakePublisher();
    const result = await goChecked(publisher, { sandbox });
    expect(result.outcome).toBe("not-merged");
    expect(result.reason).toMatch(/kept moving/i);
    expect(closes).toBe(2);
    expect(merges).toEqual([]);
    expect(remoteHead()).toBe(before);
    expect(localHead()).toBe(before);
  });

  it("starts over when a merger's checked plain merge sees the base move before push", async () => {
    const flags = mkdtempSync(join(tmpdir(), "isengard-merge-flaky-move-"));
    writeConfig({ check: [`test -f '${flags}/ran' || { touch '${flags}/ran'; exit 1; }`] });
    let closes = 0;
    let base2 = "";
    const sandbox = sandboxWithClose(() => {
      closes++;
      if (closes === 4) base2 = moveBaseOnRemote("base2.txt", "second base\n");
    });
    const { merges, comments, publisher } = fakePublisher();
    const result = await goFixing(publisher, "true", [], { sandbox });
    rmSync(flags, { recursive: true, force: true });
    expect(result.outcome).toBe("merged");
    expect(git(dir, "log", "-1", "--format=%P", merges.at(0)?.head ?? "")).toBe(`${before} ${base2}`);
    expect(comments).toEqual([]);
    expect(mergerRuns()).toHaveLength(1);
    expect(lastTicketRecord()).toMatchObject({ outcome: "merged", merge: { agent: true, check: { outcome: "passed" } } });
  });
});

describe("isengard merge starts over when the base moves during the GitHub wait", () => {
  let restoreHome: () => void;
  let before: string;
  let base1: string;
  beforeEach(() => {
    restoreHome = useScratchHome();
    pushBranch();
    before = remoteHead();
    base1 = moveBase("base1.txt", "first base\n");
  });
  afterEach(() => {
    restoreHome();
  });

  it("starts over from the pushed branch and merges what it checked", async () => {
    writeConfig({ check: ["test -f work.txt"] });
    let polls = 0;
    let pushed1 = "";
    let base2 = "";
    const { merges, publisher, clock } = githubChecks(() => {
      polls++;
      if (polls === 1) {
        pushed1 = remoteHead();
        base2 = moveBaseOnRemote("base2.txt", "second base\n");
      }
      return { checks: [passedBuild] };
    });
    const result = await goChecked(publisher, { ...clock });
    expect(result.outcome).toBe("merged");
    expect(git(dir, "log", "-1", "--format=%P", pushed1)).toBe(`${before} ${base1}`);
    const pushed2 = merges.at(0)?.head ?? "";
    expect(git(dir, "log", "-1", "--format=%P", pushed2)).toBe(`${pushed1} ${base2}`);
    expect(runRecords()).toEqual([]);
  });

  it("puts the local branch back on the pushed commit when the second round fails", async () => {
    writeConfig({ check: ["test ! -f base2.txt"] });
    let pushed1 = "";
    const { merges, publisher, clock } = githubChecks(() => {
      pushed1 = remoteHead();
      moveBaseOnRemote("base2.txt", "breaks check\n");
      return { checks: [passedBuild] };
    });
    const result = await goChecked(publisher, { ...clock });
    expect(result.outcome).toBe("not-merged");
    expect(result.reason).toMatch(/base itself is broken/);
    expect(merges).toEqual([]);
    expect(pushed1).not.toBe(before);
    expect(remoteHead()).toBe(pushed1);
    expect(localHead()).toBe(pushed1);
  });

  it("keeps the first push and restores the local branch to it when the base moves again in round 2", async () => {
    writeConfig({ check: ["test -f work.txt"] });
    let pushed1 = "";
    let closes = 0;
    const sandbox = sandboxWithClose(() => {
      closes++;
      if (closes === 2) moveBaseOnRemote("base3.txt", "third base\n");
    });
    const { merges, publisher, clock } = githubChecks(() => {
      pushed1 = remoteHead();
      moveBaseOnRemote("base2.txt", "second base\n");
      return { checks: [passedBuild] };
    });
    const result = await goChecked(publisher, { ...clock, sandbox });
    expect(result.outcome).toBe("not-merged");
    expect(result.reason).toMatch(/kept moving/i);
    expect(merges).toEqual([]);
    expect(remoteHead()).toBe(pushed1);
    expect(localHead()).toBe(pushed1);
  });
});

describe("isengard merge handles conflicts on start-over and skips start-over on look-again", () => {
  let restoreHome: () => void;
  let before: string;
  let base1: string;
  beforeEach(() => {
    restoreHome = useScratchHome();
    pushBranch();
    before = remoteHead();
    base1 = moveBase("base.txt", "base moved\n");
  });
  afterEach(() => {
    restoreHome();
  });

  it("runs the merger on round 2 when the new base conflicts after a GitHub wait and restores to the pushed commit on failure", async () => {
    writeConfig({ check: ["test -f work.txt"] });
    let pushed1 = "";
    const { merges, publisher, clock } = githubChecks(() => {
      pushed1 = remoteHead();
      moveBaseOnRemote("work.txt", "conflicting base\n");
      return { checks: [passedBuild] };
    });
    const result = await goChecked(publisher, { ...clock });
    expect(result.outcome).toBe("not-merged");
    expect(result.reason).toContain("the provider can't run here");
    expect(merges).toEqual([]);
    expect(remoteHead()).toBe(pushed1);
    expect(localHead()).toBe(pushed1);
  });

  it("does not start over when a merger's fix ends look-again", async () => {
    writeConfig({ check: [BROKEN_BY_MERGE] });
    let closes = 0;
    const sandbox = sandboxWithClose(() => {
      closes++;
      if (closes === 1) moveBaseOnRemote("base2.txt", "second base\n");
    });
    const { merges, comments, publisher } = fakePublisher();
    const result = await goFixing(publisher, FIX_CHECK, [], { sandbox });
    expect(result.outcome).toBe("look-again");
    expect(merges).toEqual([]);
    expect(comments).toHaveLength(1);
    const pushed = remoteHead();
    expect(git(dir, "log", "-1", "--format=%P", `${pushed}~1`)).toBe(`${before} ${base1}`);
    expect(git(dir, "ls-tree", "-r", "--name-only", pushed)).not.toContain("base2.txt");
  });

  it("does not start over when a resolved conflict ends look-again", async () => {
    moveBase("work.txt", "base version\n");
    writeConfig({ check: ["grep -qx resolved work.txt"] });
    let closes = 0;
    const sandbox = sandboxWithClose(() => {
      closes++;
      if (closes === 1) moveBaseOnRemote("base2.txt", "second base\n");
    });
    const { merges, comments, publisher } = fakePublisher();
    const result = await goFixing(publisher, RESOLVE_CONFLICT, [], { sandbox });
    expect(result.outcome).toBe("look-again");
    expect(merges).toEqual([]);
    expect(comments).toHaveLength(1);
    expect(mergerRuns()).toHaveLength(1);
    expect(git(dir, "ls-tree", "-r", "--name-only", remoteHead())).not.toContain("base2.txt");
  });
});

interface SpySandboxHandle {
  worktreePath: string;
  exec(command: string, options?: unknown): Promise<unknown>;
  close(): Promise<void>;
}

interface SpySandboxRuntime {
  create(options: { worktreePath: string; env: Record<string, string> }): Promise<SpySandboxHandle>;
}

const hasSpySandboxFactory = (provider: object): provider is SpySandboxRuntime =>
  "create" in provider && typeof provider.create === "function";

function spyingSandbox(onCheck: (branch: string, status: LiveStatus | undefined) => void) {
  const sandbox = noSandbox();
  if (!hasSpySandboxFactory(sandbox)) throw new Error("no-sandbox provider is missing its factory");
  return {
    ...sandbox,
    async create(options: Parameters<SpySandboxRuntime["create"]>[0]) {
      const handle = await sandbox.create(options);
      let recorded = false;
      return {
        ...handle,
        exec(command: string, execOptions?: unknown) {
          const current = readStatus(dir);
          if (!recorded && current?.current?.check?.state === "running") {
            recorded = true;
            onCheck(git(handle.worktreePath, "branch", "--show-current"), current);
          }
          return handle.exec(command, execOptions);
        },
      };
    },
  };
}

function spyingAgent(
  factory: (role: string) => AgentProvider,
  onStep: (kind: "work" | "retro", status: LiveStatus | undefined) => void,
): (role: string) => AgentProvider {
  return (role) => {
    const base = factory(role);
    return {
      ...base,
      buildPrintCommand(args) {
        onStep(args.prompt.includes("<retro>") ? "retro" : "work", readStatus(dir));
        return base.buildPrintCommand(args);
      },
    };
  };
}

function captureStatusOnPush(): () => LiveStatus | undefined {
  const out = join(remote, "pushed-status.json");
  const hook = join(remote, "hooks", "pre-receive");
  const src = join(dir, ".isengard", "status.json");
  const script = [
    "#!/bin/sh",
    "read old new ref",
    'case "$new" in 0000000000000000000000000000000000000000) exit 0;; esac',
    `cp '${src}' '${out}'`,
  ].join("\n");
  writeFileSync(hook, `${script}\n`);
  chmodSync(hook, 0o755);
  return () => (existsSync(out) ? (JSON.parse(readFileSync(out, "utf8")) as LiveStatus) : undefined);
}

const expectEndedCleanly = (secret?: string): void => {
  const raw = readFileSync(join(dir, ".isengard", "status.json"), "utf8");
  const ended = readStatus(dir);
  expect(STATUS_SCHEMA_VERSION).toBe(2);
  expect(ended).toMatchObject({ schemaVersion: 2, state: "ended", current: null });
  expect(raw).not.toContain("mergeStep");
  if (secret !== undefined) {
    expect(JSON.stringify(lastTicketRecord())).toContain(secret);
    expect(raw).not.toContain(secret);
  }
};

describe("isengard merge reports updating and waiting-for-github in live status", () => {
  let restoreHome: () => void;
  beforeEach(() => {
    restoreHome = useScratchHome();
  });
  afterEach(() => {
    restoreHome();
  });

  it("reports updating on a behind plan and clears mergeStep before merging", async () => {
    pushPlan();
    moveBase("base.txt", "base moved\n");
    const pushedStatus = captureStatusOnPush();
    let duringMerge: LiveStatus | undefined;
    const { publisher } = fakePublisher();
    const result = await goChecked(beforeMerge(publisher, () => (duringMerge = readStatus(dir))), { ticket: "f/plan" });
    expect(result.outcome).toBe("merged");
    expect(pushedStatus()?.current).toMatchObject({ mergeStep: "updating", role: "merge", pipeline: [{ role: "merge", state: "working" }] });
    expect(duringMerge?.current?.mergeStep).toBeUndefined();
    expect(duringMerge?.current).toMatchObject({ role: "merge", pipeline: [{ role: "merge", state: "working" }] });
    expectEndedCleanly();
  });

  it("reports checking, updating and waiting-for-github without ever showing merger in the pipeline", async () => {
    pushBranch();
    moveBase("base.txt", "base moved\n");
    writeConfig({ check: ["test -f base.txt"] });
    const pushedStatus = captureStatusOnPush();
    const seenChecks: (LiveStatus | undefined)[] = [];
    const seenWaits: (LiveStatus | undefined)[] = [];
    let duringMerge: LiveStatus | undefined;
    const sandbox = spyingSandbox((_branch, status) => seenChecks.push(status));
    const reports = [[], [passedBuild]];
    const { publisher, clock } = githubChecks(() => {
      seenWaits.push(readStatus(dir));
      return { checks: reports.shift() ?? [] };
    });
    const result = await goChecked(beforeMerge(publisher, () => (duringMerge = readStatus(dir))), { sandbox, ...clock });
    expect(result.outcome).toBe("merged");
    expect(seenChecks).toHaveLength(1);
    expect(seenChecks.at(0)?.current).toMatchObject({
      mergeStep: "checking",
      role: "check",
      check: { state: "running" },
      pipeline: [{ role: "merge", state: "working" }],
    });
    expect(pushedStatus()?.current).toMatchObject({ mergeStep: "updating", role: "merge", pipeline: [{ role: "merge", state: "working" }] });
    expect(seenWaits).toHaveLength(2);
    for (const waited of seenWaits) {
      expect(waited?.current).toMatchObject({ mergeStep: "waiting-for-github", role: "merge", pipeline: [{ role: "merge", state: "working" }] });
    }
    expect(duringMerge?.current?.mergeStep).toBeUndefined();
    expect(duringMerge?.current).toMatchObject({ role: "merge", pipeline: [{ role: "merge", state: "working" }] });
    expectEndedCleanly();
  });
});

describe("isengard merge reports checking-base and keeps merger off the pipeline when no agent runs", () => {
  let restoreHome: () => void;
  beforeEach(() => {
    restoreHome = useScratchHome();
    pushBranch();
    moveBase("base.txt", "base moved\n");
  });
  afterEach(() => {
    restoreHome();
  });

  it("reports checking and checking-base on a broken base with no merger role and no check output", async () => {
    writeConfig({ check: [FAILING] });
    const seen: { branch: string; status: LiveStatus | undefined }[] = [];
    const sandbox = spyingSandbox((branch, status) => seen.push({ branch, status }));
    const result = await goChecked(fakePublisher().publisher, { sandbox });
    expect(result.outcome).toBe("not-merged");
    expect(seen.map((s) => s.status?.current?.mergeStep)).toEqual(["checking", "checking-base"]);
    expect(seen.at(0)?.branch).toBe(BRANCH);
    expect(seen.at(1)?.branch).toMatch(/^isengard\/base-check-/);
    for (const entry of seen) {
      expect(entry.status?.current?.pipeline).toEqual([{ role: "merge", state: "working" }]);
    }
    expect(JSON.stringify(seen)).not.toContain("fail-secret");
    expectEndedCleanly("fail-secret");
  });

  it("never adds merger to the pipeline when the merger cannot start after a failed check", async () => {
    writeConfig({ check: [BROKEN_BY_MERGE] });
    const checkRoles: string[][] = [];
    let duringRefusal: LiveStatus | undefined;
    const sandbox = spyingSandbox((_branch, status) => checkRoles.push(status?.current?.pipeline.map((p) => p.role) ?? []));
    const result = await goChecked(fakePublisher().publisher, {
      sandbox,
      providerRefusal: () => {
        duringRefusal = readStatus(dir);
        return REFUSING();
      },
    });
    expect(result.outcome).toBe("not-merged");
    expect(checkRoles).toEqual([["merge"], ["merge"]]);
    expect(duringRefusal?.current?.mergeStep).toBeUndefined();
    expect(duringRefusal?.current).toMatchObject({ role: "merge", pipeline: [{ role: "merge", state: "working" }] });
    expect(JSON.stringify(duringRefusal)).not.toContain("broke-here");
    expectEndedCleanly("broke-here");
  });
});

describe("isengard merge updates pipeline and mergeStep when the merger runs", () => {
  let restoreHome: () => void;
  beforeEach(() => {
    restoreHome = useScratchHome();
    pushBranch();
  });
  afterEach(() => {
    restoreHome();
  });

  it("switches the pipeline to merger after a failed check, covering resolving, retro and the second check", async () => {
    moveBase("base.txt", "base moved\n");
    writeConfig({ check: [BROKEN_BY_MERGE] });
    const checkSteps: { step: string | undefined; roles: string[] }[] = [];
    const agentSteps: { kind: string; status: LiveStatus | undefined }[] = [];
    let duringComment: LiveStatus | undefined;
    const sandbox = spyingSandbox((_branch, status) =>
      checkSteps.push({ step: status?.current?.mergeStep, roles: status?.current?.pipeline.map((p) => p.role) ?? [] }),
    );
    const agent = spyingAgent(fakeMerger({ shell: FIX_CHECK }, NO_FINDINGS), (kind, status) => agentSteps.push({ kind, status }));
    const { publisher } = fakePublisher();
    const spying: Publisher = {
      ...publisher,
      commentOnPullRequest(request) {
        duringComment = readStatus(dir);
        return publisher.commentOnPullRequest(request);
      },
    };
    const result = await goFixing(spying, FIX_CHECK, [], { sandbox, agent });
    expect(result.outcome).toBe("look-again");
    expect(checkSteps).toEqual([
      { step: "checking", roles: ["merge"] },
      { step: "checking-base", roles: ["merge"] },
      { step: "checking", roles: ["merger"] },
    ]);
    expect(agentSteps.map((s) => s.kind)).toEqual(["work", "retro"]);
    for (const entry of agentSteps) {
      expect(entry.status?.current).toMatchObject({ mergeStep: "resolving", role: "merger", pipeline: [{ role: "merger", state: "working" }] });
    }
    expect(duringComment?.current?.mergeStep).toBeUndefined();
    expect(duringComment?.current).toMatchObject({ role: "merger", pipeline: [{ role: "merger", state: "working" }] });
    expectEndedCleanly("broke-here");
  });

  it("shows resolving on a conflict resolution, its retro, its one more try and its second retro", async () => {
    moveBase("work.txt", "base version\n");
    writeConfig({ check: [FAILS_ON_RESOLUTION] });
    const checkSteps: (string | undefined)[] = [];
    const agentSteps: { kind: string; step: string | undefined; role: string | null | undefined; roles: string[] }[] = [];
    const sandbox = spyingSandbox((_branch, status) => checkSteps.push(status?.current?.mergeStep));
    const agent = spyingAgent(conflictMerger(FIX_CHECK), (kind, status) =>
      agentSteps.push({
        kind,
        step: status?.current?.mergeStep,
        role: status?.current?.role,
        roles: status?.current?.pipeline.map((p) => p.role) ?? [],
      }),
    );
    const result = await goFixing(fakePublisher().publisher, RESOLVE_CONFLICT, [], { sandbox, agent });
    expect(result.outcome).toBe("look-again");
    expect(checkSteps).toEqual(["checking", "checking-base", "checking"]);
    expect(agentSteps).toEqual([
      { kind: "work", step: "resolving", role: "merger", roles: ["merger"] },
      { kind: "retro", step: "resolving", role: "merger", roles: ["merger"] },
      { kind: "work", step: "resolving", role: "merger", roles: ["merger"] },
      { kind: "retro", step: "resolving", role: "merger", roles: ["merger"] },
    ]);
    expectEndedCleanly("resolution-failed");
  });
});

interface ProviderRun {
  kind?: string;
  role?: string;
  provider?: string;
}
const mergerRunProviders = (): (string | undefined)[] =>
  readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as ProviderRun)
    .filter((r) => r.kind === "run" && r.role === "merger")
    .map((r) => r.provider);

/** A fake merger per run, named after the provider it was given, that runs the next shell in `shells`. */
function onGivenProvider(seen: string[], shells: string[] = [RESOLVE_CONFLICT]) {
  return (role: string, settings: AgentSettings): AgentProvider => {
    seen.push(settings.provider);
    return { ...fakeMerger({ shell: shells.shift() ?? MERGE }, NO_FINDINGS)(role), name: settings.provider };
  };
}

const RESERVE_PRIMARY = [{ name: "claude-code", reserve: true }, { name: "antigravity" }];
const CODEX_FIRST = [CODEX_ENTRY, { name: "claude-code" }];
const COPILOT_ENTRY = { name: "copilot", agents: { implementer: { model: "m" }, reviewer: { model: "m" } } };
const UNKNOWN_QUOTA = (): undefined => undefined;
const CODEX_LOW = (provider: string): ProviderQuota | undefined => (provider === "codex" ? LOW_QUOTA(provider) : undefined);
const choiceLines = (lines: string[]) => lines.filter((l) => l.startsWith("The merger runs on"));

/** A conflicting ticket in a project with these providers; returns the providers given to the merger and the log. */
function conflictOn(providers: object[]): { seen: string[]; lines: string[]; extra: Partial<Parameters<typeof merge>[0]> } {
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

describe("isengard merge chooses the merger's provider: reserve", () => {
  let restoreHome: () => void;
  beforeEach(() => {
    restoreHome = useScratchHome();
  });
  afterEach(() => {
    restoreHome();
  });

  it("leaves a reserve primary alone when another provider can run, and says why", async () => {
    const { seen, lines, extra } = conflictOn(RESERVE_PRIMARY);
    const result = await go(fakePublisher().publisher, extra);
    expect(result.outcome).toBe("look-again");
    expect(seen).toEqual(["antigravity"]);
    expect(mergerRunProviders()).toEqual(["antigravity"]);
    expect(choiceLines(lines)).toEqual(["The merger runs on antigravity: next in turn."]);
  });

  it("takes the reserve provider last, naming each provider passed over", async () => {
    const { seen, lines, extra } = conflictOn([{ name: "claude-code", reserve: true }, CODEX_ENTRY]);
    const result = await go(fakePublisher().publisher, { ...extra, readQuota: CODEX_LOW });
    expect(result.outcome).toBe("look-again");
    expect(seen).toEqual(["claude-code"]);
    expect(choiceLines(lines)).toHaveLength(1);
    expect(choiceLines(lines).at(0)).toMatch(/^The merger runs on claude-code \(reserve\): codex's 5-hour is at 1% \(minimum 10%\), resets .+\.$/);
  });

  it("rotates after the latest ticket's provider, and the merger's run does not move the turn", async () => {
    const { seen, lines, extra } = conflictOn([{ name: "claude-code" }, { name: "antigravity" }]);
    appendRecord(dir, {
      schemaVersion: RECORD_SCHEMA_VERSION,
      kind: "run",
      session: "s-other",
      project: "p",
      ticket: "f/02",
      ticketPath: ".scratch/f/issues/02-second.md",
      branch: "sandcastle/f/02-second",
      role: "implementer",
      roleHash: "h",
      provider: "claude-code",
      model: "opus",
      startedAt: QUOTA_NOW().toISOString(),
      endedAt: QUOTA_NOW().toISOString(),
      outcome: "committed",
      start: "new",
      tokens: UNKNOWN_TOKENS,
      commits: ["abc"],
      retro: { outcome: "skipped", reason: "test", tokens: UNKNOWN_TOKENS, commits: [], findings: [] },
    });
    await go(fakePublisher().publisher, extra);
    expect(seen).toEqual(["antigravity"]);
    expect(choiceLines(lines)).toEqual(["The merger runs on antigravity: next in turn."]);
    expect(latestTicketProvider(dir)).toBe("claude-code");
  });
});

describe("isengard merge chooses the merger's provider: passing over", () => {
  let restoreHome: () => void;
  beforeEach(() => {
    restoreHome = useScratchHome();
  });
  afterEach(() => {
    restoreHome();
  });

  it("passes over a provider that is low for the merger's model, with no reserve; an unknown quota is enough", async () => {
    const { seen, lines, extra } = conflictOn(CODEX_FIRST);
    const result = await go(fakePublisher().publisher, { ...extra, readQuota: CODEX_LOW });
    expect(result.outcome).toBe("look-again");
    expect(seen).toEqual(["claude-code"]);
    expect(mergerRunProviders()).toEqual(["claude-code"]);
    expect(choiceLines(lines).at(0)).toMatch(/^The merger runs on claude-code: codex's 5-hour is at 1% \(minimum 10%\), resets /);
  });

  it("passes over a provider that is not signed in", async () => {
    const { seen, lines, extra } = conflictOn(CODEX_FIRST);
    const providerRefusal = (provider: string) => (provider === "codex" ? "Codex is not signed in" : undefined);
    await go(fakePublisher().publisher, { ...extra, providerRefusal });
    expect(seen).toEqual(["claude-code"]);
    expect(choiceLines(lines)).toEqual(["The merger runs on claude-code: Codex is not signed in."]);
  });

  it("passes over Codex held by another project", async () => {
    const { seen, lines, extra } = conflictOn(CODEX_FIRST);
    const other = holdForOtherProject();
    try {
      await go(fakePublisher().publisher, extra);
    } finally {
      other.release();
    }
    expect(seen).toEqual(["claude-code"]);
    expect(choiceLines(lines)).toEqual([`The merger runs on claude-code: ${OTHER_REFUSAL}`]);
  });

  it("passes over a provider with no model for the merger", async () => {
    const { seen, lines, extra } = conflictOn([{ name: "claude-code", reserve: true }, COPILOT_ENTRY]);
    await go(fakePublisher().publisher, extra);
    expect(seen).toEqual(["claude-code"]);
    expect(choiceLines(lines)).toEqual(["The merger runs on claude-code (reserve): copilot has no model for the merger."]);
  });
});

describe("isengard merge chooses the merger's provider: none can run", () => {
  let restoreHome: () => void;
  beforeEach(() => {
    restoreHome = useScratchHome();
  });
  afterEach(() => {
    restoreHome();
  });

  it("refuses before anything starts, with each provider's reason and the first reset", async () => {
    const { seen, extra } = conflictOn(CODEX_FIRST);
    const refused = go(fakePublisher().publisher, { ...extra, readQuota: LOW_QUOTA });
    const reset = formatLocalDateTime("2026-12-24T18:00:00.000Z");
    await expect(refused).rejects.toThrow(
      `No provider can run the merger: codex's 5-hour is at 1% (minimum 10%), resets ${reset}; claude-code's 5-hour is at 1% (minimum 10%), resets ${reset}. The first reset is ${reset}.`,
    );
    expect(seen).toEqual([]);
    expect(hasRecords()).toBe(false);
    expect(claimHolder(dir)).toBeUndefined();
  });

  it("leaves the reset out when none is known", async () => {
    const { extra } = conflictOn(CODEX_FIRST);
    const refused = go(fakePublisher().publisher, { ...extra, providerRefusal: (provider: string) => `${provider} is not signed in` });
    await expect(refused).rejects.toThrow(/^No provider can run the merger: codex is not signed in; claude-code is not signed in\.$/);
  });

  it("starts with --ignore-quota on the first provider whose only obstacle is a low quota", async () => {
    const { seen, lines, extra } = conflictOn(CODEX_FIRST);
    const providerRefusal = (provider: string) => (provider === "codex" ? "Codex is not signed in" : undefined);
    const result = await go(fakePublisher().publisher, { ...extra, providerRefusal, readQuota: LOW_QUOTA, ignoreQuota: true });
    expect(result.outcome).toBe("look-again");
    expect(seen).toEqual(["claude-code"]);
    expect(choiceLines(lines)).toEqual(["The merger runs on claude-code: Codex is not signed in."]);
  });
});

describe("isengard merge chooses the merger's provider once", () => {
  let restoreHome: () => void;
  beforeEach(() => {
    restoreHome = useScratchHome();
  });
  afterEach(() => {
    restoreHome();
  });

  it("runs the check fix-up after a resolved conflict on the provider the merger was given", async () => {
    const { seen, lines, extra } = conflictOn(RESERVE_PRIMARY);
    writeConfig({ sandbox: "bwrap", providers: RESERVE_PRIMARY, check: [FAILS_ON_RESOLUTION] });
    const agent = onGivenProvider(seen, [RESOLVE_CONFLICT, FIX_CHECK]);
    const result = await go(fakePublisher().publisher, { ...extra, agent });
    expect(result.outcome).toBe("look-again");
    expect(seen).toEqual(["antigravity", "antigravity"]);
    expect(mergerRunProviders()).toEqual(["antigravity", "antigravity"]);
    expect(choiceLines(lines)).toHaveLength(1);
  });

  it("continues a resumed Question on its provider, checking only that one and logging no choice", async () => {
    const { seen, extra } = conflictOn(RESERVE_PRIMARY);
    expect((await go(fakePublisher().publisher, { ...extra, agent: onGivenProvider(seen, [MERGER_ASKS]) })).outcome).toBe("asked");
    const lines: string[] = [];
    const result = await answer({
      sandbox: noSandbox(),
      now: QUOTA_NOW,
      readQuota: UNKNOWN_QUOTA,
      warn: quiet,
      cwd: dir,
      ticket: "f/01",
      text: "Keep both.",
      publisher: fakePublisher().publisher,
      agent: onGivenProvider(seen, [RESOLVE_CONFLICT]),
      providerRefusal: (provider: string) => (provider === "claude-code" ? "claude-code can't run here" : undefined),
      log: (line: string) => {
        lines.push(line);
      },
    });
    expect(result.resumed).toBe(true);
    expect(seen).toEqual(["antigravity", "antigravity"]);
    expect(mergerRunProviders()).toEqual(["antigravity", "antigravity"]);
    expect(choiceLines(lines)).toEqual([]);
  });
});

describe("isengard merge with one provider or no agent", () => {
  let restoreHome: () => void;
  beforeEach(() => {
    restoreHome = useScratchHome();
  });
  afterEach(() => {
    restoreHome();
  });

  it("runs the merger on the only provider with no line about the choice", async () => {
    const { seen, lines, extra } = conflictOn([{ name: "claude-code" }]);
    const result = await go(fakePublisher().publisher, extra);
    expect(result.outcome).toBe("look-again");
    expect(seen).toEqual(["claude-code"]);
    expect(choiceLines(lines)).toEqual([]);
  });

  it("refuses a low quota with one provider as before", async () => {
    const { extra } = conflictOn([{ name: "claude-code" }]);
    await expect(go(fakePublisher().publisher, { ...extra, readQuota: LOW_QUOTA })).rejects.toThrow(/^claude-code's 5-hour is at 1% \(minimum 10%\)/);
  });

  it.each([
    ["an up-to-date branch", () => undefined],
    ["a behind branch Git updates", () => moveBase("base.txt", "base moved\n")],
  ])("reads no quota and looks at no provider for %s", async (_, setUp) => {
    pushBranch();
    setUp();
    writeConfig({ sandbox: "bwrap", providers: RESERVE_PRIMARY, check: ["true"] });
    const readQuota = (): ProviderQuota => {
      throw new Error("no quota read expected");
    };
    const result = await go(fakePublisher().publisher, { agent: NO_AGENT, providerRefusal: REFUSING, readQuota, now: QUOTA_NOW, sandbox: noSandbox() });
    expect(result.outcome).toBe("merged");
  });
});

/**
 * A ticket whose clean Git merge fails `check` until the merger fixes it, in a project with these providers; the
 * merger runs `shells` in turn. Returns the providers given to the merger, the log and the quota reads, each noting
 * whether the check had run by then.
 */
function lateMergerOn(providers: object[], check: string, shells: string[] = [FIX_CHECK]) {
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

describe("isengard merge chooses the provider of a merger that starts after a failed check", () => {
  let restoreHome: () => void;
  let flags = "";
  beforeEach(() => {
    restoreHome = useScratchHome();
  });
  afterEach(() => {
    restoreHome();
    rmSync(flags, { recursive: true, force: true });
  });

  it("leaves a reserve primary alone, says why, and reads no quota before the check fails", async () => {
    const late = lateMergerOn(RESERVE_PRIMARY, BROKEN_BY_MERGE);
    flags = late.flags;
    const result = await go(fakePublisher().publisher, late.extra);
    expect(result.outcome).toBe("look-again");
    expect(late.seen).toEqual(["antigravity"]);
    expect(mergerRunProviders()).toEqual(["antigravity"]);
    expect(choiceLines(late.lines)).toEqual(["The merger runs on antigravity: next in turn."]);
    expect(late.reads.length).toBeGreaterThan(0);
    expect(late.reads.every(Boolean)).toBe(true);
  });

  it("passes over a low provider", async () => {
    const late = lateMergerOn(CODEX_FIRST, BROKEN_BY_MERGE);
    flags = late.flags;
    const result = await go(fakePublisher().publisher, { ...late.extra, readQuota: late.quota(CODEX_LOW) });
    expect(result.outcome).toBe("look-again");
    expect(late.seen).toEqual(["claude-code"]);
    expect(choiceLines(late.lines).at(0)).toMatch(/^The merger runs on claude-code: codex's 5-hour is at 1% \(minimum 10%\), resets /);
  });

  it("starts with --ignore-quota on the first provider whose only obstacle is a low quota", async () => {
    const late = lateMergerOn(CODEX_FIRST, BROKEN_BY_MERGE);
    flags = late.flags;
    const providerRefusal = (provider: string) => (provider === "codex" ? "Codex is not signed in" : undefined);
    const result = await go(fakePublisher().publisher, { ...late.extra, providerRefusal, readQuota: late.quota(LOW_QUOTA), ignoreQuota: true });
    expect(result.outcome).toBe("look-again");
    expect(late.seen).toEqual(["claude-code"]);
    expect(choiceLines(late.lines)).toEqual(["The merger runs on claude-code: Codex is not signed in."]);
  });
});

describe("isengard merge after a failed check, when no provider can run the merger", () => {
  let restoreHome: () => void;
  let flags = "";
  beforeEach(() => {
    restoreHome = useScratchHome();
  });
  afterEach(() => {
    restoreHome();
    rmSync(flags, { recursive: true, force: true });
  });

  it("ends not-merged with each provider's reason and the first reset, pushing nothing and starting no agent", async () => {
    const late = lateMergerOn(CODEX_FIRST, BROKEN_BY_MERGE);
    flags = late.flags;
    const before = remoteHead();
    const { merges, publisher } = fakePublisher();
    const result = await go(publisher, { ...late.extra, readQuota: late.quota(LOW_QUOTA) });
    const reset = formatLocalDateTime("2026-12-24T18:00:00.000Z");
    expect(result.outcome).toBe("not-merged");
    expect(result.reason).toContain(`\`touch '${join(late.flags, "checked")}'; ${BROKEN_BY_MERGE}\``);
    expect(result.reason).toContain(
      `the merger could not start: No provider can run the merger: codex's 5-hour is at 1% (minimum 10%), resets ${reset}; claude-code's 5-hour is at 1% (minimum 10%), resets ${reset}. The first reset is ${reset}.`,
    );
    expect(merges).toEqual([]);
    expect(remoteHead()).toBe(before);
    expect(localHead()).toBe(before);
    expect(late.seen).toEqual([]);
    expect(mergerRuns()).toEqual([]);
    expect(late.reads.every(Boolean)).toBe(true);
  });
});

/** A sandbox that moves the base on origin so that it conflicts with the branch when the `n`th sandbox closes. */
const conflictOnClose = (n: number) => {
  let closes = 0;
  return sandboxWithClose(() => {
    closes++;
    if (closes === n) moveBaseOnRemote("work.txt", "conflicting base\n");
  });
};

describe("isengard merge keeps the merger's provider when it starts over", () => {
  let restoreHome: () => void;
  let flags = "";
  let flaky = "";
  beforeEach(() => {
    restoreHome = useScratchHome();
    flaky = mkdtempSync(join(tmpdir(), "isengard-merge-flaky-late-"));
  });
  afterEach(() => {
    restoreHome();
    rmSync(flags, { recursive: true, force: true });
    rmSync(flaky, { recursive: true, force: true });
  });

  it("runs a merger needed again after the base moved on the provider chosen before", async () => {
    const late = lateMergerOn(RESERVE_PRIMARY, `test -f '${flaky}/ran' || { touch '${flaky}/ran'; exit 1; }`, ["true", RESOLVE_CONFLICT]);
    flags = late.flags;
    const result = await go(fakePublisher().publisher, { ...late.extra, sandbox: conflictOnClose(4) });
    expect(result.outcome).toBe("look-again");
    expect(late.seen).toEqual(["antigravity", "antigravity"]);
    expect(mergerRunProviders()).toEqual(["antigravity", "antigravity"]);
    expect(choiceLines(late.lines)).toEqual(["The merger runs on antigravity: next in turn."]);
  });

  it("ends not-merged when that provider can no longer run, moving to no other", async () => {
    const late = lateMergerOn(RESERVE_PRIMARY, `test -f '${flaky}/ran' || { touch '${flaky}/ran'; exit 1; }`, ["true", RESOLVE_CONFLICT]);
    flags = late.flags;
    const before = remoteHead();
    const providerRefusal = (provider: string) => (late.seen.length > 0 && provider === "antigravity" ? "antigravity can't run here" : undefined);
    const { merges, publisher } = fakePublisher();
    const result = await go(publisher, { ...late.extra, providerRefusal, sandbox: conflictOnClose(4) });
    expect(result.outcome).toBe("not-merged");
    expect(result.reason).toContain("antigravity can't run here");
    expect(late.seen).toEqual(["antigravity"]);
    expect(merges).toEqual([]);
    expect(remoteHead()).toBe(before);
    expect(choiceLines(late.lines)).toHaveLength(1);
  });
});

const namedLines = (lines: string[]) => lines.filter((l) => l.includes("--provider"));
const NO_QUOTA_READ = (): ProviderQuota => {
  throw new Error("no quota read expected");
};

describe("isengard merge --provider names the merger's provider", () => {
  let restoreHome: () => void;
  beforeEach(() => {
    restoreHome = useScratchHome();
  });
  afterEach(() => {
    restoreHome();
  });

  it("runs the merger on the named provider, not the one next in turn, and says so", async () => {
    const { seen, lines, extra } = conflictOn(CODEX_FIRST);
    const result = await go(fakePublisher().publisher, { ...extra, provider: "claude-code" });
    expect(result.outcome).toBe("look-again");
    expect(seen).toEqual(["claude-code"]);
    expect(mergerRunProviders()).toEqual(["claude-code"]);
    expect(choiceLines(lines)).toEqual(["The merger runs on claude-code, as --provider names."]);
  });

  it("runs the merger on a named reserve provider", async () => {
    const { seen, lines, extra } = conflictOn(RESERVE_PRIMARY);
    const result = await go(fakePublisher().publisher, { ...extra, provider: "claude-code" });
    expect(result.outcome).toBe("look-again");
    expect(seen).toEqual(["claude-code"]);
    expect(choiceLines(lines)).toEqual(["The merger runs on claude-code, as --provider names."]);
  });

  it("works as without the flag when it names the only provider", async () => {
    const { seen, lines, extra } = conflictOn([{ name: "claude-code" }]);
    const result = await go(fakePublisher().publisher, { ...extra, provider: "claude-code" });
    expect(result.outcome).toBe("look-again");
    expect(seen).toEqual(["claude-code"]);
    expect(namedLines(lines)).toEqual([]);
  });
});

describe("isengard merge --provider refuses an unlisted name", () => {
  let restoreHome: () => void;
  beforeEach(() => {
    restoreHome = useScratchHome();
  });
  afterEach(() => {
    restoreHome();
  });

  it.each(["copilot", "alternate"])("refuses %s with a ChoiceError before the claim or any record", async (name) => {
    const { seen, extra } = conflictOn(RESERVE_PRIMARY);
    const refused = go(fakePublisher().publisher, { ...extra, provider: name });
    await expect(refused).rejects.toBeInstanceOf(ChoiceError);
    await expect(refused).rejects.toThrow(`Unknown provider "${name}". Use one of: claude-code, antigravity.`);
    expect(seen).toEqual([]);
    expect(hasRecords()).toBe(false);
    expect(claimHolder(dir)).toBeUndefined();
  });

  it("refuses it for a merge that would need no agent too", async () => {
    pushBranch();
    writeConfig({ sandbox: "bwrap", providers: RESERVE_PRIMARY });
    const refused = go(fakePublisher().publisher, { agent: NO_AGENT, readQuota: NO_QUOTA_READ, now: QUOTA_NOW, sandbox: noSandbox(), provider: "codex" });
    await expect(refused).rejects.toBeInstanceOf(ChoiceError);
    expect(hasRecords()).toBe(false);
    expect(claimHolder(dir)).toBeUndefined();
  });
});

describe("isengard merge --provider never replaces the named provider", () => {
  let restoreHome: () => void;
  beforeEach(() => {
    restoreHome = useScratchHome();
  });
  afterEach(() => {
    restoreHome();
  });

  it("refuses a named provider that is low, with the reason and the reset, before anything starts", async () => {
    const { seen, extra } = conflictOn(CODEX_FIRST);
    const refused = go(fakePublisher().publisher, { ...extra, provider: "codex", readQuota: CODEX_LOW });
    await expect(refused).rejects.toThrow(`codex's 5-hour is at 1% (minimum 10%), resets ${formatLocalDateTime("2026-12-24T18:00:00.000Z")}`);
    expect(seen).toEqual([]);
    expect(hasRecords()).toBe(false);
  });

  it("starts a named provider that is only low with --ignore-quota", async () => {
    const { seen, extra } = conflictOn(CODEX_FIRST);
    const result = await go(fakePublisher().publisher, { ...extra, provider: "codex", readQuota: CODEX_LOW, ignoreQuota: true });
    expect(result.outcome).toBe("look-again");
    expect(seen).toEqual(["codex"]);
  });

  it("refuses a named provider that is not signed in, even with --ignore-quota", async () => {
    const { seen, extra } = conflictOn(CODEX_FIRST);
    const providerRefusal = (provider: string) => (provider === "codex" ? "Codex is not signed in" : undefined);
    const refused = go(fakePublisher().publisher, { ...extra, providerRefusal, provider: "codex", ignoreQuota: true });
    await expect(refused).rejects.toThrow("Codex is not signed in");
    expect(seen).toEqual([]);
  });

  it("refuses a named provider held by another project", async () => {
    const { seen, extra } = conflictOn(CODEX_FIRST);
    const other = holdForOtherProject();
    try {
      await expect(go(fakePublisher().publisher, { ...extra, provider: "codex" })).rejects.toThrow();
    } finally {
      other.release();
    }
    expect(seen).toEqual([]);
    expect(hasRecords()).toBe(false);
  });

  it("refuses a named provider with no model for the merger", async () => {
    const { seen, extra } = conflictOn([{ name: "claude-code" }, COPILOT_ENTRY]);
    await expect(go(fakePublisher().publisher, { ...extra, provider: "copilot" })).rejects.toThrow("copilot has no model for the merger.");
    expect(seen).toEqual([]);
  });
});

describe("isengard merge --provider after a failed check", () => {
  let restoreHome: () => void;
  let flags = "";
  beforeEach(() => {
    restoreHome = useScratchHome();
  });
  afterEach(() => {
    restoreHome();
    rmSync(flags, { recursive: true, force: true });
  });

  it("runs the late merger on the named provider, with the line", async () => {
    const late = lateMergerOn(RESERVE_PRIMARY, BROKEN_BY_MERGE);
    flags = late.flags;
    const result = await go(fakePublisher().publisher, { ...late.extra, provider: "claude-code" });
    expect(result.outcome).toBe("look-again");
    expect(late.seen).toEqual(["claude-code"]);
    expect(choiceLines(late.lines)).toEqual(["The merger runs on claude-code, as --provider names."]);
  });

  it("ends not-merged when the named provider is low, moving to no other", async () => {
    const late = lateMergerOn(CODEX_FIRST, BROKEN_BY_MERGE);
    flags = late.flags;
    const before = remoteHead();
    const { merges, publisher } = fakePublisher();
    const result = await go(publisher, { ...late.extra, provider: "codex", readQuota: late.quota(CODEX_LOW) });
    expect(result.outcome).toBe("not-merged");
    expect(result.reason).toContain(`the merger could not start: codex's 5-hour is at 1% (minimum 10%), resets ${formatLocalDateTime("2026-12-24T18:00:00.000Z")}`);
    expect(late.seen).toEqual([]);
    expect(merges).toEqual([]);
    expect(remoteHead()).toBe(before);
  });
});

describe("isengard merge --provider with a resumed Question or no agent", () => {
  let restoreHome: () => void;
  beforeEach(() => {
    restoreHome = useScratchHome();
  });
  afterEach(() => {
    restoreHome();
  });

  it("continues a resumed merger on the provider that asked, saying --provider was not used", async () => {
    const { seen, lines, extra } = conflictOn(RESERVE_PRIMARY);
    expect((await go(fakePublisher().publisher, { ...extra, agent: onGivenProvider(seen, [MERGER_ASKS]) })).outcome).toBe("asked");
    await answer({ cwd: dir, ticket: "f/01", text: "Keep both.", noResume: true, log: quiet, warn: quiet });
    const asked = lines.length;
    const providerRefusal = (provider: string) => (provider === "claude-code" ? "claude-code can't run here" : undefined);
    const result = await go(fakePublisher().publisher, { ...extra, providerRefusal, agent: onGivenProvider(seen, [RESOLVE_CONFLICT]), provider: "claude-code" });
    expect(result.outcome).toBe("look-again");
    expect(seen).toEqual(["antigravity", "antigravity"]);
    expect(namedLines(lines.slice(asked))).toEqual(["Ignoring --provider claude-code: continuing the merger on antigravity."]);
    expect(choiceLines(lines.slice(asked))).toEqual([]);
  });

  it("reads no quota, checks no provider and prints no line about it when no agent is needed", async () => {
    pushBranch();
    writeConfig({ sandbox: "bwrap", providers: RESERVE_PRIMARY, check: ["true"] });
    const lines: string[] = [];
    const log = (line: string) => {
      lines.push(line);
    };
    const result = await go(fakePublisher().publisher, { agent: NO_AGENT, providerRefusal: REFUSING, readQuota: NO_QUOTA_READ, now: QUOTA_NOW, sandbox: noSandbox(), provider: "antigravity", log });
    expect(result.outcome).toBe("merged");
    expect(namedLines(lines)).toEqual([]);
    expect(choiceLines(lines)).toEqual([]);
  });
});
