import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { join, posix } from "node:path";
import type { AgentCommandOptions, AgentProvider, PrintCommand } from "@ai-hero/sandcastle";
import { isengardHome } from "./home.ts";

type ParsedStreamEvent = ReturnType<AgentProvider["parseStreamLine"]>[number];
type AgentSessionStorage = NonNullable<AgentProvider["sessionStorage"]>;

const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

const TOOL_DISPLAY: Record<string, { name: string; field: string; fallbackField?: string }> = {
  run_command: { name: "Bash", field: "CommandLine" },
  search_web: { name: "WebSearch", field: "query" },
  read_url_content: { name: "WebFetch", field: "Url" },
  invoke_subagent: { name: "Agent", field: "Role", fallbackField: "Prompt" },
};

/** Antigravity's default model for each role; a project can change them, as accounts differ in the models they have. */
export const ANTIGRAVITY_DEFAULT_MODELS: Record<string, string> = {
  implementer: "claude-sonnet-5-5-medium",
  reviewer: "claude-sonnet-5-5-medium",
  planner: "claude-opus-5-5-medium",
  merger: "claude-opus-5-5-medium",
  fixer: "claude-opus-5-5-medium",
};

export interface AntigravityOptions {
  /** Environment variables injected by this agent provider. */
  readonly env?: Record<string, string>;
  /** Whether session capture/resume is enabled. Default: `true`. */
  readonly captureSessions?: boolean;
  /** The `agy` program to run: a path when the sandbox's `PATH` does not reach it. Default: `"agy"`. */
  readonly command?: string;
  /** Value for `--print-timeout`. Default: `"0s"` (disabled so Sandcastle's idle timeout governs). */
  readonly printTimeout?: string;
}

