import { describe, expect, it } from "vitest";
import { formatLocalDateTime } from "../src/core/quota.ts";
import {
  buildWatchTicketStates,
  decideWatchSkip,
  type WatchHistoryEvent,
} from "../src/core/watch.ts";

const RESET_1 = "2026-12-15T18:30:00.000Z";
const RESET_2 = "2026-12-15T23:30:00.000Z";
const BEFORE_1 = new Date("2026-12-15T17:00:00.000Z");
const AT_1 = new Date(RESET_1);
const AFTER_1 = new Date("2026-12-15T18:35:00.000Z");
const AFTER_2 = new Date("2026-12-16T00:00:00.000Z");

const check = (
  events: readonly WatchHistoryEvent[],
  now: Date,
  opts: { blob?: string | null; isMergerResume?: boolean; canRunNow?: boolean } = {},
) =>
  decideWatchSkip({
    ticketId: "f/01",
    state: buildWatchTicketStates(events).get("f/01"),
    currentBlob: opts.blob === undefined ? "blobA" : opts.blob,
    isMergerResume: opts.isMergerResume ?? false,
    now,
    ...(opts.canRunNow !== undefined ? { canRunNow: opts.canRunNow } : {}),
  });

const limitFail = (resetsAt?: string, ticketBlob = "blobA"): WatchHistoryEvent => ({
  kind: "ticket",
  ticket: "f/01",
  outcome: "failed",
  ticketBlob,
  failureKind: "limit-reached",
  ...(resetsAt !== undefined ? { resetsAt } : {}),
});

describe("decideWatchSkip: paused tickets", () => {
  it("allows a ticket with no prior record", () => {
    expect(check([], BEFORE_1)).toBeUndefined();
  });

  it("holds a paused ticket before its recorded reset time and allows it at or after reset", () => {
    const paused: WatchHistoryEvent[] = [
      {
        kind: "ticket",
        ticket: "f/01",
        outcome: "paused",
        ticketBlob: "blobA",
        resetsAt: RESET_1,
        pauseRole: "reviewer",
      },
    ];
    expect(check(paused, BEFORE_1)).toBe(
      `paused at reviewer; waiting for reset at ${formatLocalDateTime(RESET_1)}`,
    );
    expect(check(paused, AT_1)).toBeUndefined();
    expect(check(paused, AFTER_1)).toBeUndefined();
  });

  it("leaves a paused ticket with no known or invalid reset time alone until retry", () => {
    const noReset: WatchHistoryEvent = {
      kind: "ticket",
      ticket: "f/01",
      outcome: "paused",
      ticketBlob: "blobA",
      pauseRole: "reviewer",
    };
    const badReset: WatchHistoryEvent = { ...noReset, resetsAt: "not-a-timestamp" };
    const expected = "needs a human after paused (reset time unknown); run `isengard retry f/01`";

    expect(check([noReset], AFTER_2)).toBe(expected);
    expect(check([badReset], AFTER_2)).toBe(expected);
    expect(check([noReset, { kind: "retry", ticket: "f/01" }], BEFORE_1)).toBeUndefined();
  });
});

