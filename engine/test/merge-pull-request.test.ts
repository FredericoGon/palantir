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
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { INBOX_RETRO_EXTRA } from "../src/core/project-lessons.ts";
import {
  BRANCH,
  MERGE,
  NO_FINDINGS,
  RETRO_LESSON,
  dir,
  fakeMerger,
  fakePublisher,
  git,
  go,
  moveBase,
  pushBranch,
  quiet,
  BROKEN_BY_MERGE,
  FAILING,
  FIX_CHECK,
  LOW_QUOTA,
  NO_AGENT,
  PLAN_BRANCH,
  QUOTA_NOW,
  REFUSING,
  RESOLVE_CONFLICT,
  SPEC,
  TICKET,
  beforeMerge,
  githubChecks,
  goChecked,
  goFixing,
  hasRecords,
  lastTicketRecord,
  localHead,
  loggedRecords,
  mergerRuns,
  moveBaseOnRemote,
  passedBuild,
  pushPlan,
  records,
  remote,
  remoteHead,
  runRecords,
  sandboxWithClose,
  useScratchHome,
  writeConfig,
  useMergeFixture,
} from "./merge-fixture.ts";
import { STALE_REVIEW_REPORT_NOTE } from "../src/core/merge-check.ts";
import { NO_REVIEW_REPORT, renderReviewReport } from "../src/core/review-report.ts";
import { merge } from "../src/merge.ts";
import { appendRecord, RECORD_SCHEMA_VERSION } from "../src/records.ts";
import type { Publisher } from "../src/publisher.ts";
import { tickets } from "../src/overview.ts";
import { watchSkip } from "../src/session.ts";
import { holdClaim } from "./hold-claim.ts";
import { claimHolder } from "../src/adapters/project-claim.ts";
import { readStatus } from "../src/status.ts";

useMergeFixture();

describe("merger Run records", () => {
  it.each([
    {
      fail: false,
      outcome: "merged",
      tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 },
    },
    {
      fail: true,
      outcome: "not-merged",
      tokens: { input: 1, output: 1, cacheRead: null, cacheWrite: null },
    },
  ])(
    "records the merger's metadata and usage when the merge ends $outcome",
    async ({ fail, outcome, tokens }) => {
      pushBranch();
      moveBase("base.txt", "base moved\n");
      const result = await go(fakePublisher().publisher, {
        agent: fakeMerger({ shell: MERGE, fail }, NO_FINDINGS),
        sandbox: noSandbox(),
      });
      expect(result.outcome).toBe(outcome);
      expect(runRecords()).toMatchObject([
        {
          role: "merger",
          model: "opus",
          effort: "medium",
          resolvedModel: "claude-opus-5-5",
          tokens,
        },
      ]);
    },
  );
});

const LESSON_RETRO = { text: `<retro>\n${JSON.stringify(RETRO_LESSON)}\n</retro>` };

const COMMITTING_RETRO = {
  ...LESSON_RETRO,
  shell: "echo lesson > lesson.md; git add lesson.md; git commit -qm 'Add a lesson'",
};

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
    return readdirSync(folder)
      .map((f) => readFileSync(join(folder, f), "utf8"))
      .join("\n");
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

const passedLint = { name: "lint", state: "passed" } as const;
const pendingBuild = { name: "build", state: "pending" } as const;

async function holdsClaimDuringGitHubWait() {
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
}

