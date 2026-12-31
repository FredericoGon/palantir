import { describe, expect, it } from "vitest";
import type { CheckRecord } from "../src/core/check.ts";
import {
  RECENT_WINDOW,
  combineFeatureEstimates,
  estimateTicket,
  failureRate,
  reviewerCorrectionSize,
  reworkRate,
  sessionTicketKey,
  type ComparableHistoryTarget,
  type EstimateRange,
  type EstimateRecord,
  type EstimateRunRecord,
  type EstimateTarget,
  type EstimateTicketRecord,
  type FeatureEstimateRanges,
  type FeatureTicketEstimateInput,
} from "../src/core/estimate.ts";

const PASSING_CHECK: CheckRecord = {
  outcome: "passed",
  attempts: [
    {
      commands: [{ command: "npm run check", exitCode: 0, timedOut: false, durationMs: 12_000 }],
    },
  ],
};

const BASE_TIME_MS = Date.parse("2026-11-10T08:00:00.000Z");
const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

const DEFAULT_COHORT: ComparableHistoryTarget = {
  provider: "codex",
  model: "gpt-6.2-sol",
  hasCheck: true,
};

const DEFAULT_TARGET: EstimateTarget = {
  ...DEFAULT_COHORT,
  size: { label: "medium", estimatedLines: 300 },
};

interface RiskTicketSpec {
  readonly index: number;
  readonly outcome: string;
  readonly failureKind?: string | undefined;
  readonly failureWithoutKind?: boolean | undefined;
  readonly reviewerOutcomes?: readonly string[] | undefined;
  readonly changedLines?: number | undefined;
  readonly startedBy?: string | undefined;
  readonly provider?: string | null | undefined;
  readonly model?: string | null | undefined;
  readonly hasCheck?: boolean | undefined;
  readonly includeImplementer?: boolean | undefined;
  readonly durationMin?: number | undefined;
}

function resolveSpecFailure(
  spec: RiskTicketSpec,
): { readonly kind?: string | undefined } | undefined {
  if (spec.failureWithoutKind) return {};
  return spec.failureKind !== undefined ? { kind: spec.failureKind } : undefined;
}

function makeRunsForSpec(
  spec: RiskTicketSpec,
  session: string,
  ticket: string,
): EstimateRunRecord[] {
  const provider = spec.provider === undefined ? "codex" : spec.provider;
  const model = spec.model === undefined ? "gpt-6.2-sol" : spec.model;
  const runs: EstimateRunRecord[] = [];
  if (spec.includeImplementer !== false) {
    runs.push({
      kind: "run",
      session,
      ticket,
      role: "implementer",
      provider,
      model,
      outcome: "committed",
      tokens: { input: 50_000, output: 10_000, cacheRead: 1_000_000, cacheWrite: 20_000 },
    });
  }
  for (const reviewerOutcome of spec.reviewerOutcomes ?? []) {
    runs.push({
      kind: "run",
      session,
      ticket,
      role: "reviewer",
      provider,
      model,
      outcome: reviewerOutcome,
      tokens: { input: 20_000, output: 3_000, cacheRead: 300_000, cacheWrite: 0 },
    });
  }
  return runs;
}

function makeTicketWithRuns(spec: RiskTicketSpec): EstimateRecord[] {
  const num = String(spec.index).padStart(3, "0");
  const session = `2026-11-10T${num}`;
  const ticket = `feature-r/${num}`;
  const startMs = BASE_TIME_MS + spec.index * HOUR_MS;
  const endMs = startMs + (spec.durationMin ?? 15) * MINUTE_MS;
  const startedBy = spec.startedBy === "legacy" ? undefined : (spec.startedBy ?? "run");
  const failure = resolveSpecFailure(spec);

  const ticketRecord: EstimateTicketRecord = {
    kind: "ticket",
    session,
    ticket,
    ...(startedBy !== undefined ? { startedBy } : {}),
    startedAt: new Date(startMs).toISOString(),
    endedAt: new Date(endMs).toISOString(),
    outcome: spec.outcome,
    ...(spec.hasCheck !== false ? { check: PASSING_CHECK } : {}),
    ...(spec.changedLines !== undefined ? { changedLines: spec.changedLines } : {}),
    ...(failure !== undefined ? { failure } : {}),
  };

  return [...makeRunsForSpec(spec, session, ticket), ticketRecord];
}

