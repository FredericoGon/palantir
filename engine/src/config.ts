import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface Config {
  baseBranch: string;
  /** Branch name pattern; `{feature}` and `{name}` (`<NN>-<slug>`) are replaced. */
  branchPattern: string;
  /** How many tickets one session takes; unlimited when absent. */
  maxTickets?: number;
  /** Ordered role names a ticket goes through; each runs only if the one before it committed. */
  pipeline: string[];
}

export const CONFIG_PATH = ".isengard/config.json";

const DEFAULTS: Config = {
  baseBranch: "main",
  branchPattern: "sandcastle/{feature}/{name}",
  pipeline: ["implementer", "reviewer"],
};

export class ConfigError extends Error {}

export function loadConfig(projectDir: string): Config {
  const file = join(projectDir, CONFIG_PATH);
  if (!existsSync(file)) return { ...DEFAULTS, pipeline: [...DEFAULTS.pipeline] };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new ConfigError(`${CONFIG_PATH}: not valid JSON (${(error as Error).message})`);
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new ConfigError(`${CONFIG_PATH}: expected a JSON object`);
  }
  const config: Config = { ...DEFAULTS, pipeline: [...DEFAULTS.pipeline] };
  for (const [key, value] of Object.entries(raw)) {
    if (key === "maxTickets") {
      if (!Number.isInteger(value) || (value as number) < 1) {
        throw new ConfigError(`${CONFIG_PATH}: "maxTickets" must be a positive integer`);
      }
      config.maxTickets = value as number;
      continue;
    }
    if (key === "pipeline") {
      if (!Array.isArray(value) || value.length === 0 || value.some((r) => typeof r !== "string" || r === "")) {
        throw new ConfigError(`${CONFIG_PATH}: "pipeline" must be a non-empty list of role names`);
      }
      config.pipeline = value as string[];
      continue;
    }
    if (key !== "baseBranch" && key !== "branchPattern") {
      throw new ConfigError(`${CONFIG_PATH}: unknown key "${key}"`);
    }
    if (typeof value !== "string" || value === "") {
      throw new ConfigError(`${CONFIG_PATH}: "${key}" must be a non-empty string`);
    }
    config[key] = value;
  }
  return config;
}

export function branchFor(config: Config, feature: string, name: string): string {
  return config.branchPattern.replaceAll("{feature}", feature).replaceAll("{name}", name);
}