describe("isengard merge waits for GitHub checks", () => {
  beforeEach(() => {
    pushBranch("ready-for-human");
  });

  it("waits through empty, partial and pending results", async () => {
    const reports = [
      [],
      [passedBuild],
      [passedBuild, { name: "lint", state: "pending" } as const],
      [passedBuild, passedLint],
    ];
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
    const { merges, publisher, clock } = githubChecks(() => ({
      checks: [{ name: "deploy", state: "failed" }],
    }));
    const result = await go(publisher, { ...clock, checked: true });
    expect(result.outcome).toBe("not-merged");
    expect(result.reason).toBe("The GitHub check deploy failed on the pushed commit.");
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

  it("holds the claim and stops on SIGINT during the wait", holdsClaimDuringGitHubWait);
});

describe("isengard merge when GitHub lists no checks yet", () => {
  function noChecksYet(poll: Parameters<typeof githubChecks>[0]) {
    const fake = githubChecks(poll, { checks: [] });
    const readEarlierChecks = vi.fn<Publisher["readEarlierChecks"]>(() =>
      Promise.resolve([{ name: "build" }]),
    );
    return { ...fake, readEarlierChecks, publisher: { ...fake.publisher, readEarlierChecks } };
  }

  it("waits for an earlier commit's checks on a branch that is up to date", async () => {
    pushBranch();
    const reports = [[], [pendingBuild], [passedBuild]];
    const { merges, publisher, clock, elapsed, readEarlierChecks } = noChecksYet(() => ({
      checks: reports.shift() ?? [],
    }));
    expect((await go(publisher, clock)).outcome).toBe("merged");
    expect(readEarlierChecks).toHaveBeenCalledWith({ cwd: dir, number: 7, head: merges[0]?.head });
    expect(elapsed()).toBe(45_000);
  });

  it("does not merge when the check then fails", async () => {
    pushBranch();
    const { merges, publisher, clock } = noChecksYet(() => ({
      checks: [{ name: "build", state: "failed" }],
    }));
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

describe("isengard merge starts with a pending GitHub check", () => {
  beforeEach(() => {
    pushBranch();
  });

  it("shows a wait in live status and merges the same head when the check passes", async () => {
    const head = remoteHead();
    const log = vi.fn<(line: string) => void>();
    const { merges, publisher, clock, elapsed } = githubChecks(() => ({ checks: [passedBuild] }), {
      checks: [pendingBuild],
    });
    let status: ReturnType<typeof readStatus>;
    let holder: ReturnType<typeof claimHolder>;
    const sleep = (ms: number) => {
      status = readStatus(dir);
      holder = claimHolder(dir);
      expect(merges).toEqual([]);
      return clock.sleep(ms);
    };
    expect((await go(publisher, { ...clock, sleep, log })).outcome).toBe("merged");
    expect(status?.current?.mergeStep).toBe("waiting-for-github");
    expect(holder).toMatchObject({ command: "merge", pid: process.pid });
    expect(log).toHaveBeenCalledWith("Waiting for GitHub checks that are still running.");
    expect(elapsed()).toBe(15_000);
    expect(merges).toEqual([{ number: 7, head }]);
  });

  it("names the check if it fails during the wait", async () => {
    const { merges, publisher, clock } = githubChecks(
      () => ({ checks: [{ name: "build", state: "failed" }] }),
      { checks: [pendingBuild] },
    );
    const result = await go(publisher, clock);
    expect(result.outcome).toBe("not-merged");
    expect(result.reason).toBe("The GitHub check build failed on the pull request.");
    expect(merges).toEqual([]);
  });

  it.each([
    ["keeps running", [pendingBuild]],
    ["disappears", []],
  ] as const)("names the check after 20 minutes when it %s", async (_scenario, checks) => {
    const { merges, publisher, clock, elapsed } = githubChecks(() => ({ checks: [...checks] }), {
      checks: [pendingBuild],
    });
    const result = await go(publisher, clock);
    expect(result.outcome).toBe("not-merged");
    expect(result.reason).toContain("20 minutes");
    expect(result.reason).toContain("build");
    expect(elapsed()).toBe(20 * 60_000);
    expect(merges).toEqual([]);
  });

  it("updates a behind branch before polling and waits for checks on the pushed head", async () => {
    const before = remoteHead();
    const base = moveBase("base.txt", "base moved\n");
    writeConfig({ check: ["test -f base.txt"] });
    let polledHead = "";
    const { merges, publisher, clock, elapsed } = githubChecks(
      () => {
        polledHead = remoteHead();
        return { checks: [passedBuild] };
      },
      { checks: [pendingBuild] },
    );
    expect((await goChecked(publisher, clock)).outcome).toBe("merged");
    expect(git(dir, "log", "-1", "--format=%P", polledHead)).toBe(`${before} ${base}`);
    expect(elapsed()).toBe(15_000);
    expect(merges).toEqual([{ number: 7, head: polledHead }]);
  });
});

it.each([
  ["without a push", "done", false],
  ["after the push", "ready-for-human", true],
] as const)("stops when a GitHub lookup is interrupted %s", async (_scenario, status, checked) => {
  pushBranch(status);
  const { merges, publisher, clock, lookup } = githubChecks(
    () => {
      process.emit("SIGINT");
      return { checks: [passedBuild] };
    },
    { checks: [pendingBuild] },
  );
  const result = await go(publisher, { ...clock, checked });
  expect(result.outcome).toBe("not-merged");
  expect(result.reason).toContain("stopped");
  expect(lookup).toHaveBeenCalledTimes(2);
  expect(merges).toEqual([]);
  expect(claimHolder(dir)).toBeUndefined();
  expect(readStatus(dir)?.state).toBe("ended");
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
  const { merges, publisher, clock, elapsed } = githubChecks(() => ({ checks: [build] }), {
    checks: [build, build, build],
  });
  expect((await go(publisher, { ...clock, checked: true })).outcome).toBe("merged");
  expect(elapsed()).toBe(15_000);
  expect(merges).toHaveLength(1);
});

function registerInitialMergeTests(): void {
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
    expect(RECORD_SCHEMA_VERSION).toBe(12);
    expect(all.at(0)).not.toHaveProperty("review");
    expect(all.at(0)).not.toHaveProperty("size");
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
    const refused = async (
      publisher: Publisher,
      message: RegExp,
      extra: Partial<Parameters<typeof merge>[0]> = {},
    ) => {
      const before = git(dir, "for-each-ref", "refs/heads");
      await expect(go(publisher, extra)).rejects.toThrow(message);
      expect(git(dir, "for-each-ref", "refs/heads")).toBe(before);
      expect(hasRecords()).toBe(false);
    };
    await refused(fakePublisher(null).publisher, /no open pull request/);
    await refused(
      fakePublisher({ checks: [pendingBuild, { name: "lint", state: "failed" }] }).publisher,
      /check lint .*failed/,
    );
    const { merges, publisher } = fakePublisher();
    await refused(publisher, /changed since you looked/, { head: "deadbeefdead" });
    expect(merges).toEqual([]);
  });
}

function registerLocalBranchRefusalTests(): void {
  it("refuses a ticket whose status on the branch is not done, and a ready-for-human one without --checked", async () => {
    pushBranch("ready-for-agent");
    await expect(go(fakePublisher().publisher)).rejects.toThrow(
      /status ready-for-agent .*not done/,
    );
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
    await expect(go(fakePublisher().publisher)).rejects.toThrow(
      /local branch .* has commits that origin's doesn't/,
    );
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
}

function registerMergeOutcomeTests(): void {
  it("ends not-merged with GitHub's reason when it refuses the merge", async () => {
    pushBranch();
    const result = await go(fakePublisher({}, "At least 1 approving review is required").publisher);
    expect(result.outcome).toBe("not-merged");
    expect(result.reason).toContain("At least 1 approving review is required");
    const record = records().at(0);
    expect(record).toMatchObject({ outcome: "not-merged" });
    expect(record?.kind === "ticket" ? record.reason : undefined).toContain("approving review");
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
    expect(during).toMatchObject({
      state: "running",
      pid: process.pid,
      current: { ticket: "f/01" },
    });
    expect(JSON.parse(readFileSync(join(dir, ".isengard/status.json"), "utf8"))).toMatchObject({
      state: "ended",
      finished: [{ ticket: "f/01", outcome: "merged", pullRequest: "https://example.test/pull/7" }],
    });
    const skip = watchSkip(dir, dir, "origin/main");
    const entry = tickets({ cwd: dir })
      .features.flatMap((f) => f.tickets)
      .find((t) => t.id === "f/01");
    expect(entry).toBeDefined();
    expect(skip({ id: "f/01", path: TICKET } as never)).toBeUndefined();
  });
}

describe("isengard merge", () => {
  registerInitialMergeTests();

  registerLocalBranchRefusalTests();

  registerMergeOutcomeTests();
});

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

describe("cleanup after a merge", () => {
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
    const publisher = merging(fakePublisher().publisher, () =>
      git(dir, "remote", "set-url", "origin", "/nonexistent/remote"),
    );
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
    expect(result).toEqual({
      ticket: "f/01",
      outcome: "merged",
      pullRequest: "https://example.test/pull/7",
    });
    expect(records()[0]).toMatchObject({ outcome: "merged" });
    expect(records()[0]).not.toHaveProperty("reason");
    expect(warnings.join("\n")).toMatch(/could not finish cleaning up/);
  });
});

async function finishesCheckedMergeAfterLookAgain() {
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
    expect(git(remote, "--git-dir", remote, "show", `${BRANCH}:${TICKET}`)).toContain(
      "**Status:** ready-for-human",
    );
    await expect(go(fakePublisher({ draft: true }).publisher)).rejects.toThrow(/--checked/);

    const second = fakePublisher({ draft: true });
    const seen: string[] = [];
    const again = await go(
      beforeMerge(second.publisher, () =>
        seen.push(git(remote, "--git-dir", remote, "show", `${BRANCH}:${TICKET}`)),
      ),
      {
        checked: true,
        agent: () => {
          throw new Error("no agent expected");
        },
      },
    );
    expect(again.outcome).toBe("merged");
    expect(second.readies).toEqual([7]);
    expect(second.merges).toHaveLength(1);
    expect(seen[0]).toContain("**Status:** done");
  } finally {
    delete process.env.ISENGARD_HOME;
    rmSync(home, { recursive: true, force: true });
  }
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
      beforeMerge(publisher, () =>
        seen.push(git(remote, "--git-dir", remote, "show", `${BRANCH}:${TICKET}`)),
      ),
      { checked: true },
    );
    expect(result.outcome).toBe("merged");
    expect(readies).toEqual([7]);
    expect(seen[0]).toContain("**Status:** done");
    expect(merges).toHaveLength(1);
    expect(merges.at(0)?.head).not.toBe(git(dir, "rev-parse", "main"));
  });

  it("takes the pull request out of draft on the next merge when that failed after the ticket was marked done", async () => {
    pushBranch("ready-for-human");
    const first = fakePublisher({ draft: true });
    const failing: Publisher = {
      ...first.publisher,
      markPullRequestReady: () => Promise.reject(new Error("HTTP 502")),
    };
    const stuck = await go(failing, { checked: true });
    expect(stuck.outcome).toBe("not-merged");
    expect(stuck.reason).toMatch(/out of draft; merge again.*HTTP 502/);
    expect(first.merges).toEqual([]);
    expect(git(remote, "--git-dir", remote, "show", `${BRANCH}:${TICKET}`)).toContain(
      "**Status:** done",
    );

    const second = fakePublisher({ draft: true });
    expect((await go(second.publisher)).outcome).toBe("merged");
    expect(second.readies).toEqual([7]);
    expect(second.merges).toHaveLength(1);
  });

  it("waits for checks after pushing the ticket's done status", async () => {
    pushBranch("ready-for-human");
    const before = remoteHead();
    let ticketAtFirstPoll = "";
    const { merges, readies, publisher, clock, lookup } = githubChecks(
      () => {
        const head = remoteHead();
        ticketAtFirstPoll = git(remote, "--git-dir", remote, "show", `${head}:${TICKET}`);
        return { head, checks: [passedBuild] };
      },
      {
        draft: true,
        checks: [pendingBuild],
      },
    );
    expect((await go(publisher, { ...clock, checked: true })).outcome).toBe("merged");
    expect(ticketAtFirstPoll).toContain("**Status:** done");
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(readies).toEqual([7]);
    expect(merges).toHaveLength(1);
    expect(merges.at(0)?.head).not.toBe(before);
  });

  it(
    "ends look-again for a draft whose branch was behind, leaving it ready-for-human, and a second merge with --checked finishes it",
    finishesCheckedMergeAfterLookAgain,
  );
});

