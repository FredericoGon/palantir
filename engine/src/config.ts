import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ANTIGRAVITY_DEFAULT_MODELS } from "./antigravity.ts";
import { codexDefaults } from "./core/codex.ts";
import type { PackageCacheCommands } from "./core/package-cache.ts";
import { PROJECT_LESSONS, type ProjectLessons } from "./core/project-lessons.ts";
import { antigravityModelGroup, defaultAntigravitySecondModel } from "./core/quota.ts";
import { featureBranchProblem } from "./core/feature-branch.ts";
import { ticketKeyProblem } from "./core/ticket-key.ts";
import { normalizeTicketsDir } from "./core/ticket-paths.ts";
import { PROVIDERS, loadRoles, roleList, type AgentSettings, type ProviderName, type Role } from "./roles.ts";

export const SANDBOXES = ["bwrap", "docker", "podman", "seatbelt", "no-sandbox"] as const;
export type SandboxName = (typeof SANDBOXES)[number];

export interface AnalysisConfig {
  readonly commands: readonly string[];
  readonly env?: readonly string[];
  readonly unreachableExitCode?: number;
}

export interface Config {
  baseBranch: string;
  ticketsDir: string;
  /** Branch name pattern; `{feature}` and `{name}` (`<NN>-<slug>`) are replaced. */
  branchPattern: string;
  /** Each feature's branch, a pattern in which `{feature}` is replaced; absent when features go straight to the base branch. */
  featureBranch?: string;
  /** The one feature this folder works on, set with `baseBranch` as its feature branch by `adapters/feature-config.ts`; absent without `featureBranch`. */
  feature?: string;
  /** How many tickets one session takes; unlimited when absent. */
  maxTickets?: number;
  /** Ordered role names a ticket goes through; each runs only if the one before it committed. */
  pipeline: string[];
  /** Every pipeline role's agent settings: the role's defaults with the project's changes merged over them. */
  agents: Record<string, AgentSettings>;
  /** The providers the project uses, the primary first. Without a `providers` key, the one provider the pipeline's roles use. */
  providers: ProviderName[];
  /** The listed providers marked as reserve, in configured order. */
  reserveProviders: ProviderName[];
  /** Every listed provider's merged agent settings by role, for the pipeline's roles, the planner, the merger, and the fixer. A provider with no model for the fixer, or a non-primary provider with no model for the planner or the merger, has no entry for that role. */
  providerAgents: Record<string, Record<string, AgentSettings>>;
  sandbox: SandboxName;
  /** Commands run inside the sandbox once it is ready, before any role runs. */
  setup: string[];
  /** Paths, relative to the project root, copied into the sandbox. */
  copyToWorktree: string[];
  /** Shell commands Isengard runs from the repository root before it opens a ticket's pull request; absent when the project has no check. */
  check?: string[];
  /** The project's Analysis commands and variable names. Credential values are resolved at execution time. */
  analysis?: AnalysisConfig;
  /** Whether the project opts into the package cache. */
  packageCache: boolean;
  /** A regular expression whose first match in the feature's folder name, in capitals, starts every pull request title; absent when the project has no ticket keys. */
  ticketKey?: string;
  /** Path to one shared glossary file, relative to the project folder or absolute; absent when the project has none. */
  glossary?: string;
  /** Whether each run ends with a retro. */
  retro: boolean;
  /** Where retros' project lessons go: committed to the branch (`commit`, the default) or only to the lesson inbox (`inbox`). */
  projectLessons: ProjectLessons;
  /** Minimum remaining quota percentage required before starting a run (0 to 100; 0 turns the check off). */
  minQuotaPercent: number;
  /** The settings of `isengard watch`; the flags override them. */
  watch: { intervalMinutes: number; maxTicketsPerDay: number };
}

export const CONFIG_PATH = ".isengard/config.json";
/** Optional per-machine settings, gitignored: each top-level key replaces the same key of the committed file. */
export const LOCAL_CONFIG_PATH = ".isengard/config.local.json";