function buildRecords(specs: readonly RiskTicketSpec[]): EstimateRecord[] {
  return specs.flatMap((spec) => makeTicketWithRuns(spec));
}

function makeEstimateRanges(
  durationMin: EstimateRange,
  outputTokens: EstimateRange | null = { low: 8_000, median: 10_000, high: 14_000 },
  totalTokens: EstimateRange | null = { low: 800_000, median: 1_000_000, high: 1_500_000 },
): FeatureEstimateRanges {
  return { durationMin, outputTokens, totalTokens };
}

describe("failureRate: inclusions and exclusions", () => {
  it("counts every failure outcome and excludes paused, asked and environment failure kinds", () => {
    const specs: RiskTicketSpec[] = [
      // Included successes (denominator only): 2
      { index: 1, outcome: "done" },
      { index: 2, outcome: "ready-for-human" },
      // Included failures (numerator and denominator): 7
      { index: 3, outcome: "failed" },
      { index: 4, outcome: "failed", failureKind: "went-silent" },
      { index: 5, outcome: "failed", failureKind: "other" },
      { index: 6, outcome: "failed", failureWithoutKind: true },
      { index: 7, outcome: "check-failed" },
      { index: 8, outcome: "blocked" },
      { index: 9, outcome: "no-commits" },
      // Excluded from both numerator and denominator: 6
      { index: 10, outcome: "paused" },
      { index: 11, outcome: "paused", failureKind: "limit-reached" },
      { index: 12, outcome: "asked" },
      { index: 13, outcome: "failed", failureKind: "limit-reached" },
      { index: 14, outcome: "failed", failureKind: "did-not-start" },
      { index: 15, outcome: "failed", failureKind: "stopped" },
      // Non-comparable records (excluded by cohort selection)
      { index: 16, outcome: "failed", startedBy: "plan" },
      { index: 17, outcome: "failed", startedBy: "merge" },
      { index: 18, outcome: "failed", startedBy: "fix" },
      { index: 19, outcome: "failed", hasCheck: false },
      { index: 20, outcome: "failed", provider: "claude-code" },
      { index: 21, outcome: "failed", model: "other-model" },
      { index: 22, outcome: "failed", includeImplementer: false },
    ];

    // 7 failures out of 9 eligible (2 finished + 7 failures).
    expect(failureRate(buildRecords(specs), DEFAULT_COHORT)).toBeCloseTo(7 / 9, 10);
  });

  it("includes watch, answer and legacy pipelines and returns 0 or 1 at the extremes", () => {
    const allDone = buildRecords([
      { index: 1, outcome: "done", startedBy: "run" },
      { index: 2, outcome: "done", startedBy: "watch" },
      { index: 3, outcome: "ready-for-human", startedBy: "answer" },
      { index: 4, outcome: "done", startedBy: "legacy" },
      { index: 5, outcome: "done", startedBy: "run" },
    ]);
    expect(failureRate(allDone, DEFAULT_COHORT)).toBe(0);

    const allFailed = buildRecords([
      { index: 1, outcome: "failed", failureKind: "other" },
      { index: 2, outcome: "check-failed" },
      { index: 3, outcome: "blocked" },
      { index: 4, outcome: "no-commits" },
      { index: 5, outcome: "failed", failureKind: "went-silent" },
    ]);
    expect(failureRate(allFailed, DEFAULT_COHORT)).toBe(1);
  });
});

