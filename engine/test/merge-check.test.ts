import { rmSync, chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderQuota } from "../src/quota.ts";
import { formatLocalDateTime } from "../src/core/quota.ts";
import {
  ANALYSIS_FINDING,
  ANALYSIS_TOKEN,
  BROKEN_BY_MERGE,
  LOW_QUOTA,
  NO_AGENT,
  QUOTA_NOW,
  REFUSING,
  fakePublisher,
  go,
  localHead,
  mergerRuns,
  moveBase,
  moveBaseOnRemote,
  pushBranch,
  remoteHead,
  useScratchHome,
  writeConfig,
  writeMergeAnalysis,
  FAILING,
  beforeMerge,
  dir,
  git,
  goChecked,
  lastTicketRecord,
  runRecords,
  sandcastleWorktrees,
  BRANCH,
  FAILS_ON_RESOLUTION,
  FIX_CHECK,
  MERGE,
  NO_FINDINGS,
  RESOLVE_CONFLICT,
  conflictMerger,
  fakeMerger,
  githubChecks,
  goFixing,
  loggedRecords,
  passedBuild,
  pushPlan,
  remote,
  MERGER_ASKS,
  quiet,
  useMergeFixture,
  conflictOn,
  choiceLines,
  RESERVE_PRIMARY,
  lateMergerOn,
  mergerRunProviders,
  CODEX_FIRST,
  CODEX_LOW,
  CHECK_WRITES,
  baseCheckBranches,
  answerWithMerger,
} from "./merge-fixture.ts";
import { MERGE_ANALYSIS_REFUSED, STALE_REVIEW_REPORT_NOTE } from "../src/core/merge-check.ts";
import type { AgentProvider } from "@ai-hero/sandcastle";
import { readStatus, STATUS_SCHEMA_VERSION, type LiveStatus } from "../src/status.ts";
import type { Publisher } from "../src/publisher.ts";
import { answer } from "../src/answer.ts";

useMergeFixture();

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
    await expect(go(fakePublisher().publisher, { ...extra, readQuota: LOW_QUOTA })).rejects.toThrow(
      /^claude-code's 5-hour is at 1% \(minimum 10%\)/,
    );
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
    const result = await go(fakePublisher().publisher, {
      agent: NO_AGENT,
      providerRefusal: REFUSING,
      readQuota,
      now: QUOTA_NOW,
      sandbox: noSandbox(),
    });
    expect(result.outcome).toBe("merged");
  });
});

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
    const result = await go(fakePublisher().publisher, {
      ...late.extra,
      readQuota: late.quota(CODEX_LOW),
    });
    expect(result.outcome).toBe("look-again");
    expect(late.seen).toEqual(["claude-code"]);
    expect(choiceLines(late.lines).at(0)).toMatch(
      /^The merger runs on claude-code: codex's 5-hour is at 1% \(minimum 10%\), resets /,
    );
  });

  it("starts with --ignore-quota on the first provider whose only obstacle is a low quota", async () => {
    const late = lateMergerOn(CODEX_FIRST, BROKEN_BY_MERGE);
    flags = late.flags;
    const providerRefusal = (provider: string) =>
      provider === "codex" ? "Codex is not signed in" : undefined;
    const result = await go(fakePublisher().publisher, {
      ...late.extra,
      providerRefusal,
      readQuota: late.quota(LOW_QUOTA),
      ignoreQuota: true,
    });
    expect(result.outcome).toBe("look-again");
    expect(late.seen).toEqual(["claude-code"]);
    expect(choiceLines(late.lines)).toEqual([
      "The merger runs on claude-code: Codex is not signed in.",
    ]);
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
    expect(result.reason).toContain(
      `\`touch '${join(late.flags, "checked")}'; ${BROKEN_BY_MERGE}\``,
    );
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
    expect(choiceLines(late.lines)).toEqual([
      "The merger runs on claude-code, as --provider names.",
    ]);
  });

  it("ends not-merged when the named provider is low, moving to no other", async () => {
    const late = lateMergerOn(CODEX_FIRST, BROKEN_BY_MERGE);
    flags = late.flags;
    const before = remoteHead();
    const { merges, publisher } = fakePublisher();
    const result = await go(publisher, {
      ...late.extra,
      provider: "codex",
      readQuota: late.quota(CODEX_LOW),
    });
    expect(result.outcome).toBe("not-merged");
    expect(result.reason).toContain(
      `the merger could not start: codex's 5-hour is at 1% (minimum 10%), resets ${formatLocalDateTime("2026-12-24T18:00:00.000Z")}`,
    );
    expect(late.seen).toEqual([]);
    expect(merges).toEqual([]);
    expect(remoteHead()).toBe(before);
  });
});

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
    expect(git(dir, "rev-parse", `${pushed}^{tree}`)).toBe(
      git(dir, "merge-tree", "--write-tree", before, baseCommit),
    );
    expect(onOrigin).toBe(pushed);
    expect(git(dir, "ls-tree", "-r", "--name-only", pushed)).not.toMatch(/check-(wrote|committed)/);
    expect(comments).toEqual([]);
    expect(runRecords()).toEqual([]);
    expect(lastTicketRecord()).toMatchObject({
      outcome: "merged",
      merge: { agent: false, check: { outcome: "passed" } },
    });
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
    expect(record).toMatchObject({
      outcome: "not-merged",
      merge: { agent: false, check: { outcome: "failed" }, baseCheck: { outcome: "failed" } },
    });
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
    expect(git(dir, "log", "-1", "--format=%P", merges.at(0)?.head ?? "")).toBe(
      `${before} ${baseCommit}`,
    );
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
    expect(result.reason).toMatch(
      /base itself is broken: `printf 'fail%s' -secret; exit 1` also failed on main/,
    );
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
  const CHECK_LINE =
    "Setting `check` in `.isengard/config.json` lets Isengard merge a branch that is behind without an agent.";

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

