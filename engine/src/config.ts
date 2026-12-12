import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PROVIDERS, loadRoles, roleList, type AgentSettings, type Role } from "./roles.ts";

export const SANDBOXES = ["bwrap", "docker", "podman", "seatbelt", "no-sandbox"] as const;
export type SandboxName = (typeof SANDBOXES)[number];

export interface Config {
  baseBranch: string;
  /** Branch name pattern; `{feature}` and `{name}` (`<NN>-<slug>`) are replaced. */
  branchPattern: string;
  /** How many tickets one session takes; unlimited when absent. */
  maxTickets?: number;
  /** Ordered role names a ticket goes through; each runs only if the one before it committed. */
  pipeline: string[];
  /** Every pipeline role's agent settings: the role's defaults with the project's changes merged over them. */
  agents: Record<string, AgentSettings>;
  sandbox: SandboxName;
  /** Commands run inside the sandbox once it is ready, before any role runs. */
  setup: string[];
  /** Paths, relative to the project root, copied into the sandbox. */
  copyToWorktree: string[];
  /** Whether each run ends with a retro. */
  retro: boolean;
  /** The settings of `isengard watch`; the flags override them. */
  watch: { intervalMinutes: number; maxTicketsPerDay: number };
}

export const CONFIG_PATH = ".isengard/config.json";

const DEFAULTS: Config = {
  baseBranch: "main",
  branchPattern: "sandcastle/{feature}/{name}",
  pipeline: ["implementer", "reviewer"],
  agents: {},
  sandbox: "bwrap",
  setup: [],
  copyToWorktree: [],
  retro: true,
  watch: { intervalMinutes: 5, maxTicketsPerDay: 10 },
};

export class ConfigError extends Error {}

const fail = (message: string): never => {
  throw new ConfigError(`${CONFIG_PATH}: ${message}`);
};

function stringList(key: string, value: unknown): string[] {
  if (!Array.isArray(value) || value.some((v) => typeof v !== "string" || v === "")) {
    fail(`"${key}" must be a list of non-empty strings`);
  }
  return value as string[];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mergeAgent(roles: Record<string, Role>, role: string, value: unknown): AgentSettings {
  const where = `agents.${role}`;
  if (!isObject(value)) return fail(`"${where}" must be an object`);
  const merged: AgentSettings = { ...roles[role]!.defaults };
  for (const [key, setting] of Object.entries(value)) {
    switch (key) {
      case "provider":
        if (typeof setting !== "string" || !(PROVIDERS as readonly string[]).includes(setting)) {
          fail(`"${where}.provider" must be one of: ${PROVIDERS.join(", ")}`);
        }
        if (setting === "antigravity") {
          fail(`"${where}.provider" cannot be "antigravity": it is chosen with the "providers" list, because a ticket runs on one provider`);
        }
        merged.provider = setting as AgentSettings["provider"];
        break;
      case "model":
      case "effort":
        if (typeof setting !== "string" || setting === "") fail(`"${where}.${key}" must be a non-empty string`);
        merged[key] = setting as string;
        break;
      case "tools":
        merged.tools = stringList(`${where}.tools`, setting);
        break;
      case "mcpServers":
        if (!isObject(setting)) fail(`"${where}.mcpServers" must be an object of servers by name`);
        merged.mcpServers = setting as Record<string, unknown>;
        break;
      default:
        fail(`unknown key "${where}.${key}"`);
    }
  }
  if ((merged.tools || merged.mcpServers) && merged.provider !== "claude-code") {
    fail(`"${where}": tools and mcpServers are only supported with the claude-code provider`);
  }
  return merged;
}

export function loadConfig(projectDir: string, rolesDir?: string, pipeline?: string[]): Config {
  const roles = loadRoles(rolesDir);
  const file = join(projectDir, CONFIG_PATH);
  const config: Config = { ...DEFAULTS, pipeline: [...DEFAULTS.pipeline], agents: {}, setup: [], copyToWorktree: [], watch: { ...DEFAULTS.watch } };
  let raw: unknown = {};
  if (existsSync(file)) {
    try {
      raw = JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      throw new ConfigError(`${CONFIG_PATH}: not valid JSON (${(error as Error).message})`);
    }
  }
  if (!isObject(raw)) return fail("expected a JSON object");
  let agentChanges: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    switch (key) {
      case "maxTickets":
        if (!Number.isInteger(value) || (value as number) < 1) fail(`"maxTickets" must be a positive integer`);
        config.maxTickets = value as number;
        break;
      case "pipeline":
        if (!Array.isArray(value) || value.length === 0 || value.some((r) => typeof r !== "string" || r === "")) {
          fail(`"pipeline" must be a non-empty list of role names`);
        }
        config.pipeline = value as string[];
        if (config.pipeline.includes("merger")) fail(`the merger cannot be part of "pipeline": it runs only through \`isengard merge\``);
        break;
      case "agents":
        if (!isObject(value)) fail(`"agents" must be an object of agent settings by role name`);
        agentChanges = value as Record<string, unknown>;
        break;
      case "sandbox":
        if (typeof value !== "string" || !(SANDBOXES as readonly string[]).includes(value)) {
          fail(`"sandbox" must be one of: ${SANDBOXES.join(", ")}`);
        }
        config.sandbox = value as SandboxName;
        break;
      case "setup":
      case "copyToWorktree":
        config[key] = stringList(key, value);
        break;
      case "retro":
        if (typeof value !== "boolean") fail(`"retro" must be a boolean`);
        config.retro = value as boolean;
        break;
      case "watch":
        if (!isObject(value)) fail(`"watch" must be an object`);
        for (const [name, setting] of Object.entries(value as Record<string, unknown>)) {
          if (name !== "intervalMinutes" && name !== "maxTicketsPerDay") return fail(`unknown key "watch.${name}"`);
          if (!Number.isInteger(setting) || (setting as number) < 1) fail(`"watch.${name}" must be a positive integer`);
          config.watch[name] = setting as number;
        }
        break;
      case "baseBranch":
      case "branchPattern":
        if (typeof value !== "string" || value === "") fail(`"${key}" must be a non-empty string`);
        config[key] = value as string;
        break;
      default:
        fail(`unknown key "${key}"`);
    }
  }
  if (pipeline) config.pipeline = pipeline;
  for (const role of config.pipeline) {
    if (!(role in roles)) fail(`pipeline names unknown role "${role}". Available roles: ${roleList(roles)}`);
  }
  for (const role of Object.keys(agentChanges)) {
    if (!(role in roles)) fail(`"agents" names unknown role "${role}". Available roles: ${roleList(roles)}`);
  }
  for (const role of config.pipeline) {
    config.agents[role] = mergeAgent(roles, role, agentChanges[role] ?? {});
  }
  for (const role of Object.keys(agentChanges)) {
    config.agents[role] ??= mergeAgent(roles, role, agentChanges[role]);
  }
  return config;
}

export function branchFor(config: Config, feature: string, name: string): string {
  return config.branchPattern.replaceAll("{feature}", feature).replaceAll("{name}", name);
}
