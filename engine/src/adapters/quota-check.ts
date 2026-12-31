import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  checkQuota,
  chooseModel,
  type HitLimit,
  type ModelChoiceResult,
  type QuotaCheckResult,
} from "../core/quota.ts";
import { readProviderQuota } from "../quota.ts";
import { RECORDS_DIR, RECORDS_FILE } from "../records.ts";
import type { QuotaReader } from "./run-failure.ts";

export interface QuotaCheckParams {
  readonly cwd: string;
  readonly provider: string;
  readonly model: string | null;
  readonly minQuotaPercent: number;
  readonly ignoreQuota?: boolean;
  readonly now: Date;
  readonly currentSession?: string;
  readonly readQuota?: QuotaReader;
  readonly signal?: AbortSignal | undefined;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function parseJsonRecord(line: string): Record<string, unknown> | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return undefined;
  }
  return isRecord(parsed) ? parsed : undefined;
}

const stringOrNull = (v: unknown): string | null => (typeof v === "string" ? v : null);

function parseHitLimit(line: string): HitLimit | undefined {
  const parsed = parseJsonRecord(line);
  if (parsed?.kind !== "run" || parsed.outcome !== "failed") return undefined;
  const failure = isRecord(parsed.failure) ? parsed.failure : undefined;
  if (failure?.kind !== "limit-reached") return undefined;
  const provider = stringOrNull(parsed.provider);
  const hitAt = stringOrNull(parsed.endedAt);
  const session = stringOrNull(parsed.session);
  if (!provider || !hitAt || !session) return undefined;
  const limit = stringOrNull(failure.limit);
  return {
    provider,
    model: stringOrNull(parsed.model),
    ...(limit !== null ? { limit } : {}),
    resetsAt: stringOrNull(failure.resetsAt),
    hitAt,
    session,
  };
}

/** Reads every `limit-reached` failed run record in the project's run log. Unreadable lines are ignored. */
export function readLimitHits(projectDir: string): HitLimit[] {
  let text: string;
  try {
    text = readFileSync(join(projectDir, RECORDS_DIR, RECORDS_FILE), "utf8");
  } catch {
    return [];
  }
  const hits: HitLimit[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const hit = parseHitLimit(line);
    if (hit) hits.push(hit);
  }
  return hits;
}

export interface ModelChoiceParams {
  readonly cwd: string;
  readonly provider: string;
  readonly model: string;
  readonly secondModel?: string | undefined;
  readonly minQuotaPercent: number;
  readonly ignoreQuota?: boolean | undefined;
  readonly now: Date;
  readonly currentSession?: string | undefined;
  readonly readQuota?: QuotaReader | undefined;
  readonly signal?: AbortSignal | undefined;
}

/**
 * Checks whether the provider has enough quota left for a role's model before starting a run.
 * Does not read the quota when `--ignore-quota` is set or `minQuotaPercent` is 0.
 */
export async function checkQuotaBeforeRun(params: QuotaCheckParams): Promise<QuotaCheckResult> {
  if (params.ignoreQuota === true || params.minQuotaPercent <= 0) return { ok: true };
  const quota = await (params.readQuota ?? readProviderQuota)(
    params.provider,
    params.now,
    params.signal,
  );
  const hitLimits = readLimitHits(params.cwd);
  return checkQuota({
    provider: params.provider,
    model: params.model,
    minQuotaPercent: params.minQuotaPercent,
    now: params.now,
    quota,
    hitLimits,
    ...(params.currentSession !== undefined ? { currentSession: params.currentSession } : {}),
  });
}

/**
 * Chooses the model for a role before starting a run, delegating to `chooseModel`.
 * Does not read the quota when `--ignore-quota` is set or `minQuotaPercent` is 0.
 */
export async function chooseModelBeforeRun(params: ModelChoiceParams): Promise<ModelChoiceResult> {
  if (params.ignoreQuota === true || params.minQuotaPercent <= 0) {
    return { ok: true, model: params.model };
  }
  const quota = await (params.readQuota ?? readProviderQuota)(
    params.provider,
    params.now,
    params.signal,
  );
  const hitLimits = readLimitHits(params.cwd);
  return chooseModel({
    provider: params.provider,
    model: params.model,
    secondModel: params.secondModel,
    minQuotaPercent: params.minQuotaPercent,
    now: params.now,
    quota,
    hitLimits,
    currentSession: params.currentSession,
  });
}