const MERGE_HOST_NOTE =
  "Isengard ran the check on the host for this update, separately from the project's CI.";

describe("the look-again comment", () => {
  let restoreHome: () => void;
  beforeEach(() => {
    restoreHome = useScratchHome();
    pushBranch();
  });
  afterEach(() => {
    restoreHome();
  });

  it("lists each passed check command and says the check ran on the host with no-sandbox", async () => {
    moveBase("work.txt", "base version\n");
    writeConfig({
      sandbox: "no-sandbox",
      check: ["grep -qx resolved work.txt", "test -f work.txt"],
    });
    const { comments, publisher } = fakePublisher();
    const result = await goFixing(publisher, RESOLVE_CONFLICT);
    expect(result.outcome).toBe("look-again");
    const body = comments.at(0)?.body ?? "";
    expect(body).toContain(
      "Check commands:\n- `grep -qx resolved work.txt`: passed\n- `test -f work.txt`: passed",
    );
    expect(body).toContain(MERGE_HOST_NOTE);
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
    expect(body).toContain(MERGE_HOST_NOTE);
    expect(body).not.toContain("broke-here");
    expect(lastTicketRecord().merge?.check?.attempts.at(0)?.commands.at(0)?.output).toContain(
      "broke-here",
    );
  });

  it("never includes check output after a conflict check fix-up, while the ticket record keeps it", async () => {
    moveBase("work.txt", "base version\n");
    writeConfig({ check: [FAILS_ON_RESOLUTION] });
    const { comments, publisher } = fakePublisher();
    const result = await goFixing(publisher, RESOLVE_CONFLICT, [], {
      agent: conflictMerger(FIX_CHECK),
    });
    expect(result.outcome).toBe("look-again");
    const body = comments.at(0)?.body ?? "";
    expect(body).toContain(`- \`${FAILS_ON_RESOLUTION}\`: passed`);
    expect(body).toContain(MERGE_HOST_NOTE);
    expect(body).not.toContain("resolution-failed");
    expect(lastTicketRecord().merge?.check?.attempts.at(0)?.commands.at(0)?.output).toContain(
      "resolution-failed",
    );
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
  return () =>
    existsSync(out) ? (JSON.parse(readFileSync(out, "utf8")) as LiveStatus) : undefined;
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
    const result = await goChecked(
      beforeMerge(publisher, () => (duringMerge = readStatus(dir))),
      { ticket: "f/plan" },
    );
    expect(result.outcome).toBe("merged");
    expect(pushedStatus()?.current).toMatchObject({
      mergeStep: "updating",
      role: "merge",
      pipeline: [{ role: "merge", state: "working" }],
    });
    expect(duringMerge?.current?.mergeStep).toBeUndefined();
    expect(duringMerge?.current).toMatchObject({
      role: "merge",
      pipeline: [{ role: "merge", state: "working" }],
    });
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
    const result = await goChecked(
      beforeMerge(publisher, () => (duringMerge = readStatus(dir))),
      { sandbox, ...clock },
    );
    expect(result.outcome).toBe("merged");
    expect(seenChecks).toHaveLength(1);
    expect(seenChecks.at(0)?.current).toMatchObject({
      mergeStep: "checking",
      role: "check",
      check: { state: "running" },
      pipeline: [{ role: "merge", state: "working" }],
    });
    expect(pushedStatus()?.current).toMatchObject({
      mergeStep: "updating",
      role: "merge",
      pipeline: [{ role: "merge", state: "working" }],
    });
    expect(seenWaits).toHaveLength(2);
    for (const waited of seenWaits) {
      expect(waited?.current).toMatchObject({
        mergeStep: "waiting-for-github",
        role: "merge",
        pipeline: [{ role: "merge", state: "working" }],
      });
    }
    expect(duringMerge?.current?.mergeStep).toBeUndefined();
    expect(duringMerge?.current).toMatchObject({
      role: "merge",
      pipeline: [{ role: "merge", state: "working" }],
    });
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
    const sandbox = spyingSandbox((_branch, status) =>
      checkRoles.push(status?.current?.pipeline.map((p) => p.role) ?? []),
    );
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
    expect(duringRefusal?.current).toMatchObject({
      role: "merge",
      pipeline: [{ role: "merge", state: "working" }],
    });
    expect(JSON.stringify(duringRefusal)).not.toContain("broke-here");
    expectEndedCleanly("broke-here");
  });
});