const DEFAULTS: Config = {
  baseBranch: "main",
  ticketsDir: ".scratch",
  branchPattern: "sandcastle/{feature}/{name}",
  pipeline: ["implementer", "reviewer"],
  agents: {},
  providers: ["claude-code"],
  reserveProviders: [],
  providerAgents: {},
  sandbox: "bwrap",
  setup: [],
  copyToWorktree: [],
  packageCache: false,
  retro: true,
  projectLessons: "commit",
  minQuotaPercent: 10,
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

function ticketKeyPattern(value: unknown): string {
  if (typeof value !== "string" || value === "") return fail(`"ticketKey" must be a non-empty string holding a regular expression`);
  const problem = ticketKeyProblem(value);
  return problem === undefined ? value : fail(`"ticketKey" ${problem}`);
}

/** Providers that run only in `bwrap`, with a sign-in of Isengard's own. */
const BWRAP_ONLY: ReadonlySet<string> = new Set(["antigravity", "codex"]);

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mergeAgent(roles: Record<string, Role>, role: string, value: unknown, withList = false): AgentSettings {
  return mergeInto({ ...roles[role]!.defaults }, `agents.${role}`, value, withList);
}

function mergeInto(merged: AgentSettings, where: string, value: unknown, withList: boolean): AgentSettings {
  if (!isObject(value)) return fail(`"${where}" must be an object`);
  for (const [key, setting] of Object.entries(value)) {
    switch (key) {
      case "provider":
        if (withList) fail(`"${where}.provider" cannot be set together with "providers": the list decides the provider`);
        if (typeof setting !== "string" || !(PROVIDERS as readonly string[]).includes(setting)) {
          fail(`"${where}.provider" must be one of: ${PROVIDERS.join(", ")}`);
        }
        if (setting === "antigravity" || setting === "codex") {
          fail(`"${where}.provider" cannot be "${setting}": it is chosen with the "providers" list, because a ticket runs on one provider`);
        }
        merged.provider = setting as AgentSettings["provider"];
        break;
      case "model":
      case "effort":
        if (typeof setting !== "string" || setting === "") fail(`"${where}.${key}" must be a non-empty string`);
        merged[key] = setting as string;
        break;
      case "secondModel":
        parseSecondModel(where, setting);
        if (!withList) fail(`"${where}.secondModel" is only valid for antigravity`);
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
  if ("model" in value || merged.provider !== "claude-code") delete merged.smallModel;
  if ((merged.tools || merged.mcpServers) && merged.provider !== "claude-code") {
    fail(`"${where}": tools and mcpServers are only supported with the claude-code provider`);
  }
  return merged;
}

const PROVIDER_ENTRY_KEYS = ["name", "agents", "reserve"];
const PROVIDER_AGENT_KEYS: ReadonlySet<string> = new Set(["model", "effort", "secondModel"]);

interface ConfiguredSecondModel {
  readonly value: string | false;
  readonly where: string;
}

function parseSecondModel(where: string, value: unknown): string | false {
  if (value === false) return false;
  if (typeof value === "string" && value !== "") return value;
  return fail(`"${where}.secondModel" must be a non-empty string or false`);
}

function readSecondModel(where: string, value: unknown): ConfiguredSecondModel | undefined {
  if (!isObject(value) || !("secondModel" in value)) return undefined;
  return { value: parseSecondModel(where, value.secondModel), where };
}

function configuredSecondModel(
  index: number,
  where: string,
  role: string,
  topLevel: unknown,
  own: unknown,
): ConfiguredSecondModel | undefined {
  const fromOwn = readSecondModel(where, own);
  if (fromOwn !== undefined) return fromOwn;
  return index === 0 ? readSecondModel(`agents.${role}`, topLevel) : undefined;
}

function rejectForeignSecondModel(provider: ProviderName, configured: ConfiguredSecondModel | undefined): void {
  if (configured !== undefined && provider !== "antigravity") {
    fail(`"${configured.where}.secondModel" is only valid for antigravity`);
  }
}

function applySecondModel(merged: AgentSettings, role: string, configured: ConfiguredSecondModel | undefined): void {
  if (merged.provider !== "antigravity") return;
  if (configured === undefined) {
    const fallback = defaultAntigravitySecondModel(role, merged.model);
    if (fallback !== undefined) merged.secondModel = fallback;
    return;
  }
  if (configured.value === false) return;
  const secondGroup = antigravityModelGroup(configured.value);
  if (secondGroup === undefined) {
    return fail(`"${configured.where}.secondModel" ("${configured.value}") has no known antigravity model group`);
  }
  if (secondGroup === antigravityModelGroup(merged.model)) {
    return fail(
      `"${configured.where}.secondModel" ("${configured.value}") is in the same antigravity model group (${secondGroup}) as "${merged.model}"`,
    );
  }
  merged.secondModel = configured.value;
}

interface ProviderEntry {
  name: ProviderName;
  agents: Record<string, unknown>;
  reserve: boolean;
}

function parseProviderReserve(value: unknown, where: string): boolean {
  if (value === undefined) return false;
  if (typeof value !== "boolean") return fail(`"${where}.reserve" must be a boolean`);
  return value;
}

function parseProviders(value: unknown, roles: Record<string, Role>): ProviderEntry[] {
  if (!Array.isArray(value) || value.length === 0) return fail(`"providers" must be a non-empty list of providers`);
  const entries: ProviderEntry[] = [];
  value.forEach((item, i) => {
    const where = `providers[${i}]`;
    if (!isObject(item)) return fail(`"${where}" must be an object with a "name"`);
    for (const key of Object.keys(item)) {
      if (!PROVIDER_ENTRY_KEYS.includes(key)) fail(`unknown key "${where}.${key}"`);
    }
    const name = item.name;
    if (typeof name !== "string" || !(PROVIDERS as readonly string[]).includes(name)) {
      fail(`"${where}.name" must be one of: ${PROVIDERS.join(", ")}`);
    }
    if (entries.some((e) => e.name === name)) fail(`"${where}.name" repeats "${name}": each provider may be listed once`);
    const agents = item.agents ?? {};
    if (!isObject(agents)) return fail(`"${where}.agents" must be an object of agent settings by role name`);
    for (const [role, settings] of Object.entries(agents)) {
      if (!(role in roles)) fail(`"${where}.agents" names unknown role "${role}". Available roles: ${roleList(roles)}`);
      if (!isObject(settings)) fail(`"${where}.agents.${role}" must be an object`);
      for (const key of Object.keys(settings as object)) {
        if (!PROVIDER_AGENT_KEYS.has(key)) fail(`unknown key "${where}.agents.${role}.${key}"`);
      }
    }
    const reserve = parseProviderReserve(item.reserve, where);
    entries.push({ name: name as ProviderName, agents, reserve });
  });
  if (entries.every((e) => e.reserve)) {
    fail(`"providers" cannot mark every provider as reserve: at least one must not be reserve`);
  }
  return entries;
}

/** One provider's settings for one role: the provider's defaults, the project's top-level changes if it is the primary, then its own entry's. */
function providerSettings(roles: Record<string, Role>, entry: ProviderEntry, index: number, role: string, topLevel: unknown): AgentSettings {
  const where = `providers[${index}] ("${entry.name}") agents.${role}`;
  let merged: AgentSettings;
  if (entry.name === "claude-code") {
    merged = { ...roles[role]!.defaults };
  } else if (entry.name === "antigravity") {
    merged = { provider: "antigravity", model: ANTIGRAVITY_DEFAULT_MODELS[role] ?? "" };
  } else if (entry.name === "codex") {
    merged = { provider: "codex", ...(codexDefaults(role) ?? { model: "" }) };
  } else {
    merged = { provider: entry.name, model: "" };
  }
  if (index === 0 && topLevel !== undefined) merged = mergeInto(merged, `agents.${role}`, topLevel, true);
  const own = entry.agents[role];
  if (own !== undefined) merged = mergeInto(merged, where, own, true);
  const configured = configuredSecondModel(index, where, role, topLevel, own);
  rejectForeignSecondModel(merged.provider, configured);
  if (entry.name === "antigravity" && merged.effort !== undefined) {
    fail(`"${where}.effort" is not available for antigravity: the level is part of its model names (for example "claude-sonnet-5-5-medium")`);
  }
  if (merged.model === "") {
    fail(`${entry.name} has no default model: set "model" for role "${role}" in providers[${index}].agents.${role}`);
  }
  applySecondModel(merged, role, configured);
  return merged;
}

function hasDefaultModel(provider: ProviderName, role: string): boolean {
  if (provider === "claude-code") return true;
  if (provider === "codex") return codexDefaults(role) !== undefined;
  if (provider === "antigravity") return role in ANTIGRAVITY_DEFAULT_MODELS;
  return false;
}

/** Whether an optional role has no model for this provider: no default and no setting. That leaves the project valid and only refuses that role on this provider. */
function roleHasNoModel(entry: ProviderEntry, index: number, role: string, agentChanges: Record<string, unknown>): boolean {
  if (hasDefaultModel(entry.name, role)) return false;
  const own = new Map(Object.entries(entry.agents)).get(role);
  const top = index === 0 ? new Map(Object.entries(agentChanges)).get(role) : undefined;
  return own === undefined && top === undefined;
}

/** One listed provider's settings for the given roles, leaving out optional roles that have no default or configured model. */
function entrySettings(
  roles: Record<string, Role>,
  entry: ProviderEntry,
  index: number,
  names: Set<string>,
  agentChanges: Record<string, unknown>,
  optional: ReadonlySet<string>,
): Record<string, AgentSettings> {
  const settings: Record<string, AgentSettings> = {};
  for (const role of Object.keys(entry.agents)) names.add(role);
  for (const role of names) {
    if (optional.has(role) && roleHasNoModel(entry, index, role, agentChanges)) continue;
    settings[role] = providerSettings(roles, entry, index, role, agentChanges[role]);
  }
  return settings;
}

function parseConfigFile(text: string, label: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // JSON parser diagnostics can include the text that failed to parse.
    throw new ConfigError(`${label}: not valid JSON`);
  }
  if (!isObject(parsed)) throw new ConfigError(`${label}: expected a JSON object`);
  return parsed;
}

function readConfigFile(file: string, label: string): Record<string, unknown> {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return {};
    throw new ConfigError(`${label}: could not read config`, { cause: error });
  }
  return parseConfigFile(text, label);
}

function checkCommands(value: unknown, key = "check"): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.some((c) => typeof c !== "string" || c === "")) {
    fail(`"${key}" must be a non-empty list of non-empty command strings`);
  }
  return value as string[];
}