describe("failureRate: denominator threshold and recent window", () => {
  it("returns null when target has no provider or fewer than five eligible samples remain", () => {
    const records = buildRecords([
      { index: 1, outcome: "done" },
      { index: 2, outcome: "done" },
      { index: 3, outcome: "failed", failureKind: "other" },
      { index: 4, outcome: "check-failed" },
      // These 5 are excluded and must not push the denominator to 5:
      { index: 5, outcome: "paused" },
      { index: 6, outcome: "asked" },
      { index: 7, outcome: "failed", failureKind: "limit-reached" },
      { index: 8, outcome: "failed", failureKind: "did-not-start" },
      { index: 9, outcome: "failed", failureKind: "stopped" },
    ]);

    expect(failureRate(records, DEFAULT_COHORT)).toBeNull();
    expect(failureRate(records, { ...DEFAULT_COHORT, provider: null })).toBeNull();
  });

  it("caps to the same recent 50-record cohort before applying exclusions", () => {
    const oldFailures = Array.from({ length: 10 }, (_, i) => ({
      index: i + 1,
      outcome: "failed",
      failureKind: "other",
    }));
    const recentPaused = Array.from({ length: 10 }, (_, i) => ({
      index: i + 11,
      outcome: "paused",
    }));
    const recentDone = Array.from({ length: 35 }, (_, i) => ({
      index: i + 21,
      outcome: "done",
    }));
    const recentFailed = Array.from({ length: 5 }, (_, i) => ({
      index: i + 56,
      outcome: "check-failed",
    }));
    const records = buildRecords([...oldFailures, ...recentPaused, ...recentDone, ...recentFailed]);

    // Recent 50 holds 10 paused (excluded) + 35 done + 5 check-failed => 5 / 40.
    expect(RECENT_WINDOW).toBe(50);
    expect(failureRate(records, DEFAULT_COHORT)).toBeCloseTo(5 / 40, 10);
  });
});

describe("reworkRate: reviewer run pairing and eligibility", () => {
  it("counts each finished ticket with a Reviewer run once even with multiple Reviewer runs", () => {
    const records = buildRecords([
      // Multiple committed reviewer runs on one ticket -> counts as 1 reworked, 1 eligible.
      {
        index: 1,
        outcome: "done",
        reviewerOutcomes: ["committed", "committed"],
        changedLines: 200,
      },
      // One no-commits and one committed reviewer run -> counts as 1 reworked, 1 eligible.
      {
        index: 2,
        outcome: "ready-for-human",
        reviewerOutcomes: ["no-commits", "committed"],
        changedLines: 250,
      },
      // Asked then no-commits reviewer runs -> counts as 0 reworked, 1 eligible.
      { index: 3, outcome: "done", reviewerOutcomes: ["asked", "no-commits"], changedLines: 300 },
      // Single no-commits reviewer run -> 0 reworked, 1 eligible.
      { index: 4, outcome: "done", reviewerOutcomes: ["no-commits"], changedLines: 350 },
      // Single no-commits reviewer run -> 0 reworked, 1 eligible.
      { index: 5, outcome: "done", reviewerOutcomes: ["no-commits"], changedLines: 400 },
      // Finished ticket without any reviewer run -> excluded.
      { index: 6, outcome: "done", reviewerOutcomes: [], changedLines: 220 },
      // Unsuccessful tickets with committed reviewer runs -> excluded.
      { index: 7, outcome: "failed", reviewerOutcomes: ["committed"], changedLines: 240 },
      { index: 8, outcome: "check-failed", reviewerOutcomes: ["committed"], changedLines: 260 },
      { index: 9, outcome: "paused", reviewerOutcomes: ["committed"], changedLines: 280 },
    ]);

    expect(reworkRate(records, DEFAULT_TARGET)).toBeCloseTo(2 / 5, 10);
  });

  it("returns null when target has no provider or fewer than five eligible tickets exist", () => {
    const records = buildRecords([
      { index: 1, outcome: "done", reviewerOutcomes: ["committed"], changedLines: 200 },
      { index: 2, outcome: "done", reviewerOutcomes: ["no-commits"], changedLines: 220 },
      { index: 3, outcome: "done", reviewerOutcomes: ["no-commits"], changedLines: 240 },
      { index: 4, outcome: "done", reviewerOutcomes: ["committed"], changedLines: 260 },
      // Finished without reviewer and failed with reviewer do not count toward the 5 needed:
      { index: 5, outcome: "done", reviewerOutcomes: [], changedLines: 280 },
      { index: 6, outcome: "check-failed", reviewerOutcomes: ["committed"], changedLines: 300 },
    ]);

    expect(reworkRate(records, DEFAULT_TARGET)).toBeNull();
    expect(reworkRate(records, { ...DEFAULT_TARGET, provider: null })).toBeNull();
  });
});

