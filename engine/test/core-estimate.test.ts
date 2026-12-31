import { describe, expect, it } from "vitest";
import type { CheckRecord } from "../src/core/check.ts";
import {
  DEFAULT_BUCKET_LINES,
  MIN_RUNS_FOR_CURVE,
  MIN_RUNS_FOR_ESTIMATE,
  RECENT_WINDOW,
  predictTicketRanges,
  selectComparableHistory,
  sessionTicketKey,
  type EstimateRecord,
  type EstimateRunRecord,
  type EstimateTarget,
  type EstimateTicketRecord,
  type EstimateTokens,
  type TicketRangePrediction,
} from "../src/core/estimate.ts";
import { RECORD_SCHEMA_VERSION, type RunRecord, type TicketRecord } from "../src/records.ts";

interface ScrubbedSampleSpec {
  readonly index: number;
  readonly lines?: number | undefined;
  readonly durationMin: number;
  readonly implOut: number | null;
  readonly implInput: number | null;
  readonly implCacheRead: number | null;
  readonly implCacheWrite: number | null;
  readonly revOut: number | null;
  readonly revInput: number | null;
  readonly revCacheRead: number | null;
  readonly retroOut: number | null;
  readonly retroInput: number | null;
  readonly outcome?: "done" | "ready-for-human" | "failed" | "check-failed" | "paused";
  readonly startedBy?: "run" | "watch" | "answer" | "plan" | "merge" | "fix" | "legacy";
  readonly provider?: string | null;
  readonly model?: string | null;
  readonly hasCheck?: boolean;
  readonly session?: string;
  readonly ticket?: string;
  readonly startedAt?: string;
  readonly endedAt?: string;
  readonly includeImplementer?: boolean;
}

const PASSING_CHECK: CheckRecord = {
  outcome: "passed",
  attempts: [
    {
      commands: [
        { command: "npm run check", exitCode: 0, timedOut: false, durationMs: 42_000 },
        { command: "npm test", exitCode: 0, timedOut: false, durationMs: 12_000 },
      ],
    },
  ],
};

const BASE_TIME_MS = Date.parse("2026-11-01T08:00:00.000Z");
const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

const POST_CHECK_SAMPLES: readonly ScrubbedSampleSpec[] = [
  {
    index: 1,
    lines: 60,
    durationMin: 7,
    implOut: 6_000,
    implInput: 80_000,
    implCacheRead: 1_200_000,
    implCacheWrite: 40_000,
    revOut: 2_000,
    revInput: 30_000,
    revCacheRead: 400_000,
    retroOut: 500,
    retroInput: 10_000,
  },
  {
    index: 2,
    lines: 95,
    durationMin: 10,
    implOut: 8_500,
    implInput: 100_000,
    implCacheRead: 1_700_000,
    implCacheWrite: 55_000,
    revOut: 2_800,
    revInput: 40_000,
    revCacheRead: 550_000,
    retroOut: 700,
    retroInput: 12_000,
  },
  {
    index: 3,
    lines: 140,
    durationMin: 11,
    implOut: 10_000,
    implInput: 120_000,
    implCacheRead: 2_100_000,
    implCacheWrite: 70_000,
    revOut: 3_200,
    revInput: 50_000,
    revCacheRead: 680_000,
    retroOut: 800,
    retroInput: 15_000,
  },
  {
    index: 4,
    lines: 200,
    durationMin: 15,
    implOut: 14_000,
    implInput: 160_000,
    implCacheRead: 3_100_000,
    implCacheWrite: 90_000,
    revOut: 4_500,
    revInput: 65_000,
    revCacheRead: 950_000,
    retroOut: 1_000,
    retroInput: 18_000,
  },
  {
    index: 5,
    lines: 280,
    durationMin: 17,
    implOut: 17_000,
    implInput: 190_000,
    implCacheRead: 3_800_000,
    implCacheWrite: 110_000,
    revOut: 5_200,
    revInput: 75_000,
    revCacheRead: 1_150_000,
    retroOut: 1_200,
    retroInput: 22_000,
  },
  {
    index: 6,
    lines: 360,
    durationMin: 22,
    implOut: 22_000,
    implInput: 240_000,
    implCacheRead: 4_900_000,
    implCacheWrite: 130_000,
    revOut: 6_500,
    revInput: 90_000,
    revCacheRead: 1_500_000,
    retroOut: 1_500,
    retroInput: 26_000,
  },
  {
    index: 7,
    lines: 480,
    durationMin: 25,
    implOut: 26_000,
    implInput: 290_000,
    implCacheRead: 6_100_000,
    implCacheWrite: 160_000,
    revOut: 7_500,
    revInput: 110_000,
    revCacheRead: 1_850_000,
    retroOut: 1_700,
    retroInput: 30_000,
  },
  {
    index: 8,
    lines: 650,
    durationMin: 31,
    implOut: 33_000,
    implInput: 360_000,
    implCacheRead: 7_800_000,
    implCacheWrite: 200_000,
    revOut: 9_000,
    revInput: 135_000,
    revCacheRead: 2_300_000,
    retroOut: 2_000,
    retroInput: 35_000,
  },
  {
    index: 9,
    lines: 900,
    durationMin: 38,
    implOut: 42_000,
    implInput: 450_000,
    implCacheRead: 9_800_000,
    implCacheWrite: 250_000,
    revOut: 11_000,
    revInput: 165_000,
    revCacheRead: 2_900_000,
    retroOut: 2_400,
    retroInput: 42_000,
  },
  {
    index: 10,
    lines: 1_200,
    durationMin: 44,
    implOut: 50_000,
    implInput: 540_000,
    implCacheRead: 12_000_000,
    implCacheWrite: 300_000,
    revOut: 13_000,
    revInput: 195_000,
    revCacheRead: 3_500_000,
    retroOut: 2_800,
    retroInput: 48_000,
  },
];

