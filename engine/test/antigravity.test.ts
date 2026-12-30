import { existsSync, realpathSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentProvider } from "@ai-hero/sandcastle";
import { antigravity } from "../src/antigravity.ts";
import { buildAgent, withRunTotals } from "../src/agents.ts";

const FIXTURES = join(import.meta.dirname, "fixtures", "antigravity");
const lines = (name: string) => readFileSync(join(FIXTURES, `${name}.ndjson`), "utf8").trim().split("\n");
const parseAll = (agent: AgentProvider, ls: string[]) => ls.flatMap((line) => agent.parseStreamLine(line));
const usageOf = (events: ReturnType<AgentProvider["parseStreamLine"]>) => events.filter((e) => e.type === "usage");
const tokens = (input: number, output: number, cacheRead: number) => ({
  type: "usage",
  usage: { inputTokens: input, outputTokens: output, cacheReadInputTokens: cacheRead, cacheCreationInputTokens: 0 },
});

const SONNET_ID = "00000000-0000-4000-8000-000000000001";

// Built in the shape of Antigravity's documented example: no real `checkpoint` step was captured.
const CHECKPOINT_LINE = JSON.stringify({
  event: "step_update",
  step_update: {
    conversation_id: SONNET_ID,
    step_index: 99,
    state: "DONE",
    step_type: "checkpoint",
    usage: { input_tokens: 100, output_tokens: 20, thinking_tokens: 0, cache_read_tokens: 300, total_tokens: 120 },
  },
});

const ERROR_LINE =
  '{"event":"result","result":{"conversation_id":"c74d28f9-4c96-414a-8384-f0581f76053a","status":"ERROR","response":"","error":"stream input message is missing the \\"event\\" field","duration_seconds":0,"num_turns":0,"usage":{"input_tokens":0,"output_tokens":0,"thinking_tokens":0,"cache_read_tokens":0,"total_tokens":0},"finished_reason":"error"}}';

describe("Antigravity result usage without step updates", () => {
  it("keeps usage on a failed fresh turn", () => {
    const run = withRunTotals(antigravity("m"));
    run.agent.parseStreamLine(ERROR_LINE.replace('"input_tokens":0', '"input_tokens":8'));
    expect(run.tokens()).toEqual({ input: 8, output: 0, cacheRead: 0, cacheWrite: 0 });
  });

  it("does not report the whole conversation as a resumed turn's usage", () => {
    const run = withRunTotals(antigravity("m"));
    run.agent.buildPrintCommand({ prompt: "continue", dangerouslySkipPermissions: false, resumeSession: SONNET_ID });
    const stream = lines("resumed-turn");
    parseAll(run.agent, [...stream.slice(0, 1), ...stream.slice(-1)]);
    expect(run.tokens()).toBeUndefined();
    expect(run.model()).toBe("claude-sonnet-5-5-medium");
  });
});

