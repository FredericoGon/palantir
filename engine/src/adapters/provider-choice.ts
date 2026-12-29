import type { Terminal } from "../choice.ts";
import { readQuotas, type ProviderQuota, type QuotaReport } from "../quota.ts";
import type { ProviderName } from "../roles.ts";
import type { QuotaReader } from "./run-failure.ts";

export interface StoppableChoiceOptions {
  readonly terminal?: Terminal | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly shouldStop?: (() => boolean) | undefined;
}

/** Reads quotas for the provider question, using the test reader when one is supplied. */
export async function readChoiceQuotas(
  providers: readonly ProviderName[],
  now: Date,
  readQuota?: QuotaReader,
  signal?: AbortSignal,
): Promise<QuotaReport> {
  if (!readQuota) return readQuotas(providers, now, signal);
  const quotas: ProviderQuota[] = [];
  for (const provider of providers) {
    if (signal?.aborted) break;
    quotas.push(
      (await readQuota(provider, now)) ?? { provider, limits: [], unknown: "no quota reading" },
    );
  }
  return { schemaVersion: 1, quotas };
}

/**
 * Runs a terminal provider choice so Ctrl-C or `isengard stop` ends it with `undefined` and closes the terminal.
 * When there is no terminal or the caller brings its own `signal` or `shouldStop`, runs `work` with the caller's signal.
 */
export async function runStoppableChoice<T>(
  options: StoppableChoiceOptions,
  work: (signal?: AbortSignal) => Promise<T>,
): Promise<T | undefined> {
  const { terminal } = options;
  if (!terminal || options.signal !== undefined || options.shouldStop !== undefined) {
    return work(options.signal);
  }
  const abort = new AbortController();
  let onSigint: (() => void) | undefined;
  const stopped = new Promise<undefined>((resolve) => {
    onSigint = () => {
      abort.abort();
      resolve(undefined);
    };
    process.on("SIGINT", onSigint);
  });
  const pending = work(abort.signal);
  // Suppress an unhandled rejection if `terminal.close()` aborts `ask()` after SIGINT.
  pending.catch(() => undefined);
  try {
    return await Promise.race([pending, stopped]);
  } finally {
    if (onSigint) process.off("SIGINT", onSigint);
    terminal.close?.();
  }
}
