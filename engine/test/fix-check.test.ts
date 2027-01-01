import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { answer } from "../src/answer.ts";
import { latestFailingCheck } from "../src/adapters/fix-check.ts";
import { merge } from "../src/merge.ts";
import { tickets } from "../src/overview.ts";
import { readWatchTicketStates } from "../src/adapters/watch-history.ts";
import type { ReviewComments } from "../src/core/fix-comments.ts";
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
  K_DONE,
  MAKE_PASS,
  NOTE,
  NOTE_DONE,
  PR_URL,
  TICKET,
  answerFix,
  dir,
  failedRefs,
  fakeAgyFixer,
  fakeFixer,
  fakePublisher,
  git,
  go,
  home,
  lastTicket,
  plain,
  pushBranch,
  putBack,
  quiet,
  records,
  remote,
  remoteHead,
  report,
  reviewOf,
  seed,
  threadComment,
  threadOf,
  type Calls,
  type AgyFixTurn,
  writeConfig,
  writeAnalysis,
} from "./fix-fixture.ts";

useFixFixture();
afterEach(() => vi.unstubAllEnvs());

describe("the fixer's check and analysis", () => {
  it("skips analysis without commits or after a failed check", async () => {
    pushBranch();
    vi.stubEnv("FIX_ANALYZER_TOKEN", ANALYSIS_TOKEN);
    const trace = writeAnalysis(1, "false");
    const { publisher } = fakePublisher();
    expect((await go(publisher, { agent: fakeFixer({ work: "true" }) })).outcome).toBe("fixed");
    expect(existsSync(trace)).toBe(false);
    expect((await go(publisher, { agent: fakeFixer({}) })).outcome).toBe("check-failed");
    expect(readFileSync(trace, "utf8")).not.toContain("analysis ");
  });

  it("uses the second analysis fix-up on a check broken by the first", async () => {
    pushBranch();
    vi.stubEnv("FIX_ANALYZER_TOKEN", ANALYSIS_TOKEN);
    const trace = writeAnalysis(1, "test ! -f broken");
    const { publisher, comments } = fakePublisher();
    const breakCheck = "touch broken; git add broken; git commit -qm broken";
    const repair = `git rm broken; ${MAKE_PASS}`;
    const calls: Calls = { kinds: [], prompts: [] };
    const result = await go(publisher, {
      agent: fakeFixer({ analysisFixUp: () => breakCheck, fixUp: repair }, calls),
    });
    expect(result.outcome).toBe("fixed");
    const head = remoteHead();
    expect(readFileSync(trace, "utf8").match(/^(check|analysis)/gm)).toEqual([
      "check",
      "analysis",
      "check",
      "check",
      "analysis",
    ]);
    expect(readFileSync(trace, "utf8")).toContain(`check ${head}\nanalysis ${head}\n`);
    expect(records().filter((r) => r.analysisFixUp === true)).toHaveLength(2);
    expect(records().filter((r) => r.checkFixUp === true)).toHaveLength(0);
    expect(comments.at(-1)?.body).toContain(
      `Analysis passed on commit \`${git(dir, "rev-parse", "--short", head)}\` after a fix-up.`,
    );
  });

  it("gives the next fixer the local refusal under K and clears it after a pass", async () => {
    pushBranch();
    vi.stubEnv("FIX_ANALYZER_TOKEN", ANALYSIS_TOKEN);
    writeAnalysis(1);
    const { publisher } = fakePublisher();
    expect((await go(publisher, { agent: fakeFixer({}) })).outcome).toBe("check-failed");
    expect(latestFailingCheck(dir, "f/01")).toContain(`${ANALYSIS_FINDINGS} ***`);
    const text = report({
      N: { result: "changed", explanation: "Updated the helper." },
      K: { result: "changed", explanation: "Fixed the finding." },
    });
    const calls: Calls = { kinds: [], prompts: [] };
    expect(
      (await go(publisher, { agent: fakeFixer({ work: MAKE_PASS, text }, calls) })).outcome,
    ).toBe("fixed");
    expect(calls.prompts.at(0)).toContain("(`K`)");
    expect(calls.prompts.at(0)).toContain(`${ANALYSIS_FINDINGS} ***`);
    expect(calls.prompts.at(0)).not.toContain(ANALYSIS_TOKEN);
    expect(latestFailingCheck(dir, "f/01")).toBeNull();
  });
});

it.each([
  { second: MAKE_PASS, outcome: "fixed" },
  { second: "true", outcome: "check-failed" },
])("uses both analysis fix-ups after no commit and ends $outcome", async ({ second, outcome }) => {
  pushBranch();
  vi.stubEnv("FIX_ANALYZER_TOKEN", ANALYSIS_TOKEN);
  const trace = writeAnalysis(1, "true");
  const { publisher, isDraft } = fakePublisher();
  const calls: Calls = { kinds: [], prompts: [] };
  const steps = ["true", second];
  const result = await go(publisher, {
    agent: fakeFixer({ analysisFixUp: () => steps.shift() ?? "false" }, calls),
  });
  const head = remoteHead();
  const initial = outcome === "fixed" ? git(dir, "rev-parse", `${head}^`) : head;
  const initialTrace = `check ${initial}\nanalysis ${initial}\n`;
  const repairTrace = outcome === "fixed" ? `check ${head}\nanalysis ${head}\n` : "";
  expect(result.outcome).toBe(outcome);
  expect(isDraft()).toBe(outcome === "check-failed");
  expect(calls.kinds).toEqual(["work", "retro", "analysis", "analysis"]);
  expect(readFileSync(trace, "utf8")).toBe(initialTrace + repairTrace);
  expect(lastTicket()).toMatchObject({ commit: head });
});

