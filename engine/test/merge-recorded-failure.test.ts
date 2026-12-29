import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { AnalysisResult } from "../src/core/analysis.ts";
import { appendRecord, RECORD_SCHEMA_VERSION, type TicketRecord } from "../src/records.ts";
import {
  BRANCH,
  PLAN_BRANCH,
  SPEC,
  TICKET,
  dir,
  fakePublisher,
  git,
  goChecked,
  moveBase,
  pushBranch,
  pushPlan,
  records,
  remoteHead,
  sandcastleWorktrees,
  useMergeFixture,
  writeConfig,
} from "./merge-fixture.ts";

useMergeFixture();

const now = "2026-01-01T00:00:00.000Z";
const failedCommand = {
  command: "false",
  exitCode: 1,
  timedOut: false,
  durationMs: 1,
  output: "local findings",
};
const check = { outcome: "failed", attempts: [{ commands: [failedCommand] }] } as const;
const acceptFailure = { acceptFailure: true };
const logFile = () => readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8");

function seed(fields: Partial<TicketRecord>) {
  appendRecord(dir, {
    schemaVersion: RECORD_SCHEMA_VERSION,
    kind: "ticket",
    session: "prior",
    project: "test",
    ticket: "f/01",
    ticketPath: TICKET,
    branch: BRANCH,
    startedAt: now,
    endedAt: now,
    ticketBlob: null,
    startedBy: "run",
    outcome: "check-failed",
    pullRequest: "https://example.test/pull/7",
    ...fields,
  });
}

function refused(commit: string): AnalysisResult {
  return { outcome: "refused", commands: [failedCommand], commit };
}

function analysisFailure(commit: string): Partial<TicketRecord> {
  return { analysis: { outcome: "refused", attempts: [refused(commit)] } };
}

async function refuseWithoutChanges(failure: "check" | "analysis") {
  const head = remoteHead();
  const before = logFile();
  const draft = fakePublisher({ draft: true });
  const attempt = goChecked(draft.publisher);
  await expect(attempt).rejects.toThrow(
    new RegExp(
      `recorded.*${failure}.*isengard fix f/01.*isengard merge f/01 --accept-failure`,
      "i",
    ),
  );
  await expect(attempt).rejects.not.toThrow(failedCommand.output);
  expect([draft.readies, draft.merges, draft.comments, draft.bodyUpdates]).toEqual([
    [],
    [],
    [],
    [],
  ]);
  expect(logFile()).toBe(before);
  expect(remoteHead()).toBe(head);
  expect(sandcastleWorktrees()).toEqual([]);
}

it.each(["check", "analysis"] as const)(
  "refuses a recorded %s failure at an up-to-date head",
  async (failure) => {
    pushBranch();
    writeConfig({ check: ["true"] });
    const commit = remoteHead();
    seed({ commit, ...(failure === "check" ? { check } : analysisFailure(commit)) });
    await refuseWithoutChanges(failure);
  },
);

it("refuses a behind head with refused analysis even when the project has a check", async () => {
  pushBranch();
  moveBase("base.txt", "moved");
  writeConfig({ check: ["true"] });
  const commit = remoteHead();
  seed({ commit, ...analysisFailure(commit) });
  await refuseWithoutChanges("analysis");
});

it("runs the project's own check for a behind head with a failed check", async () => {
  pushBranch();
  moveBase("base.txt", "moved");
  writeConfig({ sandbox: "no-sandbox", check: ["test -f base.txt"] });
  seed({ commit: remoteHead(), check });
  expect((await goChecked(fakePublisher({ draft: true }).publisher)).outcome).toBe("merged");
  expect(records().at(-1)).toMatchObject({ merge: { check: { outcome: "passed" } } });
});

