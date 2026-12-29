import { describe, expect, it } from "vitest";
import { buildCheckRecord, type CheckCommandResult } from "../src/core/check.ts";
import {
  baseMovedAgainReason,
  combineMergeRecords,
  formatLookAgainComment,
  MERGE_ANALYSIS_REFUSED,
  MERGE_ANALYSIS_STOPPED,
  STALE_REVIEW_REPORT_NOTE,
} from "../src/core/merge-check.ts";
import { ISENGARD_MARKER } from "../src/core/pull-request-marker.ts";

const passed = (command: string): CheckCommandResult => ({
  command,
  exitCode: 0,
  timedOut: false,
  durationMs: 10,
});

const failed = (command: string, output: string): CheckCommandResult => ({
  command,
  exitCode: 1,
  timedOut: false,
  durationMs: 15,
  output,
});

describe("formatLookAgainComment with check results", () => {
  it("lists each passing check command with the merge sandbox note and marker", () => {
    const check = buildCheckRecord([{ commands: [passed("npm run lint"), passed("npm test")] }]);
    const comment = formatLookAgainComment({
      ticketId: "f/01",
      message: "Merge main into branch",
      laterCommits: ["1a2b3c4 Fix tests"],
      sandbox: "bwrap",
      check,
    });
    expect(comment).toBe(
      [
        "Merge main into branch",
        "",
        "Other commits in this update:",
        "- 1a2b3c4 Fix tests",
        "",
        "Check commands:",
        "- `npm run lint`: passed",
        "- `npm test`: passed",
        "",
        "Isengard ran the check in its sandbox for this update, separately from the project's CI.",
        "",
        "This update holds code you haven't seen. Look again, then merge once more with `isengard merge f/01`.",
        "",
        ISENGARD_MARKER,
      ].join("\n"),
    );
    expect(comment).not.toContain("before this pull request opened");
  });

  it("uses only the last check attempt and never includes command output", () => {
    const check = buildCheckRecord([
      { commands: [failed("npm test", "secret-first-output"), passed("npm run lint")] },
      { commands: [passed("npm test"), passed("npm run lint")] },
    ]);
    const comment = formatLookAgainComment({
      ticketId: "f/01",
      message: "",
      laterCommits: [],
      sandbox: "bwrap",
      check,
    });
    expect(comment).toContain("The base was merged into the branch of f/01.");
    expect(comment).toContain("- `npm test`: passed");
    expect(comment).toContain("- `npm run lint`: passed");
    expect(comment).not.toContain("failed");
    expect(comment).not.toContain("secret-first-output");
  });
});

describe("formatLookAgainComment without check and with reviewer's report", () => {
  it("says Isengard didn't check the update when the project has no check or it is a plan", () => {
    const ticketComment = formatLookAgainComment({
      ticketId: "f/01",
      message: "Merge main",
      laterCommits: [],
      sandbox: "bwrap",
    });
    expect(ticketComment).toContain(
      "This project has no `check`, so Isengard didn't check this update.",
    );
    expect(ticketComment).not.toContain("Check commands:");

    const planComment = formatLookAgainComment({
      ticketId: "f/plan",
      message: "Merge main",
      laterCommits: [],
      sandbox: "bwrap",
      plan: true,
    });
    expect(planComment).toContain(
      "Isengard didn't check this update (a plan holds only ticket files).",
    );
    expect(planComment).not.toContain("no `check`");
  });

  it("notes that the reviewer's report is from before this update only when one is present", () => {
    const withReport = formatLookAgainComment({
      ticketId: "f/01",
      message: "Merge main",
      laterCommits: [],
      sandbox: "bwrap",
      hasReviewReport: true,
    });
    expect(withReport).toContain(STALE_REVIEW_REPORT_NOTE);

    const withoutReport = formatLookAgainComment({
      ticketId: "f/01",
      message: "Merge main",
      laterCommits: [],
      sandbox: "bwrap",
      hasReviewReport: false,
    });
    expect(withoutReport).not.toContain(STALE_REVIEW_REPORT_NOTE);
  });

  it("includes the public analysis summary line when provided without altering output when omitted", () => {
    const withPassed = formatLookAgainComment({
      ticketId: "f/01",
      message: "Merge main",
      laterCommits: [],
      sandbox: "bwrap",
      analysis: "Analysis passed on commit `1a2b3c4`.",
    });
    expect(withPassed).toContain("Analysis passed on commit `1a2b3c4`.");
    const withNotAnalyzed = formatLookAgainComment({
      ticketId: "f/01",
      message: "Merge main",
      laterCommits: [],
      sandbox: "bwrap",
      analysis: "Analysis was not completed.",
    });
    expect(withNotAnalyzed).toContain("Analysis was not completed.");
    expect(MERGE_ANALYSIS_REFUSED).toContain("Nothing was pushed");
    expect(MERGE_ANALYSIS_REFUSED).toContain(".isengard/runs.jsonl");
    expect(MERGE_ANALYSIS_STOPPED).toContain("stopped during the analysis");
  });
});

describe("baseMovedAgainReason and combineMergeRecords", () => {
  it("names the base branch and says it kept moving", () => {
    expect(baseMovedAgainReason("main")).toContain("main");
    expect(baseMovedAgainReason("main")).toMatch(/kept moving/i);
  });

  it("keeps the latest check and preserves agent: true across rounds", () => {
    const first = { check: buildCheckRecord([{ commands: [passed("npm test")] }]), agent: true };
    const second = {
      check: buildCheckRecord([{ commands: [passed("npm run lint")] }]),
      agent: false,
    };
    expect(combineMergeRecords(first, second)).toEqual({ check: second.check, agent: true });
    expect(combineMergeRecords(first, undefined)).toEqual(first);
    expect(combineMergeRecords(undefined, second)).toEqual(second);
  });
});
