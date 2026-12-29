import { ISENGARD_MARKER } from "../src/core/pull-request-marker.ts";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Publisher } from "../src/publisher.ts";
import type { ProviderQuota } from "../src/quota.ts";
import { MERGE_ANALYSIS_REFUSED, MERGE_ANALYSIS_STOPPED } from "../src/core/merge-check.ts";
import { latestFailingCheck } from "../src/adapters/fix-check.ts";
import { appendRecord, RECORD_SCHEMA_VERSION } from "../src/records.ts";
import { readStatus } from "../src/status.ts";
import {
  ANALYSIS_FINDING,
  ANALYSIS_NOTICE,
  ANALYSIS_TOKEN,
  BRANCH,
  BROKEN_BY_MERGE,
  FAILING,
  FAILS_ON_RESOLUTION,
  FIX_CHECK,
  LOW_QUOTA,
  MERGE,
  MERGER_ASKS,
  NO_AGENT,
  NO_FINDINGS,
  QUOTA_NOW,
  RESOLVE_CONFLICT,
  RETRO_LESSON,
  conflictMerger,
  dir,
  fakeMerger,
  fakePublisher,
  git,
  githubChecks,
  go,
  goChecked,
  goFixing,
  hasRecords,
  lastTicketRecord,
  localHead,
  mergerRuns,
  moveBase,
  passedBuild,
  pushBranch,
  quiet,
  records,
  remoteHead,
  sandboxWithClose,
  sandcastleWorktrees,
  useScratchHome,
  writeConfig,
  writeMergeAnalysis,
  useMergeFixture,
  baseCheckBranches,
  CHECK_WRITES,
} from "./merge-fixture.ts";
import { timeLimit } from "./time-limit.ts";

vi.setConfig({ testTimeout: timeLimit(60_000) });

useMergeFixture();

let home: string;

const withAgent = (agent: (role: string) => AgentProvider) => ({ agent, sandbox: noSandbox() });

function registerMergerUpdateTests(): void {
  it("runs the merger on origin's base commit even when the local base differs, pushes and merges, leaving the base's commits out of the run record", async () => {
    pushBranch();
    const baseCommit = moveBase("base.txt", "base moved\n");
    git(dir, "reset", "-q", "--hard", "HEAD~1");
    const before = remoteHead();
    const prompts: string[] = [];
    const { merges, comments, publisher } = fakePublisher();
    const result = await go(
      publisher,
      withAgent(fakeMerger({ shell: MERGE }, NO_FINDINGS, prompts)),
    );
    expect(result.outcome).toBe("merged");
    expect(prompts[0]).toContain(`Merge the commit \`${baseCommit}\``);
    expect(prompts[0]).toContain("# Role: merger");
    expect(prompts[0]).toContain("**What to build:** a");
    expect(merges).toHaveLength(1);
    const pushed = merges.at(0)?.head;
    if (pushed === undefined) throw new Error("no merged head");
    expect(pushed).not.toBe(before);
    expect(git(dir, "merge-base", "--is-ancestor", baseCommit, pushed)).toBe("");
    expect(comments).toEqual([]);
    const run = records().find((r) => r.kind === "run");
    expect(run).toMatchObject({
      role: "merger",
      outcome: "committed",
      retro: { outcome: "done" },
    });
    expect(run?.roleHash).toMatch(/^[0-9a-f]{12}$/);
    expect(run?.commits).toHaveLength(1);
    expect(run?.commits).not.toContain(baseCommit);
    const commit = run?.commits.at(0);
    if (commit === undefined) throw new Error("no merger commit");
    expect(git(dir, "log", "-1", "--format=%P", commit).split(" ")).toContain(baseCommit);
    expect(records().at(-1)).toMatchObject({
      kind: "ticket",
      outcome: "merged",
      startedBy: "merge",
    });
  });

  it("ends look-again for a resolved conflict: pushed, one comment with the merge message, not merged; a second merge needs no agent", async () => {
    pushBranch();
    moveBase("work.txt", "base version\n");
    const { merges, comments, publisher } = fakePublisher();
    const resolve = `git merge --no-edit $BASE >/dev/null; echo resolved > work.txt; git add work.txt; git commit -q -m 'Merge base

Conflicted files:
- work.txt: kept both ideas'`;
    const result = await go(publisher, withAgent(fakeMerger({ shell: resolve }, NO_FINDINGS)));
    expect(result).toMatchObject({
      outcome: "look-again",
      pullRequest: "https://example.test/pull/7",
    });
    expect(merges).toEqual([]);
    expect(comments).toHaveLength(1);
    expect(comments.at(0)?.body).toContain("Conflicted files:\n- work.txt: kept both ideas");
    expect(comments.at(0)?.body).toMatch(/merge once more/);
    expect(remoteHead()).toBe(git(dir, "rev-parse", BRANCH));
    expect(records().at(-1)).toMatchObject({ kind: "ticket", outcome: "look-again" });

    const second = fakePublisher();
    const again = await go(second.publisher, {
      agent: () => {
        throw new Error("no agent expected");
      },
    });
    expect(again.outcome).toBe("merged");
    expect(second.merges).toHaveLength(1);
    expect(records().filter((r) => r.kind === "run")).toHaveLength(1);
  });
}

