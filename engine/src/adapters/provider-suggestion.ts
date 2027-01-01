import { refusalCheck } from "../agents.ts";
import { suggestProviders, type ProviderSuggestion } from "../choice.ts";
import type { Config } from "../config.ts";
import { chooseModel, type HitLimit } from "../core/quota.ts";
import type { ProviderQuota } from "../quota.ts";
import { latestTicketProvider } from "../records.ts";
import { loadRoles, type ProviderName } from "../roles.ts";
import { codexHoldHolder, describeCodexHold, type CodexHold } from "./codex-hold.ts";
import { readLimitHits } from "./quota-check.ts";

export interface ResolveSuggestionParams {
  readonly cwd: string;
  readonly config: Config;
  readonly quotas: readonly ProviderQuota[];
  readonly now: Date;
  readonly lastUsed?: string | undefined;
  readonly rolesDir?: string | undefined;
  readonly ignoreQuota?: boolean | undefined;
  readonly providerRefusal?: ((provider: ProviderName) => string | undefined) | undefined;
  readonly codexHold?: (() => CodexHold | undefined) | undefined;
}

interface AvailabilityContext {
  readonly config: Config;
  readonly now: Date;
  readonly quotas: ReadonlyMap<string, ProviderQuota>;
  readonly hitLimits: readonly HitLimit[];
  readonly ignoreQuota: boolean;
  readonly rolesDir: string | undefined;
  readonly providerRefusal: (provider: ProviderName) => string | undefined;
  readonly codexHold: () => CodexHold | undefined;
}

function modelForFirstRole(
  config: Config,
  provider: ProviderName,
  rolesDir?: string,
): { readonly model: string; readonly secondModel?: string } {
  const role = config.pipeline.at(0);
  if (role === undefined) return { model: "" };
  const providerRoles = new Map(Object.entries(config.providerAgents)).get(provider);
  const settings =
    (providerRoles ? new Map(Object.entries(providerRoles)).get(role) : undefined) ??
    new Map(Object.entries(config.agents)).get(role) ??
    new Map(Object.entries(loadRoles(rolesDir))).get(role)?.defaults;
  return {
    model: settings?.model ?? "",
    ...(settings?.secondModel !== undefined ? { secondModel: settings.secondModel } : {}),
  };
}

/**
 * Why a provider can't run for a reason other than its quota: it is not signed in, or Codex is held by
 * another project (a quota reading's hold doesn't count).
 */
export function signInOrHoldReason(
  provider: ProviderName,
  providerRefusal: (provider: ProviderName) => string | undefined,
  codexHold: () => CodexHold | undefined,
): string | undefined {
  const refusal = providerRefusal(provider);
  if (refusal !== undefined) return refusal;
  if (provider !== "codex") return undefined;
  const holder = codexHold();
  return holder !== undefined && holder.kind !== "quota" ? describeCodexHold(holder) : undefined;
}

function unavailableReason(
  provider: ProviderName,
  context: AvailabilityContext,
): string | undefined {
  const blocked = signInOrHoldReason(provider, context.providerRefusal, context.codexHold);
  if (blocked !== undefined) return blocked;
  if (context.ignoreQuota || context.config.minQuotaPercent <= 0) return undefined;
  const models = modelForFirstRole(context.config, provider, context.rolesDir);
  const checked = chooseModel({
    provider,
    model: models.model,
    secondModel: models.secondModel,
    minQuotaPercent: context.config.minQuotaPercent,
    now: context.now,
    quota: context.quotas.get(provider),
    hitLimits: context.hitLimits,
  });
  return checked.ok ? undefined : checked.low.reason;
}

/**
 * Computes the shared provider suggestion cycle and optional reason for a project.
 * Without reserve providers, returns the plain rotated list without checking availability.
 */
export function resolveProviderSuggestion(params: ResolveSuggestionParams): ProviderSuggestion {
  const lastUsed = "lastUsed" in params ? params.lastUsed : latestTicketProvider(params.cwd);
  const { config } = params;
  if (config.reserveProviders.length === 0) {
    return suggestProviders({ providers: config.providers, reserveProviders: [], lastUsed });
  }
  const ignoreQuota = params.ignoreQuota === true;
  const context: AvailabilityContext = {
    config,
    now: params.now,
    quotas: new Map(params.quotas.map((q) => [q.provider, q])),
    hitLimits: ignoreQuota || config.minQuotaPercent <= 0 ? [] : readLimitHits(params.cwd),
    ignoreQuota,
    rolesDir: params.rolesDir,
    providerRefusal: refusalCheck(params, config),
    codexHold: params.codexHold ?? codexHoldHolder,
  };
  const unavailable = new Map<ProviderName, string>();
  for (const provider of config.providers) {
    const reason = unavailableReason(provider, context);
    if (reason !== undefined) unavailable.set(provider, reason);
  }
  return suggestProviders({
    providers: config.providers,
    reserveProviders: config.reserveProviders,
    lastUsed,
    unavailable,
  });
}