describe("isengard merge of a plan", () => {
  const goPlan = (publisher: Publisher, extra: Partial<Parameters<typeof merge>[0]> = {}) =>
    merge({ cwd: dir, ticket: "f/plan", publisher, log: quiet, warn: quiet, ...extra });

  it("merges a plan whose spec is planned", async () => {
    pushPlan();
    const { merges, publisher } = fakePublisher();
    const result = await goPlan(publisher);
    expect(result.outcome).toBe("merged");
    expect(merges).toHaveLength(1);
    expect(records().at(-1)).toMatchObject({
      kind: "ticket",
      ticket: "f/plan",
      branch: PLAN_BRANCH,
      outcome: "merged",
    });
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
      const result = await goPlan(publisher, {
        agent: fakeMerger({ shell: resolve }, NO_FINDINGS, prompts),
        sandbox: noSandbox(),
      });
      expect(result.outcome).toBe("look-again");
      expect(prompts[0]).toContain("# Role: merger");
      expect(merges).toEqual([]);
      expect(records().find((r) => r.kind === "run")).toMatchObject({
        role: "merger",
        ticket: "f/plan",
      });
      expect(lastTicketRecord().merge?.check).toBeUndefined();
    } finally {
      delete process.env.ISENGARD_HOME;
      rmSync(home, { recursive: true, force: true });
    }
  });
});