function registerMergerCommentTests(): void {
  it("ends the look-again comment with Isengard's hidden marker", async () => {
    pushBranch();
    moveBase("work.txt", "base version\n");
    const { comments, publisher } = fakePublisher();
    const resolve =
      "git merge --no-edit $BASE >/dev/null; echo resolved > work.txt; git add work.txt; git commit -q -m 'Merge base'";
    const result = await go(publisher, withAgent(fakeMerger({ shell: resolve }, NO_FINDINGS)));
    expect(result.outcome).toBe("look-again");
    expect(comments).toHaveLength(1);
    expect(comments.map((c) => c.body.endsWith(`\n\n${ISENGARD_MARKER}`))).toEqual([true]);
  });

  it("ends look-again when the agent also changes a file in a clean merge, and lists the later commit", async () => {
    pushBranch();
    moveBase("base.txt", "base moved\n");
    const { merges, comments, publisher } = fakePublisher();
    const result = await go(
      publisher,
      withAgent(
        fakeMerger(
          {
            shell: `${MERGE}; echo fix > fix.txt; git add fix.txt; git commit -qm 'Fix the tests'`,
          },
          NO_FINDINGS,
        ),
      ),
    );
    expect(result.outcome).toBe("look-again");
    expect(merges).toEqual([]);
    expect(comments.at(0)?.body).toContain("Other commits in this update:");
    expect(comments.at(0)?.body).toContain("Fix the tests");
  });

  it("ends look-again when the retro commits a lesson in a clean merge", async () => {
    pushBranch();
    moveBase("base.txt", "base moved\n");
    const { merges, comments, publisher } = fakePublisher();
    const retro = {
      shell: "echo lesson > lesson.md; git add lesson.md; git commit -qm 'Add a lesson'",
      text: `<retro>\n${JSON.stringify(RETRO_LESSON)}\n</retro>`,
    };
    const result = await go(publisher, withAgent(fakeMerger({ shell: MERGE }, retro)));
    expect(result.outcome).toBe("look-again");
    expect(merges).toEqual([]);
    expect(comments).toHaveLength(1);
    expect(comments.at(0)?.body).toContain("Add a lesson");
  });

  it("reads the merger's commits when .git/commondir became a directory", async () => {
    pushBranch();
    moveBase("base.txt", "base moved\n");
    await go(
      fakePublisher().publisher,
      withAgent(fakeMerger({ shell: `${MERGE}; mkdir "${dir}/.git/commondir"` }, NO_FINDINGS)),
    );
    expect(records()).toContainEqual(
      expect.objectContaining({ kind: "run", role: "merger", outcome: "committed" }),
    );
    expect(existsSync(join(dir, ".git/commondir"))).toBe(false);
  });
}

function registerUnsuccessfulMergerTests(): void {
  it("fails the run when the result lacks the base commit, leaving both branches where they were", async () => {
    pushBranch();
    moveBase("base.txt", "base moved\n");
    const before = remoteHead();
    const { merges, comments, publisher } = fakePublisher();
    const result = await go(
      publisher,
      withAgent(
        fakeMerger(
          { shell: "echo x > x.txt; git add x.txt; git commit -qm 'not a merge'" },
          NO_FINDINGS,
        ),
      ),
    );
    expect(result.outcome).toBe("not-merged");
    expect(result.reason).toContain("does not contain");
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
    check(
      await go(
        publisher,
        withAgent(fakeMerger({ shell: `${MERGE}; echo dirty > d.txt`, fail: true }, null)),
      ),
    );
    expect(
      records()
        .filter((r) => r.kind === "run")
        .at(-1),
    ).toMatchObject({ outcome: "failed" });
    check(await go(publisher, withAgent(fakeMerger({ shell: "true" }, NO_FINDINGS))));
    expect(
      records()
        .filter((r) => r.kind === "run")
        .at(-1),
    ).toMatchObject({ outcome: "no-commits" });
    const stopping = go(publisher, withAgent(fakeMerger({ shell: "sleep 30" }, null)));
    await new Promise((resolve) => setTimeout(resolve, 1500));
    process.emit("SIGINT");
    check(await stopping);
    expect(merges).toEqual([]);
  });
}

