import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  analysisOutcomeFromAttempts,
  analysisRefusedPullRequestBody,
  analysisSummaryFromRecord,
  analysisSummaryLine,
  buildAnalysisRecord,
  withAnalysisSummary,
  type AnalysisResult,
} from "../src/core/analysis.ts";
import { buildCheckRecord, type CheckCommandResult } from "../src/core/check.ts";
import { reviewFirstLine } from "../src/core/review-report.ts";
import { buildPrompt } from "../src/roles.ts";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const SHORT = "0123456";

const okCmd = (command = "./scripts/analyze.sh"): CheckCommandResult => ({
  command,
  exitCode: 0,
  timedOut: false,
  durationMs: 10,
});

const failCmd = (
  command = "./scripts/analyze.sh",
  exitCode = 1,
  output = "finding",
): CheckCommandResult => ({
  command,
  exitCode,
  timedOut: false,
  durationMs: 20,
  output,
});

const passed = (commit = SHA): AnalysisResult => ({
  outcome: "passed",
  commit,
  commands: [okCmd()],
});

const refused = (commit = SHA, output = "secret-finding"): AnalysisResult => ({
  outcome: "refused",
  commit,
  commands: [failCmd("./scripts/analyze.sh", 8, output)],
});

const notAnalyzed = (
  reason = "The analyzer at https://internal.example could not be reached.",
): AnalysisResult => ({
  outcome: "not-analyzed",
  reason,
  commit: SHA,
  commands: [failCmd("./scripts/analyze.sh", 75, "secret-unreachable")],
});

describe("analysis outcomes and records", () => {
  it("derives passed, fixed, refused and not-analyzed from attempts", () => {
    expect(analysisOutcomeFromAttempts([passed()])).toBe("passed");
    expect(analysisOutcomeFromAttempts([refused(), passed()])).toBe("fixed");
    expect(analysisOutcomeFromAttempts([notAnalyzed(), passed()])).toBe("fixed");
    expect(analysisOutcomeFromAttempts([refused()])).toBe("refused");
    expect(analysisOutcomeFromAttempts([refused(), refused()])).toBe("refused");
    expect(analysisOutcomeFromAttempts([notAnalyzed()])).toBe("not-analyzed");
    expect(analysisOutcomeFromAttempts([])).toBe("not-analyzed");
  });

  it("builds an AnalysisRecord with the derived outcome and attempts", () => {
    const attempts = [refused(), passed()];
    expect(buildAnalysisRecord(attempts)).toEqual({ outcome: "fixed", attempts });
  });
});

describe("public analysis summaries", () => {
  it("formats each disposition safely without commands, findings or reasons", () => {
    expect(analysisSummaryLine({ outcome: "passed", commit: SHA })).toBe(
      `Analysis passed on commit \`${SHORT}\`.`,
    );
    expect(analysisSummaryLine({ outcome: "passed", commit: "abcdef12" })).toBe(
      "Analysis passed on commit `abcdef12`.",
    );
    expect(analysisSummaryLine({ outcome: "passed", commit: "***" })).toBe("Analysis passed.");
    expect(analysisSummaryLine({ outcome: "fixed", commit: SHA })).toBe(
      `Analysis passed on commit \`${SHORT}\` after a fix-up.`,
    );
    expect(analysisSummaryLine({ outcome: "refused", commit: SHA })).toBe(
      "Analysis refused this change. See the local ticket record in `.isengard/runs.jsonl` for the findings.",
    );
    expect(analysisSummaryLine({ outcome: "not-analyzed", commit: SHA })).toBe(
      "Analysis was not completed.",
    );
    expect(analysisSummaryLine({ outcome: "skipped" })).toBe("Analysis was skipped.");
  });

  it("reads the last attempt commit and leaves bodies unchanged when absent", () => {
    const fixedRecord = buildAnalysisRecord([refused(), passed()]);
    const unavailable = buildAnalysisRecord([notAnalyzed()]);
    expect(analysisSummaryFromRecord(fixedRecord)).toBe(
      `Analysis passed on commit \`${SHORT}\` after a fix-up.`,
    );
    expect(analysisSummaryFromRecord(fixedRecord, "01234567")).toBe(
      "Analysis passed on commit `01234567` after a fix-up.",
    );
    expect(withAnalysisSummary("Body.", undefined)).toBe("Body.");
    expect(withAnalysisSummary("Body.", fixedRecord)).toBe(
      `Body.\n\nAnalysis passed on commit \`${SHORT}\` after a fix-up.`,
    );
    const unavailableLine = analysisSummaryFromRecord(unavailable);
    expect(unavailableLine).toBe("Analysis was not completed.");
    expect(unavailableLine).not.toContain("internal.example");
    expect(unavailableLine).not.toContain("analyze.sh");
    expect(unavailableLine).not.toContain("secret-unreachable");
  });

  it("builds a refused draft pull request body with optional check commands and no analysis internals", () => {
    const analysis = buildAnalysisRecord([refused(SHA, "private-finding")]);
    const withoutCheck = analysisRefusedPullRequestBody(
      ".scratch/f/issues/01-a.md",
      analysis,
      undefined,
      "no-sandbox",
    );
    expect(withoutCheck).toContain("Implements `.scratch/f/issues/01-a.md`.");
    expect(withoutCheck).toContain("draft");
    expect(withoutCheck).toContain(".isengard/runs.jsonl");
    expect(withoutCheck).not.toContain("analyze.sh");
    expect(withoutCheck).not.toContain("private-finding");

    const check = buildCheckRecord([{ commands: [okCmd("npm test")] }]);
    const withCheck = analysisRefusedPullRequestBody(
      ".scratch/f/issues/01-a.md",
      analysis,
      check,
      "no-sandbox",
    );
    expect(withCheck).toContain("- `npm test`: passed");
    expect(withCheck).toContain(".isengard/runs.jsonl");
    expect(withCheck).not.toContain("analyze.sh");
    expect(withCheck).not.toContain("private-finding");
  });

  it("turns a ready reviewer verdict into look-first when analysis refused the change", () => {
    const report = {
      verdict: "ready" as const,
      requirements: [{ criterion: 1, text: "Works", checked: true, how: "Tested" }],
    };
    expect(reviewFirstLine(report, { analysisOutcome: "refused" })).toEqual({
      verdict: "look-first",
      reason: "the project's analysis refused this change",
      line: "**Look at this first:** the project's analysis refused this change",
    });
    expect(reviewFirstLine(report, { analysisOutcome: "passed" }).verdict).toBe("ready");
    expect(reviewFirstLine(report, { analysisOutcome: "not-analyzed" }).verdict).toBe("ready");
  });
});

