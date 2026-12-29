import { describe, expect, it } from "vitest";
import {
  attemptPassed,
  buildCheckRecord,
  CHECK_OUTPUT_TAIL_LIMIT,
  CHECK_TIMEOUT_MS,
  checkFailedPullRequestBody,
  checkResultLines,
  checkOutcomeFromAttempts,
  failingCommands,
  formatCheckTimeoutOutput,
  tailCheckOutput,
  withCheckResults,
  type CheckAttempt,
  type CheckCommandResult,
} from "../src/core/check.ts";

const passed = (command: string): CheckCommandResult => ({
  command,
  exitCode: 0,
  timedOut: false,
  durationMs: 12,
});

const failed = (command: string, exitCode = 1, output = "boom"): CheckCommandResult => ({
  command,
  exitCode,
  timedOut: false,
  durationMs: 25,
  output,
});

const timedOut = (command: string): CheckCommandResult => ({
  command,
  exitCode: null,
  timedOut: true,
  durationMs: 500,
  output: "Command timed out after 500ms.",
});

describe("check defaults", () => {
  it("uses a 20-minute timeout and 4,000-character output tail", () => {
    expect(CHECK_TIMEOUT_MS).toBe(20 * 60 * 1000);
    expect(CHECK_OUTPUT_TAIL_LIMIT).toBe(4000);
  });
});

describe("check attempts and outcomes", () => {
  it("reports passed when a single attempt passes", () => {
    const attempt: CheckAttempt = { commands: [passed("npm run lint"), passed("npm test")] };
    expect(attemptPassed(attempt)).toBe(true);
    expect(failingCommands(attempt)).toEqual([]);
    expect(checkOutcomeFromAttempts([attempt])).toBe("passed");
    expect(buildCheckRecord([attempt])).toEqual({ outcome: "passed", attempts: [attempt] });
  });

  it("reports failed when a single attempt has a non-zero exit or timeout", () => {
    const exitFail: CheckAttempt = { commands: [passed("a"), failed("b", 2)] };
    expect(attemptPassed(exitFail)).toBe(false);
    expect(failingCommands(exitFail).map((c) => c.command)).toEqual(["b"]);
    expect(checkOutcomeFromAttempts([exitFail])).toBe("failed");

    const timeoutFail: CheckAttempt = { commands: [timedOut("slow")] };
    expect(attemptPassed(timeoutFail)).toBe(false);
    expect(failingCommands(timeoutFail).map((c) => c.command)).toEqual(["slow"]);
    expect(checkOutcomeFromAttempts([timeoutFail])).toBe("failed");
  });

  it("reports fixed when a second attempt passes after a failing first attempt", () => {
    const first: CheckAttempt = { commands: [failed("npm test")] };
    const second: CheckAttempt = { commands: [passed("npm test")] };
    expect(checkOutcomeFromAttempts([first, second])).toBe("fixed");
  });

  it("reports failed when a second attempt still fails", () => {
    const first: CheckAttempt = { commands: [failed("npm test")] };
    const second: CheckAttempt = { commands: [failed("npm test")] };
    expect(checkOutcomeFromAttempts([first, second])).toBe("failed");
  });
});

describe("check output tail", () => {
  it("combines stdout and stderr when both are present", () => {
    expect(tailCheckOutput("out line\n", "err line\n")).toBe("out line\nerr line\n");
    expect(tailCheckOutput("out without newline", "err line")).toBe(
      "out without newline\nerr line",
    );
    expect(tailCheckOutput("", "only stderr")).toBe("only stderr");
    expect(tailCheckOutput("only stdout", "")).toBe("only stdout");
    expect(tailCheckOutput("", "")).toBe("");
  });

  it("keeps only the last 4,000 characters of combined output", () => {
    const prefix = "a".repeat(3500);
    const suffix = "b".repeat(1500);
    const tail = tailCheckOutput(prefix, suffix);
    expect(tail.length).toBe(4000);
    expect(tail.endsWith(suffix)).toBe(true);
    expect(tail.startsWith("a")).toBe(true);
  });

  it("formats timeout output with the timeout notice at the end within the limit", () => {
    const noPartial = formatCheckTimeoutOutput(20 * 60 * 1000);
    expect(noPartial).toMatch(/timed out/i);
    expect(noPartial).toContain("20 minutes");

    const longPartial = "x".repeat(5000);
    const withPartial = formatCheckTimeoutOutput(500, longPartial);
    expect(withPartial.length).toBe(4000);
    expect(withPartial).toMatch(/timed out/i);
    expect(withPartial.endsWith("Command timed out after 500ms.")).toBe(true);
  });
});

const SANDBOX_NOTE =
  "Isengard ran the check in its sandbox before this pull request opened, separately from the project's CI.";

describe("check results in a pull request body", () => {
  it("lists every command of a passed check as passed, with the sandbox sentence", () => {
    const record = buildCheckRecord([{ commands: [passed("npm run lint"), passed("npm test")] }]);
    expect(checkResultLines(record, "bwrap")).toEqual([
      "Check commands:",
      "- `npm run lint`: passed",
      "- `npm test`: passed",
      "",
      SANDBOX_NOTE,
    ]);
  });

  it("lists only the last attempt of a fixed check and says it passed only after a fix-up", () => {
    const record = buildCheckRecord([
      { commands: [failed("npm test", 1, "first-secret")] },
      { commands: [passed("npm test")] },
    ]);
    const lines = checkResultLines(record, "bwrap");
    expect(lines).toContain("- `npm test`: passed");
    expect(lines).not.toContain("- `npm test`: failed");
    expect(lines).toContain("The check passed only after a fix-up.");
    expect(lines.join("\n")).not.toContain("first-secret");
  });

  it("shows passed, failed and timed out for the last attempt of a failed check", () => {
    const record = buildCheckRecord([
      { commands: [failed("a"), passed("b"), timedOut("c")] },
      { commands: [failed("a", 2, "last-secret"), passed("b"), timedOut("c")] },
    ]);
    const lines = checkResultLines(record, "bwrap");
    expect(lines.slice(1, 4)).toEqual(["- `a`: failed", "- `b`: passed", "- `c`: timed out"]);
    expect(lines).not.toContain("The check passed only after a fix-up.");
    expect(lines.join("\n")).not.toContain("last-secret");
  });

  it("appends the list to a body only when there is a check record", () => {
    const record = buildCheckRecord([{ commands: [passed("npm test")] }]);
    expect(withCheckResults("Body.", undefined, "bwrap")).toBe("Body.");
    expect(withCheckResults("Body.", record, "bwrap")).toBe(
      ["Body.", "", ...checkResultLines(record, "bwrap")].join("\n"),
    );
  });
});

describe("check-failed pull request body", () => {
  it("names the ticket, explains, lists the last attempt and points to runs.jsonl", () => {
    const record = buildCheckRecord([
      { commands: [failed("npm run lint", 1, "lint-secret"), passed("npm test")] },
    ]);
    const body = checkFailedPullRequestBody(".scratch/f/issues/01-a.md", record, "bwrap");
    expect(body).toContain("Implements `.scratch/f/issues/01-a.md`.");
    expect(body).toMatch(/check failed/i);
    expect(body).toContain("- `npm run lint`: failed");
    expect(body).toContain("- `npm test`: passed");
    expect(body).toContain(SANDBOX_NOTE);
    expect(body).toContain(".isengard/runs.jsonl");
    expect(body).not.toContain("Failing commands");
    expect(body).not.toContain("lint-secret");
  });
});