describe("antigravity agent provider", () => {
  let dir: string;
  let previousHome: string | undefined;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "isengard-agy-"));
    previousHome = process.env.ISENGARD_HOME;
    process.env.ISENGARD_HOME = join(dir, "home");
  });

  let afterEachRestorePath: (() => void) | undefined;
  afterEach(() => {
    afterEachRestorePath?.();
    afterEachRestorePath = undefined;
    if (previousHome === undefined) delete process.env.ISENGARD_HOME;
    else process.env.ISENGARD_HOME = previousHome;
    rmSync(dir, { recursive: true, force: true });
  });

  it("runs agy by its real path when it is on the host's PATH, as the sandbox's PATH may not reach it", () => {
    const bin = join(dir, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "agy"), "#!/bin/sh\n", { mode: 0o755 });
    const previousPath = process.env.PATH;
    process.env.PATH = bin;
    try {
      const { command } = buildAgent("implementer", { provider: "antigravity", model: "m" }).buildPrintCommand({ prompt: "p", dangerouslySkipPermissions: false });
      expect(command.startsWith(`'${realpathSync(join(bin, "agy"))}' --input-format`)).toBe(true);
    } finally {
      process.env.PATH = previousPath;
    }
  });

  it("builds a stream-json command without --sandbox or --effort, with the prompt on stdin", () => {
    const previousPath = process.env.PATH;
    process.env.PATH = dir;
    afterEachRestorePath = () => {
      process.env.PATH = previousPath;
    };
    const agent = buildAgent("implementer", { provider: "antigravity", model: "claude-sonnet-5-5-medium" });
    const prompt = "Line 1\n'quoted' \"prompt\"";
    const { command, stdin } = agent.buildPrintCommand({ prompt, dangerouslySkipPermissions: true, resumeSession: "conv-123" });
    expect(agent.name).toBe("antigravity");
    expect(command).toBe(
      "agy --input-format stream-json --output-format stream-json --model 'claude-sonnet-5-5-medium' --dangerously-skip-permissions --print-timeout '0s' --conversation 'conv-123'",
    );
    expect(stdin).toBe(`${JSON.stringify({ event: "user", message: { content: prompt } })}\n`);
  });

  it("omits the optional flags when not requested", () => {
    const { command } = antigravity("m").buildPrintCommand({ prompt: "hello", dangerouslySkipPermissions: false });
    expect(command).toBe(
      "agy --input-format stream-json --output-format stream-json --model 'm' --print-timeout '0s'",
    );
  });

  it("parses a real first turn: session id, text, tool calls, and tokens equal to result.usage", () => {
    const events = parseAll(antigravity("m"), lines("first-turn"));
    expect(events[0]).toEqual({ type: "session_id", sessionId: SONNET_ID });
    expect(events.some((e) => e.type === "text")).toBe(true);
    expect(events.some((e) => e.type === "tool_call")).toBe(true);
    expect(usageOf(events).at(-1)).toEqual(tokens(8904, 1964, 69218));
  });

  it("sums the steps of a real Gemini turn to result.usage", () => {
    expect(usageOf(parseAll(antigravity("m"), lines("gemini-first-turn"))).at(-1)).toEqual(tokens(18123, 992, 26523));
  });

  it("reports a resumed turn's own tokens, not the cumulative result.usage, on a reused provider", () => {
    const agent = antigravity("m");
    parseAll(agent, lines("first-turn"));
    const events = parseAll(agent, lines("resumed-turn"));
    expect(usageOf(events).at(-1)).toEqual(tokens(4360, 2450, 53983));
  });

  it("counts a checkpoint step's usage too", () => {
    const first = lines("first-turn");
    const resultAt = first.findIndex((l) => l.startsWith('{"event":"result"'));
    first.splice(resultAt, 0, CHECKPOINT_LINE);
    expect(usageOf(parseAll(antigravity("m"), first)).at(-1)).toEqual(tokens(8904 + 100, 1964 + 20, 69218 + 300));
  });

  it("keeps a resumed turn's streamed usage before its cumulative result arrives", () => {
    const agent = antigravity("m");
    parseAll(agent, lines("first-turn"));
    const run = withRunTotals(agent);
    const resumed = lines("resumed-turn");
    parseAll(run.agent, resumed.slice(0, -1));
    const expected = { input: 4360, output: 2450, cacheRead: 53983, cacheWrite: 0 };
    expect(run.tokens()).toEqual(expected);
    parseAll(run.agent, resumed.slice(-1));
    expect(run.tokens()).toEqual(expected);
  });

  it("falls back to result.usage when no step reported any", () => {
    const withoutStepUsage = lines("first-turn").map((l) => {
      const o = JSON.parse(l);
      if (o.step_update) delete o.step_update.usage;
      return JSON.stringify(o);
    });
    expect(usageOf(parseAll(antigravity("m"), withoutStepUsage))).toEqual([tokens(8904, 1964, 69218)]);
  });

  it("emits an error event when agy reports status ERROR", () => {
    expect(antigravity("m").parseStreamLine(ERROR_LINE)).toEqual([
      { type: "error", message: 'stream input message is missing the "event" field' },
    ]);
  });

  it("ignores non-JSON lines cleanly", () => {
    const agent = antigravity("m");
    expect(agent.parseStreamLine("warning: something")).toEqual([]);
    expect(agent.parseStreamLine("{not-json")).toEqual([]);
  });

  describe("session storage through the sandbox handle", () => {
    const id = "c74d28f9-4c96-414a-8384-f0581f76053a";
    const sandboxFile = `/home/dev/.gemini/antigravity-cli/conversations/${id}.db`;

    const fakeHandle = (files: Record<string, string>, failOut = false) => {
      const copies: string[][] = [];
      const handle = {
        sandboxHomedir: "/home/dev",
        copyFileOut: async (from: string, to: string) => {
          copies.push(["out", from, to]);
          if (failOut) {
            writeFileSync(to, "half");
            throw new Error("copy failed");
          }
          if (!(from in files)) throw new Error("missing in sandbox");
          writeFileSync(to, files[from]!);
        },
        copyFileIn: async (from: string, to: string) => {
          copies.push(["in", from, to]);
          files[to] = readFileSync(from, "utf8");
        },
      };
      return { handle: handle as never, copies };
    };
    const hostFile = () => join(process.env.ISENGARD_HOME!, "sessions", "antigravity", `${id}.db`);
    const args = (handle: never, sessionId = id) => ({ hostCwd: "/h", sandboxCwd: "/s", sessionId, handle });

    it("copies the session out to Isengard's home and back in", async () => {
      const storage = antigravity("m").sessionStorage!;
      const { handle, copies } = fakeHandle({ [sandboxFile]: "sqlite" });
      expect(await storage.existsOnHost("/h", id)).toBe(false);
      await storage.captureToHost(args(handle));
      expect(readFileSync(hostFile(), "utf8")).toBe("sqlite");
      expect(existsSync(`${hostFile()}.partial`)).toBe(false);
      expect(await storage.existsOnHost("/h", id)).toBe(true);
      expect(storage.hostSessionFilePath("/h", id)).toBe(hostFile());
      expect(await storage.findByIdOnHost(id)).toEqual({ path: hostFile(), searchedRoot: dirname(hostFile()) });

      const sandbox2 = fakeHandle({});
      await storage.resumeIntoSandbox(args(sandbox2.handle));
      expect(sandbox2.copies).toEqual([["in", hostFile(), sandboxFile]]);
      expect(copies).toEqual([["out", sandboxFile, `${hostFile()}.partial`]]);
    });

    it("lets a failed copy out pass and leaves the session not resumable", async () => {
      const storage = antigravity("m").sessionStorage!;
      const { handle } = fakeHandle({}, true);
      await expect(storage.captureToHost(args(handle))).resolves.toBeUndefined();
      expect(await storage.existsOnHost("/h", id)).toBe(false);
      expect(existsSync(`${hostFile()}.partial`)).toBe(false);
    });

    it("drops an earlier turn's session when a later copy out fails", async () => {
      const storage = antigravity("m").sessionStorage!;
      await storage.captureToHost(args(fakeHandle({ [sandboxFile]: "turn 1" }).handle));
      expect(await storage.existsOnHost("/h", id)).toBe(true);
      await storage.captureToHost(args(fakeHandle({}, true).handle));
      expect(await storage.existsOnHost("/h", id)).toBe(false);
      expect(existsSync(`${hostFile()}.partial`)).toBe(false);
    });

    it("rejects ids with slashes or dots", async () => {
      const storage = antigravity("m").sessionStorage!;
      mkdirSync(join(process.env.ISENGARD_HOME!, "sessions", "antigravity"), { recursive: true });
      for (const bad of ["../escape", "a/b", "a\\b", ""]) {
        expect(storage.hostSessionFilePath("/h", bad)).toBeUndefined();
        expect(await storage.existsOnHost("/h", bad)).toBe(false);
        expect((await storage.findByIdOnHost(bad)).path).toBeUndefined();
        await expect(storage.resumeIntoSandbox(args(fakeHandle({}).handle, bad))).rejects.toThrow();
      }
    });
  });
});
