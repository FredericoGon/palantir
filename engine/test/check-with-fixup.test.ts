import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { describe, expect, it } from "vitest";
import { runCheckWithFixUp, type FixUpRun } from "../src/adapters/check-fixup.ts";
import type { CheckSandbox } from "../src/adapters/run-check.ts";
import { NO_REVIEW_REPORT, type ReviewReport } from "../src/core/review-report.ts";
import type { PullRequestRequest } from "../src/publisher.ts";
import { RECORDS_DIR, RECORDS_FILE, type RecordedLowLimit } from "../src/records.ts";
import { run } from "../src/session.ts";
import type { Ticket } from "../src/tickets.ts";

const ticket = {
  path: ".scratch/f/issues/01-a.md",
  branch: "sandcastle/f/01-a",
} as unknown as Ticket;
const live = { setCheck: () => undefined };
const LOW: RecordedLowLimit = {
  provider: "claude-code",
  model: null,
  percentUsed: 99,
  resetsAt: null,
} as unknown as RecordedLowLimit;
const log = (): void => undefined;

/** A sandbox whose check passes once `fixed` is set. */
function sandbox(state: { fixed: boolean }): CheckSandbox {
  return {
    exec: () =>
      Promise.resolve({
        stdout: "",
        stderr: state.fixed ? "" : "boom",
        exitCode: state.fixed ? 0 : 1,
      }),
  };
}

const params = (state: { fixed: boolean }, runFixUp: (prompt: string) => Promise<FixUpRun>) => ({
  sandbox: sandbox(state),
  commands: ["check it"],
  ticket,
  live,
  log,
  runFixUp,
});

describe("runCheckWithFixUp", () => {
  it("does not run the fix-up when the check passes", async () => {
    const calls: string[] = [];
    const result = await runCheckWithFixUp(
      params({ fixed: true }, (prompt) => {
        calls.push(prompt);
        return Promise.resolve({ stopped: false, commits: [] });
      }),
    );
    expect(calls).toEqual([]);
    expect(result.passed).toBe(true);
    expect(result.record.outcome).toBe("passed");
  });

  it("runs the one fix-up with the check output, then checks again", async () => {
    const state = { fixed: false };
    const prompts: string[] = [];
    const result = await runCheckWithFixUp(
      params(state, (prompt) => {
        prompts.push(prompt);
        state.fixed = true;
        return Promise.resolve({ stopped: false, commits: ["abc"] });
      }),
    );
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("boom");
    expect(result.passed).toBe(true);
    expect(result.record.outcome).toBe("fixed");
    expect(result.fixUp?.commits).toEqual(["abc"]);
  });

  it("fails after the one fix-up when the check still fails", async () => {
    const result = await runCheckWithFixUp(
      params({ fixed: false }, () => Promise.resolve({ stopped: false, commits: [] })),
    );
    expect(result.passed).toBe(false);
    expect(result.attempts).toHaveLength(2);
  });

  it("stops before the fix-up when the pause hook asks, and never when it is absent", async () => {
    const calls: string[] = [];
    const runFixUp = (prompt: string): Promise<FixUpRun> => {
      calls.push(prompt);
      return Promise.resolve({ stopped: false, commits: [] });
    };
    const paused = await runCheckWithFixUp({
      ...params({ fixed: false }, runFixUp),
      pauseBeforeFixUp: () => LOW,
    });
    expect(paused.paused).toBeDefined();
    expect(calls).toEqual([]);
    await runCheckWithFixUp(params({ fixed: false }, runFixUp));
    expect(calls).toHaveLength(1);
  });

  it("skips the second check when the fix-up stopped", async () => {
    const result = await runCheckWithFixUp(
      params({ fixed: false }, () => Promise.resolve({ stopped: true, commits: [] })),
    );
    expect(result.attempts).toHaveLength(1);
  });
});

const reviewReply = (how: string, waitsForCheck = false): string => {
  const report: ReviewReport = {
    verdict: "ready",
    requirements: [
      {
        criterion: 1,
        text: waitsForCheck ? "Project checks pass" : "Add the thing",
        checked: !waitsForCheck,
        how,
        ...(waitsForCheck ? { waitsForCheck: true } : {}),
      },
    ],
    triedOn: "a throwaway project",
    fixed: [],
    privateDetails: "none",
  };
  return `printf '%s\\n' '<review-report>${JSON.stringify(report)}</review-report>'`;
};

function agentRunning(script: string): AgentProvider {
  return {
    name: "claude-code",
    env: {},
    captureSessions: false,
    buildPrintCommand: () => ({ command: `sh -c '${script.replaceAll("'", "'\\''")}'` }),
    parseStreamLine: (line) => [{ type: "text", text: line }],
  };
}

const fix = "touch checked.txt && git add checked.txt && git commit -qm 'fix the check'";

