/** Codex's default model, the same for every role: a small ticket gets no cheaper one. */
export const CODEX_DEFAULT_MODEL = "gpt-6.2-sol";

/** Codex's default reasoning effort, the same for every role. */
export const CODEX_DEFAULT_EFFORT = "medium";

/** The roles Codex has a default for; a project can change the model and the effort of each in its `providers` entry. */
export const CODEX_DEFAULT_ROLES: readonly string[] = [
  "implementer",
  "reviewer",
  "planner",
  "merger",
  "fixer",
];

/** Codex's default model and effort for a role, or undefined for a role it has no default for. */
export function codexDefaults(role: string): { model: string; effort: string } | undefined {
  if (!CODEX_DEFAULT_ROLES.includes(role)) return undefined;
  return { model: CODEX_DEFAULT_MODEL, effort: CODEX_DEFAULT_EFFORT };
}

/** Per-turn or cumulative Codex token counts, matching Sandcastle's `IterationUsage` shape. */
export interface CodexTokenUsage {
  readonly inputTokens: number;
  readonly cacheCreationInputTokens: number;
  readonly cacheReadInputTokens: number;
  readonly outputTokens: number;
}

/** Rejects empty session ids and anything that could leave the session directory. */
export function isValidCodexSessionId(sessionId: string): boolean {
  return (
    sessionId !== "" &&
    !sessionId.includes("/") &&
    !sessionId.includes("\\") &&
    !sessionId.includes("..")
  );
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function parseRawTotalUsage(raw: unknown): CodexTokenUsage | undefined {
  if (!isObject(raw)) return undefined;
  const input = finiteNumber(raw.input_tokens);
  const cached = finiteNumber(raw.cached_input_tokens);
  const output = finiteNumber(raw.output_tokens);
  if (input === undefined || cached === undefined || output === undefined) return undefined;
  return {
    inputTokens: input - cached,
    cacheCreationInputTokens: 0,
    cacheReadInputTokens: cached,
    outputTokens: output,
  };
}

function parseTokenCountLine(line: string): CodexTokenUsage | undefined {
  if (!line.startsWith("{")) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (!isObject(parsed) || parsed.type !== "event_msg" || !isObject(parsed.payload)) {
    return undefined;
  }
  if (parsed.payload.type !== "token_count" || !isObject(parsed.payload.info)) return undefined;
  return parseRawTotalUsage(parsed.payload.info.total_token_usage);
}

/**
 * Reads the last cumulative `total_token_usage` from a Codex session JSONL file.
 * Ignores `last_token_usage`, which only covers the last model request in a multi-request turn.
 */
export function parseCodexSessionUsage(content: string): CodexTokenUsage | undefined {
  const lines = content.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines.at(i);
    if (line === undefined) continue;
    const usage = parseTokenCountLine(line);
    if (usage !== undefined) return usage;
  }
  return undefined;
}

/**
 * Returns the tokens used by a resumed turn from its cumulative `turn.completed` totals and the
 * session's totals before the turn started. Leaves `cumulative` untouched if any counter moved backwards.
 */
export function subtractCodexUsage(
  cumulative: CodexTokenUsage,
  before: CodexTokenUsage,
): CodexTokenUsage {
  const inputTokens = cumulative.inputTokens - before.inputTokens;
  const cacheCreationInputTokens =
    cumulative.cacheCreationInputTokens - before.cacheCreationInputTokens;
  const cacheReadInputTokens = cumulative.cacheReadInputTokens - before.cacheReadInputTokens;
  const outputTokens = cumulative.outputTokens - before.outputTokens;
  if (
    inputTokens < 0 ||
    cacheCreationInputTokens < 0 ||
    cacheReadInputTokens < 0 ||
    outputTokens < 0
  ) {
    return cumulative;
  }
  return { inputTokens, cacheCreationInputTokens, cacheReadInputTokens, outputTokens };
}