describe("decideWatchSkip: first-role limit failures", () => {
  it("retries once after reset and waits for a human if that attempt hits a limit too", () => {
    const first = limitFail(RESET_1);
    const second = limitFail(RESET_2);

    expect(check([first], BEFORE_1)).toBe(
      `limit reached; waiting for reset at ${formatLocalDateTime(RESET_1)}`,
    );
    expect(check([first], AFTER_1)).toBeUndefined();

    const human =
      "needs a human after limit reached again; change the ticket or run `isengard retry f/01`";
    expect(check([first, second], AFTER_1)).toBe(human);
    expect(check([first, second], AFTER_2)).toBe(human);
  });

  it("restarts the limit-retry count after `isengard retry` or a remote ticket change", () => {
    const afterRetry: WatchHistoryEvent[] = [
      limitFail(RESET_1),
      limitFail(RESET_2),
      { kind: "retry", ticket: "f/01" },
      limitFail(RESET_1),
    ];
    expect(buildWatchTicketStates(afterRetry).get("f/01")?.consecutiveLimitFailures).toBe(1);
    expect(check(afterRetry, AFTER_1)).toBeUndefined();

    const afterTwo = [limitFail(RESET_1), limitFail(RESET_2)];
    expect(check(afterTwo, AFTER_1, { blob: "blobB" })).toBeUndefined();

    const afterNewBlobFail = [...afterTwo, limitFail(RESET_1, "blobB")];
    expect(buildWatchTicketStates(afterNewBlobFail).get("f/01")?.consecutiveLimitFailures).toBe(1);
    expect(check(afterNewBlobFail, AFTER_1, { blob: "blobB" })).toBeUndefined();
  });

  it("leaves a limit failure without a reset time alone until retry", () => {
    expect(check([limitFail()], AFTER_2)).toBe(
      "needs a human after limit reached (reset time unknown); change the ticket or run `isengard retry f/01`",
    );
  });
});

const pausedEvent = (resetsAt?: string): WatchHistoryEvent => ({
  kind: "ticket",
  ticket: "f/01",
  outcome: "paused",
  ticketBlob: "blobA",
  pauseRole: "reviewer",
  pauseProvider: "antigravity",
  ...(resetsAt !== undefined ? { resetsAt } : {}),
});

describe("decideWatchSkip: a model can run before the reset", () => {
  it.each([
    ["paused", "a future", pausedEvent(RESET_1)],
    ["paused", "an unknown", pausedEvent()],
    ["limit-failed", "a future", limitFail(RESET_1)],
    ["limit-failed", "an unknown", limitFail()],
  ])("starts a %s ticket with %s reset only when canRunNow is true", (_, __, event) => {
    expect(check([event], BEFORE_1, { canRunNow: true })).toBeUndefined();
    expect(check([event], BEFORE_1, { canRunNow: false })).toBeTypeOf("string");
    expect(check([event], BEFORE_1)).toBeTypeOf("string");
  });

  it("still leaves a second limit failure and other failures for a human", () => {
    expect(check([limitFail(RESET_1), limitFail(RESET_2)], AFTER_2, { canRunNow: true })).toBe(
      "needs a human after limit reached again; change the ticket or run `isengard retry f/01`",
    );
    const other: WatchHistoryEvent = {
      kind: "ticket",
      ticket: "f/01",
      outcome: "failed",
      ticketBlob: "blobA",
      failureKind: "other",
    };
    expect(check([other], AFTER_2, { canRunNow: true })).toBe(
      "needs a human after failed; change the ticket or run `isengard retry f/01`",
    );
  });

  it("keeps the provider a ticket paused on", () => {
    const state = buildWatchTicketStates([pausedEvent(RESET_1)]).get("f/01");
    expect(state?.pauseProvider).toBe("antigravity");
  });
});