const goPlanGit = (publisher: Publisher, extra: Partial<Parameters<typeof merge>[0]> = {}) =>
  merge({
    cwd: dir,
    ticket: "f/plan",
    publisher,
    log: quiet,
    warn: quiet,
    agent: NO_AGENT,
    ...extra,
  });

const remotePlanHead = () => git(remote, "--git-dir", remote, "rev-parse", PLAN_BRANCH);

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
    expect(git(dir, "rev-parse", `${pushed}^{tree}`)).toBe(
      git(dir, "merge-tree", "--write-tree", before, baseCommit),
    );
    expect(git(dir, "log", "-1", "--format=%B", pushed)).toBe(`Merge main into ${PLAN_BRANCH}`);
    expect(comments).toEqual([]);
    expect(loggedRecords().filter((r) => r.kind === "run")).toEqual([]);
    expect(loggedRecords().at(-1)).toMatchObject({
      kind: "ticket",
      ticket: "f/plan",
      outcome: "merged",
    });
  });

  it("starts the merge commit's message with the ticket key when the project sets one", async () => {
    writeConfig({ ticketKey: "f" });
    const { merges, publisher } = fakePublisher();
    expect((await goPlanGit(publisher)).outcome).toBe("merged");
    expect(git(dir, "log", "-1", "--format=%B", merges.at(0)?.head ?? "")).toBe(
      `F: Merge main into ${PLAN_BRANCH}`,
    );
  });

  it("merges when the primary provider can't run and the quota is low, writing no run record", async () => {
    const { merges, publisher } = fakePublisher();
    const result = await goPlanGit(publisher, {
      providerRefusal: REFUSING,
      readQuota: LOW_QUOTA,
      now: QUOTA_NOW,
    });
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
    const result = await go(publisher, {
      agent: NO_AGENT,
      providerRefusal: REFUSING,
      readQuota: LOW_QUOTA,
      now: QUOTA_NOW,
    });
    expect(result.outcome).toBe("merged");
    expect(merges).toHaveLength(1);
    expect(loggedRecords().filter((r) => r.kind === "run")).toEqual([]);
  });
});

