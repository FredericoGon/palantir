import { refusalCheck } from "../agents.ts";
import { describeProviderUnavailable, suggestProviders } from "../choice.ts";
import type { Config } from "../config.ts";
import { chooseModel, formatLocalDateTime, type HitLimit } from "../core/quota.ts";
import { readProviderQuota } from "../quota.ts";
import { latestTicketProvider } from "../records.ts";
import type { AgentSettings, ProviderName } from "../roles.ts";
import { codexHoldHolder, type CodexHold } from "./codex-hold.ts";
import { signInOrHoldReason } from "./provider-suggestion.ts";
import { readLimitHits } from "./quota-check.ts";
import type { QuotaReader } from "./run-failure.ts";

export interface MergerChoiceParams {
  readonly cwd: string;
  readonly config: Config;
  readonly now: Date;
  /** `--ignore-quota`: a low quota is no obstacle, and no quota is read. */
  readonly ignoreQuota?: boolean | undefined;
  readonly providerRefusal?: ((provider: ProviderName) => string | undefined) | undefined;
  readonly codexHold?: (() => CodexHold | undefined) | undefined;
  readonly readQuota?: QuotaReader | undefined;
  readonly signal?: AbortSignal | undefined;
}

/** The provider the merger runs on, and the line that says why. */
export interface MergerChoice {
  readonly provider: ProviderName;
  readonly line: string;
}

export interface Blocked {
  readonly provider: ProviderName;
  readonly reason: string;
  readonly resetsAt: string | null;
}

/** The merger's settings on a provider; none when that provider has no model for the merger. */
export function mergerSettings(config: Config, provider: ProviderName): AgentSettings | undefined {
  const roles = new Map(Object.entries(config.providerAgents)).get(provider);
  return roles ? new Map(Object.entries(roles)).get("merger") : undefined;
}

/**
 * The order the merger tries the providers in: those not in reserve, rotated after the latest ticket or plan's
 * provider as a suggestion rotates them, then the reserve ones in the same rotation.
 */
export function mergerOrder(config: Config, lastUsed: string | undefined): ProviderName[] {
  const rotated = suggestProviders({
    providers: config.providers,
    reserveProviders: [],
    lastUsed,
  }).providers;
  const reserves = new Set(config.reserveProviders);
  return [...rotated.filter((p) => !reserves.has(p)), ...rotated.filter((p) => reserves.has(p))];
}

function describeBlocked(blocked: readonly Blocked[]): string {
  return blocked.map((b) => describeProviderUnavailable(b.provider, b.reason)).join("; ");
}

function firstReset(blocked: readonly Blocked[]): string | undefined {
  const resets = blocked
    .map((b) => b.resetsAt)
    .filter((r): r is string => r !== null && !Number.isNaN(Date.parse(r)))
    .sort((a, b) => Date.parse(a) - Date.parse(b));
  return resets.at(0);
}

/** The refusal when no provider can run the merger: each one's reason, and the first known reset. */
export function noMergerProviderReason(blocked: readonly Blocked[]): string {
  const reset = firstReset(blocked);
  const resetText = reset === undefined ? "" : ` The first reset is ${formatLocalDateTime(reset)}.`;
  return `No provider can run the merger: ${describeBlocked(blocked)}.${resetText}`;
}

function choiceLine(config: Config, provider: ProviderName, passed: readonly Blocked[]): string {
  const reserve = config.reserveProviders.includes(provider) ? " (reserve)" : "";
  const why = passed.length === 0 ? "next in turn" : describeBlocked(passed);
  return `The merger runs on ${provider}${reserve}: ${why}.`;
}

class Availability {
  readonly params: MergerChoiceParams;
  readonly checksQuota: boolean;
  hitLimits: readonly HitLimit[] | undefined;

  constructor(params: MergerChoiceParams) {
    this.params = params;
    this.checksQuota = params.ignoreQuota !== true && params.config.minQuotaPercent > 0;
    this.hitLimits = undefined;
  }

  /** Why the merger can't run on `provider`, or undefined when it can. */
  async blocked(provider: ProviderName): Promise<Blocked | undefined> {
    const { params } = this;
    const settings = mergerSettings(params.config, provider);
    if (settings === undefined) {
      return { provider, reason: `${provider} has no model for the merger`, resetsAt: null };
    }
    const reason = signInOrHoldReason(
      provider,
      refusalCheck(params, params.config),
      params.codexHold ?? codexHoldHolder,
    );
    if (reason !== undefined) return { provider, reason, resetsAt: null };
    if (!this.checksQuota) return undefined;
    const quota = await (params.readQuota ?? readProviderQuota)(
      provider,
      params.now,
      params.signal,
    );
    this.hitLimits ??= readLimitHits(params.cwd);
    const checked = chooseModel({
      provider,
      model: settings.model,
      secondModel: settings.secondModel,
      minQuotaPercent: params.config.minQuotaPercent,
      now: params.now,
      quota,
      hitLimits: this.hitLimits,
    });
    if (checked.ok) return undefined;
    return { provider, reason: checked.low.reason, resetsAt: checked.low.resetsAt };
  }
}

/**
 * Chooses the provider the merger runs on when a merge starts it: the first in `mergerOrder` that can run, as the
 * suggestion's rules have it (signed in, Codex not held elsewhere, enough quota for the merger's model, an unknown
 * quota counting as enough), checked even when no provider is in reserve. Stops reading quotas at the first that can
 * run. Throws why none can.
 */
export async function chooseMergerProvider(params: MergerChoiceParams): Promise<MergerChoice> {
  const availability = new Availability(params);
  const passed: Blocked[] = [];
  for (const provider of mergerOrder(params.config, latestTicketProvider(params.cwd))) {
    const blocked = await availability.blocked(provider);
    if (blocked === undefined) {
      return { provider, line: choiceLine(params.config, provider, passed) };
    }
    passed.push(blocked);
  }
  throw new Error(noMergerProviderReason(passed));
}