describe("reworkRate: bucket scoping and fallback", () => {
  it("scopes to small (<=150), medium (151-500) or large (>500) when >=5 eligible samples exist", () => {
    const records = buildRecords([
      // Small bucket (<=150, including 0 and boundary 150): 5 samples, 1 reworked -> 0.2
      { index: 1, outcome: "done", reviewerOutcomes: ["committed"], changedLines: 0 },
      { index: 2, outcome: "done", reviewerOutcomes: ["no-commits"], changedLines: 40 },
      { index: 3, outcome: "done", reviewerOutcomes: ["no-commits"], changedLines: 90 },
      { index: 4, outcome: "done", reviewerOutcomes: ["no-commits"], changedLines: 120 },
      { index: 5, outcome: "done", reviewerOutcomes: ["no-commits"], changedLines: 150 },
      // Medium bucket (151-500, including boundaries 151 and 500): 5 samples, 3 reworked -> 0.6
      { index: 6, outcome: "done", reviewerOutcomes: ["committed"], changedLines: 151 },
      { index: 7, outcome: "done", reviewerOutcomes: ["committed"], changedLines: 220 },
      { index: 8, outcome: "done", reviewerOutcomes: ["committed"], changedLines: 350 },
      { index: 9, outcome: "done", reviewerOutcomes: ["no-commits"], changedLines: 420 },
      { index: 10, outcome: "done", reviewerOutcomes: ["no-commits"], changedLines: 500 },
      // Large bucket (>500, starting at 501): 4 samples, 4 reworked -> falls back to model (8/14)
      { index: 11, outcome: "done", reviewerOutcomes: ["committed"], changedLines: 501 },
      { index: 12, outcome: "done", reviewerOutcomes: ["committed"], changedLines: 700 },
      { index: 13, outcome: "done", reviewerOutcomes: ["committed"], changedLines: 900 },
      { index: 14, outcome: "done", reviewerOutcomes: ["committed"], changedLines: 1_200 },
      // Extra large ticket with no reviewer run must NOT push large bucket to 5:
      { index: 15, outcome: "done", reviewerOutcomes: [], changedLines: 800 },
    ]);

    expect(
      reworkRate(records, { ...DEFAULT_COHORT, size: { label: "small", estimatedLines: 80 } }),
    ).toBeCloseTo(1 / 5, 10);
    expect(
      reworkRate(records, { ...DEFAULT_COHORT, size: { label: "medium", estimatedLines: null } }),
    ).toBeCloseTo(3 / 5, 10);
    // Mismatched label/lines still scopes by the T-shirt label.
    expect(
      reworkRate(records, { ...DEFAULT_COHORT, size: { label: "small", estimatedLines: 300 } }),
    ).toBeCloseTo(1 / 5, 10);
    // Large bucket has only 4 eligible samples -> falls back to entire eligible model cohort (8/14).
    expect(
      reworkRate(records, { ...DEFAULT_COHORT, size: { label: "large", estimatedLines: 700 } }),
    ).toBeCloseTo(8 / 14, 10);
    // No size -> uses entire eligible model cohort (8/14).
    expect(reworkRate(records, { ...DEFAULT_COHORT, size: null })).toBeCloseTo(8 / 14, 10);
  });

  it("uses backfilled measuredLines when saved changedLines is absent and prefers saved values", () => {
    const records = buildRecords([
      // 5 small tickets where 3 rely on measuredLines and 1 has saved 0 overriding a large backfill.
      { index: 1, outcome: "done", reviewerOutcomes: ["committed"], changedLines: 0 },
      { index: 2, outcome: "done", reviewerOutcomes: ["committed"], changedLines: 100 },
      { index: 3, outcome: "done", reviewerOutcomes: ["committed"] },
      { index: 4, outcome: "done", reviewerOutcomes: ["committed"] },
      { index: 5, outcome: "done", reviewerOutcomes: ["no-commits"] },
      // 2 medium tickets without rework so model-wide rate (4/7) differs from small bucket (4/5).
      { index: 6, outcome: "done", reviewerOutcomes: ["no-commits"], changedLines: 300 },
      { index: 7, outcome: "done", reviewerOutcomes: ["no-commits"], changedLines: 350 },
    ]);

    const measured = new Map<string, number>([
      [sessionTicketKey("2026-11-10T001", "feature-r/001"), 900],
      [sessionTicketKey("2026-11-10T003", "feature-r/003"), 50],
      [sessionTicketKey("2026-11-10T004", "feature-r/004"), 120],
      [sessionTicketKey("2026-11-10T005", "feature-r/005"), 150],
    ]);

    const smallTarget: EstimateTarget = {
      ...DEFAULT_COHORT,
      size: { label: "small", estimatedLines: 90 },
    };
    // Without measuredLines, only 2 small samples are known -> falls back to model cohort (4/7).
    expect(reworkRate(records, smallTarget)).toBeCloseTo(4 / 7, 10);
    // With measuredLines, 5 small samples are known (saved 0 wins over 900) -> small bucket (4/5).
    expect(reworkRate(records, smallTarget, measured)).toBeCloseTo(4 / 5, 10);
  });
});