it("keeps an unchanged refused revision in draft without running analysis again", async () => {
  pushBranch();
  vi.stubEnv("FIX_ANALYZER_TOKEN", ANALYSIS_TOKEN);
  const trace = writeAnalysis(1);
  const { publisher, events, isDraft } = fakePublisher();
  expect((await go(publisher, { agent: fakeFixer({}) })).outcome).toBe("check-failed");
  const head = remoteHead();
  const text = report({
    N: { result: "no-change", explanation: "Reviewed the requested change." },
    K: { result: "no-change", explanation: "The branch still needs a change." },
  });
  const followUp = await go(publisher, { agent: fakeFixer({ work: "true", text }) });
  expect(followUp.outcome).toBe("check-failed");
  expect(lastTicket()).toMatchObject({ commit: head, analysis: { outcome: "refused" } });
  expect(isDraft()).toBe(true);
  expect(events).toEqual([`comment at ${head}`, "draft", `comment at ${head}`]);
  expect(readFileSync(trace, "utf8")).toBe(`analysis ${head}\n`);
  const before = records();
  await expect(merge({ cwd: dir, ticket: "f/01", publisher, log: quiet })).rejects.toThrow(
    /recorded analysis failure/,
  );
  expect(isDraft()).toBe(true);
  expect(records()).toEqual(before);
});

it.each([
  { exit: 0, check: "true", outcome: "fixed", summary: "Analysis passed on commit" },
  { exit: 1, check: "true", outcome: "check-failed", summary: "Analysis refused this change" },
  { exit: 1, check: undefined, outcome: "check-failed", summary: "Analysis refused this change" },
  { exit: 75, check: "true", outcome: "fixed", summary: "Analysis was not completed" },
])(
  "analyzes an unchanged newer tip after a refusal with exit $exit and check $check",
  async ({ exit, check, outcome, summary }) => {
    pushBranch();
    vi.stubEnv("FIX_ANALYZER_TOKEN", ANALYSIS_TOKEN);
    const trace = writeAnalysis(1, CHECK_FOR_BREAK);
    const { publisher, comments, isDraft } = fakePublisher();
    expect((await go(publisher, { agent: fakeFixer({}) })).outcome).toBe("check-failed");
    const refused = remoteHead();
    const text = report({
      N: { result: "no-change", explanation: "Reviewed the change." },
      K: { result: "no-change", explanation: "Reviewed the findings." },
    });
    expect((await go(publisher, { agent: fakeFixer({ work: BREAK_CHECK, text }) })).outcome).toBe(
      "check-failed",
    );
    const head = remoteHead();
    expect(head).not.toBe(refused);
    const priorTrace = readFileSync(trace, "utf8");
    expect(priorTrace).not.toContain(`analysis ${head}`);

    writeAnalysis(exit, check);
    const calls: Calls = { kinds: [], prompts: [] };
    const result = await go(publisher, { agent: fakeFixer({ work: "true", text }, calls) });
    const checked = check === undefined ? "" : `check ${head}\n`;
    expect(readFileSync(trace, "utf8")).toBe(`${priorTrace}${checked}analysis ${head}\n`);
    expect(calls.kinds).not.toContain("analysis");
    expect(remoteHead()).toBe(head);
    expect(result.outcome).toBe(outcome);
    expect(isDraft()).toBe(outcome === "check-failed");
    expect(comments.at(-1)?.body).toContain(summary);
    if (exit === 1) {
      expect(latestFailingCheck(dir, "f/01")).toContain(ANALYSIS_FINDINGS);
    } else {
      expect(latestFailingCheck(dir, "f/01")).toBeNull();
    }
  },
);

it("keeps historical analysis findings out of the fix when analysis is removed", async () => {
  pushBranch();
  vi.stubEnv("FIX_ANALYZER_TOKEN", ANALYSIS_TOKEN);
  const trace = writeAnalysis(1);
  const { publisher, comments, isDraft } = fakePublisher();
  expect((await go(publisher, { agent: fakeFixer({}) })).outcome).toBe("check-failed");
  const head = remoteHead();
  writeConfig({});
  const calls: Calls = { kinds: [], prompts: [] };
  const result = await go(publisher, { agent: fakeFixer({ work: "true" }, calls) });
  expect(result.outcome).toBe("fixed");
  expect(isDraft()).toBe(false);
  expect(calls.prompts.at(0)).not.toContain("(`K`)");
  expect(comments.at(-1)?.body).not.toContain("Analysis");
  expect(readFileSync(trace, "utf8")).toBe(`analysis ${head}\n`);
});