async function reportsConflictFixUpInLiveStatus() {
  moveBase("work.txt", "base version\n");
  writeConfig({ check: [FAILS_ON_RESOLUTION] });
  const checkSteps: (string | undefined)[] = [];
  const agentSteps: {
    kind: string;
    step: string | undefined;
    role: string | null | undefined;
    roles: string[];
  }[] = [];
  const sandbox = spyingSandbox((_branch, status) => checkSteps.push(status?.current?.mergeStep));
  const agent = spyingAgent(conflictMerger(FIX_CHECK), (kind, status) =>
    agentSteps.push({
      kind,
      step: status?.current?.mergeStep,
      role: status?.current?.role,
      roles: status?.current?.pipeline.map((p) => p.role) ?? [],
    }),
  );
  const result = await goFixing(fakePublisher().publisher, RESOLVE_CONFLICT, [], {
    sandbox,
    agent,
  });
  expect(result.outcome).toBe("look-again");
  expect(checkSteps).toEqual(["checking", "checking-base", "checking"]);
  expect(agentSteps).toEqual([
    { kind: "work", step: "resolving", role: "merger", roles: ["merger"] },
    { kind: "retro", step: "resolving", role: "merger", roles: ["merger"] },
    { kind: "work", step: "resolving", role: "merger", roles: ["merger"] },
    { kind: "retro", step: "resolving", role: "merger", roles: ["merger"] },
  ]);
  expectEndedCleanly("resolution-failed");
}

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
      checkSteps.push({
        step: status?.current?.mergeStep,
        roles: status?.current?.pipeline.map((p) => p.role) ?? [],
      }),
    );
    const agent = spyingAgent(fakeMerger({ shell: FIX_CHECK }, NO_FINDINGS), (kind, status) =>
      agentSteps.push({ kind, status }),
    );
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
      expect(entry.status?.current).toMatchObject({
        mergeStep: "resolving",
        role: "merger",
        pipeline: [{ role: "merger", state: "working" }],
      });
    }
    expect(duringComment?.current?.mergeStep).toBeUndefined();
    expect(duringComment?.current).toMatchObject({
      role: "merger",
      pipeline: [{ role: "merger", state: "working" }],
    });
    expectEndedCleanly("broke-here");
  });

  it(
    "shows resolving on a conflict resolution, its retro, its one more try and its second retro",
    reportsConflictFixUpInLiveStatus,
  );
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
    const answered = await answer({
      cwd: dir,
      ticket: "f/01",
      text: "Go on.",
      noResume: true,
      log: quiet,
    });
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

function readAnalysisReport(reportPath: string) {
  const [branch, base, commit, head, token, originAtAnalysis] = readFileSync(reportPath, "utf8")
    .trimEnd()
    .split("\n");
  return { branch, base, commit, head, token, originAtAnalysis };
}

function expectNoPrivateAnalysis(text: string, command: string): void {
  expect(text).not.toContain(command);
  expect(text).not.toContain("analyze-private.sh");
  expect(text).not.toContain(ANALYSIS_FINDING);
  expect(text).not.toContain(ANALYSIS_TOKEN);
  expect(text).not.toContain("could not be reached");
}