function registerMergerStopAndWaitTests(): void {
  it("pushes nothing and restores the local branch when stopped during the retro, after the merger committed", async () => {
    pushBranch();
    moveBase("base.txt", "base moved\n");
    const before = remoteHead();
    const { merges, publisher } = fakePublisher();
    const retroStarted = join(home, "retro-started");
    const stopping = go(
      publisher,
      withAgent(
        fakeMerger(
          { shell: MERGE },
          { shell: `touch ${retroStarted}; sleep 30`, text: NO_FINDINGS.text },
        ),
      ),
    );
    await vi.waitFor(
      () => {
        expect(existsSync(retroStarted)).toBe(true);
      },
      {
        timeout: timeLimit(20_000),
        interval: 50,
      },
    );
    process.emit("SIGINT");
    const result = await stopping;
    expect(result.outcome).toBe("not-merged");
    expect(result.reason).toContain("stopped");
    expect(merges).toEqual([]);
    expect(remoteHead()).toBe(before);
    expect(git(dir, "rev-parse", BRANCH)).toBe(before);
    expect(git(dir, "worktree", "list")).not.toContain("sandcastle");
  });

  it("merges after the checks pass on the pushed commit", async () => {
    pushBranch();
    moveBase("base.txt", "base moved\n");
    const { merges, publisher, clock, lookup } = githubChecks(() => ({ checks: [passedBuild] }));
    const before = remoteHead();
    const result = await go(publisher, {
      ...clock,
      ...withAgent(fakeMerger({ shell: MERGE }, NO_FINDINGS)),
    });
    expect(result.outcome).toBe("merged");
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(clock.sleep).toHaveBeenCalledWith(15_000, expect.any(AbortSignal));
    expect(merges).toHaveLength(1);
    expect(merges.at(0)?.head).not.toBe(before);
  });
}

function registerMergerRetryAndGitVersionTests(): void {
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
    writeFileSync(
      join(stubs, "git"),
      `#!/bin/sh\nif [ "$1" = version ]; then echo 'git version 2.30.2'; exit 0; fi\nexec ${real} "$@"\n`,
      { mode: 0o755 },
    );
    const path = process.env.PATH;
    process.env.PATH = path === undefined ? stubs : `${stubs}:${path}`;
    try {
      await expect(go(fakePublisher().publisher)).rejects.toThrow(
        /Git 2\.38 or newer is needed to merge \(this is 2\.30\)/,
      );
    } finally {
      if (path === undefined) delete process.env.PATH;
      else process.env.PATH = path;
      rmSync(stubs, { recursive: true, force: true });
    }
    expect(hasRecords()).toBe(false);
  });
}

describe("isengard merge with the merger", () => {
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "isengard-merge-home-"));
    process.env.ISENGARD_HOME = home;
  });

  afterEach(() => {
    delete process.env.ISENGARD_HOME;
    rmSync(home, { recursive: true, force: true });
  });

  registerMergerUpdateTests();

  registerMergerCommentTests();

  registerUnsuccessfulMergerTests();

  registerMergerStopAndWaitTests();

  registerMergerRetryAndGitVersionTests();
});

/** Passes on the branch and its merge, fails on the base alone. */
const FAILS_ON_BASE_ONLY = "test -f work.txt";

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
      if (git(path, "branch", "--show-current").startsWith("isengard/base-check-"))
        controller.abort();
    });
    const { publisher } = fakePublisher();
    const result = await goFixing(publisher, RESOLVE_CONFLICT, [], {
      sandbox,
      signal: controller.signal,
    });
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
    expect(lastTicketRecord()).toMatchObject({
      merge: { agent: true, check: { outcome: "passed" } },
    });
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
    expect(lastTicketRecord()).toMatchObject({
      merge: { agent: true, baseCheck: { outcome: "failed" } },
    });
  });

  it("restores the branch when setup fails in the resolution's check sandbox", async () => {
    writeConfig({ check: ["true"], setup: ['test "$(cat work.txt)" != resolved'] });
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
    const result = await goFixing(publisher, RESOLVE_CONFLICT, [], {
      agent: conflictMerger("exit 1"),
    });
    expect(result.outcome).toBe("not-merged");
    expect(result.reason).toContain("The merger failed");
    expect(remoteHead()).toBe(before);
    expect(localHead()).toBe(before);
    expect(mergerRuns().at(1)).toMatchObject({
      checkFixUp: true,
      start: "resumed",
      outcome: "failed",
    });
    expect(lastTicketRecord().merge?.check?.attempts).toHaveLength(1);
    expect(sandcastleWorktrees()).toEqual([]);
  });
});