describe("an analysis fix-up that cannot finish", () => {
  it("keeps an unsuccessful fix-up's commits locally and skips its findings for K", async () => {
    pushBranch();
    vi.stubEnv("FIX_ANALYZER_TOKEN", ANALYSIS_TOKEN);
    writeAnalysis(1);
    const before = remoteHead();
    const { publisher, events } = fakePublisher();
    const result = await go(publisher, {
      agent: fakeFixer({ analysisFixUp: () => `${MAKE_PASS}; exit 1` }),
    });
    expect(result.outcome).toBe("not-fixed");
    putBack(before);
    expect(events).toEqual([]);
    expect(git(dir, "show", `${failedRefs()}:ok.txt`)).toBe("");
    expect(latestFailingCheck(dir, "f/01")).toBeNull();
    expect(lastTicket()).toMatchObject({ analysis: { outcome: "refused" } });
  });

  it("stops without publishing if interrupted as analysis starts", async () => {
    pushBranch();
    vi.stubEnv("FIX_ANALYZER_TOKEN", ANALYSIS_TOKEN);
    writeAnalysis(1);
    const before = remoteHead();
    const { publisher, events } = fakePublisher();
    const stop = new AbortController();
    const result = await go(publisher, {
      agent: fakeFixer({}),
      signal: stop.signal,
      log: (line) => {
        if (line.startsWith("Running analysis")) stop.abort();
      },
    });
    expect(result).toMatchObject({
      outcome: "not-fixed",
      reason: "The fix was stopped; nothing was pushed.",
    });
    putBack(before);
    expect(events).toEqual([]);
    expect(git(dir, "branch", "--list", "isengard/analysis-*")).toBe("");
  });
});

describe("check findings after putting back an answered analysis fix-up", () => {
  it("keeps the published check failure when the local check passed before asking", async () => {
    pushBranch();
    vi.stubEnv("FIX_ANALYZER_TOKEN", ANALYSIS_TOKEN);
    writeAnalysis(1, "test -f fixed.txt");
    seed(CHECK_FAILED_LINE("The published revision failed."));
    const before = remoteHead();
    const { publisher } = fakePublisher();
    const text = report({
      N: { result: "changed", explanation: "Updated the helper." },
      K: { result: "changed", explanation: "Addressed the check failure." },
    });
    const asked = await go(publisher, {
      agent: fakeFixer({ text, analysisFixUp: () => ASK_FIX_QUESTION }),
    });
    expect(asked.outcome).toBe("asked");
    expect(lastTicket()).toMatchObject({ check: { outcome: "passed" } });
    await answerFix(publisher, fakeFixer({ work: "true", fail: true }));
    expect(lastTicket()).toMatchObject({ outcome: "not-fixed" });
    putBack(before);
    expect(latestFailingCheck(dir, "f/01")).toContain("The published revision failed.");
  });

  it("keeps a local check failure out of K when the published check passed", async () => {
    pushBranch();
    vi.stubEnv("FIX_ANALYZER_TOKEN", ANALYSIS_TOKEN);
    writeAnalysis(1, CHECK_FOR_BREAK);
    const before = remoteHead();
    const { publisher } = fakePublisher();
    const asked = await go(publisher, {
      agent: fakeFixer({ analysisFixUp: () => BREAK_CHECK, fixUp: ASK_FIX_QUESTION }),
    });
    expect(asked.outcome).toBe("asked");
    expect(lastTicket()).toMatchObject({ check: { outcome: "failed" } });
    await answerFix(publisher, fakeFixer({ work: "true", fail: true }));
    expect(lastTicket()).toMatchObject({ outcome: "not-fixed" });
    putBack(before);
    expect(latestFailingCheck(dir, "f/01")).toBeNull();
  });
});

describe("isengard fix and the project's check", () => {
  const CHECK = { check: ["test -f ok.txt"] };

  it("pushes when the check passes, and runs no reviewer", async () => {
    pushBranch();
    writeConfig(CHECK);
    const calls: Calls = { kinds: [], prompts: [] };
    const { comments, publisher } = fakePublisher();
    const result = await go(publisher, {
      agent: fakeFixer({ work: `touch ok.txt; ${COMMIT}` }, calls),
    });
    expect(result.outcome).toBe("fixed");
    expect(calls.kinds).toEqual(["work", "retro"]);
    expect(comments[0]?.body).toContain("The project's check passed.");
    expect(comments[0]?.body).toContain(
      "Isengard ran the check on the host for this fix, separately from the project's CI.",
    );
    expect(records().at(-1)).toMatchObject({ check: { outcome: "passed" } });
  });

  it("gives the check one fix-up by the fixer, recorded as such, and pushes when it then passes", async () => {
    pushBranch();
    writeConfig(CHECK);
    const calls: Calls = { kinds: [], prompts: [] };
    const fixUp = "touch ok.txt; git add ok.txt; git commit -qm 'Make the check pass'";
    const { comments, publisher } = fakePublisher();
    const result = await go(publisher, { agent: fakeFixer({ fixUp }, calls) });
    expect(result.outcome).toBe("fixed");
    expect(calls.kinds).toEqual(["work", "retro", "fixup"]);
    expect(comments[0]?.body).toContain("passed after one fix-up");
    expect(
      records()
        .filter((r) => r.kind === "run")
        .map((r) => r.checkFixUp),
    ).toEqual([undefined, true]);
    expect(records().at(-1)).toMatchObject({ check: { outcome: "fixed" } });
  });

  it("runs no check when the fixer committed nothing, and ends check-failed when the check still fails", async () => {
    pushBranch();
    writeConfig(CHECK);
    const before = remoteHead();
    const calls: Calls = { kinds: [], prompts: [] };
    const none = await go(fakePublisher().publisher, { agent: fakeFixer({ work: "true" }, calls) });
    expect(none.outcome).toBe("fixed");
    expect(calls.kinds).toEqual(["work", "retro"]);
    const result = await go(fakePublisher().publisher, { agent: fakeFixer({}) });
    expect(result.outcome).toBe("check-failed");
    expect(remoteHead()).not.toBe(before);
    expect(records().at(-1)).toMatchObject({
      outcome: "check-failed",
      commit: remoteHead(),
      check: { outcome: "failed" },
    });
  });
});

