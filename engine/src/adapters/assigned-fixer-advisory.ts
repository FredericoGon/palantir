import type { Config } from "../config.ts";
import { readProviderQuota, type ProviderQuota } from "../quota.ts";
import type { ProviderName } from "../roles.ts";
import {
  fixerAdvisoryForProvider,
  formatFixerAdvisory,
  resolveFixerSettings,
} from "./fixer-advisory.ts";
import type { QuotaReader } from "./run-failure.ts";

export interface ExistingQuotaReadings {
  readonly quotas: readonly ProviderQuota[];
  readonly now: Date;
}

export interface WarnAssignedFixerQuotasParams {
  readonly config: Pick<Config, "providerAgents" | "minQuotaPercent">;
  readonly providers: readonly ProviderName[];
  readonly existing?: ExistingQuotaReadings | undefined;
  readonly ignoreQuota?: boolean | undefined;
  readonly watch?: boolean | undefined;
  readonly warnedInPicker?: boolean | undefined;
  readonly now?: (() => Date) | undefined;
  readonly readQuota?: QuotaReader | undefined;
  readonly shouldStop?: (() => boolean) | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly stopBeforeTicketSignal?: AbortSignal | undefined;
  readonly log: (line: string) => void;
}

type AdvisoryReadOutcome =
  | { readonly stopped: true }
  | { readonly stopped: false; readonly quota: ProviderQuota | undefined };

type ProviderReading =
  | { readonly stopped: true }
  | { readonly stopped: false; readonly quota: ProviderQuota | undefined; readonly now: Date };

function shouldSkipAssignedAdvisory(params: WarnAssignedFixerQuotasParams): boolean {
  return (
    params.watch === true ||
    params.warnedInPicker === true ||
    params.ignoreQuota === true ||
    params.config.minQuotaPercent <= 0 ||
    params.providers.length === 0
  );
}

function combinedStopSignal(
  stopBeforeTicketSignal: AbortSignal | undefined,
  signal: AbortSignal | undefined,
): AbortSignal | undefined {
  const signals = [stopBeforeTicketSignal, signal].filter((s) => s !== undefined);
  if (signals.length === 0) return undefined;
  return signals.length === 1 ? signals.at(0) : AbortSignal.any(signals);
}

async function readAdvisoryQuota(
  provider: ProviderName,
  now: Date,
  readQuota: QuotaReader | undefined,
  signal: AbortSignal | undefined,
): Promise<AdvisoryReadOutcome> {
  if (signal?.aborted) return { stopped: true };
  const pending = Promise.resolve(
    readQuota ? readQuota(provider, now) : readProviderQuota(provider, now, signal),
  );
  if (signal === undefined) return { stopped: false, quota: await pending };
  if (signal.aborted) {
    pending.catch(() => undefined);
    return { stopped: true };
  }
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<AdvisoryReadOutcome>((resolve) => {
    onAbort = () => {
      resolve({ stopped: true });
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
  pending.catch(() => undefined);
  try {
    return await Promise.race([
      pending.then((quota): AdvisoryReadOutcome => ({ stopped: false, quota })),
      aborted,
    ]);
  } finally {
    if (onAbort !== undefined) signal.removeEventListener("abort", onAbort);
  }
}

async function readingForProvider(
  provider: ProviderName,
  existingByProvider: ReadonlyMap<string, ProviderQuota>,
  params: WarnAssignedFixerQuotasParams,
  stopSignal: AbortSignal | undefined,
): Promise<ProviderReading> {
  const reused = existingByProvider.get(provider);
  if (reused !== undefined && params.existing !== undefined) {
    return { stopped: false, quota: reused, now: params.existing.now };
  }
  const readingNow = params.now?.() ?? new Date();
  const result = await readAdvisoryQuota(provider, readingNow, params.readQuota, stopSignal);
  if (result.stopped) return { stopped: true };
  return { stopped: false, quota: result.quota, now: readingNow };
}

/**
 * Logs a fixer quota advisory once per affected provider of new tickets assigned without the
 * terminal picker. Reuses readings already taken for the alternate suggestion when available,
 * and stops cleanly if interrupted during an advisory read. Returns true when stopped.
 */
export async function warnAssignedFixerQuotas(
  params: WarnAssignedFixerQuotasParams,
): Promise<boolean> {
  if (shouldSkipAssignedAdvisory(params)) return false;
  const stopSignal = combinedStopSignal(params.stopBeforeTicketSignal, params.signal);
  const stopped = (): boolean => params.shouldStop?.() === true || stopSignal?.aborted === true;
  const existingByProvider = new Map(
    (params.existing?.quotas ?? []).map((q) => [q.provider, q] as const),
  );
  for (const provider of params.providers) {
    if (stopped()) return true;
    if (resolveFixerSettings(params.config, provider) === undefined) continue;
    const reading = await readingForProvider(provider, existingByProvider, params, stopSignal);
    if (reading.stopped || stopped()) return true;
    const advisory = fixerAdvisoryForProvider({
      config: params.config,
      provider,
      quota: reading.quota,
      now: reading.now,
      ignoreQuota: params.ignoreQuota,
    });
    if (advisory !== undefined) params.log(formatFixerAdvisory(provider, advisory));
  }
  return false;
}
