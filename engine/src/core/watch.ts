import type { FailureKind } from "./failure.ts";
import { formatLocalDateTime } from "./quota.ts";

/** One record from a project's run log relevant to a watch's skip and retry decisions. */
export type WatchHistoryEvent =
  | {
      readonly kind: "ticket";
      readonly ticket: string;
      readonly outcome: string;
      readonly ticketBlob: string | null;
      readonly failureKind?: FailureKind;
      /** ISO timestamp when the limit resets, when known. */
      readonly resetsAt?: string;
      /** The role a paused ticket continues from, when outcome is `paused`. */
      readonly pauseRole?: string;
      /** The provider a paused ticket continues on; absent on older records. */
      readonly pauseProvider?: string;
    }
  | {
      readonly kind: "retry";
      readonly ticket: string;
    };

/** What the watch knows about a ticket's latest attempt, derived solely from records. */
export interface WatchTicketState {
  readonly outcome: string;
  readonly ticketBlob: string | null;
  readonly retried: boolean;
  readonly failureKind?: FailureKind;
  readonly resetsAt?: string;
  readonly pauseRole?: string;
  readonly pauseProvider?: string;
  /** Consecutive `failed` (`limit-reached`) attempts on the same ticket blob since the last retry or other outcome. */
  readonly consecutiveLimitFailures: number;
  /**
   * Pauses at this role because a run hit a limit without a known reset time, since the last retry, pause at another
   * role or other outcome. Pauses for low quota or with a known reset time neither add to it nor clear it.
   */
  readonly unknownResetPauses: number;
}

export interface WatchSkipInput {
  readonly ticketId: string;
  readonly state: WatchTicketState | undefined;
  readonly currentBlob: string | null;
  readonly isMergerResume: boolean;
  readonly now: Date;
  /** True when a model of the ticket's next role has enough quota now, so a limit's reset need not be awaited. */
  readonly canRunNow?: boolean;
}

const HUMAN_OUTCOMES = new Set(["failed", "no-commits", "blocked", "check-failed"]);

function parseResetMs(resetsAt: string | undefined): number | null {
  if (resetsAt === undefined) return null;
  const ms = Date.parse(resetsAt);
  return Number.isNaN(ms) ? null : ms;
}

type TicketHistoryEvent = Extract<WatchHistoryEvent, { readonly kind: "ticket" }>;

/** Whether a ticket paused because a run hit a limit with no known reset time, rather than for low quota. */
function pausedOnUnknownReset(
  attempt: Pick<TicketHistoryEvent, "outcome" | "failureKind" | "resetsAt">,
): boolean {
  return (
    attempt.outcome === "paused" &&
    attempt.failureKind === "limit-reached" &&
    parseResetMs(attempt.resetsAt) === null
  );
}

function nextUnknownResetPauses(
  prev: WatchTicketState | undefined,
  event: TicketHistoryEvent,
): number {
  if (event.outcome !== "paused") return 0;
  const earlier = prev?.pauseRole === event.pauseRole ? (prev?.unknownResetPauses ?? 0) : 0;
  return pausedOnUnknownReset(event) ? earlier + 1 : earlier;
}

function nextLimitFailureCount(
  prev: WatchTicketState | undefined,
  event: TicketHistoryEvent,
): number {
  if (event.outcome !== "failed" || event.failureKind !== "limit-reached") return 0;
  const continuesStreak =
    prev !== undefined &&
    !prev.retried &&
    prev.consecutiveLimitFailures > 0 &&
    prev.ticketBlob === event.ticketBlob;
  return continuesStreak ? prev.consecutiveLimitFailures + 1 : 1;
}

function nextTicketState(
  prev: WatchTicketState | undefined,
  event: TicketHistoryEvent,
): WatchTicketState {
  return {
    outcome: event.outcome,
    ticketBlob: event.ticketBlob,
    retried: false,
    ...(event.failureKind !== undefined ? { failureKind: event.failureKind } : {}),
    ...(event.resetsAt !== undefined ? { resetsAt: event.resetsAt } : {}),
    ...(event.pauseRole !== undefined ? { pauseRole: event.pauseRole } : {}),
    ...(event.pauseProvider !== undefined ? { pauseProvider: event.pauseProvider } : {}),
    consecutiveLimitFailures: nextLimitFailureCount(prev, event),
    unknownResetPauses: nextUnknownResetPauses(prev, event),
  };
}