const DEFAULT_TARGET: EstimateTarget = {
  provider: "codex",
  model: "gpt-6.2-sol",
  hasCheck: true,
  size: { label: "medium", estimatedLines: 300 },
};

function makeTokens(
  input: number | null,
  output: number | null,
  cacheRead: number | null = null,
  cacheWrite: number | null = null,
): EstimateTokens {
  return { input, output, cacheRead, cacheWrite };
}

function makeScrubbedRuns(
  spec: ScrubbedSampleSpec,
  session: string,
  ticket: string,
  num: string,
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
      tokens: makeTokens(spec.implInput, spec.implOut, spec.implCacheRead, spec.implCacheWrite),
      commits: [`aaa000${num}`],
      retro: { tokens: makeTokens(spec.retroInput, spec.retroOut, 0, 0), commits: [] },
    });
  }
  runs.push({
    kind: "run",
    session,
    ticket,
    role: "reviewer",
    provider,
    model,
    outcome: "no-commits",
    tokens: makeTokens(spec.revInput, spec.revOut, spec.revCacheRead, 0),
    commits: [],
    retro: { tokens: makeTokens(0, 0, 0, 0), commits: [] },
  });
  return runs;
}

function makeScrubbedRecords(spec: ScrubbedSampleSpec): EstimateRecord[] {
  const num = String(spec.index).padStart(2, "0");
  const startMs = BASE_TIME_MS + spec.index * HOUR_MS;
  const startedAt = spec.startedAt ?? new Date(startMs).toISOString();
  const endedAt = spec.endedAt ?? new Date(startMs + spec.durationMin * MINUTE_MS).toISOString();
  const session = spec.session ?? `2026-11-01T${num}:00:00.000Z`;
  const ticket = spec.ticket ?? `feature-a/${num}`;
  const startedBy = spec.startedBy === "legacy" ? undefined : (spec.startedBy ?? "run");
  const ticketRecord: EstimateTicketRecord = {
    kind: "ticket",
    session,
    ticket,
    ...(startedBy !== undefined ? { startedBy } : {}),
    startedAt,
    endedAt,
    outcome: spec.outcome ?? "done",
    ...(spec.hasCheck !== false ? { check: PASSING_CHECK } : {}),
    ...(spec.lines !== undefined ? { changedLines: spec.lines } : {}),
  };
  return [...makeScrubbedRuns(spec, session, ticket, num), ticketRecord];
}

