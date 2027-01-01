import type { Config } from "../config.ts";
import { chooseModel, type HitLimit, type RoleModelSwitch } from "../core/quota.ts";
import type { ProviderQuota } from "../quota.ts";
import { readLimitHits } from "./quota-check.ts";

const ANTIGRAVITY = "antigravity";

type SwitchConfig = Pick<Config, "pipeline" | "providerAgents" | "minQuotaPercent">;

/** The roles that would switch now: the pipeline's in its order, then the other configured ones. */
function roleSwitches(
  quota: ProviderQuota,
  config: SwitchConfig,
  hitLimits: readonly HitLimit[],
  now: Date,
): RoleModelSwitch[] {
  const agents = new Map(
    Object.entries(new Map(Object.entries(config.providerAgents)).get(ANTIGRAVITY) ?? {}),
  );
  const switches: RoleModelSwitch[] = [];
  for (const role of new Set([...config.pipeline, ...agents.keys()])) {
    const settings = agents.get(role);
    // Without a `providers` list, a role's settings can name another provider: it has no Antigravity model.
    if (settings?.provider !== ANTIGRAVITY) continue;
    const choice = chooseModel({
      provider: ANTIGRAVITY,
      model: settings.model,
      secondModel: settings.secondModel,
      minQuotaPercent: config.minQuotaPercent,
      now,
      quota,
      hitLimits,
    });
    if (!choice.ok || choice.switchedFrom === undefined) continue;
    const { model: from, reason } = choice.switchedFrom;
    switches.push({ role, from, to: choice.model, reason });
  }
  return switches;
}

/** Attaches the roles that would switch models now to the Antigravity entry, without reading the quota again. */
export function withAntigravitySwitches(
  quotas: readonly ProviderQuota[],
  config: SwitchConfig,
  cwd: string,
  now: Date,
  ignoreQuota?: boolean,
): ProviderQuota[] {
  if (ignoreQuota === true || config.minQuotaPercent <= 0) return [...quotas];
  return quotas.map((quota) => {
    if (quota.provider !== ANTIGRAVITY) return quota;
    const switches = roleSwitches(quota, config, readLimitHits(cwd), now);
    return switches.length === 0 ? quota : { ...quota, switches };
  });
}

export function formatRoleModelSwitch(change: RoleModelSwitch): string {
  return `${change.role} would run on ${change.to} instead of ${change.from}: ${change.reason}`;
}