async function fixesCheckAfterConflictResolution(missing: boolean) {
  const prompts: string[] = [];
  const log = vi.fn<(line: string) => void>();
  const { comments, publisher } = fakePublisher();
  const result = await goFixing(publisher, RESOLVE_CONFLICT, [], {
    agent: conflictMerger(FIX_CHECK, { missing, prompts }),
    log,
  });
  expect(result.outcome).toBe("look-again");
  expect(git(dir, "log", "-1", "--format=%s", remoteHead())).toBe("Fix the check");
  expect(comments).toHaveLength(1);
  expect(comments.at(0)?.body).not.toContain("resolution-failed");
  expect(mergerRuns()).toHaveLength(2);
  expect(mergerRuns().at(0)).toMatchObject({
    agentSession: "s-merge",
    retro: { outcome: "done" },
  });
  expect(mergerRuns().at(1)).toMatchObject({
    checkFixUp: true,
    start: missing ? "fresh" : "resumed",
    retro: { outcome: "done" },
  });
  if (missing)
    expect(mergerRuns().at(1)).toHaveProperty(
      "startReason",
      'resumeSession "s-merge" not found under /fake',
    );
  expect(prompts.at(2)).toContain(`### \`${FAILS_ON_RESOLUTION}\``);
  expect(prompts.at(2)).toContain("resolution-failed");
  expect(
    log.mock.calls.filter(([line]) => line.startsWith("Running check for the base commit")),
  ).toHaveLength(1);
  expect(lastTicketRecord()).toMatchObject({
    merge: { agent: true, check: { outcome: "fixed" }, baseCheck: { outcome: "passed" } },
  });
}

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

  it.each([false, true])(
    "fixes the check and ends look-again with a separate run and retro (session missing: %s)",
    fixesCheckAfterConflictResolution,
  );

  it("restores the branch and keeps both check failures local when the fix-up fails the check", async () => {
    const { merges, comments, publisher } = fakePublisher();
    const result = await goFixing(publisher, RESOLVE_CONFLICT, [], {
      agent: conflictMerger("true"),
    });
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
    const readQuota = vi
      .fn<(provider: string) => ProviderQuota | undefined>()
      .mockReturnValueOnce(undefined)
      .mockImplementation(LOW_QUOTA);
    const { publisher } = fakePublisher();
    const result = await goFixing(publisher, RESOLVE_CONFLICT, [], { readQuota, now: QUOTA_NOW });
    expect(result.outcome).toBe("not-merged");
    expect(result.reason).toMatch(/at 1% \(minimum 10%\), resets /);
    expect(remoteHead()).toBe(before);
    expect(localHead()).toBe(before);
    expect(mergerRuns()).toHaveLength(1);
  });

  it.each([1, 2, 3])(
    "restores the branch when stopped during check invocation %s",
    async (stopAt) => {
      const controller = new AbortController();
      let checks = 0;
      const log = (line: string): void => {
        if (line.startsWith("Running check for") && ++checks === stopAt) controller.abort();
      };
      const { comments, merges, publisher } = fakePublisher();
      const result = await goFixing(publisher, RESOLVE_CONFLICT, [], {
        agent: conflictMerger(FIX_CHECK),
        log,
        signal: controller.signal,
      });
      expect(result.outcome).toBe("not-merged");
      expect(result.reason).toContain("The merge was stopped during the check");
      expect(remoteHead()).toBe(before);
      expect(localHead()).toBe(before);
      expect(comments).toEqual([]);
      expect(merges).toEqual([]);
      expect(mergerRuns()).toHaveLength(stopAt === 3 ? 2 : 1);
      expect(baseCheckBranches()).toBe("");
      expect(sandcastleWorktrees()).toEqual([]);
    },
  );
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
    expect(mergerRuns()).toEqual([
      expect.objectContaining({ role: "merger", outcome: "committed" }),
    ]);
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
    expect(git(dir, "log", "-1", "--format=%P", merges.at(0)?.head ?? "")).toBe(
      `${before} ${baseCommit}`,
    );
    expect(comments).toEqual([]);
    expect(mergerRuns()).toEqual([
      expect.objectContaining({ role: "merger", outcome: "no-commits" }),
    ]);
    expect(lastTicketRecord()).toMatchObject({
      outcome: "merged",
      merge: { agent: true, check: { outcome: "fixed" }, baseCheck: { outcome: "passed" } },
    });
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
    const result = await goFixing(
      publisher,
      "echo no > other.txt; git add other.txt; git commit -qm 'Not a fix'",
    );
    expect(result.outcome).toBe("not-merged");
    expect(merges).toEqual([]);
    expect(comments).toEqual([]);
    expect(remoteHead()).toBe(before);
    expect(localHead()).toBe(before);
    const record = lastTicketRecord();
    expect(record).toMatchObject({
      outcome: "not-merged",
      merge: { agent: true, check: { outcome: "failed" } },
    });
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
    const result = await go(publisher, {
      agent: NO_AGENT,
      sandbox: noSandbox(),
      readQuota: LOW_QUOTA,
      now: QUOTA_NOW,
      log: quiet,
      warn: quiet,
    });
    expect(result.outcome).toBe("not-merged");
    expect(result.reason).toMatch(/at 1% \(minimum 10%\), resets /);
    expect(result.reason).toContain(`\`${BROKEN_BY_MERGE}\``);
    expect(result.reason).not.toContain("broke-here");
    expect(merges).toEqual([]);
    expect(remoteHead()).toBe(before);
    expect(localHead()).toBe(before);
    expect(mergerRuns()).toEqual([]);
    expect(lastTicketRecord()).toMatchObject({
      outcome: "not-merged",
      merge: { agent: false, baseCheck: { outcome: "passed" } },
    });
  });

  it("ends not-merged when the provider can't run", async () => {
    const result = await goChecked(fakePublisher().publisher);
    expect(result.outcome).toBe("not-merged");
    expect(result.reason).toMatch(/merger could not start: the provider can't run here/);
    expect(remoteHead()).toBe(before);
    expect(mergerRuns()).toEqual([]);
  });

  it("runs the merger with a low quota and --ignore-quota", async () => {
    const result = await goFixing(fakePublisher().publisher, FIX_CHECK, [], {
      readQuota: LOW_QUOTA,
      now: QUOTA_NOW,
      ignoreQuota: true,
    });
    expect(result.outcome).toBe("look-again");
    expect(mergerRuns()).toEqual([expect.objectContaining({ role: "merger" })]);
  });
});