function buildDataset(specs: readonly ScrubbedSampleSpec[]): EstimateRecord[] {
  return specs.flatMap((spec) => makeScrubbedRecords(spec));
}

function makeSimpleSample(
  index: number,
  durationMin: number,
  lines?: number,
  overrides: Partial<ScrubbedSampleSpec> = {},
): ScrubbedSampleSpec {
  return {
    index,
    lines,
    durationMin,
    implOut: durationMin * 1_000,
    implInput: durationMin * 10_000,
    implCacheRead: durationMin * 100_000,
    implCacheWrite: durationMin * 5_000,
    revOut: durationMin * 250,
    revInput: durationMin * 3_000,
    revCacheRead: durationMin * 30_000,
    retroOut: durationMin * 50,
    retroInput: durationMin * 1_000,
    ...overrides,
  };
}

function requirePrediction(result: TicketRangePrediction | null): TicketRangePrediction {
  if (result === null) throw new Error("Expected a non-null prediction");
  return result;
}

function linearPercentile(values: readonly number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const pos = p * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const loVal = sorted.at(lo);
  const hiVal = sorted.at(hi);
  if (loVal === undefined || hiVal === undefined) throw new Error("Empty values");
  return loVal + (hiVal - loVal) * (pos - lo);
}

function makeRealSchemaRecords(count: number): EstimateRecord[] {
  const records: EstimateRecord[] = [];
  for (let i = 1; i <= count; i++) {
    const id = String(i).padStart(2, "0");
    const session = `2026-11-02T${id}:00:00.000Z`;
    const ticket = `feature-b/${id}`;
    const startIso = new Date(BASE_TIME_MS + i * HOUR_MS).toISOString();
    const endIso = new Date(BASE_TIME_MS + i * HOUR_MS + i * 5 * MINUTE_MS).toISOString();
    const run: RunRecord = {
      schemaVersion: RECORD_SCHEMA_VERSION,
      kind: "run",
      session,
      project: "project-a",
      ticket,
      ticketPath: `.scratch/feature-b/issues/${id}-item.md`,
      role: "implementer",
      roleHash: "123456abcdef",
      provider: "codex",
      model: "gpt-6.2-sol",
      effort: "medium",
      resolvedModel: "gpt-6.2-sol-2026-11",
      startedAt: startIso,
      endedAt: endIso,
      outcome: "committed",
      start: "new",
      tokens: { input: 50_000, output: 10_000, cacheRead: 1_000_000, cacheWrite: 20_000 },
      branch: `sandcastle/feature-b/${id}-item`,
      commits: [`deadbeef${id}`],
      retro: {
        outcome: "done",
        tokens: { input: 5_000, output: 1_000, cacheRead: 100_000, cacheWrite: 2_000 },
        commits: [],
        findings: [],
      },
    };
    const ticketRec: TicketRecord = {
      schemaVersion: RECORD_SCHEMA_VERSION,
      kind: "ticket",
      session,
      project: "project-a",
      ticket,
      ticketPath: `.scratch/feature-b/issues/${id}-item.md`,
      size: { label: "medium", estimatedLines: 250 },
      branch: `sandcastle/feature-b/${id}-item`,
      startedAt: startIso,
      ticketBlob: `blob${id}`,
      startedBy: "run",
      endedAt: endIso,
      outcome: "done",
      commit: `deadbeef${id}`,
      check: PASSING_CHECK,
      pullRequest: `https://example.test/pull/${String(i)}`,
    };
    records.push(run, ticketRec);
  }
  return records;
}

