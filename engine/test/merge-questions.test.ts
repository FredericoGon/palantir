import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeCode, type AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answer } from "../src/answer.ts";
import { merge } from "../src/merge.ts";
import { run } from "../src/session.ts";
import { watch } from "../src/watch.ts";
import type { Publisher } from "../src/publisher.ts";
import { retry } from "../src/retry.ts";
import { appendRecord } from "../src/records.ts";
import { claimHolder } from "../src/adapters/project-claim.ts";
import {
  BRANCH,
  BROKEN_BY_MERGE,
  FAILING,
  FAILS_ON_RESOLUTION,
  FIX_CHECK,
  MERGE,
  MERGER_ASKS,
  NO_AGENT,
  NO_FINDINGS,
  PLAN_BRANCH,
  RESOLVE_CONFLICT,
  SPEC,
  TICKET,
  conflictMerger,
  dir,
  fakePublisher,
  git,
  go,
  goFixing,
  lastTicketRecord,
  localHead,
  makeAgentFolder,
  mergerRuns,
  moveBase,
  pushBranch,
  pushPlan,
  quiet,
  records,
  remote,
  remoteHead,
  makeSessionStorage,
  streamLines,
  ticketText,
  useScratchHome,
  writeConfig,
  useMergeFixture,
  answerWithMerger,
} from "./merge-fixture.ts";
import { timeLimit } from "./time-limit.ts";

vi.setConfig({ testTimeout: timeLimit(60_000) });

useMergeFixture();

let home: string;