const LIMIT = "echo 'usage limit reached' >&2; exit 1";

const CUT_OFF_FIX: AgyFixTurn = {
  shell: "touch partial && git add partial && git commit -qm partial && touch dirty",
  limit: true,
};

const REPAIR_FIX: AgyFixTurn = { shell: `test ! -e partial && test ! -e dirty && (${MAKE_PASS})` };

it("keeps the fixer's Question and answer when restarting its resumed run", async () => {
  pushBranch();
  const before = remoteHead();
  writeConfig({ providers: [{ name: "antigravity" }], retro: false, minQuotaPercent: 0 });
  const { publisher } = fakePublisher();
  const calls: Parameters<typeof fakeAgyFixer>[1] = [];
  const agent = fakeAgyFixer(
    [
      { shell: ASK_FIX_QUESTION },
      CUT_OFF_FIX,
      { shell: `grep -Fq 'Use the existing name.' ${TICKET} && (${REPAIR_FIX.shell})` },
    ],
    calls,
  );
  expect((await go(publisher, { agent, providerRefusal: () => undefined })).outcome).toBe("asked");
  const questionHead = git(dir, "rev-parse", BRANCH);
  let answerHead: string | undefined;
  await answer({
    cwd: dir,
    ticket: "f/01",
    text: "Use the existing name.",
    sandbox: noSandbox(),
    providerRefusal: () => undefined,
    publisher,
    agent: (role, settings) => {
      if (calls.length === 1) answerHead = git(dir, "rev-parse", BRANCH);
      return agent(role, settings);
    },
    log: quiet,
    warn: quiet,
  });
  expect(lastTicket()?.outcome).toBe("fixed");
  expect(calls.map(({ model, resumeSession }) => [model, resumeSession])).toEqual([
    ["claude-opus-5-5-medium", undefined],
    ["claude-opus-5-5-medium", "fix-0"],
    ["gemini-4-neon-high", undefined],
  ]);
  expect(calls.at(-1)?.prompt).toContain("Use the existing name.");
  git(dir, "merge-base", "--is-ancestor", questionHead, remoteHead());
  expect(git(dir, "log", "--format=%s", `${before}..${remoteHead()}`)).not.toContain("partial");
  expect(git(dir, "log", "-1", "--format=%s", failedRefs())).toBe("partial");
  const savedAnswer = git(dir, "rev-parse", `${failedRefs()}^`);
  expect(savedAnswer).toBe(answerHead);
  git(dir, "merge-base", "--is-ancestor", savedAnswer, remoteHead());
});

it("ends the fix without changing models when the report follow-up hits a limit", async () => {
  pushBranch();
  const before = remoteHead();
  writeConfig({ providers: [{ name: "antigravity" }], retro: false, minQuotaPercent: 0 });
  const calls: Parameters<typeof fakeAgyFixer>[1] = [];
  const result = await go(fakePublisher().publisher, {
    providerRefusal: () => undefined,
    agent: fakeAgyFixer(
      [
        { shell: COMMIT, text: "incomplete" },
        { shell: "true", limit: true },
      ],
      calls,
    ),
  });
  expect(result.outcome).toBe("not-fixed");
  expect(calls.map(({ model, resumeSession }) => [model, resumeSession])).toEqual([
    ["claude-opus-5-5-medium", undefined],
    ["claude-opus-5-5-medium", "fix-0"],
  ]);
  expect(calls.at(1)?.prompt).toContain("Your report is incomplete");
  expect(records().filter((entry) => entry.kind === "run")).toHaveLength(1);
  putBack(before);
});

it("keeps the next analysis fix-up available after a restarted attempt commits nothing", async () => {
  pushBranch();
  writeConfig({
    providers: [{ name: "antigravity" }],
    retro: false,
    minQuotaPercent: 0,
    analysis: { commands: ["test -f ok.txt"] },
  });
  const calls: Parameters<typeof fakeAgyFixer>[1] = [];
  const result = await go(fakePublisher().publisher, {
    providerRefusal: () => undefined,
    agent: fakeAgyFixer(
      [{ shell: COMMIT }, CUT_OFF_FIX, { shell: "test ! -e partial" }, REPAIR_FIX],
      calls,
    ),
  });
  expect(result.outcome).toBe("fixed");
  expect(calls.map(({ model, resumeSession }) => [model, resumeSession])).toEqual([
    ["claude-opus-5-5-medium", undefined],
    ["claude-opus-5-5-medium", "fix-0"],
    ["gemini-4-neon-high", undefined],
    ["claude-opus-5-5-medium", "fix-2"],
  ]);
  expect(records().filter((entry) => entry.analysisFixUp)).toHaveLength(3);
});