describe("combineFeatureEstimates: quadrature and low floor", () => {
  it("combines medians linearly and low/high deviations separately in quadrature", () => {
    const tickets: FeatureTicketEstimateInput[] = [
      {
        state: "ready",
        estimate: makeEstimateRanges(
          { low: 7, median: 10, high: 16 }, // lowDev=3, highDev=6
          { low: 7_000, median: 10_000, high: 16_000 }, // lowDev=3k, highDev=6k
          { low: 700_000, median: 1_000_000, high: 1_600_000 },
        ),
      },
      {
        state: "paused",
        estimate: makeEstimateRanges(
          { low: 16, median: 20, high: 28 }, // lowDev=4, highDev=8
          { low: 16_000, median: 20_000, high: 28_000 }, // lowDev=4k, highDev=8k
          { low: 1_600_000, median: 2_000_000, high: 2_800_000 },
        ),
      },
    ];

    const result = combineFeatureEstimates(tickets);
    expect(result).toEqual({
      estimatedCount: 2,
      totalCount: 2,
      durationMin: { low: 25, median: 30, high: 40 },
      outputTokens: { low: 25_000, median: 30_000, high: 40_000 },
      totalTokens: { low: 2_500_000, median: 3_000_000, high: 4_000_000 },
    });
  });

  it("floors the combined low bound at zero when combined low deviation exceeds median", () => {
    const tickets: FeatureTicketEstimateInput[] = [
      {
        state: "ready",
        estimate: makeEstimateRanges(
          { low: -4, median: 2, high: 5 }, // lowDev=6, highDev=3
          { low: 0, median: 10, high: 20 },
          null,
        ),
      },
      {
        state: "ready",
        estimate: makeEstimateRanges(
          { low: -6, median: 2, high: 6 }, // lowDev=8, highDev=4
          { low: 0, median: 10, high: 20 },
          null,
        ),
      },
    ];

    const result = combineFeatureEstimates(tickets);
    expect(result).not.toBeNull();
    expect(result?.durationMin).toEqual({ low: 0, median: 4, high: 9 });
    expect(result?.outputTokens?.low).toBeCloseTo(20 - Math.sqrt(200), 10);
    expect(result?.totalTokens).toBeNull();
  });
});