function readMergerAnalysisReport(reportPath: string) {
  const [branch, base, commit, head, token, originAtAnalysis] = readFileSync(reportPath, "utf8")
    .trimEnd()
    .split("\n");
  return { branch, base, commit, head, token, originAtAnalysis };
}

function expectCleanPublicText(text: string, command: string): void {
  expect(text).not.toContain(command);
  expect(text).not.toContain("analyze-private.sh");
  expect(text).not.toContain(ANALYSIS_FINDING);
  expect(text).not.toContain(ANALYSIS_TOKEN);
  expect(text).not.toContain("could not be reached");
}

function expectCleanPublicComments(
  comments: readonly { readonly body: string }[],
  command: string,
): void {
  expect(comments.length).toBeGreaterThan(0);
  for (const comment of comments) expectCleanPublicText(comment.body, command);
}

async function analyzesPassingConflictResolution(before: string): Promise<void> {
  const fixture = writeMergeAnalysis({ exitCode: 0, check: "test -f work.txt" });
  const prompts: string[] = [];
  const { merges, comments, publisher } = fakePublisher();
  const result = await goFixing(publisher, RESOLVE_CONFLICT, prompts);
  expect(result.outcome).toBe("look-again");
  expect(merges).toEqual([]);
  const pushed = remoteHead();
  expect(prompts.at(0)).toContain(ANALYSIS_NOTICE);
  expect(prompts.at(0)).not.toContain(ANALYSIS_TOKEN);
  expect(prompts.at(0)).not.toContain("MERGE_ANALYZER_TOKEN");
  expect(readMergerAnalysisReport(fixture.reportPath)).toEqual({
    branch: BRANCH,
    base: "main",
    commit: pushed,
    head: pushed,
    token: ANALYSIS_TOKEN,
    originAtAnalysis: before,
  });
  expect(readFileSync(fixture.tracePath, "utf8").match(/^(check|analysis)/gm)).toEqual([
    "check",
    "analysis",
  ]);
  expect(comments).toHaveLength(1);
  expect(comments.at(0)?.body).toContain(
    `Analysis passed on commit \`${git(dir, "rev-parse", "--short", pushed)}\`.`,
  );
  expectCleanPublicComments(comments, fixture.command);
  expect(lastTicketRecord().analysis?.outcome).toBe("passed");
  expect(readStatus(dir)?.finished.at(0)?.analysis).toEqual({ state: "passed" });
}