describe("estimate constants and structural record compatibility", () => {
  it("exports the specified estimation thresholds and bucket defaults", () => {
    expect(RECENT_WINDOW).toBe(50);
    expect(MIN_RUNS_FOR_ESTIMATE).toBe(5);
    expect(MIN_RUNS_FOR_CURVE).toBe(8);
    expect(DEFAULT_BUCKET_LINES).toEqual({ small: 75, medium: 300, large: 800 });
  });

  it("accepts real post-Check RunRecord and TicketRecord shapes without adapters", () => {
    const records = makeRealSchemaRecords(5);
    const result = requirePrediction(predictTicketRanges(records, DEFAULT_TARGET));
    expect(result.sampleSize).toBe(5);
    expect(result.method).toBe("model");
    expect(result.outputTokens?.median).toBe(11_000);
    expect(result.totalTokens?.median).toBe(1_188_000);
  });
});

describe("predictTicketRanges: thresholds and model fallback", () => {
  it("returns null when the target has no provider", () => {
    const records = buildDataset(POST_CHECK_SAMPLES);
    expect(predictTicketRanges(records, { ...DEFAULT_TARGET, provider: null })).toBeNull();
    expect(
      selectComparableHistory(records, { provider: null, model: "gpt-6.2-sol", hasCheck: true }),
    ).toEqual([]);
  });

  it("returns null with fewer than five finished comparable samples", () => {
    const fourDone = buildDataset(POST_CHECK_SAMPLES.slice(0, 4));
    const withNonFinished = [
      ...fourDone,
      ...makeScrubbedRecords(makeSimpleSample(20, 12, 200, { outcome: "failed" })),
      ...makeScrubbedRecords(makeSimpleSample(21, 14, 220, { outcome: "check-failed" })),
      ...makeScrubbedRecords(makeSimpleSample(22, 16, 240, { outcome: "paused" })),
      ...makeScrubbedRecords(makeSimpleSample(23, 18, 260, { includeImplementer: false })),
      ...makeScrubbedRecords(makeSimpleSample(24, 20, 280, { startedAt: "invalid" })),
      ...makeScrubbedRecords(
        makeSimpleSample(25, 10, 300, {
          startedAt: "2026-11-05T10:00:00.000Z",
          endedAt: "2026-11-05T10:00:00.000Z",
        }),
      ),
      ...makeScrubbedRecords(
        makeSimpleSample(26, 10, 300, {
          startedAt: "2026-11-05T10:00:00.000Z",
          endedAt: "2026-11-05T09:59:00.000Z",
        }),
      ),
    ];

    expect(predictTicketRanges(withNonFinished, DEFAULT_TARGET)).toBeNull();
  });

  it("counts ready-for-human as finished and uses model fallback for five to seven samples", () => {
    const specs: ScrubbedSampleSpec[] = [
      makeSimpleSample(1, 10, 100),
      makeSimpleSample(2, 20, 200),
      makeSimpleSample(3, 30, 300, { outcome: "ready-for-human" }),
      makeSimpleSample(4, 40, 400),
      makeSimpleSample(5, 50, 500),
      makeSimpleSample(6, 60, 600),
      makeSimpleSample(7, 70, 700),
    ];
    for (const count of [5, 6, 7]) {
      const subset = specs.slice(0, count);
      const result = requirePrediction(predictTicketRanges(buildDataset(subset), DEFAULT_TARGET));
      const durations = subset.map((s) => s.durationMin);
      expect(result.method).toBe("model");
      expect(result.sampleSize).toBe(count);
      expect(result.provider).toBe("codex");
      expect(result.model).toBe("gpt-6.2-sol");
      expect(result.durationMin).toEqual({
        low: linearPercentile(durations, 0.2),
        median: linearPercentile(durations, 0.5),
        high: linearPercentile(durations, 0.8),
      });
    }
  });
});