describe("combineFeatureEstimates: remaining states, partial coverage and missing tokens", () => {
  it("counts all remaining agent states (including blocked), ignores non-remaining states, and reports partial coverage", () => {
    const estA = makeEstimateRanges({ low: 8, median: 10, high: 15 });
    const estB = makeEstimateRanges({ low: 18, median: 20, high: 25 });
    const tickets: FeatureTicketEstimateInput[] = [
      // All 7 remaining agent states: 2 with estimates, 5 without (including blocked).
      { state: "ready", estimate: estA },
      { state: "blocked", estimate: null },
      { state: "paused", estimate: estB },
      { state: "waiting-for-answer", estimate: null },
      { state: "answered", estimate: null },
      { state: "branch-kept", estimate: null },
      { state: "skipped", estimate: null },
      // Non-remaining states are ignored even if an estimate is attached.
      { state: "done", estimate: estA },
      { state: "awaiting-review", estimate: estA },
      { state: "check-failed", estimate: estA },
      { state: "not-for-agent", estimate: estA },
    ];

    const result = combineFeatureEstimates(tickets);
    expect(result).not.toBeNull();
    expect(result?.estimatedCount).toBe(2);
    expect(result?.totalCount).toBe(7);
    expect(result?.durationMin.median).toBe(30);
    expect(result?.outputTokens).not.toBeNull();
    expect(result?.totalTokens).not.toBeNull();
  });

  it("returns null when there are no tickets or no remaining agent tickets have estimates", () => {
    expect(combineFeatureEstimates([])).toBeNull();
    expect(
      combineFeatureEstimates([
        { state: "blocked", estimate: null },
        { state: "ready", estimate: null },
        { state: "done", estimate: makeEstimateRanges({ low: 5, median: 10, high: 15 }) },
      ]),
    ).toBeNull();
  });
});

describe("combineFeatureEstimates: missing token metrics", () => {
  it("nulls a feature token range when any estimated remaining ticket lacks that token range", () => {
    const tickets: FeatureTicketEstimateInput[] = [
      {
        state: "ready",
        estimate: makeEstimateRanges(
          { low: 7, median: 10, high: 16 },
          { low: 7_000, median: 10_000, high: 16_000 },
          { low: 700_000, median: 1_000_000, high: 1_600_000 },
        ),
      },
      {
        state: "answered",
        estimate: makeEstimateRanges({ low: 16, median: 20, high: 28 }, null, {
          low: 1_600_000,
          median: 2_000_000,
          high: 2_800_000,
        }),
      },
      { state: "blocked", estimate: null },
    ];

    const result = combineFeatureEstimates(tickets);
    expect(result).toEqual({
      estimatedCount: 2,
      totalCount: 3,
      durationMin: { low: 25, median: 30, high: 40 },
      outputTokens: null,
      totalTokens: { low: 2_500_000, median: 3_000_000, high: 4_000_000 },
    });

    const missingTotal = combineFeatureEstimates([
      {
        state: "ready",
        estimate: makeEstimateRanges(
          { low: 7, median: 10, high: 16 },
          { low: 7_000, median: 10_000, high: 16_000 },
          null,
        ),
      },
      {
        state: "ready",
        estimate: makeEstimateRanges(
          { low: 16, median: 20, high: 28 },
          { low: 16_000, median: 20_000, high: 28_000 },
          { low: 1_600_000, median: 2_000_000, high: 2_800_000 },
        ),
      },
    ]);
    expect(missingTotal).toEqual({
      estimatedCount: 2,
      totalCount: 2,
      durationMin: { low: 25, median: 30, high: 40 },
      outputTokens: { low: 25_000, median: 30_000, high: 40_000 },
      totalTokens: null,
    });
  });
});

describe("estimateTicket: combined prediction and risk rates", () => {
  it("attaches failureRate and reworkRate to range predictions and returns null when ranges are unavailable", () => {
    const enough = buildRecords([
      { index: 1, outcome: "done", reviewerOutcomes: ["committed"], changedLines: 200 },
      { index: 2, outcome: "done", reviewerOutcomes: ["no-commits"], changedLines: 240 },
      { index: 3, outcome: "done", reviewerOutcomes: ["no-commits"], changedLines: 280 },
      { index: 4, outcome: "done", reviewerOutcomes: ["no-commits"], changedLines: 320 },
      { index: 5, outcome: "done", reviewerOutcomes: ["no-commits"], changedLines: 360 },
      { index: 6, outcome: "check-failed", reviewerOutcomes: ["committed"], changedLines: 260 },
    ]);

    const estimate = estimateTicket(enough, DEFAULT_TARGET);
    expect(estimate).not.toBeNull();
    expect(estimate?.sampleSize).toBe(5);
    expect(estimate?.failureRate).toBeCloseTo(1 / 6, 10);
    expect(estimate?.reworkRate).toBeCloseTo(1 / 5, 10);
    expect(estimate?.reviewerCorrectionSize).toBeNull();

    // Fewer than 5 finished samples yields null even when failureRate alone would have >=5 eligible.
    const tooFewFinished = buildRecords([
      { index: 1, outcome: "done", reviewerOutcomes: ["no-commits"], changedLines: 200 },
      { index: 2, outcome: "done", reviewerOutcomes: ["no-commits"], changedLines: 240 },
      { index: 3, outcome: "done", reviewerOutcomes: ["no-commits"], changedLines: 280 },
      { index: 4, outcome: "failed", failureKind: "other" },
      { index: 5, outcome: "check-failed" },
    ]);
    expect(failureRate(tooFewFinished, DEFAULT_COHORT)).toBeCloseTo(2 / 5, 10);
    expect(estimateTicket(tooFewFinished, DEFAULT_TARGET)).toBeNull();
  });
});

