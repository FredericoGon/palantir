import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { answer } from "../src/answer.ts";
import { latestFailingCheck } from "../src/adapters/fix-check.ts";
import { readNote } from "../src/adapters/fix.ts";
import { formatFixList, listFix } from "../src/adapters/fix-list.ts";
import { ISENGARD_MARKER } from "../src/core/pull-request-marker.ts";
import { INBOX_RETRO_EXTRA } from "../src/core/project-lessons.ts";
import { loadConfig } from "../src/config.ts";
import { tickets } from "../src/overview.ts";
import { findReadyTickets } from "../src/tickets.ts";
import { appendRecord, RECORD_SCHEMA_VERSION, type RetroRecord } from "../src/records.ts";
import { holdClaim } from "./hold-claim.ts";
import {
  useFixFixture,
  ANALYSIS_FINDINGS,
  ANALYSIS_TOKEN,
  ASK_FIX_QUESTION,
  BRANCH,
  BREAK_CHECK,
  CHECK_FOR_BREAK,
  CHECK_FAILED_LINE,
  COMMIT,
  LISTED,
  LOW_QUOTA,
  MAKE_PASS,
  NOTE,
  NOTE_DONE,
  PR_URL,
  TICKET,
  answerFix,
  dir,
  fakeFixer,
  fakePublisher,
  git,
  go,
  hasRecords,
  home,
  lastTicket,
  listIt,
  noAgent,
  plain,
  pushBranch,
  quiet,
  records,
  refuses,
  remote,
  remoteGit,
  remoteHead,
  report,
  reviewOf,
  seed,
  ticketText,
  type Calls,
  type Script,
  writeConfig,
  writeAnalysis,
} from "./fix-fixture.ts";

useFixFixture();
afterEach(() => vi.unstubAllEnvs());

describe("isengard fix and analysis before publication", () => {
  it("pushes a refusal, comments on the pushed tip and makes the pull request a draft", async () => {
    pushBranch();
    vi.stubEnv("FIX_ANALYZER_TOKEN", ANALYSIS_TOKEN);
    const trace = writeAnalysis(1, "true");
    const before = remoteHead();
    const { publisher, comments, events } = fakePublisher();
    const result = await go(publisher, { agent: fakeFixer({ work: `${COMMIT}; touch ok.txt` }) });
    const head = remoteHead();
    expect(result.outcome).toBe("check-failed");
    expect(head).not.toBe(before);
    expect(events).toEqual([`comment at ${head}`, "draft"]);
    expect(readFileSync(trace, "utf8")).toBe(`check ${head}\nanalysis ${head}\n`);
    const body = comments.at(-1)?.body ?? "";
    expect(body).toContain("Analysis refused this change. See the local ticket record");
    for (const privateText of ["analyze-private.sh", ANALYSIS_FINDINGS, ANALYSIS_TOKEN]) {
      expect(body).not.toContain(privateText);
    }
    expect(records().at(-1)).toMatchObject({
      outcome: "check-failed",
      analysis: { outcome: "refused", attempts: [{ commit: head }] },
    });
    expect(JSON.stringify(records())).toContain(`${ANALYSIS_FINDINGS} ***`);
    expect(JSON.stringify(records())).not.toContain(ANALYSIS_TOKEN);
  });

  it("uses the existing push path when the analyzer is unavailable", async () => {
    pushBranch();
    vi.stubEnv("FIX_ANALYZER_TOKEN", ANALYSIS_TOKEN);
    writeAnalysis(75);
    const { publisher, comments, events } = fakePublisher();
    expect((await go(publisher, { agent: fakeFixer({}) })).outcome).toBe("fixed");
    expect(events).toEqual([`comment at ${remoteHead()}`]);
    expect(comments.at(-1)?.body).toContain("Analysis was not completed.");
    expect(comments.at(-1)?.body).not.toMatch(
      /could not be reached|analyze-private|Private analyzer finding|dummy-analysis-token/,
    );
  });
});