describe("predictTicketRanges: log-log curve fitting", () => {
  it("gives distinct increasing 250- and 450-line ranges on a positive eight-plus fixture", () => {
    const records = buildDataset(POST_CHECK_SAMPLES);
    const at250 = requirePrediction(
      predictTicketRanges(records, {
        ...DEFAULT_TARGET,
        size: { label: "medium", estimatedLines: 250 },
      }),
    );
    const at450 = requirePrediction(
      predictTicketRanges(records, {
        ...DEFAULT_TARGET,
        size: { label: "medium", estimatedLines: 450 },
      }),
    );

    expect(at250.method).toBe("curve");
    expect(at450.method).toBe("curve");
    expect(at250.sampleSize).toBe(10);
    expect(at250.durationMin.low).toBeLessThanOrEqual(at250.durationMin.median);
    expect(at250.durationMin.median).toBeLessThanOrEqual(at250.durationMin.high);
    expect(at250.durationMin.low).toBeLessThan(at450.durationMin.low);
    expect(at250.durationMin.median).toBeLessThan(at450.durationMin.median);
    expect(at250.durationMin.high).toBeLessThan(at450.durationMin.high);

    expect(at250.outputTokens).not.toBeNull();
    expect(at450.outputTokens).not.toBeNull();
    expect(at250.outputTokens?.median).toBeLessThan(at450.outputTokens?.median ?? 0);
    expect(at250.totalTokens).not.toBeNull();
    expect(at450.totalTokens).not.toBeNull();
    expect(at250.totalTokens?.median).toBeLessThan(at450.totalTokens?.median ?? 0);
  });

  it("matches exact OLS log-log predictions and clamps target lines to [10, max(5000, maxObserved)]", () => {
    const exactSpecs = [100, 144, 196, 256, 324, 400, 484, 576].map((lines, i) =>
      makeSimpleSample(i + 1, 2 * Math.sqrt(lines), lines),
    );
    const records = buildDataset(exactSpecs);

    const at400 = requirePrediction(
      predictTicketRanges(records, {
        ...DEFAULT_TARGET,
        size: { label: "medium", estimatedLines: 400 },
      }),
    );
    expect(at400.method).toBe("curve");
    expect(at400.durationMin.median).toBeCloseTo(40, 8);
    expect(at400.durationMin.low).toBeCloseTo(40, 8);
    expect(at400.durationMin.high).toBeCloseTo(40, 8);

    const atTiny = requirePrediction(
      predictTicketRanges(records, {
        ...DEFAULT_TARGET,
        size: { label: "small", estimatedLines: 2 },
      }),
    );
    expect(atTiny.durationMin.median).toBeCloseTo(2 * Math.sqrt(10), 8);

    const atHuge = requirePrediction(
      predictTicketRanges(records, {
        ...DEFAULT_TARGET,
        size: { label: "large", estimatedLines: 12_000 },
      }),
    );
    expect(atHuge.durationMin.median).toBeCloseTo(2 * Math.sqrt(5_000), 8);

    const withLarge = buildDataset([
      ...exactSpecs,
      makeSimpleSample(9, 2 * Math.sqrt(8_100), 8_100),
    ]);
    const at6400 = requirePrediction(
      predictTicketRanges(withLarge, {
        ...DEFAULT_TARGET,
        size: { label: "large", estimatedLines: 6_400 },
      }),
    );
    expect(at6400.durationMin.median).toBeCloseTo(2 * Math.sqrt(6_400), 8);
    const aboveMax = requirePrediction(
      predictTicketRanges(withLarge, {
        ...DEFAULT_TARGET,
        size: { label: "large", estimatedLines: 20_000 },
      }),
    );
    expect(aboveMax.durationMin.median).toBeCloseTo(2 * Math.sqrt(8_100), 8);
  });
});

describe("predictTicketRanges: curve residual bounds", () => {
  it("enforces low <= median <= high even when skewed residuals push p20 above 1", () => {
    const skewed: ScrubbedSampleSpec[] = [
      makeSimpleSample(1, 100, 100),
      makeSimpleSample(2, 100, 150),
      makeSimpleSample(3, 100, 200),
      makeSimpleSample(4, 100, 250),
      makeSimpleSample(5, 100, 300),
      makeSimpleSample(6, 100, 350),
      makeSimpleSample(7, 100, 400),
      makeSimpleSample(8, 1, 250),
    ];
    const result = requirePrediction(predictTicketRanges(buildDataset(skewed), DEFAULT_TARGET));
    expect(result.method).toBe("curve");
    expect(result.durationMin.low).toBeLessThanOrEqual(result.durationMin.median);
    expect(result.durationMin.median).toBeLessThanOrEqual(result.durationMin.high);
  });
});