/** A fake merger whose work step depends on the prompt: the first run, the one resumed after an answer, or the retro. */
function scripted(
  work: (prompt: string) => string,
  prompts: string[] = [],
): (role: string) => AgentProvider {
  const scratch = makeAgentFolder();
  let count = 0;
  return () => ({
    ...claudeCode("opus"),
    name: "claude-code",
    env: {},
    captureSessions: false,
    sessionStorage: makeSessionStorage(),
    buildPrintCommand: ({ prompt, resumeSession }) => {
      prompts.push(prompt);
      const retro = prompt.includes("<retro>");
      const base = /Merge the commit `([0-9a-f]{40})`/.exec(prompt)?.[1] ?? "";
      const file = join(scratch, `stream-${String(count++)}`);
      writeFileSync(
        file,
        streamLines(resumeSession ? "s-resumed" : "s-merge", retro ? NO_FINDINGS.text : "ok")
          .map((l) => `${l}\n`)
          .join(""),
      );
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

const options = (agent: (role: string) => AgentProvider, publisher: Publisher) => ({
  agent,
  sandbox: noSandbox(),
  publisher,
  log: quiet,
  warn: quiet,
});

async function asked(path: string, publisher: Publisher, prompts?: string[]) {
  return go(publisher, { agent: merger(path, prompts), sandbox: noSandbox() });
}

function registerAskAndAnswerTests(): void {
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
    expect(records().find((r) => r.kind === "run")).toMatchObject({
      role: "merger",
      outcome: "asked",
      question: 1,
      agentSession: "s-merge",
      retro: { outcome: "skipped" },
    });
    expect(records().at(-1)).toMatchObject({
      kind: "ticket",
      outcome: "asked",
      startedBy: "merge",
      question: { number: 1, role: "merger" },
    });
    await expect(go(fakePublisher().publisher)).rejects.toThrow(/open Question/);
  });

  it("is resumed by isengard answer as a merge: the merger's session, the earlier status back, look-again, pushed with its comment", async () => {
    pushBranch();
    moveBase("work.txt", "base version\n");
    await asked(TICKET, fakePublisher().publisher);
    recordRefusedHead();
    const second = fakePublisher();
    const prompts: string[] = [];
    const result = await answer({
      cwd: dir,
      ticket: "f/01",
      text: "Keep both.",
      ...options(merger(TICKET, prompts), second.publisher),
    });
    expect(result.resumed).toBe(true);
    expect(prompts.find((p) => p.includes("A human answered"))).toContain("`done`");
    expect(second.merges).toEqual([]);
    expect(second.comments).toHaveLength(1);
    expect(second.comments.at(0)?.body).toContain("Conflicted files:\n- work.txt: kept both");
    expect(remoteHead()).toBe(git(dir, "rev-parse", BRANCH));
    expect(git(remote, "--git-dir", remote, "show", `${BRANCH}:${TICKET}`)).toContain(
      "**Status:** done",
    );
    expect(git(remote, "--git-dir", remote, "show", `${BRANCH}:${TICKET}`)).toContain("Keep both.");
    expect(
      records()
        .filter((r) => r.kind === "run")
        .at(-1),
    ).toMatchObject({
      role: "merger",
      start: "resumed",
      outcome: "committed",
      agentSession: "s-resumed",
    });
    expect(records().at(-1)).toMatchObject({
      kind: "ticket",
      outcome: "look-again",
      startedBy: "answer",
    });
    expect(records().some((r) => r.kind === "run" && r.role === "implementer")).toBe(false);

    const third = fakePublisher();
    const again = await go(third.publisher, {
      agent: () => {
        throw new Error("no agent expected");
      },
    });
    expect(again.outcome).toBe("merged");
  });
}

function recordRefusedHead(): void {
  const questionRecord = records().at(-1);
  if (questionRecord?.kind !== "ticket") throw new Error("expected the merger's Question record");
  const commit = remoteHead();
  appendRecord(dir, {
    ...questionRecord,
    outcome: "check-failed",
    commit,
    analysis: { outcome: "refused", attempts: [{ outcome: "refused", commit, commands: [] }] },
  });
}

function registerFreshResumeTests(): void {
  it("starts fresh on the primary, saying why, when the provider that asked is no longer listed", async () => {
    pushBranch();
    moveBase("work.txt", "base version\n");
    await asked(TICKET, fakePublisher().publisher);
    const file = join(dir, ".isengard/runs.jsonl");
    writeFileSync(
      file,
      readFileSync(file, "utf8").replaceAll('"provider":"claude-code"', '"provider":"antigravity"'),
    );
    const prompts: string[] = [];
    await answer({
      cwd: dir,
      ticket: "f/01",
      text: "Keep both.",
      ...options(merger(TICKET, prompts), fakePublisher().publisher),
    });
    const last = records()
      .filter((r) => r.kind === "run")
      .at(-1);
    expect(last).toMatchObject({
      role: "merger",
      provider: "claude-code",
      start: "fresh",
    });
    expect(last?.startReason).toMatch(/provider that asked \(antigravity\) is no longer listed/);
  });

  it("still records why it started fresh when that fresh run fails", async () => {
    pushBranch();
    moveBase("work.txt", "base version\n");
    await asked(TICKET, fakePublisher().publisher);
    const file = join(dir, ".isengard/runs.jsonl");
    writeFileSync(
      file,
      readFileSync(file, "utf8").replaceAll('"provider":"claude-code"', '"provider":"antigravity"'),
    );
    await answer({
      cwd: dir,
      ticket: "f/01",
      text: "Keep both.",
      ...options(
        scripted(() => "exit 1"),
        fakePublisher().publisher,
      ),
    }).catch(() => undefined);
    const last = records()
      .filter((r) => r.kind === "run")
      .at(-1);
    expect(last).toMatchObject({ role: "merger", outcome: "failed", start: "fresh" });
    expect(String(last?.startReason)).toMatch(/no longer listed/);
  });
}

function registerRunAndWatchResumeTests(): void {
  it("is resumed by isengard run, and never merges even when the result is clean", async () => {
    pushBranch();
    moveBase("base.txt", "base moved\n");
    await asked(TICKET, fakePublisher().publisher);
    await answer({
      cwd: dir,
      ticket: "f/01",
      text: "Go on.",
      noResume: true,
      ...options(merger(TICKET), fakePublisher().publisher),
    });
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
    expect(records().at(-1)).toMatchObject({
      kind: "ticket",
      outcome: "look-again",
      startedBy: "run",
    });
    expect(git(remote, "--git-dir", remote, "show", `${BRANCH}:${TICKET}`)).toContain(
      "**Status:** done",
    );
    expect(records().some((r) => r.kind === "run" && r.role === "implementer")).toBe(false);
  });

  it("is resumed by the watch, which keeps its section in the live status", async () => {
    pushBranch();
    moveBase("work.txt", "base version\n");
    await asked(TICKET, fakePublisher().publisher);
    await answer({
      cwd: dir,
      ticket: "f/01",
      text: "Keep both.",
      noResume: true,
      ...options(merger(TICKET), fakePublisher().publisher),
    });
    const second = fakePublisher();
    let heldAfterMerge: string | undefined;
    const sleep = () => {
      heldAfterMerge = claimHolder(dir)?.command;
      return Promise.resolve();
    };
    await watch({
      cwd: dir,
      maxChecks: 2,
      sleep,
      intervalMinutes: 1,
      ...options(merger(TICKET), second.publisher),
    });
    expect(heldAfterMerge).toBe("watch");
    expect(second.merges).toEqual([]);
    expect(second.comments).toHaveLength(1);
    expect(records().at(-1)).toMatchObject({
      kind: "ticket",
      outcome: "look-again",
      startedBy: "watch",
    });
    expect(git(remote, "--git-dir", remote, "show", `${BRANCH}:${TICKET}`)).toContain(
      "**Status:** done",
    );
  });
}

async function answerWithoutResuming(): Promise<void> {
  await asked(TICKET, fakePublisher().publisher);
  await answer({
    cwd: dir,
    ticket: "f/01",
    text: "Keep both.",
    noResume: true,
    ...options(merger(TICKET), fakePublisher().publisher),
  });
}

function registerResumeFailureAndStopTests(): void {
  it("is not resumed again by the watch after a failed resume, until a retry", async () => {
    pushBranch();
    moveBase("work.txt", "base version\n");
    await answerWithoutResuming();
    const watched = () =>
      records()
        .filter((r) => r.kind === "ticket")
        .filter((r) => r.startedBy === "watch")
        .map((r) => r.outcome);
    const logs: string[] = [];
    const sleep = () => Promise.resolve();
    await watch({
      cwd: dir,
      maxChecks: 3,
      sleep,
      ...options(
        scripted(() => "exit 1"),
        fakePublisher().publisher,
      ),
      log: (l) => logs.push(l),
    });
    expect(watched()).toEqual(["not-merged"]);
    expect(logs.join("\n")).toContain(
      "needs a human after not-merged; change the ticket or run `isengard retry f/01`",
    );

    retry({ cwd: dir, ticket: "f/01", log: quiet });
    await watch({
      cwd: dir,
      maxChecks: 1,
      sleep,
      ...options(merger(TICKET), fakePublisher().publisher),
    });
    expect(watched()).toEqual(["not-merged", "look-again"]);
  });

  it("holds back the tickets after it when isengard run is stopped during the resumed merge", async () => {
    pushBranch();
    moveBase("work.txt", "base version\n");
    await answerWithoutResuming();
    moveBase(
      ".scratch/f/issues/02-second.md",
      ticketText("ready-for-agent").replace("01: First", "02: Second"),
    );
    const started = join(home, "started");
    const agent = scripted((prompt) =>
      prompt.includes("A human answered") ? `touch ${started}; sleep 2; ${finishing}` : "true",
    );
    const listeners = process.listenerCount("SIGINT");
    const running = run({ cwd: dir, dryRun: false, ...options(agent, fakePublisher().publisher) });
    await vi.waitFor(
      () => {
        expect(existsSync(started)).toBe(true);
      },
      {
        timeout: timeLimit(20_000),
        interval: 50,
      },
    );
    process.emit("SIGINT");
    await running;
    // The first stop lets the merge at work finish, as it does for a ticket.
    expect(records().at(-1)).toMatchObject({
      kind: "ticket",
      ticket: "f/01",
      outcome: "look-again",
    });
    expect(records().filter((r) => r.ticket === "f/02")).toEqual([]);
    expect(process.listenerCount("SIGINT")).toBe(listeners);
  });
}

function registerPlanQuestionTest(): void {
  it("is resumed for a plan whose merger asked on the spec, restoring the spec's status", async () => {
    moveBase(SPEC, "# Spec\n\n**Status:** ready-for-planner\n");
    pushPlan();
    moveBase(".scratch/f/issues/02-second.md", "the base's own second ticket\n");
    const first = await goPlanWith(fakePublisher().publisher, {
      agent: merger(SPEC),
      sandbox: noSandbox(),
    });
    expect(first).toMatchObject({ outcome: "asked", question: { number: 1, role: "merger" } });
    const second = fakePublisher();
    const resumeShell =
      "git merge --no-edit $BASE >/dev/null; git checkout --ours .scratch/f/issues/02-second.md; git add -A; git commit -qm 'Merge base'";
    const result = await answer({
      cwd: dir,
      ticket: "f",
      text: "Go on.",
      ...options(
        scripted(() => resumeShell),
        second.publisher,
      ),
    });
    expect(result.resumed).toBe(true);
    expect(second.merges).toEqual([]);
    expect(git(remote, "--git-dir", remote, "show", `${PLAN_BRANCH}:${SPEC}`)).toContain(
      "**Status:** planned",
    );
    expect(records().at(-1)).toMatchObject({
      kind: "ticket",
      ticket: "f/plan",
      outcome: "look-again",
      startedBy: "answer",
    });
  });
}

describe("the merger's Questions", () => {
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "isengard-merge-home-"));
    process.env.ISENGARD_HOME = home;
  });

  afterEach(() => {
    delete process.env.ISENGARD_HOME;
    rmSync(home, { recursive: true, force: true });
  });

  registerAskAndAnswerTests();

  registerFreshResumeTests();

  registerRunAndWatchResumeTests();

  registerResumeFailureAndStopTests();

  registerPlanQuestionTest();
});