describe("a refused fix and publication failures", () => {
  it("puts the work back after a rejected push and skips the comment and draft", async () => {
    pushBranch();
    vi.stubEnv("FIX_ANALYZER_TOKEN", ANALYSIS_TOKEN);
    writeAnalysis(1);
    const before = remoteHead();
    writeFileSync(join(remote, "hooks", "pre-receive"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const { publisher, events } = fakePublisher();
    expect((await go(publisher, { agent: fakeFixer({}) })).outcome).toBe("not-fixed");
    expect(remoteHead()).toBe(before);
    expect(events).toEqual([]);
    expect(records().at(-1)).toMatchObject({ analysis: { outcome: "refused" } });
  });

  it("still drafts the refused revision if commenting fails", async () => {
    pushBranch();
    vi.stubEnv("FIX_ANALYZER_TOKEN", ANALYSIS_TOKEN);
    writeAnalysis(1);
    const { publisher, events } = fakePublisher({ failComment: true });
    const result = await go(publisher, { agent: fakeFixer({}) });
    expect(result.outcome).toBe("check-failed");
    expect(result.warnings.join()).toContain("Could not comment");
    expect(events).toEqual(["draft"]);
  });

  it("records the refusal if converting the pull request to a draft fails", async () => {
    pushBranch();
    vi.stubEnv("FIX_ANALYZER_TOKEN", ANALYSIS_TOKEN);
    writeAnalysis(1);
    const { publisher, events } = fakePublisher({ failDraft: true });
    const result = await go(publisher, { agent: fakeFixer({}) });
    expect(result.outcome).toBe("check-failed");
    expect(result.warnings.join()).toContain("Could not change");
    expect(events).toEqual([`comment at ${remoteHead()}`]);
  });
});

describe("a Question during the fixer's analysis fix-up", () => {
  it("resumes the same fix with only one analysis fix-up left", async () => {
    pushBranch();
    vi.stubEnv("FIX_ANALYZER_TOKEN", ANALYSIS_TOKEN);
    const trace = writeAnalysis(1);
    const { publisher, events } = fakePublisher();
    const initialCalls: Calls = { kinds: [], prompts: [] };
    const ask = `printf '\\n## Questions\\n\\n### Question 1\\n\\n**What**: which name?\\n' >> ${TICKET}; perl -pi -e 's/done/needs-info/' ${TICKET}; git commit -qam ask`;
    const asked = await go(publisher, {
      agent: fakeFixer({ analysisFixUp: () => ask }, initialCalls),
    });
    expect(asked.outcome).toBe("asked");
    expect(initialCalls.kinds).toEqual(["work", "retro", "analysis"]);
    expect(events).toEqual([]);
    expect(records().at(-1)).toMatchObject({ question: { analysisFixUpsUsed: 1 } });
    const commit = "touch answer.txt; git add answer.txt; git commit -qm answer";
    const remaining = "touch final.txt; git add final.txt; git commit -qm final";
    const calls: Calls = { kinds: [], prompts: [] };
    const result = await answer({
      cwd: dir,
      ticket: "f/01",
      text: "Use the existing name.",
      agent: fakeFixer({ work: commit, analysisFixUp: () => remaining }, calls),
      sandbox: noSandbox(),
      publisher,
      log: quiet,
      warn: quiet,
    });
    expect(result.resumed).toBe(true);
    expect(calls.prompts.at(0)).toContain("continue the analysis fix-up");
    expect(calls.kinds.filter((kind) => kind === "analysis")).toHaveLength(1);
    expect(calls.kinds).not.toContain("retro");
    const fixUps = records().filter((r) => r.analysisFixUp === true);
    expect(fixUps).toHaveLength(3);
    expect(fixUps.at(1)?.retro).toEqual(fixUps.at(0)?.retro);
    expect(fixUps.at(1)?.retro).toMatchObject({
      outcome: "skipped",
      reason: /no retro of its own/,
    });
    expect(records().at(-1)).toMatchObject({
      outcome: "check-failed",
      analysis: { outcome: "refused" },
    });
    expect(events).toEqual([`comment at ${remoteHead()}`, "draft"]);
    expect(readFileSync(trace, "utf8").trim().split("\n").at(-1)).toBe(`analysis ${remoteHead()}`);
    expect(remoteGit("show", `${BRANCH}:${TICKET}`)).toContain("**Status:** done");
  });
});

describe("an analysis fix-up answer that commits no work", () => {
  it("checks and analyzes the pushed tip and keeps it in draft on an unchanged follow-up", async () => {
    pushBranch();
    vi.stubEnv("FIX_ANALYZER_TOKEN", ANALYSIS_TOKEN);
    const trace = writeAnalysis(1, "true");
    const { publisher, comments, events, isDraft } = fakePublisher();
    const asked = await go(publisher, {
      agent: fakeFixer({ analysisFixUp: () => ASK_FIX_QUESTION }),
    });
    expect(asked.outcome).toBe("asked");
    const calls: Calls = { kinds: [], prompts: [] };
    await answerFix(publisher, fakeFixer({ work: "true" }, calls));
    const head = remoteHead();
    expect(calls.kinds).not.toContain("analysis");
    expect(readFileSync(trace, "utf8")).toContain(`check ${head}\nanalysis ${head}\n`);
    expect(lastTicket()).toMatchObject({ outcome: "check-failed", check: { outcome: "passed" } });
    expect(comments.at(-1)?.body).toContain("Analysis refused this change.");
    const text = report({
      N: { result: "no-change", explanation: "Reviewed the change." },
      K: { result: "no-change", explanation: "The finding still needs work." },
    });
    expect((await go(publisher, { agent: fakeFixer({ work: "true", text }) })).outcome).toBe(
      "check-failed",
    );
    expect(events).toEqual([`comment at ${head}`, "draft", `comment at ${head}`]);
    expect(isDraft()).toBe(true);
    expect(readFileSync(trace, "utf8").match(/^analysis /gm)).toHaveLength(2);
  });

  it("reports the failing check on the pushed tip and gives its output to the next fixer", async () => {
    pushBranch();
    vi.stubEnv("FIX_ANALYZER_TOKEN", ANALYSIS_TOKEN);
    const trace = writeAnalysis(1, CHECK_FOR_BREAK);
    const { publisher, comments, events } = fakePublisher();
    const asked = await go(publisher, {
      agent: fakeFixer({ analysisFixUp: () => BREAK_CHECK, fixUp: ASK_FIX_QUESTION }),
    });
    expect(asked.outcome).toBe("asked");
    await answerFix(publisher, fakeFixer({ work: "true" }));
    const head = remoteHead();
    expect(readFileSync(trace, "utf8").trimEnd().split("\n").at(-1)).toBe(`check ${head}`);
    expect(comments.at(-1)?.body).toContain("The project's check still fails");
    expect(lastTicket()).toMatchObject({ outcome: "check-failed", check: { outcome: "failed" } });
    expect(events).toEqual([`comment at ${head}`, "draft"]);
    expect(latestFailingCheck(dir, "f/01")).toContain("The check found a broken file");
  });

  it("gives a fresh session the failed check it was repairing", async () => {
    pushBranch();
    vi.stubEnv("FIX_ANALYZER_TOKEN", ANALYSIS_TOKEN);
    writeAnalysis(1, CHECK_FOR_BREAK);
    const { publisher } = fakePublisher();
    const asked = await go(publisher, {
      agent: fakeFixer({ analysisFixUp: () => BREAK_CHECK, fixUp: ASK_FIX_QUESTION }),
    });
    expect(asked.outcome).toBe("asked");
    const calls: Calls = { kinds: [], prompts: [] };
    const agent = fakeFixer({ work: "true" }, calls);
    await answerFix(publisher, (role) => {
      const fresh = agent(role);
      const storage: { sessionStorage?: typeof fresh.sessionStorage } = fresh;
      delete storage.sessionStorage;
      return fresh;
    });
    expect(calls.prompts.at(0)).toContain("The check found a broken file");
    expect(calls.prompts.at(0)).not.toContain(ANALYSIS_FINDINGS);
  });
});

it("runs the ordinary resumed fix and its check after analysis is removed", async () => {
  pushBranch();
  vi.stubEnv("FIX_ANALYZER_TOKEN", ANALYSIS_TOKEN);
  const trace = writeAnalysis(1);
  const { publisher, comments } = fakePublisher();
  const asked = await go(publisher, {
    agent: fakeFixer({ analysisFixUp: () => ASK_FIX_QUESTION }),
  });
  expect(asked.outcome).toBe("asked");
  writeConfig({ check: ["test -f ok.txt"] });
  const calls: Calls = { kinds: [], prompts: [] };
  const text = report({
    N: { result: "changed", explanation: "Updated the fix after the answer." },
  });
  await answerFix(publisher, fakeFixer({ work: MAKE_PASS, text }, calls));
  expect(calls.prompts.at(0)).toContain("Then carry on with the fix");
  expect(comments.at(-1)?.body).toContain("Updated the fix after the answer.");
  expect(comments.at(-1)?.body).toContain("The project's check passed.");
  expect(comments.at(-1)?.body).not.toContain("Analysis");
  expect(lastTicket()).toMatchObject({ outcome: "fixed", check: { outcome: "passed" } });
  expect(lastTicket()).not.toHaveProperty("analysis");
  expect(records().filter((r) => r.analysisFixUp === true)).toHaveLength(1);
  expect(readFileSync(trace, "utf8").match(/^analysis /gm)).toHaveLength(1);
  expect(remoteGit("show", `${BRANCH}:${TICKET}`)).toContain("**Status:** done");
});

const LESSON = `<retro>\n${JSON.stringify({ findings: [{ kind: "project-lesson", summary: "Tests run with vitest", detail: "Use npm test." }], failedCommands: [] })}\n</retro>`;

describe("the note", () => {
  it("counts an empty or whitespace-only note as none, and refuses both forms together", () => {
    expect(readNote({ note: "  \n " })).toBeNull();
    expect(readNote({ note: NOTE })).toBe(NOTE);
    expect(() => readNote({ note: "a", noteFile: "b" })).toThrow(/not both/);
  });

  it("reads the note file, and never deletes it", () => {
    const file = join(home, "note.txt");
    writeFileSync(file, `${NOTE}\n`);
    expect(readNote({ noteFile: file })).toBe(`${NOTE}\n`);
    expect(existsSync(file)).toBe(true);
    writeFileSync(file, "  \n");
    expect(readNote({ noteFile: file })).toBeNull();
    expect(() => readNote({ noteFile: join(home, "missing.txt") })).toThrow(
      /Cannot read the note file/,
    );
  });
});

describe("isengard fix refusals", () => {
  it("refuses a missing ticket, a plan and a kept branch", async () => {
    await refuses(/No ticket f\/09/, { ticket: "f/09" });
    await refuses(/Plans can't be fixed yet/, { ticket: "f/plan" });
    pushBranch();
    appendRecord(dir, {
      schemaVersion: RECORD_SCHEMA_VERSION,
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
      outcome: "failed",
      pullRequest: null,
    });
    await expect(go(fakePublisher().publisher, { agent: noAgent })).rejects.toThrow(
      /kept branch.*isengard retry f\/01/,
    );
  });

  it("refuses an open Question, pointing at isengard answer", async () => {
    pushBranch("needs-info");
    writeFileSync(join(dir, "q.txt"), "x");
    git(dir, "checkout", "-q", BRANCH);
    writeFileSync(
      join(dir, TICKET),
      `${ticketText("needs-info")}\n## Questions\n\n### Question 1\n\n**What**: x\n`,
    );
    git(dir, "commit", "-qam", "ask");
    git(dir, "push", "-q", "origin", BRANCH);
    git(dir, "checkout", "-q", "main");
    git(dir, "branch", "-q", "-D", BRANCH);
    await refuses(/open Question.*isengard answer f\/01/);
  });

  it("refuses without a pull request, a branch on origin, or origin's branch at the pull request's head", async () => {
    await refuses(/no open pull request/, {}, { pr: null });
    pushBranch();
    await expect(
      go(fakePublisher({ pr: { head: "0".repeat(40) } }).publisher, { agent: noAgent }),
    ).rejects.toThrow(/not at the pull request's head/);
    remoteGit("branch", "-q", "-D", BRANCH);
    await refuses(/is not on origin/, {}, { pr: { head: "0".repeat(40) } });
  });

  it("refuses a local branch with commits origin lacks, and a branch checked out elsewhere", async () => {
    pushBranch();
    git(dir, "checkout", "-q", "-b", BRANCH, `origin/${BRANCH}`);
    await refuses(/is checked out in .*Check out another branch/);
    writeFileSync(join(dir, "mine.txt"), "mine\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "mine");
    git(dir, "checkout", "-q", "main");
    await refuses(/commits that origin's doesn't. Push them or delete the branch/);
  });
});

describe("isengard fix refusals about what there is to fix", () => {
  it("refuses when there is nothing to fix: no note and the ticket is not check-failed", async () => {
    pushBranch();
    await refuses(/nothing to fix/, { note: "  " });
  });

  it("refuses when the fixer has no model for the ticket's provider, and when the quota is low unless it is ignored", async () => {
    pushBranch();
    writeConfig({
      providers: [
        { name: "claude-code" },
        { name: "copilot", agents: { implementer: { model: "m" }, reviewer: { model: "m" } } },
      ],
    });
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
      provider: "copilot",
      model: "m",
      startedAt: "t",
      endedAt: "t",
      outcome: "committed",
      start: "new",
      tokens: { input: null, output: null, cacheRead: null, cacheWrite: null },
      commits: [],
      retro: {
        outcome: "skipped",
        tokens: { input: null, output: null, cacheRead: null, cacheWrite: null },
        commits: [],
        findings: [],
      },
    });
    const before = readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8");
    await expect(go(fakePublisher().publisher, { agent: noAgent })).rejects.toThrow(
      /no model for copilot.*"fixer" setting/,
    );
    expect(readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8")).toBe(before);
    writeConfig({});
    const quota = LOW_QUOTA;
    await expect(go(fakePublisher().publisher, { agent: noAgent, ...quota })).rejects.toThrow(
      /claude-code's 5-hour is at 2%/,
    );
    const result = await go(fakePublisher().publisher, {
      agent: fakeFixer({}),
      ignoreQuota: true,
      ...quota,
    });
    expect(result.outcome).toBe("fixed");
  });

  it("refuses, without a providers list, a fixer whose settings name another provider than the project's", async () => {
    pushBranch();
    const copilot = { provider: "copilot", model: "m" };
    writeConfig({ pipeline: ["implementer"], agents: { implementer: copilot } });
    await refuses(/no model for copilot.*top-level `agents`/);
    writeConfig({ pipeline: ["implementer"], agents: { implementer: copilot, fixer: copilot } });
    const result = await go(fakePublisher().publisher, {
      agent: fakeFixer({}),
      ignoreQuota: true,
      providerRefusal: () => undefined,
    });
    expect(result.outcome).toBe("fixed");
  });

  it("refuses while another session holds the project's claim", async () => {
    pushBranch();
    holdClaim(dir, "run");
    await refuses(/A session is running in this project/);
  });
});

describe("isengard fix with a note", () => {
  it.each([["done"], ["ready-for-human"]])(
    "fixes a %s ticket: pushes, posts one summary with the marker, records fixed",
    async (status) => {
      pushBranch(status);
      const before = remoteHead();
      const calls: Calls = { kinds: [], prompts: [] };
      const { comments, publisher } = fakePublisher();
      const result = await go(publisher, { agent: fakeFixer({}, calls) });
      expect(result).toMatchObject({ outcome: "fixed", pullRequest: PR_URL, warnings: [] });
      expect(calls.kinds).toEqual(["work", "retro"]);
      expect(calls.prompts[0]).toContain("# Role: fixer");
      expect(calls.prompts[0]).toContain("**What to build:** a");
      expect(calls.prompts[0]).toContain("The feature.");
      expect(calls.prompts[0]).toContain("+work");
      expect(calls.prompts[0]).toMatch(
        /## The developer's note \(`N`\)\n\nRename the helper to something/,
      );
      expect(remoteHead()).not.toBe(before);
      expect(remoteHead()).toBe(git(dir, "rev-parse", BRANCH));
      expect(comments).toHaveLength(1);
      expect(comments[0]?.body).toContain("### From the developer's note");
      expect(comments[0]?.body).toContain("Renamed the helper.");
      expect(comments[0]?.body.endsWith(`\n\n${ISENGARD_MARKER}`)).toBe(true);
      expect(git(dir, "show", `${BRANCH}:${TICKET}`)).toContain(`**Status:** ${status}`);
      const all = records();
      expect(all.filter((r) => r.kind === "run")).toHaveLength(1);
      expect(all[0]).toMatchObject({
        role: "fixer",
        provider: "claude-code",
        model: "opus",
        effort: "medium",
        resolvedModel: "claude-opus-5-5",
        outcome: "committed",
        start: "new",
        tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 },
        retro: { outcome: "done", tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 } },
      });
      expect(all.at(-1)).toMatchObject({
        schemaVersion: 13,
        kind: "ticket",
        startedBy: "fix",
        outcome: "fixed",
        pullRequest: PR_URL,
        fix: {
          note: NOTE,
          startCommit: before,
          summaryComment: `${PR_URL}#issuecomment-1`,
          warnings: [],
          report: { N: { result: "changed" } },
        },
      });
      expect(all.at(-1)).not.toHaveProperty("size");
      expect(git(dir, "worktree", "list")).not.toContain("sandcastle");
    },
  );
});

describe("isengard fix on other tickets", () => {
  it("fixes a look-again ticket, creates a missing local branch and fast-forwards one that is behind", async () => {
    pushBranch();
    appendRecord(dir, {
      schemaVersion: RECORD_SCHEMA_VERSION,
      kind: "ticket",
      session: "s",
      project: "p",
      ticket: "f/01",
      ticketPath: TICKET,
      branch: BRANCH,
      startedAt: "t",
      ticketBlob: null,
      startedBy: "merge",
      endedAt: "t",
      outcome: "look-again",
      pullRequest: PR_URL,
    });
    git(dir, "branch", BRANCH, `origin/${BRANCH}~0`);
    git(dir, "checkout", "-q", BRANCH);
    writeFileSync(join(dir, "later.txt"), "later\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "later");
    git(dir, "push", "-q", "origin", BRANCH);
    git(dir, "reset", "-q", "--hard", "HEAD~1");
    git(dir, "checkout", "-q", "main");
    const result = await go(fakePublisher().publisher, { agent: fakeFixer({}) });
    expect(result.outcome).toBe("fixed");
    expect(git(dir, "show", `${BRANCH}:later.txt`)).toBe("later");
    expect(remoteHead()).toBe(git(dir, "rev-parse", BRANCH));
  });

  it("reports the ticket as awaiting review with lastFix, never shows the note, and lets merge accept it", async () => {
    pushBranch();
    await go(fakePublisher().publisher, { agent: fakeFixer({}) });
    const entry = tickets({ cwd: dir })
      .features.flatMap((f) => f.tickets)
      .find((t) => t.id === "f/01");
    expect(entry).toMatchObject({
      state: "awaiting-review",
      lastFix: { outcome: "fixed", reason: null, failedRef: null },
    });
    expect(JSON.stringify(tickets({ cwd: dir }))).not.toContain(NOTE);
    const { merge } = await import("../src/merge.ts");
    const merged = await merge({
      cwd: dir,
      ticket: "f/01",
      publisher: fakePublisher().publisher,
      log: quiet,
      warn: quiet,
    });
    expect(merged.outcome).toBe("merged");
  });
});

describe("isengard fix and the ticket's provider", () => {
  it("runs on the primary provider with the usual reason when the ticket's provider is no longer listed", async () => {
    pushBranch();
    const tokens = { input: null, output: null, cacheRead: null, cacheWrite: null };
    const retro: RetroRecord = { outcome: "skipped", tokens, commits: [], findings: [] };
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
      provider: "antigravity",
      model: "m",
      startedAt: "t",
      endedAt: "t",
      outcome: "committed",
      start: "new",
      tokens,
      commits: [],
      retro,
    });
    const result = await go(fakePublisher().publisher, { agent: fakeFixer({}) });
    expect(result.outcome).toBe("fixed");
    const run = records().find((r) => r.role === "fixer");
    expect(run).toMatchObject({ provider: "claude-code", start: "new" });
    expect(run?.startReason).toMatch(/antigravity.*no longer listed/);
  });
});

describe("isengard fix after a note", () => {
  it("is skipped by a run and the watch as awaiting review once fixed", async () => {
    pushBranch();
    await go(fakePublisher().publisher, { agent: fakeFixer({}) });
    const config = loadConfig(dir);
    const found = findReadyTickets(dir, config, { offline: true });
    expect(found.ready).toEqual([]);
    expect(found.skipped).toMatchObject([{ kind: "awaiting-review" }]);
    expect(found.skipped[0]?.reason).toContain("awaiting review");
  });

  it("posts the explanation and counts as fixed when no code changed, pushing nothing without a lesson", async () => {
    pushBranch();
    writeConfig({ check: ["true"] });
    const before = remoteHead();
    const { comments, publisher } = fakePublisher();
    const text = report({
      N: { result: "no-change", explanation: "The helper is already named well." },
    });
    const result = await go(publisher, { agent: fakeFixer({ work: "true", text }) });
    expect(result.outcome).toBe("fixed");
    expect(remoteHead()).toBe(before);
    expect(comments[0]?.body).toContain("No change needed. The helper is already named well.");
    expect(comments[0]?.body).toContain("No code changed, so the project's check was not run.");
  });

  it("pushes the lesson the retro committed when no code changed", async () => {
    pushBranch();
    const before = remoteHead();
    const retro = {
      shell: "echo lesson > lesson.md; git add lesson.md; git commit -qm 'Add a lesson'",
      text: LESSON,
    };
    const text = report({ N: { result: "no-change", explanation: "Nothing to change." } });
    const result = await go(fakePublisher().publisher, {
      agent: fakeFixer({ work: "true", text, retro }),
    });
    expect(result.outcome).toBe("fixed");
    expect(remoteHead()).not.toBe(before);
    expect(remoteGit("show", `${BRANCH}:lesson.md`)).toBe("lesson");
  });

  it("tells the retro not to quote the note, and leaves the outcome fixed when the retro fails", async () => {
    pushBranch();
    const calls: Calls = { kinds: [], prompts: [] };
    const result = await go(fakePublisher().publisher, {
      agent: fakeFixer({ retro: { text: "no tag here" } }, calls),
    });
    expect(result.outcome).toBe("fixed");
    expect(calls.prompts.at(1)).toMatch(/Do not quote the developer's note in a lesson/);
    expect(calls.prompts.at(1)).toMatch(/why the implementer or the reviewer did not get it right/);
    expect(records().find((r) => r.kind === "run")?.retro).toMatchObject({ outcome: "failed" });
  });
});

describe("isengard fix endings", () => {
  const unchanged = (before: string) => {
    expect(remoteHead()).toBe(before);
    expect(git(dir, "rev-parse", BRANCH)).toBe(before);
    expect(git(dir, "worktree", "list")).not.toContain("sandcastle");
  };

  it("ends not-fixed, pushing and posting nothing, when the agent fails", async () => {
    pushBranch();
    const before = remoteHead();
    const { comments, publisher } = fakePublisher();
    const result = await go(publisher, {
      agent: fakeFixer({ work: `${COMMIT}; echo dirty > d.txt`, fail: true }),
    });
    expect(result.outcome).toBe("not-fixed");
    expect(result.reason).toContain("The fixer failed");
    unchanged(before);
    expect(comments).toEqual([]);
    expect(records().at(-1)).toMatchObject({
      kind: "ticket",
      outcome: "not-fixed",
      startedBy: "fix",
    });
    expect(records().at(-1)?.reason).toContain("failed");
    expect(records().find((r) => r.kind === "run")).toMatchObject({
      outcome: "failed",
      effort: "medium",
      resolvedModel: "claude-opus-5-5",
      tokens: { input: 1, output: 1, cacheRead: null, cacheWrite: null },
      retro: { outcome: "skipped" },
    });
  });

  it("ends not-fixed when a push is rejected, putting the local branch back", async () => {
    pushBranch();
    const before = remoteHead();
    writeFileSync(join(remote, "hooks", "pre-receive"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const { comments, publisher } = fakePublisher();
    const result = await go(publisher, { agent: fakeFixer({}) });
    expect(result.outcome).toBe("not-fixed");
    expect(result.reason).toContain("was rejected");
    unchanged(before);
    expect(comments).toEqual([]);
  });

  it("keeps the outcome fixed when the comment fails, with a warning, the record and the summary in the log", async () => {
    pushBranch();
    const lines: string[] = [];
    const warnings: string[] = [];
    const result = await go(fakePublisher({ failComment: true }).publisher, {
      agent: fakeFixer({}),
      log: (l) => lines.push(l),
      warn: (w) => warnings.push(w),
    });
    expect(result.outcome).toBe("fixed");
    expect(result.warnings.join()).toContain("GitHub is down");
    expect(warnings.join("\n")).toContain("Could not comment on the pull request");
    expect(lines.join("\n")).toContain("### From the developer's note");
    expect(records().at(-1)).toMatchObject({ outcome: "fixed", fix: { summaryComment: null } });
    expect(JSON.stringify(records().at(-1)?.fix)).toContain("GitHub is down");
    expect(remoteHead()).toBe(git(dir, "rev-parse", BRANCH));
  });
});

describe("isengard fix and the report", () => {
  it("asks the same session once for a missing entry, and uses what it answers", async () => {
    pushBranch();
    const calls: Calls = { kinds: [], prompts: [] };
    const { comments, events, publisher } = fakePublisher();
    const result = await go(publisher, {
      agent: fakeFixer({ text: "I renamed it.", ask: NOTE_DONE }, calls),
    });
    expect(result.outcome).toBe("fixed");
    expect(calls.kinds).toEqual(["work", "ask", "retro"]);
    expect(calls.prompts[1]).toMatch(/no <fix-report> tag.*each of N/);
    expect(comments[0]?.body).toContain("Renamed the helper.");
    expect(events).not.toContain("update body");
    expect(records().at(-1)).not.toHaveProperty("review");
  });

  it("ends not-fixed with nothing pushed when the report is still incomplete after asking once", async () => {
    pushBranch();
    const before = remoteHead();
    const calls: Calls = { kinds: [], prompts: [] };
    const { comments, publisher } = fakePublisher();
    const result = await go(publisher, {
      agent: fakeFixer({ text: "I renamed it.", ask: "still no report" }, calls),
    });
    expect(result.outcome).toBe("not-fixed");
    expect(result.reason).toContain("still incomplete");
    expect(calls.kinds).toEqual(["work", "ask"]);
    expect(remoteHead()).toBe(before);
    expect(git(dir, "rev-parse", BRANCH)).toBe(before);
    expect(comments).toEqual([]);
  });
});

describe("isengard fix and the note", () => {
  it("never lets the note into a commit Isengard makes, the summary or isengard tickets, even when the report quotes it", async () => {
    pushBranch();
    const quoted = report({ N: { result: "changed", explanation: `You said: ${NOTE}. Done.` } });
    const { comments, publisher } = fakePublisher();
    await go(publisher, { agent: fakeFixer({ text: quoted }) });
    expect(comments[0]?.body).toContain("Done as asked in the note.");
    expect(comments[0]?.body).not.toContain(NOTE);
    expect(git(dir, "log", "--format=%B", `main..${BRANCH}`)).not.toContain(NOTE);
    expect(JSON.stringify(tickets({ cwd: dir }))).not.toContain(NOTE);
  });

  it("keeps a short quoted line, since only lines of 20 characters or more count", async () => {
    pushBranch();
    const short = report({ N: { result: "changed", explanation: "Renamed the helper." } });
    const { comments, publisher } = fakePublisher();
    await go(publisher, {
      agent: fakeFixer({ text: short }),
      note: "Rename it\nRenamed the helper.",
    });
    expect(comments[0]?.body).toContain("Renamed the helper.");
  });
});

describe("records written before schema 10", () => {
  it("still read: a schema 9 record gives the ticket's state, and a not-fixed record is passed over", () => {
    pushBranch();
    const line = {
      schemaVersion: 9,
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
    };
    mkdirSync(join(dir, ".isengard"), { recursive: true });
    const notFixed = {
      ...line,
      schemaVersion: 10,
      startedBy: "fix",
      outcome: "not-fixed",
      reason: "no",
    };
    writeFileSync(
      join(dir, ".isengard/runs.jsonl"),
      `${JSON.stringify(line)}\n${JSON.stringify(notFixed)}\n`,
    );
    const entry = tickets({ cwd: dir })
      .features.flatMap((f) => f.tickets)
      .find((t) => t.id === "f/01");
    expect(entry).toMatchObject({ state: "check-failed", pullRequest: PR_URL });
    expect(entry?.lastFix).toMatchObject({ outcome: "not-fixed", failedRef: null });
  });
});

const handledRecord = (...ids: string[]) =>
  CHECK_FAILED_LINE("", {
    outcome: "fixed",
    startedBy: "fix",
    check: undefined,
    fix: { comments: ids.map((id) => ({ id })) },
  });

describe("isengard fix --list", () => {
  it("lists what a fix would send and every skipped comment with its reason", async () => {
    pushBranch();
    seed(handledRecord("RC_4", "IC_3"));
    const list = await listIt();
    expect(list).toMatchObject({
      schemaVersion: 1,
      ticket: "f/01",
      pullRequest: { number: 7, url: PR_URL },
      account: "dev",
      checkFailing: false,
      refusal: null,
    });
    expect(list.comments.map((c) => [c.id, c.kind, c.path, c.line])).toEqual([
      ["RC_1", "thread", "src/a.ts", 10],
      ["PRR_1", "review", null, null],
    ]);
    const reasons = list.skipped.map((c) => [c.id, c.reason]);
    expect(reasons).toEqual(
      expect.arrayContaining([
        ["RC_2", "other-author"],
        ["RC_3", "resolved"],
        ["RC_4", "handled"],
        ["IC_1", "isengard"],
        ["IC_2", "other-author"],
        ["IC_3", "handled"],
      ]),
    );
    expect(reasons).toHaveLength(6);
    expect(list.skipped.find((c) => c.id === "RC_3")).toMatchObject({
      kind: "thread",
      path: "src/a.ts",
    });
  });

  it("is exactly what the fix sends next", async () => {
    pushBranch();
    const list = await listIt();
    const calls: Calls = { kinds: [], prompts: [] };
    await go(fakePublisher({ review: LISTED }).publisher, {
      note: undefined,
      agent: fakeFixer(
        {
          text: report({
            C1: { result: "changed", explanation: "a" },
            C2: { result: "changed", explanation: "b" },
            C3: { result: "changed", explanation: "c" },
            C4: { result: "changed", explanation: "d" },
          }),
        },
        calls,
      ),
    });
    const prompt = calls.prompts[0] ?? "";
    for (const c of list.comments) expect(prompt).toContain(c.body);
    for (const c of list.skipped) expect(prompt).not.toContain(c.body);
    const sent = records().at(-1)?.fix as { comments: { label: string; id: string }[] };
    expect(sent.comments.map((c) => [c.label, c.id])).toEqual(
      list.comments.map((c, i) => [`C${String(i + 1)}`, c.id]),
    );
    expect(list.comments).toHaveLength(4);
  });
});

describe("isengard fix --list, refusals and no side effects", () => {
  it("says whether the failing check output goes, and when a note would lift the refusal", async () => {
    pushBranch();
    const nothing = await listIt(reviewOf());
    expect(nothing).toMatchObject({ comments: [], checkFailing: false, refusal: "nothing-to-fix" });
    seed(CHECK_FAILED_LINE("expected ok.txt"));
    const failing = await listIt(reviewOf());
    expect(failing).toMatchObject({ checkFailing: true, refusal: null });
  });

  it("gives any other refusal as its message, with the list", async () => {
    pushBranch();
    git(dir, "branch", BRANCH, `origin/${BRANCH}`);
    git(dir, "checkout", "-q", BRANCH);
    git(dir, "commit", "-q", "--allow-empty", "-m", "mine");
    git(dir, "checkout", "-q", "main");
    const list = await listIt();
    expect(list.refusal).toMatch(/has commits that origin's doesn't/);
    expect(list.comments).not.toEqual([]);
    git(dir, "branch", "-q", "-D", BRANCH);
    writeConfig({
      providers: [
        { name: "claude-code" },
        { name: "copilot", agents: { implementer: { model: "m" }, reviewer: { model: "m" } } },
      ],
    });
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
      provider: "copilot",
      model: "m",
      startedAt: "t",
      endedAt: "t",
      outcome: "committed",
      start: "new",
      tokens: { input: null, output: null, cacheRead: null, cacheWrite: null },
      commits: [],
      retro: {
        outcome: "skipped",
        tokens: { input: null, output: null, cacheRead: null, cacheWrite: null },
        commits: [],
        findings: [],
      },
    });
    expect((await listIt()).refusal).toMatch(/no model for copilot/);
  });

  it("gives the reason the provider can't run", async () => {
    pushBranch();
    const { publisher } = fakePublisher({ review: LISTED });
    const providerRefusal = () => "Run `isengard login antigravity`.";
    const list = await listFix({ cwd: dir, ticket: "f/01", publisher, providerRefusal });
    expect(list.refusal).toBe("Run `isengard login antigravity`.");
  });

  it("has no list to show without an open pull request, or when the comments can't be read", async () => {
    pushBranch();
    await expect(listIt(LISTED, null)).rejects.toThrow(/no open pull request/);
    await expect(listIt(new Error("gh is down"))).rejects.toThrow(
      /Cannot read the comments.*gh is down/,
    );
    await expect(listFix({ cwd: dir, ticket: "f/plan" })).rejects.toThrow(/Plans can't be fixed/);
  });

  it("reads and changes nothing, also while another session holds the claim", async () => {
    pushBranch();
    holdClaim(dir, "run");
    const heads = git(dir, "for-each-ref", "--format=%(refname)", "refs/heads/");
    const list = await listIt();
    expect(list.refusal).toBeNull();
    expect(git(dir, "for-each-ref", "--format=%(refname)", "refs/heads/")).toBe(heads);
    expect(hasRecords()).toBe(false);
    expect(existsSync(join(dir, ".isengard/status.json"))).toBe(false);
  });
});

describe("isengard fix --list in text and on the command line", () => {
  it("shows the comments with labels, the skipped with reasons, the check and the refusal", async () => {
    pushBranch();
    const text = formatFixList(await listIt());
    expect(text).toMatch(/Would send:\n {2}C1 {2}thread src\/a\.ts:10 by dev: Rename this/);
    expect(text).toContain("C3  review by dev: Looks mostly fine");
    expect(text).toContain("thread src/a.ts:10 by other (other-author): Not mine");
    expect(text).toContain("(isengard)");
    expect(text).toContain("No failing check output would be sent.");
    const refused = formatFixList(await listIt(reviewOf()));
    expect(refused).toMatch(/refused: there is nothing to fix/);
  });

  it("keeps control characters in a comment away from the terminal", async () => {
    pushBranch();
    const body = "Red \u001b[31mtext\u202e\rhidden";
    const text = formatFixList(await listIt(reviewOf(plain("IC_1", body))));
    expect(text).toContain("C1  comment by dev: Red  [31mtext  hidden");
  });

  it("refuses --list with a note, a note file or --ignore-quota, and --json without --list", () => {
    const cli = join(import.meta.dirname, "../src/cli.ts");
    const usage = (...args: string[]) =>
      spawnSync(process.execPath, [cli, "fix", "f/01", ...args], { cwd: dir, encoding: "utf8" });
    for (const extra of [["--note", "x"], ["--note-file", "n"], ["--ignore-quota"]]) {
      const result = usage("--list", ...extra);
      expect(result.status).toBe(2);
      expect(result.stderr).toContain("--list [--json]");
    }
    expect(usage("--json").status).toBe(2);
    expect(hasRecords()).toBe(false);
  });
});

const COMMITTING_LESSON = {
  shell: "echo lesson > lesson.md; git add lesson.md; git commit -qm 'Add a lesson'",
  text: LESSON,
};

const inboxText = (): string => {
  const folder = join(home, "lessons/inbox");
  if (!existsSync(folder)) return "";
  return readdirSync(folder)
    .map((f) => readFileSync(join(folder, f), "utf8"))
    .join("\n");
};

const fixWith = async (retro: { shell?: string; text: string }) => {
  const calls: Calls = { kinds: [], prompts: [] };
  const warnings: string[] = [];
  const result = await go(fakePublisher().publisher, {
    agent: fakeFixer({ retro }, calls),
    warn: (line) => warnings.push(line),
  });
  return { result, retroPrompt: calls.prompts.at(1) ?? "", warnings };
};

describe("the fixer's retro with projectLessons", () => {
  it("keeps the default: the fixer's own extra only, and a committed lesson stays out of the inbox", async () => {
    pushBranch();
    const { retroPrompt } = await fixWith(COMMITTING_LESSON);
    expect(retroPrompt).toMatch(/Do not quote the developer's note in a lesson/);
    expect(retroPrompt).not.toContain(INBOX_RETRO_EXTRA);
    expect(inboxText()).toBe("");
  });

  it("with inbox, keeps the fixer's extra, ends with the instruction and sends the lesson to the inbox", async () => {
    pushBranch();
    writeConfig({ projectLessons: "inbox" });
    const { retroPrompt, warnings, result } = await fixWith({ text: LESSON });
    expect(retroPrompt).toMatch(/Do not quote the developer's note in a lesson/);
    expect(retroPrompt.endsWith(`\n\n${INBOX_RETRO_EXTRA}`)).toBe(true);
    expect(inboxText()).toContain("# Tests run with vitest");
    expect(warnings.join("\n")).not.toContain("retro commit");
    expect(result.outcome).toBe("fixed");
  });

  it("with inbox, sends the lessons of a retro that commits anyway to the inbox and warns, keeping the commit", async () => {
    pushBranch();
    writeConfig({ projectLessons: "inbox" });
    const { warnings, result } = await fixWith(COMMITTING_LESSON);
    expect(inboxText()).toContain("# Tests run with vitest");
    const sha = remoteGit("log", "-1", "--format=%H", "--grep=Add a lesson", BRANCH);
    expect(sha).not.toBe("");
    const warning = warnings.find((l) => l.includes("retro commit"));
    expect(warning).toContain(BRANCH);
    expect(warning).toContain(sha.slice(0, 12));
    expect(remoteGit("show", `${BRANCH}:lesson.md`)).toBe("lesson");
    expect(result.outcome).toBe("fixed");
  });
});

const KEY_LINE = "Start every commit message on this branch with `F: `, retro commits included.";

const keyWarnings = (warnings: string[]) => warnings.filter((l) => l.includes("not start with"));

const fixWithKey = async (config: object, script: Script) => {
  pushBranch();
  writeConfig(config);
  const calls: Calls = { kinds: [], prompts: [] };
  const warnings: string[] = [];
  const result = await go(fakePublisher().publisher, {
    agent: fakeFixer(script, calls),
    warn: (line) => warnings.push(line),
  });
  return { result, calls, warnings };
};

const shaOf = (subject: string) =>
  remoteGit("log", "-1", "--format=%H", `--grep=${subject}`, BRANCH);

describe("the fixer with ticketKey", () => {
  it("asks for the key and warns once about its and its retro's commits that miss it", async () => {
    const { result, calls, warnings } = await fixWithKey(
      { ticketKey: "f" },
      { retro: COMMITTING_LESSON },
    );
    expect(calls.prompts.at(0)).toContain(KEY_LINE);
    expect(keyWarnings(warnings)).toHaveLength(1);
    const warning = keyWarnings(warnings).at(0);
    expect(warning).toContain(`${shaOf("Rename the helper").slice(0, 12)} Rename the helper`);
    expect(warning).toContain(`${shaOf("Add a lesson").slice(0, 12)} Add a lesson`);
    expect(warning).not.toContain("work");
    expect(result.outcome).toBe("fixed");
  });

  it("warns about the check fix-up's commit that misses the key", async () => {
    const { result, warnings } = await fixWithKey(
      { ticketKey: "f", check: ["test -f ok.txt"] },
      {
        work: "echo changed > fixed.txt; git add fixed.txt; git commit -qm 'F: Rename'",
        fixUp: MAKE_PASS,
      },
    );
    expect(keyWarnings(warnings)).toHaveLength(1);
    expect(keyWarnings(warnings).at(0)).toContain("Make the check pass");
    expect(result.outcome).toBe("fixed");
  });

  it("leaves the prompt and the warnings as they are without ticketKey", async () => {
    const { calls, warnings } = await fixWithKey({}, { retro: COMMITTING_LESSON });
    expect(calls.prompts.at(0)).not.toContain("Start every commit message");
    expect(keyWarnings(warnings)).toEqual([]);
  });
});