describe("selectComparableHistory: pairing and pipeline scoping", () => {
  it("pairs Run and Ticket records strictly by (session, ticket) and sums all paired runs and retros", () => {
    const base = buildDataset(POST_CHECK_SAMPLES.slice(0, 5));
    const fixUpRun: EstimateRunRecord = {
      kind: "run",
      session: "2026-11-01T03:00:00.000Z",
      ticket: "feature-a/03",
      role: "reviewer",
      provider: "codex",
      model: "gpt-6.2-sol",
      outcome: "committed",
      tokens: makeTokens(10_000, 1_500, 50_000, 0),
      retro: { tokens: makeTokens(1_000, 200, 0, 0), commits: [] },
    };
    const foreignRuns: EstimateRunRecord[] = [
      {
        kind: "run",
        session: "2026-11-01T01:00:00.000Z",
        ticket: "feature-a/99",
        role: "implementer",
        provider: "codex",
        model: "gpt-6.2-sol",
        outcome: "committed",
        tokens: makeTokens(9_000_000, 9_000_000, 0, 0),
      },
      {
        kind: "run",
        session: "2026-11-01T99:00:00.000Z",
        ticket: "feature-a/01",
        role: "reviewer",
        provider: "codex",
        model: "gpt-6.2-sol",
        outcome: "committed",
        tokens: makeTokens(8_000_000, 8_000_000, 0, 0),
      },
    ];
    const result = requirePrediction(
      predictTicketRanges([...base, fixUpRun, ...foreignRuns], DEFAULT_TARGET),
    );
    expect(result.sampleSize).toBe(5);
    // Sample 3: implOut 10_000 + revOut 3_200 + retroOut 800 + fixUp 1_500 + fixUp retro 200 = 15_700.
    expect(result.outputTokens?.median).toBe(15_700);
  });

  it("includes run, watch, answer and legacy pipelines and excludes plan, merge and fix", () => {
    const included: ScrubbedSampleSpec[] = [
      makeSimpleSample(1, 10, 100, { startedBy: "run" }),
      makeSimpleSample(2, 12, 120, { startedBy: "watch" }),
      makeSimpleSample(3, 14, 140, { startedBy: "answer" }),
      makeSimpleSample(4, 16, 160, { startedBy: "legacy" }),
      makeSimpleSample(5, 18, 180, { startedBy: "run" }),
    ];
    const excluded: ScrubbedSampleSpec[] = [
      makeSimpleSample(6, 999, 900, { startedBy: "plan" }),
      makeSimpleSample(7, 999, 900, { startedBy: "merge" }),
      makeSimpleSample(8, 999, 900, { startedBy: "fix" }),
    ];
    const records = buildDataset([...included, ...excluded]);
    const result = requirePrediction(predictTicketRanges(records, DEFAULT_TARGET));
    expect(result.sampleSize).toBe(5);
    expect(result.durationMin.median).toBe(14);
  });
});

