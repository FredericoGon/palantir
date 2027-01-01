import type { Config } from "../config.ts";
import {
  evaluateFixerAdvisory,
  type FixerAdvisory,
  type ProviderQuotaReading,
} from "../core/quota.ts";
import type { ProviderQuota } from "../quota.ts";
import type { AgentSettings } from "../roles.ts";

export interface FixerAdvisoryForProviderParams {
  readonly config: Pick<Config, "providerAgents" | "minQuotaPercent">;
  readonly provider: string;
  readonly quota: ProviderQuotaReading | undefined;
  readonly now: Date;
  readonly ignoreQuota?: boolean | undefined;
}

/**
 * The fixer's resolved settings for a provider, or undefined when that provider has no matching fixer model.
 * Without a `providers` list, the role entry can come from the role file or top-level `agents` and name
 * another provider; its agent cannot run for this provider.
 */
export function resolveFixerSettings(
  config: Pick<Config, "providerAgents">,
  provider: string,
): AgentSettings | undefined {
  const forProvider = new Map(Object.entries(config.providerAgents)).get(provider);
  const settings = forProvider ? new Map(Object.entries(forProvider)).get("fixer") : undefined;
  return settings?.provider === provider && settings.model !== "" ? settings : undefined;
}

/**
 * Evaluates a provider's fixer quota advisory from a reading already taken.
 * Returns undefined when quota checks are disabled, the provider has no resolved fixer model,
 * or no fresh known applicable limit is below the project's minimum.
 */
export function fixerAdvisoryForProvider(
  params: FixerAdvisoryForProviderParams,
): FixerAdvisory | undefined {
  if (params.ignoreQuota === true || params.config.minQuotaPercent <= 0) return undefined;
  const settings = resolveFixerSettings(params.config, params.provider);
  return evaluateFixerAdvisory({
    provider: params.provider,
    model: settings?.model,
    secondModel: settings?.secondModel,
    minQuotaPercent: params.config.minQuotaPercent,
    now: params.now,
    quota: params.quota,
  });
}

/**
 * Attaches optional fixer quota advisories to existing provider quota entries without re-reading quotas.
 */
export function withFixerAdvisories(
  quotas: readonly ProviderQuota[],
  config: Pick<Config, "providerAgents" | "minQuotaPercent">,
  now: Date,
  ignoreQuota?: boolean,
): ProviderQuota[] {
  return quotas.map((quota) => {
    const fixerAdvisory = fixerAdvisoryForProvider({
      config,
      provider: quota.provider,
      quota,
      now,
      ignoreQuota,
    });
    return fixerAdvisory === undefined ? quota : { ...quota, fixerAdvisory };
  });
}

export function formatFixerAdvisory(provider: string, advisory: FixerAdvisory): string {
  return `Low fixer quota for ${provider} (${advisory.model}). ${advisory.limit} had ${String(advisory.remainingPercent)}% remaining when read.`;
}
