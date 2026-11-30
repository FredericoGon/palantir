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
import type { SandboxName } from "./config.ts";
import type { AgentSettings } from "./roles.ts";

const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

/** Builds the Sandcastle agent for a role from its merged settings. */
export function buildAgent(_role: string, settings: AgentSettings): AgentProvider {
  const { provider, model, effort } = settings;
  switch (provider) {
    case "claude-code": {
      const agent = claudeCode(model, { effort: effort as never });
      const flags: string[] = [];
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
