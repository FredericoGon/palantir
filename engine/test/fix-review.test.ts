import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { type AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { describe, expect, it, vi } from "vitest";
import { answer } from "../src/answer.ts";
import { type FixOptions } from "../src/adapters/fix.ts";
import { ISENGARD_MARKER } from "../src/core/pull-request-marker.ts";
import { tickets } from "../src/overview.ts";
import { run } from "../src/session.ts";
import { watch } from "../src/watch.ts";
import type { Publisher } from "../src/publisher.ts";
import type { ReviewComments } from "../src/core/fix-comments.ts";
import { appendRecord, RECORD_SCHEMA_VERSION } from "../src/records.ts";
import {
  CODEX_ENTRY,
  holderNow,
  holdForOtherProject,
  leaveStaleHold,
  OTHER_REFUSAL,
} from "./codex-hold-fixture.ts";
import {
  useFixFixture,
  BRANCH,
  CHECK_FAILED_LINE,
  COMMIT,
  K_DONE,
  LOW_QUOTA,
  MAKE_PASS,
  NOTE,
  NOTE_DONE,
  TICKET,
  dir,
  failedRefs,
  fakeFixer,
  fakePublisher,
  git,
  go,
  lastTicket,
  listIt,
  noAgent,
  plain,
  pushBranch,
  putBack,
  quiet,
  records,
  refuses,
  remoteGit,
  remoteHead,
  report,
  reviewOf,
  seed,
  threadComment,
  threadOf,
  type Calls,
  type Script,
  writeConfig,
} from "./fix-fixture.ts";
import { timeLimit } from "./time-limit.ts";

vi.setConfig({ testTimeout: timeLimit(60_000) });

useFixFixture();

const C_DONE = report({
  C1: { result: "changed", explanation: "Renamed it." },
  C2: { result: "no-change", explanation: "Already handled." },
});

describe("isengard fix with comments", () => {
  it("sends only the account's comments, labelled with path, line and diff excerpt, and answers each in the summary", async () => {
    pushBranch();
    const review: ReviewComments = {
      ...reviewOf(
        plain("IC_1", "Please add docs"),
        plain("IC_2", "Someone else's remark", { viewerDidAuthor: false, author: "x" }),
        plain("IC_3", `Isengard's own\n\n${ISENGARD_MARKER}`),
      ),
      threads: [
        threadOf("T1", threadComment("RC_1", "Rename this")),
        { ...threadOf("T2", threadComment("RC_2", "Resolved one")), isResolved: true },
      ],
    };
    const calls: Calls = { kinds: [], prompts: [] };
    const { comments, publisher } = fakePublisher({ review });
    const result = await go(publisher, {
      note: undefined,
      agent: fakeFixer({ text: C_DONE }, calls),
    });
    expect(result.outcome).toBe("fixed");
    const prompt = calls.prompts[0] ?? "";
    expect(prompt).toMatch(/### `C1` \(thread\) `src\/a.ts:10`/);
    expect(prompt).toContain("+new line");
    expect(prompt).toContain("Rename this");
    expect(prompt).toMatch(/### `C2` \(comment\)\nPlease add docs/);
    for (const hidden of ["Someone else's", "Isengard's own", "Resolved one"]) {
      expect(prompt).not.toContain(hidden);
    }
    expect(prompt).not.toContain("(`N`)");
    const body = comments[0]?.body ?? "";
    expect(body).toContain("### [Comment C1](https://example.test/c/RC_1)");
    expect(body).toContain("### [Comment C2](https://example.test/c/IC_1)");
    expect(body).not.toContain("replied");
    const fixRecord = records().at(-1)?.fix as { comments: object[] };
    expect(fixRecord.comments).toEqual([
      {
        label: "C1",
        id: "RC_1",
        kind: "thread",
        path: "src/a.ts",
        line: 10,
        url: "https://example.test/c/RC_1",
      },
      {
        label: "C2",
        id: "IC_1",
        kind: "comment",
        path: null,
        line: null,
        url: "https://example.test/c/IC_1",
      },
    ]);
  });

  it("sends the comments with a note and the check, and asks for an entry for every label", async () => {
    pushBranch();
    const calls: Calls = { kinds: [], prompts: [] };
    const { comments, publisher } = fakePublisher({ review: reviewOf(plain("IC_1", "Add docs")) });
    const text = report({ C1: { result: "changed", explanation: "Docs added." } });
    await go(publisher, { agent: fakeFixer({ text, ask: NOTE_DONE }, calls) });
    expect(calls.kinds).toEqual(["work", "ask", "retro"]);
    expect(calls.prompts[1]).toContain("N");
    expect(comments[0]?.body).toMatch(/Comment C1[\s\S]*From the developer's note/);
  });
});

describe("the diff excerpt of a comment", () => {
  it("keeps code fences in the excerpt from ending its block", async () => {
    pushBranch();
    const calls: Calls = { kinds: [], prompts: [] };
    const comment = {
      ...threadComment("RC_1", "Name the language"),
      diffHunk: "@@ -1 +1 @@\n+```",
    };
    const text = report({ C1: { result: "changed", explanation: "Named it." } });
    await go(
      fakePublisher({ review: { ...reviewOf(), threads: [threadOf("T1", comment)] } }).publisher,
      {
        note: undefined,
        agent: fakeFixer({ text }, calls),
      },
    );
    expect(calls.prompts[0]).toContain("````diff\n@@ -1 +1 @@\n+```\n````\nName the language");
  });
});

describe("isengard fix refusals with comments", () => {
  it("refuses as nothing to fix when only others' comments exist", async () => {
    pushBranch();
    const review = reviewOf(plain("IC_1", "Not mine", { viewerDidAuthor: false }));
    await refuses(/nothing to fix/, { note: undefined }, { review });
  });

  it("refuses with gh's message when the comments can't be read, also with a note", async () => {
    pushBranch();
    await refuses(
      /Cannot read the comments.*gh is not signed in/,
      {},
      { review: new Error("gh is not signed in") },
    );
  });
});

describe("isengard fix after an earlier fix", () => {
  const first = async () => {
    const review: ReviewComments = {
      ...reviewOf(plain("IC_1", "Add docs")),
      threads: [threadOf("T1", threadComment("RC_1", "Rename this"))],
    };
    const done = await go(fakePublisher({ review }).publisher, {
      note: undefined,
      agent: fakeFixer({ text: C_DONE }),
    });
    expect(done.outcome).toBe("fixed");
    return review;
  };

  it("leaves a handled thread alone, sends nothing again, and sends the thread again after a reply", async () => {
    pushBranch();
    const review = await first();
    await expect(
      go(fakePublisher({ review }).publisher, { note: undefined, agent: noAgent }),
    ).rejects.toThrow(/nothing to fix/);
    const calls: Calls = { kinds: [], prompts: [] };
    const reply = threadComment("RC_2", "Also rename the test", {
      createdAt: "2026-01-02T00:00:00Z",
    });
    const replied: ReviewComments = {
      ...review,
      threads: [threadOf("T1", threadComment("RC_1", "Rename this"), reply)],
    };
    const text = report({
      C1: { result: "changed", explanation: "a" },
      C2: { result: "changed", explanation: "b" },
    });
    await go(fakePublisher({ review: replied }).publisher, {
      note: undefined,
      agent: fakeFixer({ text }, calls),
    });
    const prompt = calls.prompts[0] ?? "";
    expect(prompt).toContain("Rename this");
    expect(prompt).toContain("Also rename the test");
    expect(prompt).not.toContain("Add docs");
    expect(prompt).not.toContain("Threads already handled");
  });

  it("lists a handled thread under already handled, with a note to fix", async () => {
    pushBranch();
    const review = await first();
    const calls: Calls = { kinds: [], prompts: [] };
    await go(fakePublisher({ review }).publisher, { agent: fakeFixer({}, calls) });
    const prompt = calls.prompts[0] ?? "";
    expect(prompt).toMatch(
      /## Threads already handled, leave alone[\s\S]*`src\/a.ts:10`[\s\S]*Rename this/,
    );
    expect(prompt).not.toContain("### `C1`");
  });
});

const NEEDS_INFO = `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** needs-info/' ${TICKET}; git commit -qam ask`;

const ASK = `${COMMIT}; printf '\\n## Questions\\n\\n### Question 1\\n\\n**What**: which name?\\n' >> ${TICKET}; ${NEEDS_INFO}`;

const ASK_AGAIN = `printf '\\n### Question 2\\n\\n**What**: which folder?\\n' >> ${TICKET}; ${NEEDS_INFO}`;

const MORE = "echo more > more.txt; git add more.txt; git commit -qm 'Use the answer'";

const BOTH_DONE = report({
  C1: { result: "changed", explanation: "Docs added." },
  N: { result: "changed", explanation: "Renamed the helper." },
});

const ANSWER = "Call it renamed.";

const withDocs = () => fakePublisher({ review: reviewOf(plain("IC_1", "Please add docs")) });

const answerOptions = (agent: (role: string) => AgentProvider, publisher: Publisher) => ({
  agent,
  sandbox: noSandbox(),
  publisher,
  log: quiet,
  warn: quiet,
});

/** A fix with a note and one comment that asks its Question; the local branch holds its work and the Question. */
async function askFirst(extra: Partial<FixOptions> = {}) {
  pushBranch();
  const first = withDocs();
  const result = await go(first.publisher, { agent: fakeFixer({ work: ASK, text: "" }), ...extra });
  return { result, first };
}

/** A fixer's Question that was answered without resuming it. */
async function answeredFix() {
  await askFirst();
  await answer({
    cwd: dir,
    ticket: "f/01",
    text: ANSWER,
    noResume: true,
    ...answerOptions(noAgent, fakePublisher().publisher),
  });
}

describe("isengard fix --list after the fixer's Question", () => {
  const both = () =>
    reviewOf(plain("IC_1", "Please add docs, edited"), plain("IC_2", "A newer remark"));

  it("is refused while the Question is open", async () => {
    await askFirst();
    expect((await listIt(both())).refusal).toMatch(/open Question/);
  });

  it("lists the saved comments once it is answered, with no refusal, as the fix carries on with them", async () => {
    await answeredFix();
    const list = await listIt(both());
    expect(list).toMatchObject({ refusal: null, skipped: [] });
    expect(list.comments).toEqual([
      expect.objectContaining({ id: "IC_1", author: "dev", body: "Please add docs" }),
    ]);
    const result = await go(fakePublisher({ review: both() }).publisher, {
      note: undefined,
      agent: fakeFixer({ work: MORE, text: BOTH_DONE }),
    });
    expect(result.outcome).toBe("fixed");
    expect((lastTicket()?.fix as { comments: unknown[] }).comments).toHaveLength(1);
  });
});

describe("isengard fix asking a Question", () => {
  it("commits the Question locally only, leaving origin and the pull request alone, and keeps the inputs in the record", async () => {
    pushBranch();
    const before = remoteHead();
    const { comments, events, publisher } = withDocs();
    const result = await go(publisher, { agent: fakeFixer({ work: ASK, text: "" }) });
    expect(result).toMatchObject({ outcome: "asked", question: { number: 1 } });
    expect(remoteHead()).toBe(before);
    expect([comments, events]).toEqual([[], []]);
    expect(git(dir, "rev-list", "--count", `${before}..refs/heads/${BRANCH}`)).toBe("2");
    expect(git(dir, "show", `refs/heads/${BRANCH}:${TICKET}`)).toContain("needs-info");
    const record = lastTicket();
    expect(record).toMatchObject({
      outcome: "asked",
      startedBy: "fix",
      question: { number: 1, role: "fixer" },
      fix: { note: NOTE, startCommit: before, comments: [{ label: "C1", id: "IC_1" }] },
    });
    expect(records().find((r) => r.kind === "run")).toMatchObject({
      role: "fixer",
      outcome: "asked",
      retro: { outcome: "skipped" },
    });
  });

  it("is shown by isengard tickets as waiting for an answer, then answered", async () => {
    await askFirst();
    const state = () =>
      tickets({ cwd: dir })
        .features.flatMap((f) => f.tickets)
        .find((t) => t.id === "f/01")?.state;
    expect(state()).toBe("waiting-for-answer");
    await answer({
      cwd: dir,
      ticket: "f/01",
      text: ANSWER,
      noResume: true,
      ...answerOptions(noAgent, fakePublisher().publisher),
    });
    expect(state()).toBe("answered");
  });

  it("refuses a bare fix while the Question is open", async () => {
    await askFirst();
    await expect(go(fakePublisher().publisher, { agent: noAgent })).rejects.toThrow(
      /open Question/,
    );
  });
});

describe("isengard answer resuming a fixer", () => {
  const resume = (agent: (role: string) => AgentProvider, publisher: Publisher) =>
    answer({ cwd: dir, ticket: "f/01", text: ANSWER, ...answerOptions(agent, publisher) });

  it("carries on with the saved comments and note, in its session, without the new-branch preflight, then restores origin's status", async () => {
    const { first } = await askFirst();
    git(dir, "checkout", "-q", "-b", "elsewhere");
    const start = (lastTicket()?.fix as { startCommit: string }).startCommit;
    const calls: Calls = { kinds: [], prompts: [] };
    const later = fakePublisher({
      review: reviewOf(plain("IC_1", "Please add docs"), plain("IC_2", "A newer remark")),
    });
    const result = await resume(fakeFixer({ work: MORE, text: BOTH_DONE }, calls), later.publisher);
    expect(result.resumed).toBe(true);
    expect(calls.kinds).toEqual(["work", "retro"]);
    const prompt = calls.prompts[0] ?? "";
    expect(prompt).toMatch(/^A human answered Question 1/);
    expect(prompt).toContain("Do not change the ticket's status");
    expect(prompt).toContain("Never quote the developer's note");
    expect(prompt).not.toContain("newer remark");
    expect(first.comments).toEqual([]);
    expect(lastTicket()).toMatchObject({
      outcome: "fixed",
      startedBy: "answer",
      fix: { resumed: true, note: NOTE, startCommit: start, comments: [{ id: "IC_1" }] },
    });
    expect(
      records()
        .filter((r) => r.kind === "run")
        .at(-1),
    ).toMatchObject({ start: "resumed" });
    expect(later.comments).toHaveLength(1);
    expect(later.comments[0]?.body).not.toContain("newer remark");
    expect(remoteGit("show", `${BRANCH}:${TICKET}`)).toContain("**Status:** done");
    const message = remoteGit("log", "-1", "--format=%s", BRANCH);
    expect(message).toBe("Restore the status of f/01 to done after the fixer's Question");
    expect(remoteGit("log", "--format=%B", BRANCH)).not.toContain(NOTE);
    expect(git(dir, "rev-parse", `refs/heads/${BRANCH}`)).toBe(remoteHead());
  });

  it("leaves the comments written meanwhile for the next fix", async () => {
    await askFirst();
    const both = reviewOf(plain("IC_1", "Please add docs"), plain("IC_2", "A newer remark"));
    await resume(
      fakeFixer({ work: MORE, text: BOTH_DONE }),
      fakePublisher({ review: both }).publisher,
    );
    const calls: Calls = { kinds: [], prompts: [] };
    const next = report({ C1: { result: "changed", explanation: "Done." } });
    const result = await go(fakePublisher({ review: both }).publisher, {
      note: undefined,
      agent: fakeFixer(
        { work: "echo n > n.txt; git add n.txt; git commit -qm n", text: next },
        calls,
      ),
    });
    expect(result.outcome).toBe("fixed");
    expect(calls.prompts[0]).toContain("A newer remark");
    expect(calls.prompts[0]).not.toMatch(/### `C\d` \(comment\)\nPlease add docs/);
  });

  it("starts a fresh session with the Question and its answer in the prompt when it cannot resume", async () => {
    await askFirst();
    const calls: Calls = { kinds: [], prompts: [] };
    const agent = fakeFixer({ work: MORE, text: BOTH_DONE }, calls);
    const unresumable = (role: string): AgentProvider => {
      const built = agent(role);
      const loose: { sessionStorage?: AgentProvider["sessionStorage"] | undefined } = built;
      loose.sessionStorage = undefined;
      return built;
    };
    await resume(unresumable, withDocs().publisher);
    const prompt = calls.prompts[0] ?? "";
    for (const text of ["which name?", ANSWER, "Please add docs", NOTE, "Never quote"]) {
      expect(prompt).toContain(text);
    }
    expect(
      records()
        .filter((r) => r.kind === "run")
        .at(-1),
    ).toMatchObject({ start: "fresh" });
  });
});

describe("isengard run and a watch resuming a fixer", () => {
  const agent = () => fakeFixer({ work: MORE, text: BOTH_DONE });

  it("resumes through isengard run, holding the claim and recording startedBy run", async () => {
    await answeredFix();
    const { publisher, comments } = withDocs();
    await run({ cwd: dir, dryRun: false, ...answerOptions(agent(), publisher) });
    expect(lastTicket()).toMatchObject({
      outcome: "fixed",
      startedBy: "run",
      fix: { resumed: true },
    });
    expect(comments).toHaveLength(1);
    expect(remoteGit("show", `${BRANCH}:${TICKET}`)).toContain("**Status:** done");
  });

  it("resumes through a watch, recording startedBy watch", async () => {
    await answeredFix();
    const { publisher } = withDocs();
    const sleep = () => Promise.resolve();
    await watch({ cwd: dir, maxChecks: 1, sleep, ...answerOptions(agent(), publisher) });
    expect(lastTicket()).toMatchObject({ outcome: "fixed", startedBy: "watch" });
  });

  it("keeps to the watch's daily cap, and to the quota, leaving the answer for later", async () => {
    await answeredFix();
    seed(
      ...records(),
      CHECK_FAILED_LINE("", {
        ticket: "f/09",
        startedBy: "watch",
        startedAt: new Date().toISOString(),
      }),
    );
    const before = records();
    const logs: string[] = [];
    const held = {
      cwd: dir,
      ...answerOptions(noAgent, withDocs().publisher),
      log: (line: string) => logs.push(line),
    };
    const sleep = () => Promise.resolve();
    await watch({ ...held, maxChecks: 1, maxTicketsPerDay: 1, sleep });
    expect(logs.join("\n")).toContain("daily cap of 1 reached");
    await run({ ...held, dryRun: false, ...LOW_QUOTA });
    expect(logs.join("\n")).toContain("claude-code's 5-hour is at 2%");
    expect(records()).toEqual(before);
    const more = answerOptions(agent(), withDocs().publisher);
    await watch({ cwd: dir, maxChecks: 1, maxTicketsPerDay: 2, sleep, ...more });
    expect(lastTicket()).toMatchObject({ outcome: "fixed", startedBy: "watch" });
  });

  it("leaves a resumed fix that failed to a developer: a watch doesn't try it again", async () => {
    await answeredFix();
    const sleep = () => Promise.resolve();
    const failing = fakeFixer({ work: "true", fail: true });
    await watch({ cwd: dir, maxChecks: 1, sleep, ...answerOptions(failing, withDocs().publisher) });
    expect(lastTicket()).toMatchObject({ outcome: "not-fixed", startedBy: "watch" });
    const count = records().length;
    await watch({ cwd: dir, maxChecks: 2, sleep, ...answerOptions(noAgent, withDocs().publisher) });
    expect(records()).toHaveLength(count);
  });
});

describe("a resumed fixer that fails", () => {
  const resumeFailing = (extra: object = {}) =>
    answer({
      cwd: dir,
      ticket: "f/01",
      text: ANSWER,
      ...answerOptions(fakeFixer({ work: "true", fail: true, ...extra }), withDocs().publisher),
    });

  it("puts back the commits from before the Question and keeps them in the failed-branch ref", async () => {
    pushBranch();
    const before = remoteHead();
    await go(withDocs().publisher, { agent: fakeFixer({ work: ASK, text: "" }) });
    const asking = git(dir, "rev-parse", `refs/heads/${BRANCH}`);
    await resumeFailing();
    putBack(before);
    const ref = failedRefs();
    expect(ref).toContain(`refs/isengard/failed/${BRANCH}/`);
    expect(() => git(dir, "merge-base", "--is-ancestor", asking, ref)).not.toThrow();
    expect(lastTicket()).toMatchObject({
      outcome: "not-fixed",
      startedBy: "answer",
      fix: { resumed: true, failedRef: ref, startCommit: before },
    });
  });

  it("refuses when the local branch and origin's have diverged", async () => {
    await askFirst();
    git(dir, "checkout", "-q", "-b", "other", BRANCH);
    writeFileSync(join(dir, "o.txt"), "o");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "other");
    git(dir, "push", "-q", "origin", `other:${BRANCH}`);
    git(dir, "checkout", "-q", "main");
    await expect(resumeFailing()).rejects.toThrow(/diverged since the fixer asked/);
    expect(lastTicket()).toMatchObject({ outcome: "asked" });
  });
});

describe("the state after a failed resumed fix", () => {
  const prior = (outcome: string) =>
    CHECK_FAILED_LINE("ok.txt is missing", {
      outcome,
      ...(outcome === "check-failed" ? {} : { check: undefined }),
    });
  const entry = () =>
    tickets({ cwd: dir })
      .features.flatMap((f) => f.tickets)
      .find((t) => t.id === "f/01");

  it.each([
    ["done", "awaiting-review"],
    ["ready-for-human", "awaiting-review"],
    ["check-failed", "check-failed"],
    ["look-again", "awaiting-review"],
  ])("is the state before the fix that asked, after %s", async (outcome, state) => {
    pushBranch();
    seed(prior(outcome));
    await go(fakePublisher().publisher, { agent: fakeFixer({ work: ASK, text: "" }) });
    await answer({
      cwd: dir,
      ticket: "f/01",
      text: ANSWER,
      ...answerOptions(fakeFixer({ work: "true", fail: true }), fakePublisher().publisher),
    });
    expect(lastTicket()).toMatchObject({ outcome: "not-fixed" });
    expect(entry()).toMatchObject({ state, lastFix: { outcome: "not-fixed" } });
  });

  it("is the one before the first Question, after a resumed fix that asked again", async () => {
    pushBranch();
    const before = remoteHead();
    seed(prior("check-failed"));
    await go(fakePublisher().publisher, { agent: fakeFixer({ work: ASK, text: "" }) });
    const resumeWith = (agent: (role: string) => AgentProvider) =>
      answer({
        cwd: dir,
        ticket: "f/01",
        text: ANSWER,
        ...answerOptions(agent, fakePublisher().publisher),
      });
    await resumeWith(fakeFixer({ work: ASK_AGAIN, text: "" }));
    expect(lastTicket()).toMatchObject({
      outcome: "asked",
      question: { number: 2 },
      fix: { note: NOTE, startCommit: before, checkFailed: true },
    });
    await resumeWith(fakeFixer({ work: "true", fail: true }));
    expect(lastTicket()).toMatchObject({ outcome: "not-fixed", fix: { startCommit: before } });
    putBack(before);
    expect(entry()).toMatchObject({ state: "check-failed" });
  });

  it("still runs a bare fix on the check-failed ticket with its check output", async () => {
    pushBranch();
    seed(prior("check-failed"));
    await go(fakePublisher().publisher, { agent: fakeFixer({ work: ASK, text: "" }) });
    await answer({
      cwd: dir,
      ticket: "f/01",
      text: ANSWER,
      ...answerOptions(fakeFixer({ work: "true", fail: true }), fakePublisher().publisher),
    });
    const calls: Calls = { kinds: [], prompts: [] };
    const result = await go(fakePublisher().publisher, {
      note: undefined,
      agent: fakeFixer({ work: MAKE_PASS, text: K_DONE }, calls),
    });
    expect(result.outcome).toBe("fixed");
    expect(calls.prompts[0]).toContain("ok.txt is missing");
  });
});

const LOW_QUOTA_CODEX = {
  readQuota: () => {
    held.push(holderNow());
    return { ...LOW_QUOTA.readQuota(), provider: "codex" as const };
  },
  now: LOW_QUOTA.now,
};

const held: unknown[] = [];

/** Publishes the ticket branch as Codex's implementer would have left it, in a project whose primary is Claude Code. */
function pushCodexTicket(extra: object = {}): void {
  pushBranch();
  writeConfig({ providers: [{ name: "claude-code" }, CODEX_ENTRY], ...extra });
  const tokens = { input: null, output: null, cacheRead: null, cacheWrite: null };
  appendRecord(dir, {
    schemaVersion: RECORD_SCHEMA_VERSION,
    kind: "run",
    session: "s",
    project: "p",
    ticket: "f/01",
    ticketPath: TICKET,
    branch: BRANCH,
    role: "implementer",
    roleHash: "h",
    provider: "codex",
    model: "gpt-6.2-sol",
    startedAt: "t",
    endedAt: "t",
    outcome: "committed",
    start: "new",
    tokens,
    commits: [],
    retro: { outcome: "skipped", tokens, commits: [], findings: [] },
  });
}

/** A fake fixer that notes, for each step it runs, the step, its provider and who held Codex. */
function watchedFixer(script: Script, seen: unknown[][]) {
  const calls: Calls = { kinds: [], prompts: [] };
  const fixer = fakeFixer(script, calls);
  return (role: string, settings: { provider: string }): AgentProvider => {
    const agent = fixer(role);
    return {
      ...agent,
      buildPrintCommand: (options) => {
        const built = agent.buildPrintCommand(options);
        seen.push([calls.kinds.at(-1), settings.provider, holderNow()]);
        return built;
      },
    };
  };
}

describe("isengard fix on a Codex ticket: the hold", () => {
  const own = () => [dir.split("/").at(-1), "f/01", true];

  it("fixes on Codex, the ticket's provider, holding it through the fixer, its retro and the check's fix-up", async () => {
    pushCodexTicket({ check: ["test -f ok.txt"] });
    const seen: unknown[][] = [];
    const fixUp = "touch ok.txt; git add ok.txt; git commit -qm 'Make the check pass'";
    const result = await go(fakePublisher().publisher, { agent: watchedFixer({ fixUp }, seen) });
    expect(result.outcome).toBe("fixed");
    expect(seen).toEqual([
      ["work", "codex", own()],
      ["retro", "codex", own()],
      ["fixup", "codex", own()],
    ]);
    expect(holderNow()).toBeUndefined();
  });

  it("is refused at once while another project holds Codex, starting nothing", async () => {
    pushCodexTicket();
    const before = remoteHead();
    const seen: unknown[][] = [];
    const other = holdForOtherProject();
    try {
      await expect(
        go(fakePublisher().publisher, { agent: watchedFixer({}, seen) }),
      ).rejects.toThrow(OTHER_REFUSAL);
    } finally {
      other.release();
    }
    expect(seen).toEqual([]);
    expect(remoteHead()).toBe(before);
    expect(records().map((r) => r.kind)).toEqual(["run"]);
  });

  it("frees Codex when the fixer fails or the quota refuses it, and takes over a crashed holder's hold", async () => {
    pushCodexTicket();
    const failed = await go(fakePublisher().publisher, { agent: watchedFixer({ fail: true }, []) });
    expect(failed.outcome).toBe("not-fixed");
    expect(holderNow()).toBeUndefined();
    await expect(
      go(fakePublisher().publisher, { agent: noAgent, ...LOW_QUOTA_CODEX }),
    ).rejects.toThrow("5-hour");
    expect(held.at(-1)).toEqual(own());
    expect(holderNow()).toBeUndefined();
    await leaveStaleHold();
    const seen: unknown[][] = [];
    const fixed = await go(fakePublisher().publisher, { agent: watchedFixer({}, seen) });
    expect(fixed.outcome).toBe("fixed");
    expect(seen.at(0)).toEqual(["work", "codex", own()]);
    expect(holderNow()).toBeUndefined();
  });
});

describe("resuming a fixer's Question on Codex: the hold", () => {
  const own = () => [dir.split("/").at(-1), "f/01", true];
  const asks = async (): Promise<void> => {
    pushCodexTicket();
    const agent = watchedFixer({ work: ASK, text: "" }, []);
    expect((await go(withDocs().publisher, { agent })).outcome).toBe("asked");
  };
  const resuming = (seen: unknown[][]) => ({
    ...answerOptions(noAgent, withDocs().publisher),
    cwd: dir,
    agent: watchedFixer({ work: MORE, text: BOTH_DONE }, seen),
  });

  it("is handed from the answer to the fix, which doesn't refuse itself", async () => {
    await asks();
    const seen: unknown[][] = [];
    const result = await answer({ ...resuming(seen), ticket: "f/01", text: ANSWER });
    expect(result.resumed).toBe(true);
    expect(seen).toEqual([
      ["work", "codex", own()],
      ["retro", "codex", own()],
    ]);
    expect(lastTicket()).toMatchObject({ outcome: "fixed", startedBy: "answer" });
    expect(holderNow()).toBeUndefined();
  });

  it("refuses the named ticket and skips it in a session while another project holds Codex, then resumes it", async () => {
    await asks();
    const seen: unknown[][] = [];
    await answer({ ...resuming(seen), ticket: "f/01", text: ANSWER, noResume: true });
    const other = holdForOtherProject();
    try {
      await expect(run({ ...resuming(seen), dryRun: false, ticket: "f/01" })).rejects.toThrow(
        OTHER_REFUSAL,
      );
      const session = await run({ ...resuming(seen), dryRun: false });
      expect(session.skipped.map((s) => s.reason)).toEqual([OTHER_REFUSAL]);
    } finally {
      other.release();
    }
    expect(seen).toEqual([]);
    await run({ ...resuming(seen), dryRun: false });
    expect(seen.at(0)).toEqual(["work", "codex", own()]);
    expect(lastTicket()).toMatchObject({ outcome: "fixed", startedBy: "run" });
    expect(holderNow()).toBeUndefined();
  });
});
