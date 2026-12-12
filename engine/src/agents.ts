import {
  claudeCode,
  codex,
  copilot,
  cursor,
  opencode,
  pi,
  type AgentProvider,
  type SandboxProvider,
} from "@ai-hero/sandcastle";
import { antigravity } from "./antigravity.ts";
import type { SandboxName } from "./config.ts";
import { UNKNOWN_TOKENS, type Tokens } from "./records.ts";
import type { AgentSettings } from "./roles.ts";

const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

const COMMIT_LINE = "Co-Authored-By: Claude <noreply@anthropic.com>";
const ATTRIBUTION_SETTINGS = JSON.stringify({ attribution: { commit: COMMIT_LINE } });

/** Whether a project's `.claude/settings.json` text states its own preference for the commit line. */
export function hasAttributionPreference(text: string | undefined): boolean {
  if (text === undefined) return false;
  try {
    const parsed = JSON.parse(text);
    if (parsed === null || typeof parsed !== "object") return false;
    const { attribution, includeCoAuthoredBy } = parsed as Record<string, unknown>;
    if (attribution === false) return true;
    if (attribution !== null && typeof attribution === "object" && typeof (attribution as Record<string, unknown>).commit === "string") return true;
    return typeof includeCoAuthoredBy === "boolean";
  } catch {
    return false;
  }
}

/**
 * Builds the Sandcastle agent for a role from its merged settings. `projectHasAttribution` says the
 * project's own Claude settings already decide the commit line, so Isengard's default is left out.
 */
export function buildAgent(_role: string, settings: AgentSettings, projectHasAttribution = false): AgentProvider {
  const { provider, model, effort } = settings;
  switch (provider) {
    case "claude-code": {
      const agent = claudeCode(model, { effort: effort as never });
      const flags: string[] = [];
      if (!projectHasAttribution) flags.push(`--settings ${shellQuote(ATTRIBUTION_SETTINGS)}`);
      if (settings.tools) flags.push(`--allowedTools ${shellQuote(settings.tools.join(","))}`);
      if (settings.mcpServers) {
        flags.push(`--mcp-config ${shellQuote(JSON.stringify({ mcpServers: settings.mcpServers }))}`);
      }
      if (flags.length === 0) return agent;
      return {
        ...agent,
        buildPrintCommand: (options) => {
          const printed = agent.buildPrintCommand(options);
          return { ...printed, command: `${printed.command} ${flags.join(" ")}` };
        },
      };
    }
    case "codex":
      return codex(model, { effort: effort as never });
    case "copilot":
      return copilot(model, { effort: effort as never });
    case "cursor":
      return cursor(model);
    case "opencode":
      return opencode(model, { variant: effort });
    case "pi":
      return pi(model, { thinking: effort as never });
    case "antigravity":
      return antigravity(model);
  }
}

/** Builds the sandbox provider the project chose from those Sandcastle offers. */
export async function buildSandbox(name: SandboxName): Promise<SandboxProvider> {
  switch (name) {
    case "bwrap":
      return (await import("@ai-hero/sandcastle/sandboxes/bwrap")).bwrap();
    case "docker":
      return (await import("@ai-hero/sandcastle/sandboxes/docker")).docker();
    case "podman":
      return (await import("@ai-hero/sandcastle/sandboxes/podman")).podman();
    case "seatbelt":
      return (await import("@ai-hero/sandcastle/sandboxes/seatbelt")).seatbelt();
    case "no-sandbox":
      return (await import("@ai-hero/sandcastle/sandboxes/no-sandbox")).noSandbox() as unknown as SandboxProvider;
  }
}

const CLAUDE_CODE = "claude-code";

/**
 * Sandcastle reports only the last assistant message's usage for Claude Code. This wraps that provider
 * to remember the final result line of its stream, which carries the whole run's totals. Other providers
 * are returned untouched, and `tokens()` then returns `undefined` so the caller keeps Sandcastle's figures.
 */
export function withRunTotals(agent: AgentProvider): { agent: AgentProvider; tokens: () => Tokens | undefined } {
  if (agent.name !== CLAUDE_CODE) return { agent, tokens: () => undefined };
  let totals: Tokens = { ...UNKNOWN_TOKENS };
  const wrapped: AgentProvider = {
    ...agent,
    parseStreamLine: (line) => {
      const parsed = parseResultLine(line);
      if (parsed) totals = parsed;
      return agent.parseStreamLine(line);
    },
  };
  return { agent: wrapped, tokens: () => totals };
}

function parseResultLine(line: string): Tokens | undefined {
  if (!line.startsWith("{")) return undefined;
  try {
    const obj = JSON.parse(line);
    if (obj?.type !== "result") return undefined;
    const u = obj.usage;
    if (!u) return { ...UNKNOWN_TOKENS };
    const num = (v: unknown) => (typeof v === "number" ? v : null);
    return {
      input: num(u.input_tokens),
      output: num(u.output_tokens),
      cacheRead: num(u.cache_read_input_tokens),
      cacheWrite: num(u.cache_creation_input_tokens),
    };
  } catch {
    return undefined;
  }
}

/** Remembers the last session id the agent's stream reported, so a run that threw can still be resumed. */
export function withSessionId(agent: AgentProvider): { agent: AgentProvider; sessionId: () => string | undefined } {
  let id: string | undefined;
  const wrapped: AgentProvider = {
    ...agent,
    parseStreamLine: (line) => {
      const events = agent.parseStreamLine(line);
      for (const event of events) if (event.type === "session_id" && event.sessionId) id = event.sessionId;
      return events;
    },
  };
  return { agent: wrapped, sessionId: () => id };
}