const SAMPLE_REPORT_BODY = `${
  renderReviewReport({
    report: {
      verdict: "ready",
      requirements: [{ criterion: 1, text: "First", checked: true, how: "ran tests" }],
      triedOn: "unit tests",
      fixed: [],
      privateDetails: "none",
    },
    commit: "1a2b3c4",
  }).markdown
}\n\nImplements \`${TICKET}\`.`;

function publisherWithBody(readPullRequestBody: () => Promise<string>) {
  const fake = fakePublisher();
  return { ...fake, publisher: { ...fake.publisher, readPullRequestBody } };
}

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
    expect(comments).toHaveLength(1);
    expect(comments.at(0)?.body).not.toContain(STALE_REVIEW_REPORT_NOTE);
  });

  it("warns and still posts the comment when reading the pull request description fails", async () => {
    const warnings: string[] = [];
    const { comments, publisher } = publisherWithBody(() =>
      Promise.reject(new Error("gh view failed")),
    );
    const result = await goFixing(publisher, RESOLVE_CONFLICT, [], {
      warn: (line) => warnings.push(line),
    });
    expect(result.outcome).toBe("look-again");
    expect(comments).toHaveLength(1);
    expect(comments.at(0)?.body).not.toContain(STALE_REVIEW_REPORT_NOTE);
    expect(warnings.some((line) => line.includes("gh view failed"))).toBe(true);
  });
});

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
    expect(lastTicketRecord()).toMatchObject({
      outcome: "merged",
      merge: { agent: false, check: { outcome: "passed" } },
    });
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
    expect(git(dir, "log", "-1", "--format=%P", merges.at(0)?.head ?? "")).toBe(
      `${before} ${base2}`,
    );
    expect(comments).toEqual([]);
    expect(mergerRuns()).toHaveLength(1);
    expect(lastTicketRecord()).toMatchObject({
      outcome: "merged",
      merge: { agent: true, check: { outcome: "passed" } },
    });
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