function correctionKeyFor(index: number): string {
  const num = String(index).padStart(3, "0");
  return sessionTicketKey(`2026-11-10T${num}`, `feature-r/${num}`);
}

function buildReviewedMediumRecords(reworkedCount: number, total: number): EstimateRecord[] {
  return buildRecords(
    Array.from({ length: total }, (_, i) => ({
      index: i + 1,
      outcome: "done",
      reviewerOutcomes: [i < reworkedCount ? "committed" : "no-commits"],
      changedLines: 200 + i * 20,
    })),
  );
}

describe("reviewerCorrectionSize: median, zero counts, and eligibility", () => {
  it("returns exact median for odd and even samples including zero and full-precision midpoints", () => {
    const oddRecords = buildReviewedMediumRecords(5, 8);
    const oddCorrections = new Map<string, number>([
      [correctionKeyFor(1), 100],
      [correctionKeyFor(2), 2],
      [correctionKeyFor(3), 16],
      [correctionKeyFor(4), 8],
      [correctionKeyFor(5), 12],
      // Accepted review entry must be ignored even if present in the map.
      [correctionKeyFor(6), 999],
    ]);

    const oddEstimate = estimateTicket(oddRecords, DEFAULT_TARGET, undefined, oddCorrections);
    expect(oddEstimate?.reworkRate).toBeCloseTo(5 / 8, 10);
    expect(oddEstimate?.reviewerCorrectionSize).toBe(12);
    expect(reviewerCorrectionSize(oddRecords, DEFAULT_TARGET, undefined, oddCorrections)).toBe(12);

    const evenRecords = buildReviewedMediumRecords(6, 8);
    const withZero = new Map<string, number>([
      [correctionKeyFor(1), 0],
      [correctionKeyFor(2), 2],
      [correctionKeyFor(3), 8],
      [correctionKeyFor(4), 12],
      [correctionKeyFor(5), 16],
      [correctionKeyFor(6), 100],
    ]);
    const evenEstimate = estimateTicket(evenRecords, DEFAULT_TARGET, undefined, withZero);
    expect(evenEstimate?.reworkRate).toBeCloseTo(6 / 8, 10);
    expect(evenEstimate?.reviewerCorrectionSize).toBe(10);

    const fractional = new Map<string, number>([
      [correctionKeyFor(1), 1],
      [correctionKeyFor(2), 3],
      [correctionKeyFor(3), 5],
      [correctionKeyFor(4), 8],
      [correctionKeyFor(5), 20],
      [correctionKeyFor(6), 40],
    ]);
    expect(reviewerCorrectionSize(evenRecords, DEFAULT_TARGET, undefined, fractional)).toBe(6.5);
  });

  it("requires five measured reworked tickets and ignores unmeasured, negative, or non-finite values", () => {
    const records = buildReviewedMediumRecords(7, 7);
    const onlyFourValid = new Map<string, number>([
      [correctionKeyFor(1), 0],
      [correctionKeyFor(2), 5],
      [correctionKeyFor(3), 10],
      [correctionKeyFor(4), 15],
      [correctionKeyFor(5), Number.NaN],
      [correctionKeyFor(6), -3],
    ]);
    const est = estimateTicket(records, DEFAULT_TARGET, undefined, onlyFourValid);
    expect(est?.reworkRate).toBe(1);
    expect(est?.reviewerCorrectionSize).toBeNull();
    expect(
      reviewerCorrectionSize(
        records,
        { ...DEFAULT_TARGET, provider: null },
        undefined,
        onlyFourValid,
      ),
    ).toBeNull();
  });
});