async function runReviewedCheck(review: string, fixUp: string, check = "test -f checked.txt") {
  const cwd = mkdtempSync(join(tmpdir(), "isengard-review-fix-up-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  try {
    git("init", "-b", "main");
    git("config", "user.email", "t@example.test");
    git("config", "user.name", "Test");
    mkdirSync(join(cwd, ".scratch/f/issues"), { recursive: true });
    writeFileSync(join(cwd, ticket.path), "# Add the thing\n\n**Status:** ready-for-agent\n");
    git("add", "-A");
    git("commit", "-qm", "ticket");
    mkdirSync(join(cwd, ".isengard"));
    writeFileSync(
      join(cwd, ".isengard/config.json"),
      JSON.stringify({
        check: [check],
        retro: false,
      }),
    );

    const scripts = [review, fixUp];
    const requests: PullRequestRequest[] = [];
    const result = await run({
      cwd,
      dryRun: false,
      ignoreQuota: true,
      log,
      warn: log,
      sandbox: noSandbox(),
      agent: (role) =>
        agentRunning(
          role === "reviewer"
            ? (scripts.shift() ?? "exit 1")
            : `printf '# Add the thing\\n\\n**Status:** done\\n' > ${ticket.path} && git commit -qam work`,
        ),
      publisher: {
        openPullRequest(request) {
          requests.push(request);
          return Promise.resolve("https://example.test/pull/1");
        },
      },
    });
    const pr = requests.at(0);
    if (!pr) throw new Error("expected an opened pull request");
    const lines = readFileSync(join(cwd, RECORDS_DIR, RECORDS_FILE), "utf8")
      .trimEnd()
      .split("\n");
    const record: unknown = JSON.parse(lines.at(-1) ?? "");
    return {
      pr,
      record,
      outcome: result.results.at(0)?.outcome,
      commits: git("log", "-2", "--format=%h", ticket.branch).split("\n"),
    };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

it.each([
  { check: "git diff --check", fixUp: "exit 1", checkOutcome: "passed" },
  { check: "test -f checked.txt", fixUp: fix, checkOutcome: "fixed" },
])(
  "settles a waiting criterion when the check outcome is $checkOutcome",
  async ({ check, fixUp, checkOutcome }) => {
    const { pr, outcome, record } = await runReviewedCheck(
      reviewReply("left for the configured check", true),
      fixUp,
      check,
    );
    expect(outcome).toBe("done");
    expect(pr.body.split("\n").at(0)).toBe("**Ready for you**");
    expect(pr.body).toContain(
      "- ✅ Project checks pass: *left for the configured check* (Isengard's check passed)",
    );
    expect(record).toMatchObject({
      check: { outcome: checkOutcome },
      review: { verdict: "ready" },
    });
  },
);

describe("the reviewer's report after the check fix-up", () => {
  it("publishes the new report at the check fix-up's commit", async () => {
    const { pr, outcome, commits } = await runReviewedCheck(
      reviewReply("read the code"),
      `${fix} && ${reviewReply("ran it after fixing the check")}`,
    );
    expect(outcome).toBe("done");
    expect(pr.body).toContain("*ran it after fixing the check*");
    expect(pr.body).not.toContain("*read the code*");
    expect(pr.body).toContain(`*Written by the reviewer at \`${commits.at(0) ?? ""}\`.*`);
  });

  it("keeps the previous report and lists the check fix-up's commit", async () => {
    const { pr, outcome, commits } = await runReviewedCheck(reviewReply("read the code"), fix);
    expect(outcome).toBe("done");
    expect(pr.body).toContain("*read the code*");
    expect(pr.body).toContain(`*Written by the reviewer at \`${commits.at(1) ?? ""}\`.*`);
    expect(pr.body).toContain(
      `Commits after the review: \`${commits.at(0) ?? ""}\` fix the check.`,
    );
  });

  it.each([
    [
      reviewReply("read the code"),
      "**Look at this first:** the project's check failed",
      { verdict: "look-first", reason: "the project's check failed" },
    ],
    ["true", NO_REVIEW_REPORT, { verdict: "none" }],
  ])(
    "starts a failed-check draft with the appropriate first line",
    async (review, firstLine, recordedReview) => {
      const { pr, outcome, record } = await runReviewedCheck(review, "true");
      expect(outcome).toBe("check-failed");
      expect(pr.draft).toBe(true);
      expect(pr.body.split("\n").at(0)).toBe(firstLine);
      expect(pr.body).toContain(`\n\nImplements \`${ticket.path}\`.\n\nThe project's check failed`);
      expect(pr.body).toContain("- `test -f checked.txt`: failed");
      expect(record).toMatchObject({ kind: "ticket", outcome, review: recordedReview });
    },
  );
});
