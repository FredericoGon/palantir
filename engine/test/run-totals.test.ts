import { describe, expect, it } from "vitest";
import { buildAgent, withRunTotals } from "../src/agents.ts";

describe("streamed Run totals", () => {
  it("leaves Claude Code usage unknown when only the saved session had usage", () => {
    const run = withRunTotals(
      buildAgent("implementer", { provider: "claude-code", model: "sonnet" }),
    );
    run.agent.parseStreamLine(
      JSON.stringify({ type: "system", subtype: "init", model: "claude-sonnet-5-5" }),
    );
    expect(
      run.tokens([
        {
          usage: {
            inputTokens: 12,
            outputTokens: 4,
            cacheReadInputTokens: 2,
            cacheCreationInputTokens: 1,
          },
        },
      ]),
    ).toBeUndefined();
    expect(run.model()).toBe("claude-sonnet-5-5");
  });
  it("keeps every Pi assistant call when Sandcastle returns the last call's usage", () => {
    const run = withRunTotals(
      buildAgent("implementer", { provider: "pi", model: "example/model" }),
    );
    for (const input of [8, 12]) {
      run.agent.parseStreamLine(
        JSON.stringify({
          type: "message_end",
          message: { role: "assistant", usage: { input, output: 4, cacheRead: 2, cacheWrite: 1 } },
        }),
      );
    }
    const expected = { input: 20, output: 8, cacheRead: 4, cacheWrite: 2 };
    expect(run.tokens()).toEqual(expected);
    expect(
      run.tokens([
        {
          usage: {
            inputTokens: 12,
            outputTokens: 4,
            cacheReadInputTokens: 2,
            cacheCreationInputTokens: 1,
          },
        },
      ]),
    ).toEqual(expected);
  });

  it("adds OpenCode's per-step usage as each step completes", () => {
    const run = withRunTotals(
      buildAgent("implementer", { provider: "opencode", model: "example/model" }),
    );
    for (const input of [9, 15]) {
      run.agent.parseStreamLine(
        JSON.stringify({
          type: "step_finish",
          part: {
            type: "step-finish",
            tokens: { input, output: 3, reasoning: 2, cache: { read: 8, write: 1 } },
          },
        }),
      );
    }
    expect(run.tokens()).toEqual({ input: 24, output: 10, cacheRead: 16, cacheWrite: 2 });
  });
});

const cursorCounts = { inputTokens: 8, outputTokens: 4, cacheReadTokens: 2, cacheWriteTokens: 1 };

it.each([
  { fields: "nested fields", payload: { usage: cursorCounts } },
  {
    fields: "legacy nested fields",
    payload: {
      usage: {
        input_tokens: 8,
        output_tokens: 4,
        cached_input_tokens: 2,
        cache_creation_input_tokens: 1,
      },
    },
  },
  { fields: "top-level fields", payload: { ...cursorCounts, usage: { inputTokens: 100 } } },
])("reads Cursor's terminal usage from $fields", ({ payload }) => {
  const run = withRunTotals(buildAgent("implementer", { provider: "cursor", model: "auto" }));
  run.agent.parseStreamLine(JSON.stringify({ type: "result", result: "done", ...payload }));
  expect(run.tokens()).toEqual({ input: 8, output: 4, cacheRead: 2, cacheWrite: 1 });
});