describe("decideWatchSkip: repeated pauses on a limit without a reset time", () => {
  const hit = (pauseRole = "reviewer", resetsAt?: string): WatchHistoryEvent => ({
    kind: "ticket",
    ticket: "f/01",
    outcome: "paused",
    ticketBlob: "blobA",
    failureKind: "limit-reached",
    pauseRole,
    pauseProvider: "antigravity",
    ...(resetsAt !== undefined ? { resetsAt } : {}),
  });
  const lowQuota = pausedEvent();
  const retried: WatchHistoryEvent = { kind: "retry", ticket: "f/01" };
  const asked: WatchHistoryEvent = {
    kind: "ticket",
    ticket: "f/01",
    outcome: "asked",
    ticketBlob: "blobA",
  };
  const human =
    "needs a human after paused on a limit again (reset time unknown); run `isengard retry f/01`";

  it("goes on early after the first such pause and waits for a human after the second", () => {
    expect(check([hit()], BEFORE_1, { canRunNow: true })).toBeUndefined();
    expect(check([hit(), hit()], BEFORE_1, { canRunNow: true })).toBe(human);
    expect(check([hit(), hit()], BEFORE_1)).toBe(human);
    expect(check([hit(), hit("reviewer", "not-a-timestamp")], AFTER_2, { canRunNow: true })).toBe(
      human,
    );
  });

  it.each([
    ["a retry", [hit(), retried, hit()]],
    ["a retry after the second", [hit(), hit(), retried, hit()]],
    ["a pause at another role", [hit("implementer"), hit()]],
    ["a low-quota pause at another role", [hit(), { ...lowQuota, pauseRole: "other" }, hit()]],
    ["another outcome", [hit(), asked, hit()]],
  ])("starts the count again after %s", (_, events) => {
    expect(check(events, BEFORE_1, { canRunNow: true })).toBeUndefined();
    expect(check([...events, hit()], BEFORE_1, { canRunNow: true })).toBe(human);
  });

  it("neither counts low-quota pauses nor lets them clear the count", () => {
    expect(check([lowQuota, lowQuota, lowQuota], BEFORE_1, { canRunNow: true })).toBeUndefined();
    expect(check([hit(), lowQuota, lowQuota], BEFORE_1, { canRunNow: true })).toBeUndefined();
    expect(check([hit(), hit(), lowQuota], BEFORE_1, { canRunNow: true })).toBeUndefined();
    expect(check([hit(), lowQuota, hit()], BEFORE_1, { canRunNow: true })).toBe(human);
  });

  it("lets a pause with a known reset time go on early or after the reset, however often", () => {
    const known = hit("reviewer", RESET_1);
    expect(check([known, known, known], BEFORE_1, { canRunNow: true })).toBeUndefined();
    expect(check([known, known, known], BEFORE_1)).toMatch(/^paused at reviewer; waiting for/);
    expect(check([known, known, known], AFTER_1)).toBeUndefined();
  });
});

describe("decideWatchSkip: other outcomes", () => {
  it.each(["went-silent", "did-not-start", "stopped", "other", undefined] as const)(
    "waits for a human after a non-limit failure (%s)",
    (failureKind) => {
      const event: WatchHistoryEvent = {
        kind: "ticket",
        ticket: "f/01",
        outcome: "failed",
        ticketBlob: "blobA",
        ...(failureKind !== undefined ? { failureKind } : {}),
      };
      expect(check([event], AFTER_2)).toBe(
        "needs a human after failed; change the ticket or run `isengard retry f/01`",
      );
    },
  );

  it.each(["no-commits", "blocked", "check-failed"] as const)(
    "waits for a human after %s and lifts on remote ticket change or retry",
    (outcome) => {
      const event: WatchHistoryEvent = {
        kind: "ticket",
        ticket: "f/01",
        outcome,
        ticketBlob: "blobA",
      };
      expect(check([event], AFTER_2)).toBe(
        `needs a human after ${outcome}; change the ticket or run \`isengard retry f/01\``,
      );
      expect(check([event], AFTER_2, { blob: "blobB" })).toBeUndefined();
      expect(check([event, { kind: "retry", ticket: "f/01" }], AFTER_2)).toBeUndefined();
    },
  );

  it("waits for a human after a failed merger resume, and ignores other not-merged outcomes", () => {
    const event: WatchHistoryEvent = {
      kind: "ticket",
      ticket: "f/01",
      outcome: "not-merged",
      ticketBlob: "blobA",
    };
    expect(check([event], AFTER_2, { isMergerResume: true })).toBe(
      "needs a human after not-merged; change the ticket or run `isengard retry f/01`",
    );
    expect(check([event], AFTER_2, { isMergerResume: false })).toBeUndefined();
  });
});