describe("selectComparableHistory: Check eras, provider/model and window cap", () => {
  it("separates provider, model and both Check eras cleanly", () => {
    const postCheck = Array.from({ length: 5 }, (_, i) =>
      makeSimpleSample(i + 1, 20 + i, 200 + i * 20, { hasCheck: true }),
    );
    const preCheck = Array.from({ length: 5 }, (_, i) =>
      makeSimpleSample(i + 10, 5 + i, 200 + i * 20, { hasCheck: false }),
    );
    const otherModel = Array.from({ length: 5 }, (_, i) =>
      makeSimpleSample(i + 20, 100 + i, 200 + i * 20, {
        provider: "codex",
        model: "other-model",
        hasCheck: true,
      }),
    );
    const otherProvider = Array.from({ length: 5 }, (_, i) =>
      makeSimpleSample(i + 30, 200 + i, 200 + i * 20, {
        provider: "claude-code",
        model: "gpt-6.2-sol",
        hasCheck: true,
      }),
    );
    const records = buildDataset([...postCheck, ...preCheck, ...otherModel, ...otherProvider]);

    const withCheck = requirePrediction(
      predictTicketRanges(records, { ...DEFAULT_TARGET, hasCheck: true }),
    );
    const withoutCheck = requirePrediction(
      predictTicketRanges(records, { ...DEFAULT_TARGET, hasCheck: false }),
    );

    expect(withCheck.sampleSize).toBe(5);
    expect(withCheck.durationMin.median).toBe(22);
    expect(withoutCheck.sampleSize).toBe(5);
    expect(withoutCheck.durationMin.median).toBe(7);
  });

  it("caps comparable history to the 50 most recent matching records including unsuccessful ones", () => {
    const oldSlow = Array.from({ length: 10 }, (_, i) => makeSimpleSample(i + 1, 100, 300));
    const recentFast = Array.from({ length: 45 }, (_, i) => makeSimpleSample(i + 11, 10, 300));
    const recentFailed = Array.from({ length: 5 }, (_, i) =>
      makeSimpleSample(i + 56, 90, 300, { outcome: "failed" }),
    );
    const records = buildDataset([...oldSlow, ...recentFast, ...recentFailed]);

    const cohort = selectComparableHistory(records, {
      provider: "codex",
      model: "gpt-6.2-sol",
      hasCheck: true,
    });
    expect(cohort).toHaveLength(RECENT_WINDOW);
    expect(cohort.filter((entry) => entry.ticket.outcome === "failed")).toHaveLength(5);

    const prediction = requirePrediction(predictTicketRanges(records, DEFAULT_TARGET));
    expect(prediction.sampleSize).toBe(45);
    expect(prediction.durationMin).toEqual({ low: 10, median: 10, high: 10 });
  });
});

describe("changedLines precedence and degenerate lines", () => {
  it("prefers saved changedLines (including zero) over backfilled measurements", () => {
    const lineValues = [100, 144, 196, 256, 324, 400, 484, 576];
    const specs: ScrubbedSampleSpec[] = lineValues.map((lines, i) =>
      makeSimpleSample(i + 1, 2 * Math.sqrt(lines), i < 4 ? lines : undefined),
    );
    specs.push(makeSimpleSample(9, 500, 0));

    const records = buildDataset(specs);
    const measured = new Map<string, number>();
    for (const [i, lines] of lineValues.entries()) {
      const num = String(i + 1).padStart(2, "0");
      const key = sessionTicketKey(`2026-11-01T${num}:00:00.000Z`, `feature-a/${num}`);
      measured.set(key, i < 4 ? 99_999 : lines);
    }
    measured.set(sessionTicketKey("2026-11-01T09:00:00.000Z", "feature-a/09"), 900);

    const result = requirePrediction(
      predictTicketRanges(
        records,
        { ...DEFAULT_TARGET, size: { label: "medium", estimatedLines: 400 } },
        measured,
      ),
    );
    expect(result.method).toBe("curve");
    expect(result.sampleSize).toBe(9);
    expect(result.durationMin.median).toBeCloseTo(40, 8);
  });

  it("falls back to model mode when changedLines are degenerate or ticket has no size", () => {
    const identical = Array.from({ length: 9 }, (_, i) => makeSimpleSample(i + 1, 10 + i * 2, 300));
    const degResult = requirePrediction(
      predictTicketRanges(buildDataset(identical), DEFAULT_TARGET),
    );
    expect(degResult.method).toBe("model");
    expect(degResult.durationMin.median).toBe(18);

    const noSize = requirePrediction(
      predictTicketRanges(buildDataset(POST_CHECK_SAMPLES), {
        provider: "codex",
        model: "gpt-6.2-sol",
        hasCheck: true,
        size: null,
      }),
    );
    expect(noSize.method).toBe("model");
  });
});

