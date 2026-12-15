import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  applyQuotaReset,
  classifyFailure,
  FAILURE_MESSAGE_LIMIT,
  parseRateLimitEventLine,
  truncateFailureMessage,
  type FailureInput,
  type QuotaLimitHint,
} from "../src/core/failure.ts";

const FIXTURES = join(import.meta.dirname, "fixtures/antigravity");
const ENDED_AT = new Date("2026-12-15T14:00:00.000Z");

const base = (over: Partial<FailureInput> = {}): FailureInput => ({
  provider: "antigravity",
  model: "claude-sonnet-5-5-medium",
  errorMessage: "antigravity exited with code 1:\nsomething went wrong",
  aborted: false,
  started: true,
  endedAt: ENDED_AT,
  ...over,
});

describe("classifying failure kinds", () => {
  it("records stopped when the run was aborted at once", () => {
    const failure = classifyFailure(
      base({
        aborted: true,
        errorMessage: "The session was stopped at once.",
      }),
    );
    expect(failure).toEqual({
      kind: "stopped",
      message: "The session was stopped at once.",
    });
  });

  it("prefers stopped over did-not-start when aborted before the agent started", () => {
    const failure = classifyFailure(
      base({
        aborted: true,
        started: false,
        errorMessage: "The session was stopped at once.",
      }),
    );
    expect(failure.kind).toBe("stopped");
  });

  it("records did-not-start when the sandbox or setup failed before the agent started", () => {
    const failure = classifyFailure(
      base({
        started: false,
        errorName: "(FiberFailure) ExecError",
        errorMessage: "Command failed (exit 42): npm ci\nnpm ERR! network error",
      }),
    );
    expect(failure).toEqual({
      kind: "did-not-start",
      message: "Command failed (exit 42): npm ci\nnpm ERR! network error",
    });
  });

  it("records went-silent from Sandcastle's idle timeout error", () => {
    const failure = classifyFailure(
      base({
        errorName: "(FiberFailure) AgentIdleTimeoutError",
        errorMessage:
          "Agent idle for 600 seconds — no output received. Increase the idleTimeoutSeconds option to allow longer silences.",
      }),
    );
    expect(failure).toEqual({
      kind: "went-silent",
      message:
        "Agent idle for 600 seconds — no output received. Increase the idleTimeoutSeconds option to allow longer silences.",
    });
  });

  it("records went-silent from the idle timeout message even without the error name", () => {
    const failure = classifyFailure(
      base({
        errorMessage:
          "Agent idle for 600 seconds — no output received. Increase the idleTimeoutSeconds option to allow longer silences.",
      }),
    );
    expect(failure.kind).toBe("went-silent");
  });

  it("records other for unrecognised failures and never guesses", () => {
    const failure = classifyFailure(
      base({
        errorMessage: "antigravity exited with code 1:\nExceeded memory limit while running tests",
      }),
    );
    expect(failure).toEqual({
      kind: "other",
      message: "antigravity exited with code 1:\nExceeded memory limit while running tests",
    });
  });
});

describe("Antigravity limit failures", () => {
  it("recognises the real 5-hour third-party usage limit message and turns the duration into a reset time", () => {
    const message =
      "antigravity reported an error:\n5-hour third-party usage limit reached. Please wait before trying again. Resets in 43m33s.";
    const failure = classifyFailure(
      base({
        errorMessage: message,
        streamError:
          "5-hour third-party usage limit reached. Please wait before trying again. Resets in 43m33s.",
      }),
    );
    expect(failure).toEqual({
      kind: "limit-reached",
      message,
      limit: "5-hour third-party",
      resetsAt: new Date(ENDED_AT.getTime() + (43 * 60 + 33) * 1000).toISOString(),
    });
  });

  it("recognises the real exit code 3 + Individual quota reached + AGY_ERROR message", () => {
    const message = [
      "antigravity exited with code 3:",
      "error: Individual quota reached. You have exhausted your quota for this model. Resets in 4h3m32s.",
      'AGY_ERROR:{"status":"RESOURCE_EXHAUSTED","error_code":429,"message":"Individual quota reached. Resets in 4h3m32s."}',
    ].join("\n");
    const failure = classifyFailure(
      base({
        model: "gemini-4-neon",
        errorMessage: message,
      }),
    );
    expect(failure).toEqual({
      kind: "limit-reached",
      message,
      resetsAt: new Date(ENDED_AT.getTime() + (4 * 3600 + 3 * 60 + 32) * 1000).toISOString(),
    });
  });

  it("uses Antigravity's AGY_ERROR line first even without a known message phrase", () => {
    const message = [
      "antigravity exited with code 3:",
      'AGY_ERROR: {"status":"RESOURCE_EXHAUSTED","error_code":429}',
    ].join("\n");
    const failure = classifyFailure(base({ errorMessage: message }));
    expect(failure).toEqual({
      kind: "limit-reached",
      message,
    });
  });

  it("treats a non-exhausted AGY_ERROR line as other", () => {
    const message = [
      "antigravity exited with code 3:",
      'AGY_ERROR:{"status":"INTERNAL","error_code":500,"message":"internal server error"}',
    ].join("\n");
    const failure = classifyFailure(base({ errorMessage: message }));
    expect(failure.kind).toBe("other");
  });

  it("recognises a weekly third-party usage limit message", () => {
    const message =
      "antigravity reported an error:\nWeekly third-party usage limit reached. Resets in 2d4h.";
    const failure = classifyFailure(
      base({
        errorMessage: message,
        streamError: "Weekly third-party usage limit reached. Resets in 2d4h.",
      }),
    );
    expect(failure).toEqual({
      kind: "limit-reached",
      message,
      limit: "weekly third-party",
      resetsAt: new Date(ENDED_AT.getTime() + (2 * 86400 + 4 * 3600) * 1000).toISOString(),
    });
  });
});