const goPlanWith = (publisher: Publisher, extra: Partial<Parameters<typeof merge>[0]> = {}) =>
  merge({ cwd: dir, ticket: "f/plan", publisher, log: quiet, warn: quiet, ...extra });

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
    expect(lastTicketRecord()).toMatchObject({
      outcome: "asked",
      merge: { check: { outcome: "failed" } },
    });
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
    expect(lastTicketRecord()).toMatchObject({
      outcome: "look-again",
      merge: { check: { outcome: "passed" } },
    });
    expect(merges).toEqual([]);
    expect(comments.at(0)?.body).toContain("Fix the check");
  });

  it("checks a resumed conflict resolution after restoring the ticket status", async () => {
    moveBase("work.txt", "base version\n");
    writeConfig({ check: ["grep -qx resolved work.txt", `grep -Fx '**Status:** done' ${TICKET}`] });
    const { publisher, merges, comments } = fakePublisher();
    expect((await goFixing(publisher, `${MERGE}; git merge --abort; ${MERGER_ASKS}`)).outcome).toBe(
      "asked",
    );
    await answerWithMerger(publisher, RESOLVE_CONFLICT);
    expect(lastTicketRecord()).toMatchObject({
      outcome: "look-again",
      merge: { check: { outcome: "passed" } },
    });
    expect(merges).toEqual([]);
    expect(comments).toHaveLength(1);
  });

  it("keeps the Question and answer local when the resumed merge fails its check", async () => {
    const before = remoteHead();
    moveBase("work.txt", "base version\n");
    writeConfig({ check: [FAILING] });
    const { publisher, merges, comments } = fakePublisher();
    expect((await goFixing(publisher, `${MERGE}; git merge --abort; ${MERGER_ASKS}`)).outcome).toBe(
      "asked",
    );
    const answered = await answerWithMerger(publisher, RESOLVE_CONFLICT);
    expect(localHead()).toBe(answered.commit);
    expect(git(dir, "show", `${BRANCH}:${TICKET}`)).toContain("Go on.");
    expect(remoteHead()).toBe(before);
    expect([merges, comments]).toEqual([[], []]);
    expect(lastTicketRecord()).toMatchObject({
      outcome: "not-merged",
      merge: { baseCheck: { outcome: "failed" } },
    });
    expect(lastTicketRecord().reason).toContain("base itself is broken");
    expect(mergerRuns()).toHaveLength(2);
  });
});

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
    const askAgain = MERGER_ASKS.replaceAll("Question 1", "Question 2").replace(
      "Which side?",
      "What about the new change?",
    );
    const answered = await answerWithMerger(publisher, `${MERGE}; ${askAgain}`);
    expect(lastTicketRecord()).toMatchObject({ outcome: "asked", question: { number: 2 } });
    expect(git(dir, "show", "-s", "--format=%P", `${BRANCH}^`)).toBe(
      `${answered.commit} ${latest}`,
    );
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
    expect((await goFixing(publisher, `${MERGE}; git merge --abort; ${MERGER_ASKS}`)).outcome).toBe(
      "asked",
    );
    await answer({ cwd: dir, ticket: "f/01", text: "Go on.", noResume: true, log: quiet });
    git(dir, "checkout", "-q", BRANCH);
    const file = join(dir, TICKET);
    writeFileSync(file, readFileSync(file, "utf8").replace("### Question 1", "### Question 2"));
    git(dir, "commit", "-qam", "Change Question number");
    git(dir, "checkout", "-q", "main");
    await expect(go(publisher, { agent: NO_AGENT })).rejects.toThrow(
      /has commits that origin's doesn't/,
    );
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
    const first = await goFixing(publisher, RESOLVE_CONFLICT, [], {
      agent: conflictMerger(MERGER_ASKS),
    });
    expect(first.outcome).toBe("asked");
    expect(remoteHead()).toBe(before);
    expect(comments).toEqual([]);
    expect(git(dir, "show", `${BRANCH}^:work.txt`)).toBe("resolved");
    const prompts: string[] = [];
    await answerWithMerger(publisher, FIX_CHECK, prompts);
    expect(prompts.at(0)).toContain(FAILS_ON_RESOLUTION);
    expect(lastTicketRecord()).toMatchObject({
      outcome: "look-again",
      merge: { check: { outcome: "passed" } },
    });
    expect(merges).toEqual([]);
    expect(comments).toHaveLength(1);
  });

  it("refuses an extra local commit even when the merger's Question was answered", async () => {
    const { publisher } = fakePublisher();
    const first = await goFixing(publisher, RESOLVE_CONFLICT, [], {
      agent: conflictMerger(MERGER_ASKS),
    });
    expect(first.outcome).toBe("asked");
    await answer({ cwd: dir, ticket: "f/01", text: "Go on.", noResume: true, log: quiet });
    git(dir, "checkout", "-q", BRANCH);
    git(dir, "commit", "--allow-empty", "-qm", "extra local commit");
    git(dir, "checkout", "-q", "main");
    await expect(go(publisher, { agent: NO_AGENT })).rejects.toThrow(
      /has commits that origin's doesn't/,
    );
  });

  it("refuses a local commit that replaces the recorded answer", async () => {
    const { publisher } = fakePublisher();
    const first = await goFixing(publisher, RESOLVE_CONFLICT, [], {
      agent: conflictMerger(MERGER_ASKS),
    });
    expect(first.outcome).toBe("asked");
    await answer({ cwd: dir, ticket: "f/01", text: "Go on.", noResume: true, log: quiet });
    git(dir, "checkout", "-q", BRANCH);
    git(dir, "commit", "--amend", "-qm", "Replace the answer commit");
    git(dir, "checkout", "-q", "main");
    await expect(go(publisher, { agent: NO_AGENT })).rejects.toThrow(
      /has commits that origin's doesn't/,
    );
  });
});