function analysisEnvNames(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every((name: unknown): name is string => typeof name === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name))) {
    return fail('"analysis.env" must be a list of environment variable names');
  }
  return value;
}

function analysisConfig(value: unknown): AnalysisConfig {
  if (!isObject(value)) return fail('"analysis" must be an object');
  const { commands, env, unreachableExitCode, ...unknownKeys } = value;
  if (Object.keys(unknownKeys).length > 0) fail('"analysis" contains an unknown key');
  if (unreachableExitCode !== undefined &&
      (typeof unreachableExitCode !== "number" || !Number.isInteger(unreachableExitCode) || unreachableExitCode < 1 || unreachableExitCode > 125)) {
    return fail('"analysis.unreachableExitCode" must be an integer from 1 to 125');
  }
  return {
    commands: checkCommands(commands, "analysis.commands"),
    ...(env === undefined ? {} : { env: analysisEnvNames(env) }),
    ...(unreachableExitCode === undefined ? {} : { unreachableExitCode }),
  };
}

/** A fill uses only the commands from the selected commit and the project's local overrides. */
export function readPackageCacheCommands(projectDir: string, committed?: string): PackageCacheCommands {
  const raw = {
    ...(committed === undefined ? {} : parseConfigFile(committed, CONFIG_PATH)),
    ...readConfigFile(join(projectDir, LOCAL_CONFIG_PATH), LOCAL_CONFIG_PATH),
  };
  const setup = raw.setup === undefined ? [] : stringList("setup", raw.setup);
  return raw.check === undefined ? { setup } : { setup, check: checkCommands(raw.check) };
}