function expectNoPrivateAnalysisInComments(
  comments: readonly { readonly body: string }[],
  command: string,
): void {
  expect(comments.length).toBeGreaterThan(0);
  for (const comment of comments) expectNoPrivateAnalysis(comment.body, command);
}

describe("isengard merge skips analysis for Git-only updates and plans", () => {
  let restoreHome: () => void;
  beforeEach(() => {
    restoreHome = useScratchHome();
    vi.stubEnv("MERGE_ANALYZER_TOKEN", ANALYSIS_TOKEN);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    restoreHome();
  });

  it("skips analysis and waits for GitHub checks on a passing Git-only update", async () => {
    pushBranch();
    moveBase("base.txt", "base moved\n");
    const fixture = writeMergeAnalysis({ exitCode: 1, check: "test -f base.txt" });
    const events: string[] = [];
    const reports = [[{ name: "build", state: "pending" as const }], [passedBuild]];
    const { merges, publisher, lookup, clock } = githubChecks(() => {
      const checks = reports.shift() ?? [passedBuild];
      events.push(`poll:${checks.at(0)?.state ?? "none"}`);
      return { checks };
    });
    const ordered = beforeMerge(publisher, () => {
      events.push("merge");
    });
    const result = await goChecked(ordered, clock);
    expect(result.outcome).toBe("merged");
    expect(merges).toHaveLength(1);
    expect(lookup).toHaveBeenCalledTimes(3);
    expect(events).toEqual(["poll:pending", "poll:passed", "merge"]);
    expect(existsSync(fixture.reportPath)).toBe(false);
    expect(readFileSync(fixture.tracePath, "utf8")).not.toContain("analysis ");
    expect("analysis" in lastTicketRecord()).toBe(false);
    expect("analysis" in (readStatus(dir)?.finished.at(0) ?? {})).toBe(false);
  });

  it("skips analysis for a behind plan updated by Git alone", async () => {
    pushPlan();
    moveBase("base.txt", "base moved\n");
    const cleanFixture = writeMergeAnalysis({ exitCode: 1 });
    expect((await goChecked(fakePublisher().publisher, { ticket: "f/plan" })).outcome).toBe(
      "merged",
    );
    expect(existsSync(cleanFixture.reportPath)).toBe(false);
    expect("analysis" in lastTicketRecord()).toBe(false);
  });

  it("skips analysis for a behind plan resolved by the merger", async () => {
    pushPlan();
    moveBase(".scratch/f/spec.md", "# Spec from main\n");
    const conflictFixture = writeMergeAnalysis({ exitCode: 1 });
    const resolve =
      "git merge --no-edit $BASE >/dev/null; printf '# Spec\\n\\n**Status:** planned\\n' > .scratch/f/spec.md; git add -A; git commit -qm 'Resolve plan'";
    const conflictResult = await goFixing(fakePublisher().publisher, resolve, [], {
      ticket: "f/plan",
    });
    expect(conflictResult.outcome).toBe("look-again");
    expect(existsSync(conflictFixture.reportPath)).toBe(false);
    expect("analysis" in lastTicketRecord()).toBe(false);
  });
});