interface RawUsage {
  input_tokens?: unknown;
  output_tokens?: unknown;
  cache_read_tokens?: unknown;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseRawUsage(raw: unknown): { input: number; output: number; cacheRead: number } | undefined {
  if (!isObject(raw)) return undefined;
  const u = raw as RawUsage;
  if (typeof u.input_tokens !== "number" || typeof u.output_tokens !== "number") return undefined;
  return {
    input: u.input_tokens,
    output: u.output_tokens,
    cacheRead: typeof u.cache_read_tokens === "number" ? u.cache_read_tokens : 0,
  };
}

function usageEvent(usage: NonNullable<ReturnType<typeof parseRawUsage>>): ParsedStreamEvent {
  return {
    type: "usage",
    usage: {
      inputTokens: usage.input,
      outputTokens: usage.output,
      cacheReadInputTokens: usage.cacheRead,
      cacheCreationInputTokens: 0,
    },
  };
}

function parseToolCall(step: Record<string, unknown>): ParsedStreamEvent | undefined {
  const toolName = step.tool_name;
  if (typeof toolName !== "string") return undefined;
  const mapping = TOOL_DISPLAY[toolName];
  if (!mapping) return undefined;
  const info = isObject(step.tool_info) ? step.tool_info : undefined;
  const params = info && isObject(info.parameters) ? info.parameters : undefined;
  if (!params) return undefined;
  const primary = params[mapping.field];
  const fallback = mapping.fallbackField ? params[mapping.fallbackField] : undefined;
  const args = typeof primary === "string" ? primary : typeof fallback === "string" ? fallback : undefined;
  if (args === undefined) return undefined;
  return { type: "tool_call", name: mapping.name, args };
}

/** Where captured sessions are kept on the host: `<Isengard's home>/sessions/antigravity`. */
const sessionsDir = () => join(isengardHome(), "sessions", "antigravity");

/** Sandcastle's default sandbox home, written in parts so the shipped package holds no path of a home folder. */
const SANDBOX_DEFAULT_HOME = posix.join("/", "home", "agent");

const sandboxFileFor = (sessionId: string, home: string | undefined) =>
  posix.join(home ?? SANDBOX_DEFAULT_HOME, ".gemini", "antigravity-cli", "conversations", `${sessionId}.db`);

function makeSessionStorage(): AgentSessionStorage {
  const fileFor = (sessionId: string): string | undefined => {
    if (!sessionId || sessionId.includes("/") || sessionId.includes("\\") || sessionId.includes("..")) {
      return undefined;
    }
    return join(sessionsDir(), `${sessionId}.db`);
  };

  return {
    canFork: false,
    hostSessionFilePath(_cwd, sessionId) {
      return fileFor(sessionId);
    },
    async existsOnHost(_cwd, sessionId) {
      const path = fileFor(sessionId);
      return path !== undefined && existsSync(path);
    },
    async findByIdOnHost(sessionId) {
      const path = fileFor(sessionId);
      return {
        path: path !== undefined && existsSync(path) ? path : undefined,
        searchedRoot: sessionsDir(),
      };
    },
    async readHostSession() {
      return undefined;
    },
    async captureToHost({ sessionId, handle }) {
      const target = fileFor(sessionId);
      if (target === undefined) return;
      const partial = `${target}.partial`;
      try {
        mkdirSync(sessionsDir(), { recursive: true });
        await handle.copyFileOut(sandboxFileFor(sessionId, handle.sandboxHomedir), partial);
        renameSync(partial, target);
      } catch {
        // A finished run stays finished: without the file the session is reported as not resumable.
        // An earlier turn's file goes too, or a resume would silently continue without this turn.
        rmSync(partial, { force: true });
        rmSync(target, { force: true });
      }
    },
    async resumeIntoSandbox({ sessionId, handle }) {
      const source = fileFor(sessionId);
      if (source === undefined) throw new Error(`invalid antigravity session id: ${sessionId}`);
      await handle.copyFileIn(source, sandboxFileFor(sessionId, handle.sandboxHomedir));
    },
  };
}

/**
 * Sandcastle `AgentProvider` backed by the local Antigravity CLI (`agy`).
 *
 * Uses `--input-format stream-json --output-format stream-json` so prompts of
 * any size travel over stdin without shell-escaping or argv limits, and maps
 * `agy`'s NDJSON events (`init`, `step_update`, `result`) to Sandcastle events.
 */
export function antigravity(model: string, options?: AntigravityOptions): AgentProvider {
  const printTimeout = options?.printTimeout ?? "0s";

  // `agy`'s terminal `result.usage` is cumulative across the whole conversation,
  // including earlier turns after `--conversation` resume. Sum the usage of every step
  // of the current turn instead (`checkpoint` steps spend tokens too), so resumed turns
  // (retros, answers) report only their own tokens. `result.usage` is the fallback for a fresh turn.
  let seenStepUsage = false;
  let resumed = false;
  let turnInput = 0;
  let turnOutput = 0;
  let turnCacheRead = 0;

  const resetTurnUsage = () => {
    seenStepUsage = false;
    turnInput = 0;
    turnOutput = 0;
    turnCacheRead = 0;
  };

  return {
    name: "antigravity",
    env: options?.env ?? {},
    captureSessions: options?.captureSessions ?? true,
    sessionStorage: makeSessionStorage(),

    buildPrintCommand({ prompt, dangerouslySkipPermissions, resumeSession }: AgentCommandOptions): PrintCommand {
      resetTurnUsage();
      resumed = Boolean(resumeSession);
      const parts = [
        options?.command ? shellQuote(options.command) : "agy",
        "--input-format stream-json",
        "--output-format stream-json",
        `--model ${shellQuote(model)}`,
      ];
      if (dangerouslySkipPermissions) parts.push("--dangerously-skip-permissions");
      parts.push(`--print-timeout ${shellQuote(printTimeout)}`);
      if (resumeSession) parts.push(`--conversation ${shellQuote(resumeSession)}`);
      return {
        command: parts.join(" "),
        stdin: `${JSON.stringify({ event: "user", message: { content: prompt } })}\n`,
      };
    },

    parseStreamLine(line: string): ParsedStreamEvent[] {
      if (!line.startsWith("{")) return [];
      let obj: unknown;
      try {
        obj = JSON.parse(line);
      } catch {
        return [];
      }
      if (!isObject(obj) || typeof obj.event !== "string") return [];

      if (obj.event === "init") {
        resetTurnUsage();
        return typeof obj.conversation_id === "string" && obj.conversation_id !== ""
          ? [{ type: "session_id", sessionId: obj.conversation_id }]
          : [];
      }

      if (obj.event === "step_update" && isObject(obj.step_update)) {
        const step = obj.step_update;
        const events: ParsedStreamEvent[] = [];
        const usage = parseRawUsage(step.usage);
        if (usage) {
          seenStepUsage = true;
          turnInput += usage.input;
          turnOutput += usage.output;
          turnCacheRead += usage.cacheRead;
          events.push(usageEvent({ input: turnInput, output: turnOutput, cacheRead: turnCacheRead }));
        }
        if (step.step_type === "agent_response") {
          if (typeof step.text_delta === "string" && step.text_delta !== "") {
            events.push({ type: "text", text: step.text_delta });
          }
          if (usage && step.state === "DONE") {
            const contextTokens = usage.input + usage.cacheRead;
            if (contextTokens > 0) {
              events.push({ type: "context_window", contextWindow: { tokens: contextTokens } });
            }
          }
        } else if (step.step_type === "tool" && step.state === "ACTIVE") {
          const toolCall = parseToolCall(step);
          if (toolCall) events.push(toolCall);
        }
        return events;
      }

      if (obj.event === "result" && isObject(obj.result)) {
        const res = obj.result;
        const hadStepUsage = seenStepUsage;
        const stepTotals = { input: turnInput, output: turnOutput, cacheRead: turnCacheRead };
        resetTurnUsage();
        const usage = hadStepUsage ? stepTotals : resumed ? undefined : parseRawUsage(res.usage);

        if (res.status === "ERROR") {
          const message =
            typeof res.error === "string" && res.error !== ""
              ? res.error
              : typeof res.response === "string" && res.response !== ""
                ? res.response
                : "Antigravity CLI returned an error";
          const events: ParsedStreamEvent[] = [{ type: "error", message }];
          if (usage && Object.values(usage).some((count) => count > 0)) events.push(usageEvent(usage));
          return events;
        }

        const events: ParsedStreamEvent[] = [];
        if (typeof res.response === "string") {
          events.push({ type: "result", result: res.response });
        }
        if (usage) events.push(usageEvent(usage));
        return events;
      }

      return [];
    },
  };
}