async function analyzesConflictCheckFixUp(before: string): Promise<void> {
  const fixture = writeMergeAnalysis({ exitCode: 1, check: FAILS_ON_RESOLUTION });
  const { merges, comments, publisher } = fakePublisher();
  const refused = await goFixing(publisher, RESOLVE_CONFLICT, [], {
    agent: conflictMerger(FIX_CHECK),
  });
  expect(refused).toMatchObject({ outcome: "not-merged", reason: MERGE_ANALYSIS_REFUSED });
  expect(remoteHead()).toBe(before);
  expect(localHead()).toBe(before);
  expect([merges, comments]).toEqual([[], []]);
  expect(mergerRuns()).toHaveLength(2);
  expect(readFileSync(fixture.tracePath, "utf8").match(/^(check|analysis)/gm)).toEqual([
    "check",
    "check",
    "check",
    "analysis",
  ]);

  const passedFixture = writeMergeAnalysis({ exitCode: 0, check: FAILS_ON_RESOLUTION });
  const next = fakePublisher();
  const passed = await goFixing(next.publisher, RESOLVE_CONFLICT, [], {
    agent: conflictMerger(FIX_CHECK),
  });
  expect(passed.outcome).toBe("look-again");
  const pushed = remoteHead();
  expect(readMergerAnalysisReport(passedFixture.reportPath).commit).toBe(pushed);
  expect(next.comments).toHaveLength(1);
  expect(next.comments.at(0)?.body).toContain(
    `Analysis passed on commit \`${git(dir, "rev-parse", "--short", pushed)}\`.`,
  );
  expectCleanPublicComments(next.comments, passedFixture.command);
}

describe("isengard merge analyzes conflict resolutions and check fix-ups", () => {
  let restoreHome: () => void;
  let before: string;
  beforeEach(() => {
    restoreHome = useScratchHome();
    vi.stubEnv("MERGE_ANALYZER_TOKEN", ANALYSIS_TOKEN);
    pushBranch();
    before = remoteHead();
    moveBase("work.txt", "base version\n");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    restoreHome();
  });

  it("analyzes a passing conflict resolution after check and before push, keeping the prompt notice", () =>
    analyzesPassingConflictResolution(before));

  it("analyzes the final tip after a conflict check fix-up passes and refuses without pushing", () =>
    analyzesConflictCheckFixUp(before));

  it("skips analysis when the final check after a conflict fix-up fails", async () => {
    const fixture = writeMergeAnalysis({ exitCode: 0, check: FAILS_ON_RESOLUTION });
    const result = await goFixing(fakePublisher().publisher, RESOLVE_CONFLICT, [], {
      agent: conflictMerger("true"),
    });
    expect(result.outcome).toBe("not-merged");
    expect(existsSync(fixture.reportPath)).toBe(false);
    expect("analysis" in lastTicketRecord()).toBe(false);
  });

  it("leaves origin and the pull request unchanged when analysis refuses after a passing check", async () => {
    const fixture = writeMergeAnalysis({ exitCode: 1, check: "test -f work.txt" });
    const { merges, comments, publisher } = fakePublisher();
    const result = await goFixing(publisher, RESOLVE_CONFLICT);
    expect(result).toMatchObject({ outcome: "not-merged", reason: MERGE_ANALYSIS_REFUSED });
    expectCleanPublicText(result.reason ?? "", fixture.command);
    expect(remoteHead()).toBe(before);
    expect(localHead()).toBe(before);
    expect([merges, comments]).toEqual([[], []]);
    expect(mergerRuns()).toHaveLength(1);
    expect(lastTicketRecord().analysis?.outcome).toBe("refused");
    expect(sandcastleWorktrees()).toEqual([]);
    expect(baseCheckBranches()).toBe("");
  });
});