it.each([
  { step: "main", stops: false },
  { step: "main", stops: true },
  { step: "check", stops: false },
  { step: "check", stops: true },
  { step: "analysis", stops: false },
  { step: "analysis", stops: true },
])(
  "restarts the fixer's $step once from its starting commit (second limit=$stops)",
  async ({ step, stops }) => {
    pushBranch();
    const before = remoteHead();
    writeConfig({
      providers: [{ name: "antigravity" }],
      retro: false,
      minQuotaPercent: 0,
      ...(step === "check" ? { check: ["test -f ok.txt"] } : {}),
      ...(step === "analysis" ? { analysis: { commands: ["test -f ok.txt"] } } : {}),
    });
    const calls: Parameters<typeof fakeAgyFixer>[1] = [];
    const turns = [
      ...(step === "main" ? [] : [{ shell: COMMIT }]),
      CUT_OFF_FIX,
      { ...REPAIR_FIX, limit: stops },
    ];
    const result = await go(fakePublisher().publisher, {
      providerRefusal: () => undefined,
      readQuota: () => {
        throw new Error("Quota reads are disabled");
      },
      agent: fakeAgyFixer(turns, calls),
    });
    expect(calls.slice(-2).map(({ model, resumeSession }) => [model, resumeSession])).toEqual([
      ["claude-opus-5-5-medium", step === "main" ? undefined : "fix-0"],
      ["gemini-4-neon-high", undefined],
    ]);
    expect(result.outcome).toBe(stops ? "not-fixed" : "fixed");
    if (stops) putBack(before);
    expect(git(dir, "log", "--format=%s", `${before}..${remoteHead()}`)).not.toContain("partial");
    const runs = records().filter((entry) => entry.kind === "run");
    expect(runs.at(-2)).toMatchObject({
      outcome: "failed",
      failure: { kind: "limit-reached" },
      retro: { reason: "limit reached" },
    });
    expect(runs.at(-1)).toMatchObject({
      model: "gemini-4-neon-high",
      switchedFrom: { model: "claude-opus-5-5-medium" },
    });
    if (step === "main") {
      expect(
        git(dir, "log", "--format=%s", "--glob=refs/isengard/failed/*", `^${before}`),
      ).toContain("partial");
    } else if (!stops) {
      expect(git(dir, "show", `${remoteHead()}:fixed.txt`)).toBe("changed");
    }
  },
);

describe("isengard fix putting the branch back", () => {
  it("keeps the fixer's commits in a failed-branch ref when the agent fails after committing", async () => {
    pushBranch();
    const before = remoteHead();
    const { comments, publisher } = fakePublisher();
    const result = await go(publisher, { agent: fakeFixer({ fail: true }) });
    expect(result.outcome).toBe("not-fixed");
    putBack(before);
    expect(comments).toEqual([]);
    const ref = failedRefs();
    expect(ref).toContain(`refs/isengard/failed/${BRANCH}/`);
    expect(result.failedRef).toBe(ref);
    expect(git(dir, "show", `${ref}:fixed.txt`)).toBe("changed");
    expect(lastTicket()).toMatchObject({ outcome: "not-fixed", fix: { failedRef: ref } });
    expect(lastTicket()).not.toHaveProperty("pause");
  });

  it("records no failed-branch ref when the fixer committed nothing", async () => {
    pushBranch();
    const result = await go(fakePublisher().publisher, {
      agent: fakeFixer({ work: "true", fail: true }),
    });
    expect(result.outcome).toBe("not-fixed");
    expect(failedRefs()).toBe("");
    expect(lastTicket()).toMatchObject({ fix: { failedRef: null } });
  });

  it("ends not-fixed, with no pause, when a limit is hit in the fixer", async () => {
    pushBranch();
    const before = remoteHead();
    const result = await go(fakePublisher().publisher, {
      agent: fakeFixer({ work: `${COMMIT}; ${LIMIT}` }),
    });
    expect(result.outcome).toBe("not-fixed");
    putBack(before);
    expect(failedRefs()).not.toBe("");
    expect(lastTicket()).toMatchObject({ outcome: "not-fixed" });
    expect(lastTicket()).not.toHaveProperty("pause");
  });

  it("leaves the outcome fixed and pushes the commits when a limit is hit in the retro", async () => {
    pushBranch();
    const before = remoteHead();
    const result = await go(fakePublisher().publisher, {
      agent: fakeFixer({ retro: { shell: LIMIT, text: "" } }),
    });
    expect(result.outcome).toBe("fixed");
    expect(remoteHead()).not.toBe(before);
    expect(failedRefs()).toBe("");
  });

  it("ends not-fixed when the fix is stopped, keeping what it committed", async () => {
    pushBranch();
    const before = remoteHead();
    const { comments, publisher } = fakePublisher();
    const stop = new AbortController();
    const committed = join(home, "committed");
    const watching = setInterval(() => {
      if (existsSync(committed)) stop.abort();
    }, 20);
    const result = await go(publisher, {
      agent: fakeFixer({ work: `${COMMIT}; touch '${committed}'; sleep 5` }),
      signal: stop.signal,
    }).finally(() => {
      clearInterval(watching);
    });
    expect(result).toMatchObject({
      outcome: "not-fixed",
      reason: "The fix was stopped; nothing was pushed.",
    });
    putBack(before);
    expect(comments).toEqual([]);
    expect(result.failedRef).toBe(failedRefs());
    expect(git(dir, "show", `${failedRefs()}:fixed.txt`)).toBe("changed");
  });
});