describe("reviewerCorrectionSize: shared bucket selection and fallback", () => {
  it("shares the rate bucket selection without widening on sparse corrections and follows model-wide fallback", () => {
    const records = buildRecords([
      // Small bucket: 5 reviewed tickets (all reworked), only 4 have measured corrections -> rate=1, size=null.
      { index: 1, outcome: "done", reviewerOutcomes: ["committed"], changedLines: 40 },
      { index: 2, outcome: "done", reviewerOutcomes: ["committed"], changedLines: 60 },
      { index: 3, outcome: "done", reviewerOutcomes: ["committed"], changedLines: 80 },
      { index: 4, outcome: "done", reviewerOutcomes: ["committed"], changedLines: 100 },
      { index: 5, outcome: "done", reviewerOutcomes: ["committed"], changedLines: 120 },
      // Medium bucket: 5 reviewed tickets, all 5 measured -> rate=1, size=30.
      { index: 6, outcome: "done", reviewerOutcomes: ["committed"], changedLines: 200 },
      { index: 7, outcome: "done", reviewerOutcomes: ["committed"], changedLines: 250 },
      { index: 8, outcome: "done", reviewerOutcomes: ["committed"], changedLines: 300 },
      { index: 9, outcome: "done", reviewerOutcomes: ["committed"], changedLines: 350 },
      { index: 10, outcome: "done", reviewerOutcomes: ["committed"], changedLines: 400 },
      // Large bucket: 2 reviewed tickets (not reworked) -> falls back to model-wide (10/12, 9 measured).
      { index: 11, outcome: "done", reviewerOutcomes: ["no-commits"], changedLines: 600 },
      { index: 12, outcome: "done", reviewerOutcomes: ["no-commits"], changedLines: 700 },
    ]);
    const corrections = new Map<string, number>([
      [correctionKeyFor(1), 2],
      [correctionKeyFor(2), 4],
      [correctionKeyFor(3), 6],
      [correctionKeyFor(4), 8],
      // index 5 unmeasured -> small bucket has only 4 measured corrections.
      [correctionKeyFor(6), 10],
      [correctionKeyFor(7), 20],
      [correctionKeyFor(8), 30],
      [correctionKeyFor(9), 40],
      [correctionKeyFor(10), 50],
    ]);

    const smallEst = estimateTicket(
      records,
      { ...DEFAULT_COHORT, size: { label: "small", estimatedLines: 80 } },
      undefined,
      corrections,
    );
    expect(smallEst?.reworkRate).toBe(1);
    expect(smallEst?.reviewerCorrectionSize).toBeNull();

    const mediumEst = estimateTicket(
      records,
      { ...DEFAULT_COHORT, size: { label: "medium", estimatedLines: 300 } },
      undefined,
      corrections,
    );
    expect(mediumEst?.reworkRate).toBe(1);
    expect(mediumEst?.reviewerCorrectionSize).toBe(30);

    // Large bucket (<5 reviewed) falls back to model-wide: sorted [2,4,6,8,10,20,30,40,50] -> median 10.
    const largeEst = estimateTicket(
      records,
      { ...DEFAULT_COHORT, size: { label: "large", estimatedLines: 700 } },
      undefined,
      corrections,
    );
    expect(largeEst?.reworkRate).toBeCloseTo(10 / 12, 10);
    expect(largeEst?.reviewerCorrectionSize).toBe(10);

    // Null size also uses model-wide group.
    const noSizeEst = estimateTicket(
      records,
      { ...DEFAULT_COHORT, size: null },
      undefined,
      corrections,
    );
    expect(noSizeEst?.reworkRate).toBeCloseTo(10 / 12, 10);
    expect(noSizeEst?.reviewerCorrectionSize).toBe(10);
  });
});