describe("role prompt analysis notice", () => {
  let projectDir: string;

  const ticket = {
    feature: "f",
    number: "01",
    id: "f/01",
    name: "01-a",
    path: ".scratch/f/issues/01-a.md",
    title: "01: A",
    status: "ready-for-agent",
    blockedBy: [],
    branch: "sandcastle/f/01-a",
  };

  beforeEach(() => {
    projectDir = mkdtempSync(join(tmpdir(), "isengard-role-analysis-"));
    mkdirSync(join(projectDir, ".scratch/f/issues"), { recursive: true });
    writeFileSync(join(projectDir, ".scratch/f/spec.md"), "# Spec\n");
    writeFileSync(join(projectDir, ticket.path), "# Ticket\n");
  });

  afterEach(() => {
    rmSync(projectDir, { recursive: true, force: true });
  });

  it.each(["implementer", "reviewer", "fixer", "merger"])(
    "adds the notice before work for %s and keeps prompts identical without analysis",
    (role) => {
      const base = {
        projectDir,
        ticketsDir: ".scratch",
        ticket,
        baseBranch: "main",
        check: ["npm test"],
      };
      const plain = buildPrompt(role, base);
      expect(buildPrompt(role, { ...base, analysis: false })).toBe(plain);
      expect(buildPrompt(role, { ...base, analysis: undefined })).toBe(plain);

      const withNotice = buildPrompt(role, { ...base, analysis: true });
      const notice =
        "After your work, Isengard runs the project's analysis to have a code analyzer judge the change. You cannot run it yourself, so follow the project's written standards, including any coverage target, from the start.";
      expect(withNotice).toContain(notice);
      expect(withNotice.indexOf(notice)).toBeGreaterThan(withNotice.indexOf("# Context"));
      expect(withNotice.indexOf(notice)).toBeLessThan(withNotice.indexOf("## The ticket"));
      expect(withNotice.replace(`\n\n${notice}`, "")).toBe(plain);
      expect(withNotice).not.toContain("analysis.env");
      expect(withNotice).not.toContain("ANALYZER_TOKEN");
    },
  );

  it("omits the notice for plans and planners", () => {
    const planTicket = { ...ticket, path: ".scratch/f/spec.md", plan: true as const };
    const base = { projectDir, ticketsDir: ".scratch", ticket: planTicket, baseBranch: "main" };
    for (const role of ["planner", "reviewer"]) {
      const plain = buildPrompt(role, base);
      expect(buildPrompt(role, { ...base, analysis: true })).toBe(plain);
      expect(plain).not.toContain("code analyzer");
    }
  });
});