async function reportsNoCheckLookAgainDisposition(): Promise<void> {
  moveBase("work.txt", "base version\n");
  const passedFixture = writeMergeAnalysis({ exitCode: 0 });
  const first = fakePublisher();
  expect((await goFixing(first.publisher, RESOLVE_CONFLICT)).outcome).toBe("look-again");
  const firstPushed = remoteHead();
  expect(first.comments).toHaveLength(1);
  const firstBody = first.comments.at(0)?.body ?? "";
  expect(firstBody).toContain("This project has no `check`");
  expect(firstBody).toContain(
    `Analysis passed on commit \`${git(dir, "rev-parse", "--short", firstPushed)}\`.`,
  );
  expectCleanPublicComments(first.comments, passedFixture.command);

  moveBase("work.txt", "base version 2\n");
  const unavailableFixture = writeMergeAnalysis({ exitCode: 75 });
  const warnings: string[] = [];
  const second = fakePublisher();
  const secondResult = await goFixing(second.publisher, RESOLVE_CONFLICT, [], {
    warn: (line) => warnings.push(line),
  });
  expect(secondResult.outcome).toBe("look-again");
  expect(warnings.some((w) => w.includes("analysis could not be completed"))).toBe(true);
  expect(second.comments).toHaveLength(1);
  expect(second.comments.at(0)?.body).toContain("Analysis was not completed.");
  expectCleanPublicComments(second.comments, unavailableFixture.command);
}

async function clearsEarlierRefusalAfterPushedNotMergedPass(before: string): Promise<void> {
  appendRecord(dir, {
    schemaVersion: RECORD_SCHEMA_VERSION,
    kind: "ticket",
    session: "s0",
    project: "p",
    ticket: "f/01",
    ticketPath: ".scratch/f/issues/01-first.md",
    branch: BRANCH,
    startedAt: "2026-12-24T12:00:00.000Z",
    ticketBlob: null,
    startedBy: "run",
    endedAt: "2026-12-24T12:01:00.000Z",
    outcome: "check-failed",
    pullRequest: "https://example.test/pull/7",
    analysis: {
      outcome: "refused",
      attempts: [
        {
          outcome: "refused",
          commit: before,
          commands: [
            {
              command: "sh ./analyze.sh",
              exitCode: 1,
              timedOut: false,
              durationMs: 5,
              output: "earlier published finding",
            },
          ],
        },
      ],
    },
  });
  expect(latestFailingCheck(dir, "f/01")).toContain("earlier published finding");
  writeMergeAnalysis({ exitCode: 0 });
  const { publisher } = fakePublisher({}, "branch protection blocked merge");
  const result = await goFixing(publisher, MERGE);
  expect(result.outcome).toBe("not-merged");
  expect(remoteHead()).not.toBe(before);
  expect(lastTicketRecord()).toMatchObject({
    outcome: "not-merged",
    merge: { agent: true, pushed: true },
    analysis: { outcome: "passed" },
  });
  expect(latestFailingCheck(dir, "f/01")).toBeNull();
}

describe("isengard merge analyzes merger commits on the no-check route", () => {
  let restoreHome: () => void;
  let before: string;
  beforeEach(() => {
    restoreHome = useScratchHome();
    vi.stubEnv("MERGE_ANALYZER_TOKEN", ANALYSIS_TOKEN);
    pushBranch();
    before = remoteHead();
    moveBase("base.txt", "base moved\n");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    restoreHome();
  });

  it.each([
    { label: "passed", exitCode: 0, expectsWarning: false },
    { label: "not-analyzed", exitCode: 75, expectsWarning: true },
  ])(
    "preserves clean merge publication when no-check analysis ends $label",
    async ({ label, exitCode, expectsWarning }) => {
      const fixture = writeMergeAnalysis({ exitCode });
      const warnings: string[] = [];
      const { merges, comments, publisher } = fakePublisher();
      const result = await goFixing(publisher, MERGE, [], {
        warn: (line) => warnings.push(line),
      });
      expect(result.outcome).toBe("merged");
      expect(merges).toHaveLength(1);
      expect(comments).toEqual([]);
      const mergedHead = merges.at(0)?.head ?? "";
      expect(readMergerAnalysisReport(fixture.reportPath)).toEqual({
        branch: BRANCH,
        base: "main",
        commit: mergedHead,
        head: mergedHead,
        token: ANALYSIS_TOKEN,
        originAtAnalysis: before,
      });
      expect(warnings.some((w) => w.includes("analysis could not be completed"))).toBe(
        expectsWarning,
      );
      expect(lastTicketRecord().analysis?.outcome).toBe(label);
      expect(readStatus(dir)?.finished.at(0)?.analysis).toEqual({ state: label });
    },
  );

  it("neither pushes nor merges when no-check analysis refuses", async () => {
    const fixture = writeMergeAnalysis({ exitCode: 1 });
    const { merges, comments, publisher } = fakePublisher();
    const result = await goFixing(publisher, MERGE);
    expect(result).toMatchObject({ outcome: "not-merged", reason: MERGE_ANALYSIS_REFUSED });
    expectCleanPublicText(result.reason ?? "", fixture.command);
    expect(remoteHead()).toBe(before);
    expect(localHead()).toBe(before);
    expect([merges, comments]).toEqual([[], []]);
    expect(mergerRuns()).toHaveLength(1);
    expect(lastTicketRecord().analysis?.outcome).toBe("refused");
    expect(sandcastleWorktrees()).toEqual([]);
    expect(baseCheckBranches()).toBe("");
  });

  it(
    "reports the analysis disposition on a no-check look-again comment without private details",
    reportsNoCheckLookAgainDisposition,
  );

  it("clears an earlier analysis refusal when a pushed merger update passes analysis but GitHub refuses the merge", () =>
    clearsEarlierRefusalAfterPushedNotMergedPass(before));
});

