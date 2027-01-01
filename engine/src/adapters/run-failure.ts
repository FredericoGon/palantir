import type { AgentProvider } from "@ai-hero/sandcastle";
import {
  applyQuotaReset,
  classifyFailure,
  parseRateLimitEventLine,
  type RateLimitEventInfo,
  type RunFailure,
} from "../core/failure.ts";
import { readProviderQuota, type ProviderQuota } from "../quota.ts";

export interface FailureSignals {
  readonly streamError: string | undefined;
  readonly agentOutputs: readonly string[];
  readonly lastRateLimitEvent: RateLimitEventInfo | undefined;
}

export type QuotaReader = (
  provider: string,
  now: Date,
) => ProviderQuota | undefined | Promise<ProviderQuota | undefined>;

/**
 * Wraps an agent's stream parser to capture failure signals during a run: structured provider errors,
 * Claude Code's last limit event, and text written by the agent itself (which must never be
 * mistaken for a provider limit message).
 */
export function withFailureSignals(agent: AgentProvider): {
  agent: AgentProvider;
  signals: () => FailureSignals;
} {
  let streamError: string | undefined;
  let lastRateLimitEvent: RateLimitEventInfo | undefined;
  const agentOutputs: string[] = [];
  const wrapped: AgentProvider = {
    ...agent,
    parseStreamLine: (line) => {
      const limitEvent = parseRateLimitEventLine(line);
      if (limitEvent) lastRateLimitEvent = limitEvent;
      const events = agent.parseStreamLine(line);
      for (const event of events) {
        if (event.type === "error") streamError = event.message;
        else if (event.type === "text") agentOutputs.push(event.text);
        else if (event.type === "result") agentOutputs.push(event.result);
      }
      return events;
    },
  };
  return {
    agent: wrapped,
    signals: () => ({ streamError, agentOutputs, lastRateLimitEvent }),
  };
}

function errorDetails(error: unknown): { message: string; name?: string } {
  if (error instanceof Error) {
    return {
      message: error.message || error.name || "Unknown error",
      ...(error.name ? { name: error.name } : {}),
    };
  }
  return { message: typeof error === "string" && error !== "" ? error : "Unknown error" };
}

function buildFailureInput(params: {
  readonly error: unknown;
  readonly provider: string | null;
  readonly model?: string | null;
  readonly aborted: boolean;
  readonly started: boolean;
  readonly endedAt: Date;
  readonly signals?: FailureSignals;
}) {
  const { message, name } = errorDetails(params.error);
  const s = params.signals;
  return {
    provider: params.provider,
    ...(params.model !== undefined ? { model: params.model } : {}),
    errorMessage: message,
    ...(name !== undefined ? { errorName: name } : {}),
    aborted: params.aborted,
    started: params.started,
    endedAt: params.endedAt,
    ...(s?.streamError !== undefined ? { streamError: s.streamError } : {}),
    ...(s && s.agentOutputs.length > 0 ? { agentOutputs: s.agentOutputs } : {}),
    ...(s?.lastRateLimitEvent !== undefined ? { lastRateLimitEvent: s.lastRateLimitEvent } : {}),
  };
}

/**
 * Classifies a caught run error and, only when it is `limit-reached` without a reset time, reads
 * the provider's quota to fill in the reset time when known.
 */
export async function resolveRunFailure(params: {
  readonly error: unknown;
  readonly provider: string | null;
  readonly model?: string | null;
  readonly aborted: boolean;
  readonly started: boolean;
  readonly endedAt: Date;
  readonly signals?: FailureSignals;
  readonly readQuota?: QuotaReader;
  readonly skipQuota?: boolean;
}): Promise<RunFailure> {
  const initial = classifyFailure(buildFailureInput(params));
  if (
    initial.kind !== "limit-reached" ||
    initial.resetsAt !== undefined ||
    !params.provider ||
    params.skipQuota === true
  ) {
    return initial;
  }
  const quota = await (params.readQuota ?? readProviderQuota)(params.provider, params.endedAt);
  if (!quota || quota.limits.length === 0) return initial;
  return applyQuotaReset(initial, {
    provider: params.provider,
    ...(params.model !== undefined ? { model: params.model } : {}),
    endedAt: params.endedAt,
    quotaLimits: quota.limits,
  });
}