it("refuses a behind head that failed the check after analysis refused an earlier commit", async () => {
  pushBranch();
  moveBase("base.txt", "moved");
  const checked = join(dir, "merge-checked");
  writeConfig({ sandbox: "no-sandbox", check: [`touch '${checked}' && test -f base.txt`] });
  const commit = remoteHead();
  const earlier = git(dir, "rev-parse", `${commit}^`);
  seed({ commit, check, ...analysisFailure(earlier) });

  await refuseWithoutChanges("analysis");
  expect(existsSync(checked)).toBe(false);

  const draft = fakePublisher({ draft: true });
  expect((await goChecked(draft.publisher, acceptFailure)).outcome).toBe("merged");
  expect(existsSync(checked)).toBe(true);
  expect(draft.merges).toHaveLength(1);
  expect(records().at(-1)).toMatchObject({
    acceptedFailure: true,
    merge: { check: { outcome: "passed" } },
  });
});

it("refuses a failed check on a behind head when the project has removed its check", async () => {
  pushBranch();
  moveBase("base.txt", "moved");
  seed({ commit: remoteHead(), check });
  await refuseWithoutChanges("check");
});

it("merges with the override and records that it lifted a refusal", async () => {
  pushBranch();
  const commit = remoteHead();
  seed({ commit, ...analysisFailure(commit) });
  const draft = fakePublisher({ draft: true });
  expect((await goChecked(draft.publisher, acceptFailure)).outcome).toBe("merged");
  expect(draft.readies).toEqual([7]);
  expect(draft.merges).toEqual([{ number: 7, head: commit }]);
  expect(records().at(-1)).toMatchObject({ acceptedFailure: true });
});

it.each([
  { reason: "--checked", status: "ready-for-human", checks: [] },
  { reason: "open Question", status: "needs-info", checks: [] },
  {
    reason: "The check build on the pull request failed",
    status: "done",
    checks: [{ name: "build", state: "failed" as const }],
  },
])("keeps the $reason refusal with the override", async ({ reason, status, checks }) => {
  pushBranch(status);
  const commit = remoteHead();
  seed({ commit, check });
  if (status === "needs-info")
    seed({ outcome: "asked", question: { number: 1, text: "Which side?", role: "merger" } });
  const before = logFile();
  const draft = fakePublisher({ draft: true, checks });
  await expect(goChecked(draft.publisher, acceptFailure)).rejects.toThrow(reason);
  expect([draft.readies, draft.merges]).toEqual([[], []]);
  expect(logFile()).toBe(before);
});

it.each(["done", "fixed"] as const)(
  "merges after a newer %s record for the same head",
  async (outcome) => {
    pushBranch();
    const commit = remoteHead();
    seed({ commit, check });
    seed({ commit, outcome });
    expect((await goChecked(fakePublisher().publisher)).outcome).toBe("merged");
  },
);

it("allows records without a commit or for another head, even with the override", async () => {
  const anotherHead = git(dir, "rev-parse", "HEAD");
  pushBranch();
  seed({ commit: anotherHead, check });
  seed({ check });
  expect((await goChecked(fakePublisher().publisher, acceptFailure)).outcome).toBe("merged");
  expect(records().at(-1)).not.toHaveProperty("acceptedFailure");
});

it("allows a head whose analysis could not run", async () => {
  pushBranch();
  const commit = remoteHead();
  seed({
    commit,
    analysis: {
      outcome: "not-analyzed",
      attempts: [
        {
          commit,
          outcome: "not-analyzed",
          reason: "Analyzer unavailable",
          commands: [failedCommand],
        },
      ],
    },
  });
  expect((await goChecked(fakePublisher().publisher)).outcome).toBe("merged");
});

it("allows a plan even when a failure names its head", async () => {
  pushPlan();
  const commit = git(dir, "rev-parse", `origin/${PLAN_BRANCH}`);
  seed({ ticket: "f/plan", ticketPath: SPEC, branch: PLAN_BRANCH, commit, check });
  expect((await goChecked(fakePublisher().publisher, { ticket: "f/plan" })).outcome).toBe("merged");
});
