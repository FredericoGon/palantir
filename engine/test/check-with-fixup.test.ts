import { describe, expect, it } from "vitest";
import { runCheckWithFixUp, type FixUpRun } from "../src/adapters/check-fixup.ts";
import type { CheckSandbox } from "../src/adapters/run-check.ts";
import type { RecordedLowLimit } from "../src/records.ts";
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
