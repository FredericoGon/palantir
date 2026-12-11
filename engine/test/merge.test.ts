import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { merge } from "../src/merge.ts";
import { appendRecord, RECORD_SCHEMA_VERSION } from "../src/records.ts";
import type { OpenPullRequest, Publisher } from "../src/publisher.ts";
import { tickets } from "../src/overview.ts";
import { watchSkip } from "../src/session.ts";

let dir: string;
let remote: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const TICKET = ".scratch/f/issues/01-first.md";
const BRANCH = "sandcastle/f/01-first";
const ticketText = (status: string) => `# 01: First\n\n**What to build:** a\n\n**Blocked by:** None\n\n**Status:** ${status}\n`;

function fakePublisher(overrides: Partial<OpenPullRequest> | null = {}, refuse?: string) {
  const merges: { number: number; head: string }[] = [];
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
    async mergePullRequest({ number, head }) {
      if (refuse) throw new Error(refuse);
      merges.push({ number, head });
    },
  };
  return { merges, publisher };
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
    const { merges, publisher } = fakePublisher();
    const head = git(dir, "rev-parse", `origin/${BRANCH}`);
    const result = await go(publisher, { head: head.slice(0, 10) });
    expect(result).toMatchObject({ outcome: "merged", pullRequest: "https://example.test/pull/7" });
    expect(merges).toEqual([{ number: 7, head }]);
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
    expect(RECORD_SCHEMA_VERSION).toBe(7);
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

  it("refuses a ticket whose status on the branch is not done, and says --checked comes later for ready-for-human", async () => {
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
    rmSync(join(dir, ".isengard"), { recursive: true });

    mkdirSync(join(dir, ".isengard"));
    writeFileSync(
      join(dir, ".isengard/status.json"),
      JSON.stringify({ state: "running", pid: process.pid, queue: [], skipped: [], finished: [], current: null }),
    );
    await expect(go(fakePublisher().publisher)).rejects.toThrow(/session is running/);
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

  it("ends not-merged with a reason when the branch is behind the base, merging nothing", async () => {
    pushBranch();
    writeFileSync(join(dir, "base.txt"), "base moved\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "base moves");
    git(dir, "push", "-q", "origin", "main");
    const { merges, publisher } = fakePublisher();
    const result = await go(publisher);
    expect(result).toMatchObject({ outcome: "not-merged", reason: expect.stringContaining("behind origin/main") });
    expect(merges).toEqual([]);
    expect(records()[0]).toMatchObject({ outcome: "not-merged", reason: expect.stringContaining("merger isn't available yet"), startedBy: "merge" });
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
  const remoteHas = () => git(remote, "branch", "--list", BRANCH) !== "";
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