async function lateMergerPassesAnalysis(): Promise<void> {
  const before = remoteHead();
  const fixture = writeMergeAnalysis({
    exitCode: 0,
    check: BROKEN_BY_MERGE,
    copyStatus: true,
  });
  const { merges, comments, publisher } = fakePublisher();
  const result = await goFixing(publisher, FIX_CHECK);
  expect(result.outcome).toBe("look-again");
  expect(merges).toEqual([]);
  const pushed = remoteHead();
  expect(localHead()).toBe(pushed);
  expect(readAnalysisReport(fixture.reportPath)).toEqual({
    branch: BRANCH,
    base: "main",
    commit: pushed,
    head: pushed,
    token: ANALYSIS_TOKEN,
    originAtAnalysis: before,
  });
  expect(readFileSync(fixture.tracePath, "utf8").match(/^(check|analysis)/gm)).toEqual([
    "check",
    "check",
    "check",
    "analysis",
  ]);
  const during = JSON.parse(readFileSync(fixture.statusCopyPath, "utf8")) as LiveStatus;
  expect(during.current).toMatchObject({
    role: "analysis",
    analysis: { state: "running" },
  });
  expect(during.current?.mergeStep).toBeUndefined();
  expect(readStatus(dir)?.finished.at(0)?.analysis).toEqual({ state: "passed" });
  expect(readFileSync(join(dir, ".isengard/status.json"), "utf8")).not.toContain(ANALYSIS_TOKEN);
  expect(readFileSync(join(dir, ".isengard/status.json"), "utf8")).not.toContain(ANALYSIS_FINDING);
  expect(comments).toHaveLength(1);
  expect(comments.at(0)?.body).toContain(
    `Analysis passed on commit \`${git(dir, "rev-parse", "--short", pushed)}\`.`,
  );
  expectNoPrivateAnalysisInComments(comments, fixture.command);
  expect(lastTicketRecord().analysis).toMatchObject({
    outcome: "passed",
    attempts: [{ outcome: "passed", commit: pushed }],
  });
  expect(readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8")).not.toContain(ANALYSIS_TOKEN);
}

describe("isengard merge analyzes late merger fixes after a Git-only check fails", () => {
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

  it(
    "analyzes the final fix tip before push and publishes the pass summary",
    lateMergerPassesAnalysis,
  );

  it("refuses to push or merge when analysis refuses, starting no analysis fix-up", async () => {
    const fixture = writeMergeAnalysis({ exitCode: 1, check: BROKEN_BY_MERGE });
    const { merges, comments, publisher } = fakePublisher();
    const result = await goFixing(publisher, FIX_CHECK);
    expect(result).toMatchObject({ outcome: "not-merged", reason: MERGE_ANALYSIS_REFUSED });
    expectNoPrivateAnalysis(result.reason ?? "", fixture.command);
    expect(remoteHead()).toBe(before);
    expect(localHead()).toBe(before);
    expect([merges, comments]).toEqual([[], []]);
    expect(mergerRuns()).toHaveLength(1);
    const record = lastTicketRecord();
    expect(record.analysis?.outcome).toBe("refused");
    expect(record.analysis?.attempts.at(0)?.commands.at(0)?.output).toContain(
      `${ANALYSIS_FINDING} ***`,
    );
    expect(readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8")).not.toContain(ANALYSIS_TOKEN);
    expect(readStatus(dir)?.finished.at(0)?.analysis).toEqual({ state: "refused" });
    expect(sandcastleWorktrees()).toEqual([]);
    expect(baseCheckBranches()).toBe("");
  });

  it("warns locally on not-analyzed and carries on with look-again publication", async () => {
    const fixture = writeMergeAnalysis({ exitCode: 75, check: BROKEN_BY_MERGE });
    const warnings: string[] = [];
    const { merges, comments, publisher } = fakePublisher();
    const result = await goFixing(publisher, FIX_CHECK, [], {
      warn: (line) => warnings.push(line),
    });
    expect(result.outcome).toBe("look-again");
    expect(merges).toEqual([]);
    expect(warnings.some((line) => line.includes("analysis could not be completed"))).toBe(true);
    expect(warnings.join("\n")).not.toContain(ANALYSIS_TOKEN);
    expect(comments).toHaveLength(1);
    expect(comments.at(0)?.body).toContain("Analysis was not completed.");
    expectNoPrivateAnalysisInComments(comments, fixture.command);
    expect(lastTicketRecord().analysis?.outcome).toBe("not-analyzed");
    expect(readStatus(dir)?.finished.at(0)?.analysis).toEqual({ state: "not-analyzed" });
  });

  it("skips analysis when a late merger leaves no commits on a flaky check", async () => {
    const flag = join(dir, ".git", "flaky-ran");
    const fixture = writeMergeAnalysis({
      exitCode: 1,
      check: `test -f '${flag}' || { touch '${flag}'; exit 1; }`,
    });
    const { merges, comments, publisher } = fakePublisher();
    const result = await goFixing(publisher, "true");
    expect(result.outcome).toBe("merged");
    expect(merges).toHaveLength(1);
    expect(comments).toEqual([]);
    expect(existsSync(fixture.reportPath)).toBe(false);
    expect("analysis" in lastTicketRecord()).toBe(false);
  });
});

describe("isengard merge skips analysis on no-code resume and clears discarded baseMoved analysis", () => {
  let restoreHome: () => void;
  beforeEach(() => {
    restoreHome = useScratchHome();
    vi.stubEnv("MERGE_ANALYZER_TOKEN", ANALYSIS_TOKEN);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    restoreHome();
  });

  it("skips analysis on resume when the merger changed nothing besides the ticket file", async () => {
    pushBranch();
    moveBase("base.txt", "base moved\n");
    const flag = join(dir, ".git", "flaky-resume");
    const fixture = writeMergeAnalysis({
      exitCode: 1,
      check: `test ! -f work.txt || test -f '${flag}' || { touch '${flag}'; exit 1; }`,
    });
    expect((await goFixing(fakePublisher().publisher, MERGER_ASKS)).outcome).toBe("asked");
    const { merges, comments, publisher } = fakePublisher();
    await answerWithMerger(publisher, "true");
    expect(lastTicketRecord().outcome).toBe("look-again");
    expect(merges).toEqual([]);
    expectNoPrivateAnalysisInComments(comments, fixture.command);
    expect(existsSync(fixture.reportPath)).toBe(false);
    expect("analysis" in lastTicketRecord()).toBe(false);
    expect("analysis" in (readStatus(dir)?.finished.at(0) ?? {})).toBe(false);
  });

  it("analyzes on resume when the merger changes code after the Question", async () => {
    pushBranch();
    moveBase("base.txt", "base moved\n");
    const fixture = writeMergeAnalysis({ exitCode: 0, check: BROKEN_BY_MERGE });
    expect((await goFixing(fakePublisher().publisher, MERGER_ASKS)).outcome).toBe("asked");
    const { merges, comments, publisher } = fakePublisher();
    await answerWithMerger(publisher, FIX_CHECK);
    expect(lastTicketRecord().outcome).toBe("look-again");
    expect(merges).toEqual([]);
    const pushed = remoteHead();
    expect(readAnalysisReport(fixture.reportPath).commit).toBe(pushed);
    expect(comments.at(0)?.body).toContain(
      `Analysis passed on commit \`${git(dir, "rev-parse", "--short", pushed)}\`.`,
    );
    expectNoPrivateAnalysisInComments(comments, fixture.command);
    expect(lastTicketRecord().analysis?.outcome).toBe("passed");
  });

  it("analyzes on resume when the merger resolved a conflict before the Question", async () => {
    pushBranch();
    moveBase("work.txt", "base version\n");
    const flag = join(dir, ".git", "flaky-conflict-resume");
    const fixture = writeMergeAnalysis({
      exitCode: 0,
      check: `test "$(cat work.txt)" != resolved || test -f '${flag}' || { touch '${flag}'; exit 1; }`,
    });
    const asked = await goFixing(fakePublisher().publisher, RESOLVE_CONFLICT, [], {
      agent: conflictMerger(MERGER_ASKS),
    });
    expect(asked.outcome).toBe("asked");
    const { merges, comments, publisher } = fakePublisher();
    await answerWithMerger(publisher, "true");
    expect(lastTicketRecord().outcome).toBe("look-again");
    expect(merges).toEqual([]);
    const pushed = remoteHead();
    expect(readAnalysisReport(fixture.reportPath).commit).toBe(pushed);
    expect(comments.at(0)?.body).toContain(
      `Analysis passed on commit \`${git(dir, "rev-parse", "--short", pushed)}\`.`,
    );
    expectNoPrivateAnalysisInComments(comments, fixture.command);
    expect(lastTicketRecord().analysis?.outcome).toBe("passed");
  });
});

describe("isengard merge clears discarded baseMoved analysis", () => {
  let restoreHome: () => void;
  beforeEach(() => {
    restoreHome = useScratchHome();
    vi.stubEnv("MERGE_ANALYZER_TOKEN", ANALYSIS_TOKEN);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    restoreHome();
  });

  it("drops analysis and its live status when a candidate is discarded because the base moved", async () => {
    pushBranch();
    moveBase("base.txt", "base moved\n");
    const mergerRan = join(dir, ".git", "merger-ran");
    const fixture = writeMergeAnalysis({
      exitCode: 0,
      check: `test ! -f work.txt || test -f base2.txt || test -f '${mergerRan}'`,
    });
    let moved = false;
    const { merges, publisher } = fakePublisher();
    const result = await goFixing(
      publisher,
      `touch '${mergerRan}'; git commit --allow-empty -qm 'Retry check'`,
      [],
      {
        log: (line) => {
          if (!moved && line.startsWith("Analysis passed")) {
            moved = true;
            moveBaseOnRemote("base2.txt", "base moved again\n");
          }
        },
      },
    );
    expect(result.outcome).toBe("merged");
    expect(merges).toHaveLength(1);
    expect(merges.at(0)?.head).not.toBe(readAnalysisReport(fixture.reportPath).commit);
    expect("analysis" in lastTicketRecord()).toBe(false);
    expect("analysis" in (readStatus(dir)?.finished.at(0) ?? {})).toBe(false);
  });
});