describe("Claude Code limit events", () => {
  // Real captured allowed event from engine/test/fixtures/antigravity/claude-code-limit-event.jsonl
  const capturedLine =
    readFileSync(join(FIXTURES, "claude-code-limit-event.jsonl"), "utf8").trim().split("\n")[0] ??
    "";

  it("does not treat the captured allowed_warning limit event as a refusal", () => {
    const info = parseRateLimitEventLine(capturedLine);
    expect(info).toBeDefined();
    const failure = classifyFailure(
      base({
        provider: "claude-code",
        model: "sonnet",
        errorMessage: "claude-code exited with code 1:\nunknown error",
        ...(info ? { lastRateLimitEvent: info } : {}),
      }),
    );
    expect(failure.kind).toBe("other");
  });

  it("recognises a refused limit event built in the shape of the captured one (not real output)", () => {
    // Built in the shape of claude-code-limit-event.jsonl — not real captured refusal output.
    const captured = JSON.parse(capturedLine) as {
      type: string;
      rate_limit_info: Record<string, unknown>;
    };
    const syntheticRefusalLine = JSON.stringify({
      ...captured,
      rate_limit_info: {
        ...captured.rate_limit_info,
        status: "rejected",
        rateLimitType: "five_hour",
        resetsAt: 1797031800,
        utilization: 1,
        unifiedWindows: {
          five_hour: { utilization: 1, resetsAt: 1797031800, status: "rejected" },
          seven_day: { utilization: 0.28, resetsAt: 1797544800, status: "allowed" },
        },
      },
    });
    const info = parseRateLimitEventLine(syntheticRefusalLine);
    const failure = classifyFailure(
      base({
        provider: "claude-code",
        model: "sonnet",
        errorMessage: "claude-code exited with code 1:\nLimit reached",
        ...(info ? { lastRateLimitEvent: info } : {}),
      }),
    );
    expect(failure).toEqual({
      kind: "limit-reached",
      message: "claude-code exited with code 1:\nLimit reached",
      limit: "5-hour",
      resetsAt: new Date(1797031800 * 1000).toISOString(),
    });
  });

  it("recognises a refused 7-day window in unifiedWindows when rateLimitType is absent (not real output)", () => {
    const info = parseRateLimitEventLine(
      JSON.stringify({
        type: "rate_limit_event",
        rate_limit_info: {
          status: "rejected",
          unifiedWindows: {
            five_hour: { utilization: 0.4, resetsAt: 1797031800, status: "allowed" },
            seven_day: { utilization: 1, resetsAt: 1797544800, status: "rejected" },
          },
        },
      }),
    );
    const failure = classifyFailure(
      base({
        provider: "claude-code",
        model: "opus",
        errorMessage: "claude-code exited with code 1:\nrejected",
        ...(info ? { lastRateLimitEvent: info } : {}),
      }),
    );
    expect(failure).toMatchObject({
      kind: "limit-reached",
      limit: "7-day",
      resetsAt: new Date(1797544800 * 1000).toISOString(),
    });
  });
});

describe("ignoring text the agent itself wrote", () => {
  it("gives other when an agent wrote about a usage limit and failed with another stderr error", () => {
    const failure = classifyFailure(
      base({
        provider: "claude-code",
        errorMessage: "claude-code exited with code 1:\nTypeError: boom",
        agentOutputs: [
          "5-hour third-party usage limit reached. Resets in 43m33s.",
          '{"type":"assistant","message":{"content":[{"type":"text","text":"5-hour third-party usage limit reached. Resets in 43m33s."}]}}',
        ],
      }),
    );
    expect(failure.kind).toBe("other");
  });

  it("gives other when Sandcastle falls back to the agent's own result text on non-zero exit", () => {
    const agentText = "5-hour third-party usage limit reached. Resets in 43m33s.";
    const failure = classifyFailure(
      base({
        provider: "antigravity",
        errorMessage: `antigravity exited with code 1:\n${agentText}`,
        agentOutputs: [agentText],
      }),
    );
    expect(failure.kind).toBe("other");
  });

  it("gives other when Sandcastle falls back to raw agent stdout JSON lines containing limit text", () => {
    const rawLine =
      '{"event":"step_update","step_update":{"step_type":"agent_response","text_delta":"error: Individual quota reached. Resets in 4h3m32s."}}';
    const failure = classifyFailure(
      base({
        provider: "antigravity",
        errorMessage: `antigravity exited with code 1:\n${rawLine}`,
        agentOutputs: [rawLine, "error: Individual quota reached. Resets in 4h3m32s."],
      }),
    );
    expect(failure.kind).toBe("other");
  });
});