describe("isengard fix putting the branch back after other endings", () => {
  it("names the last commit in a warning when the commits can't be kept in a ref", async () => {
    pushBranch();
    const before = remoteHead();
    mkdirSync(join(dir, ".git/refs/isengard"), { recursive: true });
    writeFileSync(join(dir, ".git/refs/isengard/failed"), `${before}\n`);
    const lines: string[] = [];
    const result = await go(fakePublisher().publisher, {
      agent: fakeFixer({ fail: true }),
      log: (l) => lines.push(l),
    });
    putBack(before);
    expect(result.failedRef).toBeNull();
    const lost = /the last one is ([0-9a-f]{40})/.exec(result.warnings.join("\n"))?.[1] ?? "";
    expect(git(dir, "show", `${lost}:fixed.txt`)).toBe("changed");
    expect(lines.join("\n")).toContain(lost);
    expect(lines.join("\n")).not.toContain("committed nothing");
  });

  it("keeps the commits when the report is incomplete or the push is rejected", async () => {
    pushBranch();
    const before = remoteHead();
    const incomplete = await go(fakePublisher().publisher, {
      agent: fakeFixer({ text: report({}) }),
    });
    expect(incomplete.outcome).toBe("not-fixed");
    putBack(before);
    expect(incomplete.failedRef).toBeTruthy();
    writeFileSync(join(remote, "hooks", "pre-receive"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const rejected = await go(fakePublisher().publisher, { agent: fakeFixer({}) });
    expect(rejected.reason).toContain("was rejected");
    putBack(before);
    expect(rejected.failedRef).toBeTruthy();
  });

  it("says why in its output and names the failed-branch ref", async () => {
    pushBranch();
    const lines: string[] = [];
    await go(fakePublisher().publisher, {
      agent: fakeFixer({ fail: true }),
      log: (l) => lines.push(l),
    });
    const out = lines.join("\n");
    expect(out).toContain("Not fixed: The fixer failed");
    expect(out).toContain(`refs/isengard/failed/${BRANCH}/`);
  });
});

describe("a not-fixed record after each earlier state", () => {
  const line = (outcome: string, extra: object = {}) => ({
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
    outcome,
    pullRequest: PR_URL,
    ...extra,
  });
  const notFixed = line("not-fixed", {
    startedBy: "fix",
    reason: "The fixer failed",
    fix: { failedRef: "refs/isengard/failed/x/1" },
  });
  const entry = () =>
    tickets({ cwd: dir })
      .features.flatMap((f) => f.tickets)
      .find((t) => t.id === "f/01");
  const write = (...recs: object[]) => {
    mkdirSync(join(dir, ".isengard"), { recursive: true });
    writeFileSync(
      join(dir, ".isengard/runs.jsonl"),
      recs.map((r) => `${JSON.stringify(r)}\n`).join(""),
    );
  };

  it.each([
    ["done", "awaiting-review"],
    ["ready-for-human", "awaiting-review"],
    ["check-failed", "check-failed"],
    ["look-again", "awaiting-review"],
  ])("keeps the state after %s, adding lastFix and never branch-kept", (outcome, state) => {
    pushBranch();
    write(line(outcome), notFixed);
    expect(entry()).toMatchObject({
      state,
      lastFix: {
        outcome: "not-fixed",
        reason: "The fixer failed",
        failedRef: "refs/isengard/failed/x/1",
      },
    });
  });

  it("gives a null failedRef when nothing was kept, and drops lastFix once the ticket moves on", () => {
    pushBranch();
    write(line("done"), { ...notFixed, fix: { failedRef: null } });
    expect(entry()?.lastFix).toMatchObject({ failedRef: null });
    write(line("done"), notFixed, line("check-failed"));
    expect(entry()?.lastFix).toBeNull();
  });

  it("is shown as lastFix when the ticket has no earlier record, as on another computer", () => {
    pushBranch();
    git(dir, "branch", BRANCH, `origin/${BRANCH}`);
    write(notFixed);
    expect(entry()).toMatchObject({
      state: "awaiting-review",
      lastFix: { outcome: "not-fixed", reason: "The fixer failed" },
    });
  });

  it("is ignored by the watch, so a failed fix is never a ticket needing a human", () => {
    pushBranch();
    write(line("check-failed"), notFixed);
    expect(readWatchTicketStates(dir).get("f/01")?.outcome).toBe("check-failed");
    write(line("done"), notFixed);
    expect(readWatchTicketStates(dir).get("f/01")?.outcome).toBe("done");
  });
});

const NOT_FIXED_LINE = (extra: object = {}) => ({
  ...CHECK_FAILED_LINE("", { outcome: "not-fixed", startedBy: "fix", reason: "failed" }),
  check: undefined,
  ...extra,
});

const bare = { note: undefined };

describe("isengard fix on a check-failed ticket", () => {
  const CHECK = { check: ["test -f ok.txt"] };

  it("runs bare with only K in the prompt, takes the draft out when the check passes, and pushes before the comment", async () => {
    pushBranch();
    writeConfig(CHECK);
    seed(CHECK_FAILED_LINE("ok.txt is missing"));
    const before = remoteHead();
    const calls: Calls = { kinds: [], prompts: [] };
    const { comments, events, publisher, isDraft } = fakePublisher({ pr: { draft: true } });
    const result = await go(publisher, {
      ...bare,
      agent: fakeFixer({ work: MAKE_PASS, text: K_DONE }, calls),
    });
    expect(result.outcome).toBe("fixed");
    expect(calls.prompts[0]).toContain("(`K`)");
    expect(calls.prompts[0]).toContain("ok.txt is missing");
    expect(calls.prompts[0]).not.toContain("(`N`)");
    expect(remoteHead()).not.toBe(before);
    expect(events).toEqual([`comment at ${remoteHead()}`, "ready"]);
    expect(isDraft()).toBe(false);
    expect(comments[0]?.body).toContain("### From the failing check");
    expect(records().at(-1)).toMatchObject({ outcome: "fixed", check: { outcome: "passed" } });
  });

  it("keeps a ready-for-human draft a draft", async () => {
    pushBranch("ready-for-human");
    writeConfig(CHECK);
    seed(CHECK_FAILED_LINE("ok.txt is missing"));
    const { events, publisher, isDraft } = fakePublisher({ pr: { draft: true } });
    const result = await go(publisher, {
      ...bare,
      agent: fakeFixer({ work: MAKE_PASS, text: K_DONE }),
    });
    expect(result.outcome).toBe("fixed");
    expect(events).toHaveLength(1);
    expect(isDraft()).toBe(true);
  });

  it("sends the failing output after a not-fixed with no check, and after one with a check of its own, and with a note", async () => {
    pushBranch();
    const own = {
      check: {
        outcome: "failed",
        attempts: [
          {
            commands: [
              { command: "other", exitCode: 2, timedOut: false, durationMs: 1, output: "put back" },
            ],
          },
        ],
      },
    };
    const both = report({
      N: { result: "changed", explanation: "Done." },
      K: { result: "changed", explanation: "Fixed." },
    });
    for (const later of [NOT_FIXED_LINE(), NOT_FIXED_LINE(own)]) {
      seed(CHECK_FAILED_LINE("ok.txt is missing"), later);
      const calls: Calls = { kinds: [], prompts: [] };
      await go(fakePublisher().publisher, {
        ...bare,
        agent: fakeFixer({ work: "true", text: K_DONE }, calls),
      }).catch(quiet);
      expect(calls.prompts[0]).toContain("ok.txt is missing");
      expect(calls.prompts[0]).not.toContain("put back");
    }
    seed(CHECK_FAILED_LINE("ok.txt is missing"));
    const calls: Calls = { kinds: [], prompts: [] };
    await go(fakePublisher().publisher, { agent: fakeFixer({ work: "true", text: both }, calls) });
    expect(calls.prompts[0]).toContain("ok.txt is missing");
    expect(calls.prompts[0]).toContain(NOTE);
  });
});

describe("isengard fix when the last check passed", () => {
  it("sends no failing output when the ticket's last check passed", async () => {
    pushBranch();
    seed(
      CHECK_FAILED_LINE("ok.txt is missing"),
      CHECK_FAILED_LINE("", { outcome: "done", check: { outcome: "passed", attempts: [] } }),
    );
    const calls: Calls = { kinds: [], prompts: [] };
    await go(fakePublisher().publisher, { agent: fakeFixer({ work: "true" }, calls) });
    expect(calls.prompts[0]).not.toContain("(`K`)");
  });
});

describe("isengard fix when the check still fails or nothing changes on a check-failed ticket", () => {
  const CHECK = { check: ["test -f ok.txt"] };
  const SAY = { text: K_DONE };

  it("pushes, comments with the failing commands, then makes the pull request a draft, ending check-failed", async () => {
    pushBranch();
    writeConfig(CHECK);
    const before = remoteHead();
    const { comments, events, publisher, isDraft } = fakePublisher();
    const result = await go(publisher, { agent: fakeFixer({ text: NOTE_DONE }) });
    expect(result.outcome).toBe("check-failed");
    expect(remoteHead()).not.toBe(before);
    expect(events).toEqual([`comment at ${remoteHead()}`, "draft"]);
    expect(comments[0]?.body).toContain("`test -f ok.txt`");
    expect(isDraft()).toBe(true);
    expect(records().at(-1)).toMatchObject({
      outcome: "check-failed",
      check: { outcome: "failed" },
    });
    const entry = tickets({ cwd: dir })
      .features.flatMap((f) => f.tickets)
      .find((t) => t.id === "f/01");
    expect(entry).toMatchObject({ state: "check-failed", pullRequest: PR_URL });
  });

  it("runs the check with no commits on a check-failed ticket: fixed when it passes, check-failed when not", async () => {
    pushBranch();
    writeConfig(CHECK);
    seed(CHECK_FAILED_LINE("ok.txt is missing"));
    const calls: Calls = { kinds: [], prompts: [] };
    const before = remoteHead();
    const failed = await go(fakePublisher({ pr: { draft: true } }).publisher, {
      ...bare,
      agent: fakeFixer({ work: "true", ...SAY }, calls),
    });
    expect(failed.outcome).toBe("check-failed");
    expect(remoteHead()).toBe(before);
    const passes = "touch ok.txt";
    const draft = fakePublisher({ pr: { draft: true } });
    const fixed = await go(draft.publisher, {
      ...bare,
      agent: fakeFixer({ work: passes, ...SAY }),
    });
    expect(fixed.outcome).toBe("fixed");
    expect(fixed.warnings[0]).toContain("left uncommitted changes");
    expect(draft.isDraft()).toBe(true);
    expect(records().at(-1)).toMatchObject({ outcome: "fixed", check: { outcome: "passed" } });
  });

  it("leaves the outcome as it was, with a warning in the output and the record, when the draft change fails", async () => {
    pushBranch();
    writeConfig(CHECK);
    const warnings: string[] = [];
    const { publisher } = fakePublisher({ failDraft: true });
    const result = await go(publisher, {
      agent: fakeFixer({ text: NOTE_DONE }),
      warn: (line) => warnings.push(line),
    });
    expect(result.outcome).toBe("check-failed");
    expect(result.warnings[0]).toContain("Drafts are not supported");
    expect(warnings.join("\n")).toContain("Drafts are not supported");
    expect(records().at(-1)).toMatchObject({
      outcome: "check-failed",
      fix: { warnings: [result.warnings[0]] },
    });
  });
});

const EARLIER = "An earlier fix of these comments ended with the project's check failing";

describe("isengard fix after an unsuccessful fix of comments", () => {
  const review = reviewOf(plain("IC_1", "Add docs"));
  const tryFix = (agent: ReturnType<typeof fakeFixer>) =>
    go(fakePublisher({ review }).publisher, { note: undefined, agent });

  it("sends the comments again after a not-fixed", async () => {
    pushBranch();
    expect((await tryFix(fakeFixer({ fail: true }))).outcome).toBe("not-fixed");
    const calls: Calls = { kinds: [], prompts: [] };
    const text = report({ C1: { result: "changed", explanation: "Docs." } });
    expect((await tryFix(fakeFixer({ text }, calls))).outcome).toBe("fixed");
    expect(calls.prompts[0]).toContain("Add docs");
    expect(calls.prompts[0]).not.toContain("An earlier fix of these comments");
  });

  it("sends them again after a check-failed, saying how the earlier fix ended", async () => {
    pushBranch();
    writeConfig({ check: ["test -f ok.txt"] });
    const text = report({ C1: { result: "changed", explanation: "Docs." } });
    expect((await tryFix(fakeFixer({ text }))).outcome).toBe("check-failed");
    const calls: Calls = { kinds: [], prompts: [] };
    await tryFix(fakeFixer({ text, work: MAKE_PASS }, calls));
    expect(calls.prompts[0]).toContain("Add docs");
    expect(calls.prompts[0]).toContain(EARLIER);
  });

  it("no longer speaks of a check-failed fix once a later one fixed the comments", async () => {
    pushBranch();
    writeConfig({ check: ["test -f ok.txt"] });
    const before: ReviewComments = {
      ...reviewOf(),
      threads: [threadOf("T1", threadComment("RC_1", "Rename this"))],
    };
    const text = report({
      C1: { result: "changed", explanation: "a" },
      C2: { result: "changed", explanation: "b" },
      K: { result: "changed", explanation: "c" },
    });
    const run = (given: ReviewComments, script: object, calls?: Calls) =>
      go(fakePublisher({ review: given }).publisher, {
        note: undefined,
        agent: fakeFixer({ text, ...script }, calls),
      });
    expect((await run(before, {})).outcome).toBe("check-failed");
    expect((await run(before, { work: MAKE_PASS })).outcome).toBe("fixed");
    const replied: ReviewComments = {
      ...before,
      threads: [
        threadOf("T1", threadComment("RC_1", "Rename this"), threadComment("RC_2", "And the test")),
      ],
    };
    const calls: Calls = { kinds: [], prompts: [] };
    await run(replied, {}, calls);
    expect(calls.prompts[0]).toContain("And the test");
    expect(calls.prompts[0]).not.toContain(EARLIER);
  });
});

it("ignores unpublished not-merged analysis refusals in latestFailingCheck", () => {
  pushBranch();
  seed({
    kind: "ticket",
    ticket: "f/01",
    outcome: "not-merged",
    analysis: {
      outcome: "refused",
      attempts: [
        {
          outcome: "refused",
          commit: "1111111111111111111111111111111111111111",
          commands: [
            {
              command: "sh ./analyze.sh",
              exitCode: 1,
              timedOut: false,
              durationMs: 5,
              output: "unpublished merger finding",
            },
          ],
        },
      ],
    },
  });
  expect(latestFailingCheck(dir, "f/01")).toBeNull();
});

it("clears an earlier analysis refusal after a pushed not-merged pass, but not an unpushed one", () => {
  pushBranch();
  const refusedAttempt = {
    outcome: "refused",
    commit: "1111111111111111111111111111111111111111",
    commands: [
      {
        command: "sh ./analyze.sh",
        exitCode: 1,
        timedOut: false,
        durationMs: 5,
        output: "earlier published finding",
      },
    ],
  };
  const passedAttempt = {
    outcome: "passed",
    commit: "2222222222222222222222222222222222222222",
    commands: [{ command: "sh ./analyze.sh", exitCode: 0, timedOut: false, durationMs: 5 }],
  };
  const earlierRefusal = {
    kind: "ticket",
    ticket: "f/01",
    outcome: "check-failed",
    analysis: { outcome: "refused", attempts: [refusedAttempt] },
  };
  seed(earlierRefusal, {
    kind: "ticket",
    ticket: "f/01",
    outcome: "not-merged",
    merge: { agent: true },
    analysis: { outcome: "passed", attempts: [passedAttempt] },
  });
  expect(latestFailingCheck(dir, "f/01")).toContain("earlier published finding");
  seed(earlierRefusal, {
    kind: "ticket",
    ticket: "f/01",
    outcome: "not-merged",
    merge: { agent: true, pushed: true },
    analysis: {
      outcome: "not-analyzed",
      attempts: [
        {
          outcome: "not-analyzed",
          reason: "The analyzer could not be reached.",
          commit: "2222222222222222222222222222222222222222",
          commands: [{ command: "sh ./analyze.sh", exitCode: 75, timedOut: false, durationMs: 5 }],
        },
      ],
    },
  });
  expect(latestFailingCheck(dir, "f/01")).toContain("earlier published finding");
  seed(earlierRefusal, {
    kind: "ticket",
    ticket: "f/01",
    outcome: "not-merged",
    merge: { agent: true, pushed: true },
    analysis: { outcome: "passed", attempts: [passedAttempt] },
  });
  expect(latestFailingCheck(dir, "f/01")).toBeNull();
});