export function loadConfig(projectDir: string, rolesDir?: string, pipeline?: string[]): Config {
  const roles = loadRoles(rolesDir);
  const config: Config = { ...DEFAULTS, pipeline: [...DEFAULTS.pipeline], agents: {}, providers: [...DEFAULTS.providers], reserveProviders: [], providerAgents: {}, setup: [], copyToWorktree: [], watch: { ...DEFAULTS.watch } };
  const raw = { ...readConfigFile(join(projectDir, CONFIG_PATH), CONFIG_PATH), ...readConfigFile(join(projectDir, LOCAL_CONFIG_PATH), LOCAL_CONFIG_PATH) };
  let agentChanges: Record<string, unknown> = {};
  let providerValue: unknown;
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
        if (config.pipeline.includes("fixer")) fail(`the fixer cannot be part of "pipeline": it runs only through \`isengard fix\``);
        break;
      case "agents":
        if (!isObject(value)) fail(`"agents" must be an object of agent settings by role name`);
        agentChanges = value as Record<string, unknown>;
        break;
      case "providers":
        providerValue = value;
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
      case "check":
        config.check = checkCommands(value);
        break;
      case "analysis":
        config.analysis = analysisConfig(value);
        break;
      case "packageCache":
        if (typeof value !== "boolean") return fail(`"packageCache" must be a boolean`);
        config.packageCache = value;
        break;
      case "ticketKey":
        config.ticketKey = ticketKeyPattern(value);
        break;
      case "glossary":
        if (typeof value !== "string" || value === "") return fail(`"glossary" must be a non-empty string`);
        config.glossary = value;
        break;
      case "retro":
        if (typeof value !== "boolean") fail(`"retro" must be a boolean`);
        config.retro = value as boolean;
        break;
      case "projectLessons":
        if (typeof value !== "string" || !(PROJECT_LESSONS as readonly string[]).includes(value)) {
          fail(`"projectLessons" must be one of: ${PROJECT_LESSONS.map((v) => `"${v}"`).join(", ")}`);
        }
        config.projectLessons = value as ProjectLessons;
        break;
      case "minQuotaPercent":
        if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100) {
          fail(`"minQuotaPercent" must be a number from 0 to 100`);
        }
        config.minQuotaPercent = value as number;
        break;
      case "watch":
        if (!isObject(value)) fail(`"watch" must be an object`);
        for (const [name, setting] of Object.entries(value as Record<string, unknown>)) {
          if (name !== "intervalMinutes" && name !== "maxTicketsPerDay") return fail(`unknown key "watch.${name}"`);
          if (!Number.isInteger(setting) || (setting as number) < 1) fail(`"watch.${name}" must be a positive integer`);
          config.watch[name] = setting as number;
        }
        break;
      case "ticketsDir": {
        const result = normalizeTicketsDir(value);
        if ("problem" in result) return fail(`"ticketsDir" can't be used: ${result.problem}, as in ".scratch" or "docs/tickets"`);
        config.ticketsDir = result.dir;
        break;
      }
      case "featureBranch":
        if (typeof value !== "string" || value === "") fail(`"featureBranch" must be a non-empty string`);
        config.featureBranch = value as string;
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
  if (config.featureBranch !== undefined) {
    const problem = featureBranchProblem(config.featureBranch, config.baseBranch, config.branchPattern);
    if (problem !== undefined) fail(`"featureBranch" ${problem}`);
  }
  if (pipeline) config.pipeline = pipeline;
  for (const role of config.pipeline) {
    if (!(role in roles)) fail(`pipeline names unknown role "${role}". Available roles: ${roleList(roles)}`);
  }
  for (const role of Object.keys(agentChanges)) {
    if (!(role in roles)) fail(`"agents" names unknown role "${role}". Available roles: ${roleList(roles)}`);
  }
  const withList = providerValue !== undefined;
  const entries = withList ? parseProviders(providerValue, roles) : [];
  const needsBwrap = entries.find((e) => BWRAP_ONLY.has(e.name));
  if (needsBwrap && config.sandbox !== "bwrap") {
    fail(`${needsBwrap.name} requires "sandbox": "bwrap" (it is "${config.sandbox}"): other sandboxes would give the agent the whole machine or let it out of the project`);
  }
  const mergeTop = (role: string, value: unknown) => mergeAgent(roles, role, value, withList);
  if (!withList) {
    for (const role of config.pipeline) config.agents[role] = mergeTop(role, agentChanges[role] ?? {});
    for (const role of Object.keys(agentChanges)) config.agents[role] ??= mergeTop(role, agentChanges[role]);
    const provider = config.agents[config.pipeline[0]!]!.provider;
    config.providers = [provider];
    const forRoles: Record<string, AgentSettings> = { ...config.agents };
    for (const role of ["planner", "merger", "fixer"]) if (role in roles) forRoles[role] ??= mergeTop(role, {});
    config.providerAgents = { [provider]: forRoles };
    return config;
  }
  for (const role of Object.keys(agentChanges)) mergeTop(role, agentChanges[role]);
  // Roles outside the pipeline are built for every listed provider; only the primary requires planner and merger models.
  const extraRoles = ["planner", "merger", "fixer"].filter((r) => r in roles && !config.pipeline.includes(r));
  config.providers = entries.map((e) => e.name);
  config.reserveProviders = entries.filter((e) => e.reserve).map((e) => e.name);
  entries.forEach((entry, index) => {
    const names = new Set([...config.pipeline, ...extraRoles]);
    if (index === 0) for (const role of Object.keys(agentChanges)) names.add(role);
    const optional = new Set(extraRoles.filter((r) => r === "fixer" || index > 0));
    config.providerAgents[entry.name] = entrySettings(roles, entry, index, names, agentChanges, optional);
  });
  const primary = config.providerAgents[config.providers[0]!]!;
  for (const role of config.pipeline) config.agents[role] = primary[role]!;
  for (const role of Object.keys(agentChanges)) config.agents[role] ??= primary[role]!;
  return config;
}

export function branchFor(config: Config, feature: string, name: string): string {
  return config.branchPattern.replaceAll("{feature}", feature).replaceAll("{name}", name);
}
