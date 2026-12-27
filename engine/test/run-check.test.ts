import { describe, expect, it } from "vitest";
import { runCheckAttempt, type CheckSandbox } from "../src/adapters/run-check.ts";

function fakeSandbox(handler: CheckSandbox["exec"]): CheckSandbox {
  return { exec: handler };
}

function waitForCancellation(signal: AbortSignal | undefined): Promise<never> {
  if (signal === undefined) throw new Error("Expected a cancellation signal");
  return new Promise((_, reject) => {
    signal.addEventListener(
      "abort",
      () => {
        reject(new Error("Command cancelled"));
      },
      { once: true },
    );
  });
}

describe("runCheckAttempt", () => {
  it("runs every command in order even after one fails, recording output only on failures", async () => {
    const seen: string[] = [];
    let tick = 1000;
    const now = () => {
      tick += 25;
      return tick;
    };
    const sandbox = fakeSandbox((cmd) => {
      seen.push(cmd);
      if (cmd.includes("first"))
        return Promise.resolve({ stdout: "ok\n", stderr: "", exitCode: 0 });
      if (cmd.includes("second")) {
        return Promise.resolve({ stdout: "out", stderr: "err", exitCode: 2 });
      }
      return Promise.resolve({ stdout: "third ok", stderr: "", exitCode: 0 });
    });

    const attempt = await runCheckAttempt({
      sandbox,
      commands: ["first", "second", "third"],
      now,
    });

    expect(seen).toHaveLength(3);
    expect(attempt.commands).toEqual([
      { command: "first", exitCode: 0, timedOut: false, durationMs: 25 },
      { command: "second", exitCode: 2, timedOut: false, durationMs: 25, output: "out\nerr" },
      { command: "third", exitCode: 0, timedOut: false, durationMs: 25 },
    ]);
    expect("output" in (attempt.commands.at(0) ?? {})).toBe(false);
    expect("output" in (attempt.commands.at(2) ?? {})).toBe(false);
  });

  it("marks a timed-out command with exitCode null, timedOut true, and timeout output, then continues", async () => {
    const sandbox = fakeSandbox(async (cmd, options) => {
      if (cmd.includes("hang")) {
        options?.onLine?.("progress line");
        return await waitForCancellation(options?.signal);
      }
      return { stdout: "after", stderr: "", exitCode: 0 };
    });

    const attempt = await runCheckAttempt({
      sandbox,
      commands: ["hang", "after"],
      timeoutMs: 40,
    });

    const first = attempt.commands.at(0);
    const second = attempt.commands.at(1);
    expect(first?.command).toBe("hang");
    expect(first?.exitCode).toBeNull();
    expect(first?.timedOut).toBe(true);
    expect(first?.output).toContain("progress line");
    expect(first?.output).toMatch(/timed out/i);
    expect(second).toMatchObject({ command: "after", exitCode: 0, timedOut: false });
  });

  it("aborts immediately when the signal is aborted", async () => {
    const controller = new AbortController();
    const sandbox = fakeSandbox((_cmd, options) => waitForCancellation(options?.signal));
    setTimeout(() => {
      controller.abort(new Error("The session was stopped at once."));
    }, 30);

    await expect(
      runCheckAttempt({
        sandbox,
        commands: ["hang"],
        timeoutMs: 5000,
        signal: controller.signal,
      }),
    ).rejects.toThrow("The session was stopped at once.");
  });
});