const ANTIGRAVITY_LIMITS: QuotaLimitHint[] = [
  {
    label: "Gemini Models: Weekly Limit Remaining",
    remaining: 0.94,
    resetsAt: "2026-12-16T11:19:22.000Z",
  },
  {
    label: "Gemini Models: Five Hour Limit Remaining",
    remaining: 1,
    resetsAt: "2026-12-15T18:00:00.000Z",
  },
  {
    label: "Claude and GPT models: Weekly Limit Remaining",
    remaining: 0.98,
    resetsAt: "2026-12-18T14:35:51.000Z",
  },
  {
    label: "Claude and GPT models: Five Hour Limit Remaining",
    remaining: 0,
    resetsAt: "2026-12-15T17:30:00.000Z",
  },
];

describe("falling back to the quota reading for reset time", () => {
  it("fills in the reset time from the matching Antigravity quota bucket when the message has none", () => {
    const failure = classifyFailure(
      base({
        provider: "antigravity",
        model: "claude-sonnet-5-5-medium",
        errorMessage: "antigravity reported an error:\n5-hour third-party usage limit reached.",
        streamError: "5-hour third-party usage limit reached.",
        quotaLimits: ANTIGRAVITY_LIMITS,
      }),
    );
    expect(failure).toMatchObject({
      kind: "limit-reached",
      limit: "5-hour third-party",
      resetsAt: "2026-12-15T17:30:00.000Z",
    });
  });

  it("fills in the reset time from Claude Code's quota reading when the refusal event had no resetsAt", () => {
    const failure = classifyFailure(
      base({
        provider: "claude-code",
        model: "sonnet",
        errorMessage: "claude-code exited with code 1:\nrejected",
        lastRateLimitEvent: { status: "rejected", rateLimitType: "five_hour" },
        quotaLimits: [
          { label: "5-hour", remaining: 0, resetsAt: "2026-12-15T19:00:00.000Z" },
          { label: "7-day", remaining: 0.5, resetsAt: "2026-12-20T00:00:00.000Z" },
        ],
      }),
    );
    expect(failure).toMatchObject({
      kind: "limit-reached",
      limit: "5-hour",
      resetsAt: "2026-12-15T19:00:00.000Z",
    });
  });

  it("leaves resetsAt unknown when the quota reading has no matching future reset time", () => {
    const initial = classifyFailure(
      base({
        provider: "antigravity",
        model: "claude-sonnet-5-5-medium",
        errorMessage: "antigravity reported an error:\n5-hour third-party usage limit reached.",
        streamError: "5-hour third-party usage limit reached.",
      }),
    );
    expect(initial.resetsAt).toBeUndefined();
    const pastOnly = applyQuotaReset(initial, {
      provider: "antigravity",
      model: "claude-sonnet-5-5-medium",
      endedAt: ENDED_AT,
      quotaLimits: [
        {
          label: "Claude and GPT models: Five Hour Limit Remaining",
          remaining: 0,
          resetsAt: "2026-12-15T13:00:00.000Z",
        },
      ],
    });
    expect(pastOnly.resetsAt).toBeUndefined();
  });

  it("keeps the message's own reset time instead of replacing it with the quota reading", () => {
    const failure = classifyFailure(
      base({
        provider: "antigravity",
        model: "claude-sonnet-5-5-medium",
        errorMessage:
          "antigravity reported an error:\n5-hour third-party usage limit reached. Resets in 43m33s.",
        streamError: "5-hour third-party usage limit reached. Resets in 43m33s.",
        quotaLimits: ANTIGRAVITY_LIMITS,
      }),
    );
    expect(failure.resetsAt).toBe(
      new Date(ENDED_AT.getTime() + (43 * 60 + 33) * 1000).toISOString(),
    );
  });
});

describe("truncating failure messages", () => {
  it("keeps short messages unchanged", () => {
    expect(truncateFailureMessage("line 1\nline 2")).toBe("line 1\nline 2");
  });

  it("keeps the first lines up to 500 characters", () => {
    const lines = Array.from({ length: 30 }, (_, i) => `line ${String(i + 1)}: ${"x".repeat(30)}`);
    const raw = lines.join("\n");
    const truncated = truncateFailureMessage(raw);
    expect(truncated.length).toBeLessThanOrEqual(FAILURE_MESSAGE_LIMIT);
    expect(truncated.startsWith("line 1: ")).toBe(true);
    expect(truncated).toContain("line 2: ");
  });

  it("normalizes CRLF and trims surrounding whitespace", () => {
    expect(truncateFailureMessage("\r\nfirst line\r\nsecond line\r\n")).toBe(
      "first line\nsecond line",
    );
  });
});