/**
 * Reduces a project's ticket and retry records (in file order) to each ticket's watch state.
 * A `retry` record restarts both limit counts; a change in `ticketBlob` restarts the consecutive limit-failure count.
 */
export function buildWatchTicketStates(
  events: readonly WatchHistoryEvent[],
): Map<string, WatchTicketState> {
  const states = new Map<string, WatchTicketState>();
  for (const event of events) {
    const prev = states.get(event.ticket);
    if (event.kind === "retry") {
      if (prev) {
        states.set(event.ticket, {
          ...prev,
          retried: true,
          consecutiveLimitFailures: 0,
          unknownResetPauses: 0,
        });
      }
      continue;
    }
    states.set(event.ticket, nextTicketState(prev, event));
  }
  return states;
}

/** Whether a ticket's latest pause repeats a limit hit with no known reset time, so that only a human restarts it. */
function pausedAgainOnUnknownReset(state: WatchTicketState): boolean {
  return pausedOnUnknownReset(state) && state.unknownResetPauses > 1;
}

/** Whether a ticket waits for a limit's reset and may go on earlier when a model has enough quota. */
export function waitsForLimitReset(state: WatchTicketState): boolean {
  if (state.retried) return false;
  if (state.outcome === "paused") return !pausedAgainOnUnknownReset(state);
  return (
    state.outcome === "failed" &&
    state.failureKind === "limit-reached" &&
    state.consecutiveLimitFailures === 1
  );
}

function skipForPaused(
  ticketId: string,
  state: WatchTicketState,
  nowMs: number,
): string | undefined {
  if (pausedAgainOnUnknownReset(state)) {
    return `needs a human after paused on a limit again (reset time unknown); run \`isengard retry ${ticketId}\``;
  }
  const resetMs = parseResetMs(state.resetsAt);
  if (resetMs === null || state.resetsAt === undefined) {
    return `needs a human after paused (reset time unknown); run \`isengard retry ${ticketId}\``;
  }
  if (nowMs < resetMs) {
    const label = state.pauseRole ? `paused at ${state.pauseRole}` : "paused";
    return `${label}; waiting for reset at ${formatLocalDateTime(state.resetsAt)}`;
  }
  return undefined;
}

function skipForLimitFailure(
  ticketId: string,
  state: WatchTicketState,
  currentBlob: string | null,
  nowMs: number,
): string | undefined {
  if (currentBlob !== state.ticketBlob) return undefined;
  if (state.consecutiveLimitFailures > 1) {
    return `needs a human after limit reached again; change the ticket or run \`isengard retry ${ticketId}\``;
  }
  const resetMs = parseResetMs(state.resetsAt);
  if (resetMs === null || state.resetsAt === undefined) {
    return `needs a human after limit reached (reset time unknown); change the ticket or run \`isengard retry ${ticketId}\``;
  }
  if (nowMs < resetMs) {
    return `limit reached; waiting for reset at ${formatLocalDateTime(state.resetsAt)}`;
  }
  return undefined;
}

/**
 * Decides whether a watch should leave a ready ticket alone, and returns the reason naming
 * what it waits for (a reset time or a human), or undefined when the watch may start it.
 */
export function decideWatchSkip(input: WatchSkipInput): string | undefined {
  const { ticketId, state, currentBlob, isMergerResume, now } = input;
  if (!state || state.retried) return undefined;
  if (input.canRunNow === true && waitsForLimitReset(state)) return undefined;
  const nowMs = now.getTime();
  if (state.outcome === "paused") {
    return skipForPaused(ticketId, state, nowMs);
  }
  if (state.outcome === "failed" && state.failureKind === "limit-reached") {
    return skipForLimitFailure(ticketId, state, currentBlob, nowMs);
  }
  const failedResume = state.outcome === "not-merged" && isMergerResume;
  if (!failedResume && !HUMAN_OUTCOMES.has(state.outcome)) return undefined;
  if (currentBlob !== state.ticketBlob) return undefined;
  return `needs a human after ${state.outcome}; change the ticket or run \`isengard retry ${ticketId}\``;
}