describe("isengard merge skips analysis on failed no-check runs and cleans up on stop", () => {
  let restoreHome: () => void;
  let before: string;
  beforeEach(() => {
    restoreHome = useScratchHome();
    vi.stubEnv("MERGE_ANALYZER_TOKEN", ANALYSIS_TOKEN);
    pushBranch();
    before = remoteHead();
    moveBase("base.txt", "base moved\n");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    restoreHome();
  });

  it("skips analysis for failing, no-commit and Question merger runs", async () => {
    const fixture = writeMergeAnalysis({ exitCode: 1 });
    const { publisher } = fakePublisher();
    expect(
      (
        await go(publisher, {
          agent: fakeMerger({ shell: MERGE, fail: true }, null),
          sandbox: noSandbox(),
        })
      ).outcome,
    ).toBe("not-merged");
    expect((await goFixing(publisher, "true")).outcome).toBe("not-merged");
    expect((await goFixing(publisher, MERGER_ASKS)).outcome).toBe("asked");
    expect(existsSync(fixture.reportPath)).toBe(false);
  });

  it("restores the branch and cleans up when stopped during no-check analysis", async () => {
    writeMergeAnalysis({ exitCode: 0 });
    const controller = new AbortController();
    const log = (line: string): void => {
      if (line.startsWith("Running analysis for")) controller.abort();
    };
    const { merges, comments, publisher } = fakePublisher();
    const result = await goFixing(publisher, MERGE, [], { signal: controller.signal, log });
    expect(result).toMatchObject({ outcome: "not-merged", reason: MERGE_ANALYSIS_STOPPED });
    expect(remoteHead()).toBe(before);
    expect(localHead()).toBe(before);
    expect([merges, comments]).toEqual([[], []]);
    expect(sandcastleWorktrees()).toEqual([]);
    expect(baseCheckBranches()).toBe("");
  });
});

describe("isengard merge passes the feature branch to analysis", () => {
  let restoreHome: () => void;
  beforeEach(() => {
    restoreHome = useScratchHome();
    vi.stubEnv("MERGE_ANALYZER_TOKEN", ANALYSIS_TOKEN);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    restoreHome();
  });

  it("sets ISENGARD_BRANCH and ISENGARD_BASE to the ticket branch and feature branch", async () => {
    git(dir, "checkout", "-q", "-b", "feature/f");
    git(dir, "push", "-q", "-u", "origin", "feature/f");
    git(dir, "checkout", "-q", "-b", BRANCH);
    writeFileSync(join(dir, ".scratch/f/issues/01-first.md"), "# 01: First\n\n**Status:** done\n");
    writeFileSync(join(dir, "work.txt"), "branch\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "ticket work");
    git(dir, "push", "-q", "origin", BRANCH);
    git(dir, "checkout", "-q", "feature/f");
    git(dir, "branch", "-q", "-D", BRANCH);
    writeFileSync(join(dir, "work.txt"), "feature\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "feature moves");
    git(dir, "push", "-q", "origin", "feature/f");

    const fixture = writeMergeAnalysis({
      exitCode: 0,
      extraConfig: { featureBranch: "feature/{feature}" },
    });
    const { publisher } = fakePublisher({ base: "feature/f" });
    const result = await goFixing(publisher, RESOLVE_CONFLICT);
    expect(result.outcome).toBe("look-again");
    const pushed = remoteHead();
    expect(readMergerAnalysisReport(fixture.reportPath)).toMatchObject({
      branch: BRANCH,
      base: "feature/f",
      commit: pushed,
      head: pushed,
      token: ANALYSIS_TOKEN,
    });
  });
});