describe("bare-label target line resolution", () => {
  it("resolves bare labels from bucket medians when >=3 exist, defaults otherwise, and honors explicit lines", () => {
    // 2 samples in small (<=150), 4 in medium (200, 280, 360, 480 -> median 320), 2 in large (>500).
    const records = buildDataset(POST_CHECK_SAMPLES.slice(1, 9));

    const bareSmall = requirePrediction(
      predictTicketRanges(records, {
        ...DEFAULT_TARGET,
        size: { label: "small", estimatedLines: null },
      }),
    );
    const defaultSmall = requirePrediction(
      predictTicketRanges(records, {
        ...DEFAULT_TARGET,
        size: { label: "small", estimatedLines: DEFAULT_BUCKET_LINES.small },
      }),
    );
    expect(bareSmall.durationMin).toEqual(defaultSmall.durationMin);

    const bareLarge = requirePrediction(
      predictTicketRanges(records, {
        ...DEFAULT_TARGET,
        size: { label: "large", estimatedLines: null },
      }),
    );
    const defaultLarge = requirePrediction(
      predictTicketRanges(records, {
        ...DEFAULT_TARGET,
        size: { label: "large", estimatedLines: DEFAULT_BUCKET_LINES.large },
      }),
    );
    expect(bareLarge.durationMin).toEqual(defaultLarge.durationMin);

    const bareMedium = requirePrediction(
      predictTicketRanges(records, {
        ...DEFAULT_TARGET,
        size: { label: "medium", estimatedLines: null },
      }),
    );
    const medianMedium = requirePrediction(
      predictTicketRanges(records, {
        ...DEFAULT_TARGET,
        size: { label: "medium", estimatedLines: 320 },
      }),
    );
    expect(bareMedium.durationMin).toEqual(medianMedium.durationMin);

    const explicitMismatch = requirePrediction(
      predictTicketRanges(records, {
        ...DEFAULT_TARGET,
        size: { label: "small", estimatedLines: 320 },
      }),
    );
    expect(explicitMismatch.durationMin).toEqual(medianMedium.durationMin);
  });
});

describe("missing and per-metric token fallbacks", () => {
  it("evaluates token metrics independently: nulls thin metrics and falls back per metric", () => {
    const specs: ScrubbedSampleSpec[] = POST_CHECK_SAMPLES.slice(0, 8).map((base, idx) => {
      if (idx < 4) return base;
      if (idx < 6) {
        return {
          ...base,
          implOut: 0,
          revOut: 0,
          retroOut: 0,
          implInput: 500_000,
          implCacheRead: 0,
          implCacheWrite: 0,
          revInput: 0,
          revCacheRead: 0,
          retroInput: 0,
        };
      }
      return {
        ...base,
        implOut: null,
        implInput: null,
        implCacheRead: null,
        implCacheWrite: null,
        revOut: null,
        revInput: null,
        revCacheRead: null,
        retroOut: null,
        retroInput: null,
      };
    });

    const result = requirePrediction(predictTicketRanges(buildDataset(specs), DEFAULT_TARGET));
    expect(result.sampleSize).toBe(8);
    expect(result.method).toBe("curve");
    expect(result.outputTokens).toBeNull();
    const expectedTotals = [1_768_500, 2_469_000, 3_049_000, 4_408_500, 500_000, 500_000];
    expect(result.totalTokens).toEqual({
      low: linearPercentile(expectedTotals, 0.2),
      median: linearPercentile(expectedTotals, 0.5),
      high: linearPercentile(expectedTotals, 0.8),
    });
  });

  it("uses model fallback for a token metric whose positive samples have degenerate lines", () => {
    const specs: ScrubbedSampleSpec[] = [
      ...Array.from({ length: 8 }, (_, i) => makeSimpleSample(i + 1, 10 + i, 200)),
      makeSimpleSample(9, 40, 600, { implOut: null, revOut: null, retroOut: null }),
      makeSimpleSample(10, 50, 900, { implOut: null, revOut: null, retroOut: null }),
    ];
    const result = requirePrediction(predictTicketRanges(buildDataset(specs), DEFAULT_TARGET));
    expect(result.method).toBe("curve");
    expect(result.sampleSize).toBe(10);
    // All 8 samples with positive output tokens share lines=200 -> model fallback on outputTokens.
    const outputs = Array.from({ length: 8 }, (_, i) => (10 + i) * 1_300);
    expect(result.outputTokens).toEqual({
      low: linearPercentile(outputs, 0.2),
      median: linearPercentile(outputs, 0.5),
      high: linearPercentile(outputs, 0.8),
    });
  });
});
