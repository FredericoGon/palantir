export const RECENT_WINDOW = 50;
export const MIN_RUNS_FOR_ESTIMATE = 5;
export const MIN_RUNS_FOR_CURVE = 8;

export type EstimateSizeLabel = "small" | "medium" | "large";

export const DEFAULT_BUCKET_LINES: Readonly<Record<EstimateSizeLabel, number>> = {
  small: 75,
  medium: 300,
  large: 800,
};

const SMALL_MAX_LINES = 150;
const MEDIUM_MAX_LINES = 500;
const MIN_BUCKET_SAMPLES_FOR_LINES = 3;
const MIN_CLAMP_LINES = 10;
const MAX_CLAMP_FLOOR_LINES = 5_000;
const VARIANCE_EPSILON = 1e-12;
const MINUTE_MS = 60_000;

const TICKET_PIPELINE_STARTERS = new Set(["run", "watch", "answer"]);
const FINISHED_OUTCOMES = new Set(["done", "ready-for-human"]);
const FAILURE_OUTCOMES = new Set(["failed", "check-failed", "blocked", "no-commits"]);
const EXCLUDED_FAILURE_OUTCOMES = new Set(["paused", "asked"]);
const EXCLUDED_FAILURE_KINDS = new Set(["limit-reached", "did-not-start", "stopped"]);
const REMAINING_AGENT_STATES = new Set([
  "ready",
  "blocked",
  "paused",
  "waiting-for-answer",
  "answered",
  "branch-kept",
  "skipped",
]);

export interface EstimateSize {
  readonly label: EstimateSizeLabel;
  readonly estimatedLines: number | null;
}

export interface EstimateTokens {
  readonly input: number | null;
  readonly output: number | null;
  readonly cacheRead: number | null;
  readonly cacheWrite: number | null;
}

export interface EstimateRetroRecord {
  readonly tokens?: EstimateTokens | undefined;
  readonly commits?: readonly string[] | undefined;
}

export interface EstimateRunRecord {
  readonly kind: "run";
  readonly session: string;
  readonly ticket: string;
  readonly role: string;
  readonly provider: string | null;
  readonly model: string | null;
  readonly outcome: string;
  readonly tokens?: EstimateTokens | undefined;
  readonly commits?: readonly string[] | undefined;
  readonly hasInvalidCommitRef?: boolean | undefined;
  readonly retro?: EstimateRetroRecord | undefined;
}

export interface EstimateTicketRecord {
  readonly kind: "ticket";
  readonly session: string;
  readonly ticket: string;
  readonly startedBy?: string | undefined;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly outcome: string;
  readonly check?: unknown;
  readonly changedLines?: number | undefined;
  readonly failure?: { readonly kind?: string | undefined } | undefined;
}

export type EstimateRecord = EstimateTicketRecord | EstimateRunRecord;

export interface ComparableHistoryTarget {
  readonly provider: string | null;
  readonly model: string | null;
  readonly hasCheck: boolean;
}

export interface EstimateTarget extends ComparableHistoryTarget {
  readonly size?: EstimateSize | null | undefined;
}

export interface ComparableTicketRecord {
  readonly key: string;
  readonly ticket: EstimateTicketRecord;
  readonly implementer: EstimateRunRecord;
  readonly runs: readonly EstimateRunRecord[];
}

export type EstimateMethod = "curve" | "model";

export interface EstimateRange {
  readonly low: number;
  readonly median: number;
  readonly high: number;
}

export interface TicketRangePrediction {
  readonly provider: string;
  readonly model: string | null;
  readonly method: EstimateMethod;
  readonly sampleSize: number;
  readonly durationMin: EstimateRange;
  readonly outputTokens: EstimateRange | null;
  readonly totalTokens: EstimateRange | null;
}

export interface TicketEstimate extends TicketRangePrediction {
  readonly failureRate: number | null;
  readonly reworkRate: number | null;
  readonly reviewerCorrectionSize?: number | null | undefined;
}

export interface FeatureEstimateRanges {
  readonly durationMin: EstimateRange;
  readonly outputTokens: EstimateRange | null;
  readonly totalTokens: EstimateRange | null;
}

export interface FeatureTicketEstimateInput {
  readonly state: string;
  readonly estimate: FeatureEstimateRanges | null;
}

export interface FeatureEstimate {
  readonly estimatedCount: number;
  readonly totalCount: number;
  readonly durationMin: EstimateRange;
  readonly outputTokens: EstimateRange | null;
  readonly totalTokens: EstimateRange | null;
}

interface ReworkSample {
  readonly reworked: boolean;
  readonly bucket: EstimateSizeLabel | null;
  readonly correctionLines: number | null;
}

interface ReworkStats {
  readonly reworkRate: number | null;
  readonly reviewerCorrectionSize: number | null;
}

interface FinishedSample {
  readonly durationMin: number;
  readonly outputTokens: number | null;
  readonly totalTokens: number | null;
  readonly changedLines: number | null;
}

interface MetricSample {
  readonly value: number;
  readonly changedLines: number | null;
}

interface MetricPrediction {
  readonly range: EstimateRange;
  readonly method: EstimateMethod;
}

interface PositivePair {
  readonly lines: number;
  readonly value: number;
  readonly lnLines: number;
  readonly lnValue: number;
}

interface OlsFit {
  readonly alpha: number;
  readonly beta: number;
  readonly maxLines: number;
}

/** Deterministic lookup key pairing a Ticket record and its Run records by `(session, ticket)`. */
export function sessionTicketKey(session: string, ticket: string): string {
  return JSON.stringify([session, ticket]);
}

function isTicketPipeline(startedBy: string | undefined): boolean {
  return startedBy === undefined || TICKET_PIPELINE_STARTERS.has(startedBy);
}

function recordRecencyMs(record: EstimateTicketRecord): number {
  const end = Date.parse(record.endedAt);
  if (Number.isFinite(end)) return end;
  const start = Date.parse(record.startedAt);
  return Number.isFinite(start) ? start : Number.NEGATIVE_INFINITY;
}

function groupRunsBySessionTicket(
  records: readonly EstimateRecord[],
): Map<string, EstimateRunRecord[]> {
  const grouped = new Map<string, EstimateRunRecord[]>();
  for (const record of records) {
    if (record.kind !== "run") continue;
    const key = sessionTicketKey(record.session, record.ticket);
    const list = grouped.get(key);
    if (list !== undefined) list.push(record);
    else grouped.set(key, [record]);
  }
  return grouped;
}

function matchesTarget(
  ticket: EstimateTicketRecord,
  implementer: EstimateRunRecord | undefined,
  target: ComparableHistoryTarget,
): implementer is EstimateRunRecord {
  if (implementer === undefined) return false;
  if (!isTicketPipeline(ticket.startedBy)) return false;
  if ((ticket.check !== undefined) !== target.hasCheck) return false;
  return implementer.provider === target.provider && implementer.model === target.model;
}

/**
 * Selects up to `RECENT_WINDOW` most recent comparable Ticket records paired with their Run records,
 * including unsuccessful attempts for downstream risk calculations.
 */
export function selectComparableHistory(
  records: readonly EstimateRecord[],
  target: ComparableHistoryTarget,
): readonly ComparableTicketRecord[] {
  if (target.provider === null) return [];
  const runsByKey = groupRunsBySessionTicket(records);
  const matching: {
    readonly entry: ComparableTicketRecord;
    readonly recency: number;
    readonly index: number;
  }[] = [];

  for (const [index, record] of records.entries()) {
    if (record.kind !== "ticket") continue;
    const key = sessionTicketKey(record.session, record.ticket);
    const runs = runsByKey.get(key) ?? [];
    const implementer = runs.find((run) => run.role === "implementer");
    if (!matchesTarget(record, implementer, target)) continue;
    matching.push({
      entry: { key, ticket: record, implementer, runs },
      recency: recordRecencyMs(record),
      index,
    });
  }

  matching.sort((a, b) => {
    if (a.recency !== b.recency) return a.recency < b.recency ? -1 : 1;
    return a.index - b.index;
  });

  return matching.slice(-RECENT_WINDOW).map((item) => item.entry);
}

function finiteTokenCount(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function tokenTotalsForBlock(tokens: EstimateTokens | undefined): {
  readonly output: number;
  readonly total: number;
} {
  if (tokens === undefined) return { output: 0, total: 0 };
  const input = finiteTokenCount(tokens.input);
  const output = finiteTokenCount(tokens.output);
  const cacheRead = finiteTokenCount(tokens.cacheRead);
  const cacheWrite = finiteTokenCount(tokens.cacheWrite);
  return { output, total: input + output + cacheRead + cacheWrite };
}

function sumRunTokens(runs: readonly EstimateRunRecord[]): {
  readonly outputTokens: number | null;
  readonly totalTokens: number | null;
} {
  let outputSum = 0;
  let totalSum = 0;
  for (const run of runs) {
    const main = tokenTotalsForBlock(run.tokens);
    const retro = tokenTotalsForBlock(run.retro?.tokens);
    outputSum += main.output + retro.output;
    totalSum += main.total + retro.total;
  }
  return {
    outputTokens: outputSum > 0 ? outputSum : null,
    totalTokens: totalSum > 0 ? totalSum : null,
  };
}

function resolveChangedLines(
  ticket: EstimateTicketRecord,
  key: string,
  measuredLines: ReadonlyMap<string, number> | undefined,
): number | null {
  if (typeof ticket.changedLines === "number" && Number.isFinite(ticket.changedLines)) {
    return ticket.changedLines;
  }
  const measured = measuredLines?.get(key);
  return measured !== undefined && Number.isFinite(measured) ? measured : null;
}

function elapsedMinutes(ticket: EstimateTicketRecord): number | null {
  const startMs = Date.parse(ticket.startedAt);
  const endMs = Date.parse(ticket.endedAt);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return null;
  return (endMs - startMs) / MINUTE_MS;
}

function extractFinishedSamples(
  history: readonly ComparableTicketRecord[],
  measuredLines: ReadonlyMap<string, number> | undefined,
): readonly FinishedSample[] {
  const samples: FinishedSample[] = [];
  for (const entry of history) {
    if (!FINISHED_OUTCOMES.has(entry.ticket.outcome)) continue;
    const durationMin = elapsedMinutes(entry.ticket);
    if (durationMin === null) continue;
    const { outputTokens, totalTokens } = sumRunTokens(entry.runs);
    const changedLines = resolveChangedLines(entry.ticket, entry.key, measuredLines);
    samples.push({ durationMin, outputTokens, totalTokens, changedLines });
  }
  return samples;
}

function bucketForLines(lines: number): EstimateSizeLabel {
  if (lines <= SMALL_MAX_LINES) return "small";
  if (lines <= MEDIUM_MAX_LINES) return "medium";
  return "large";
}

function percentile(values: readonly number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const position = p * (sorted.length - 1);
  const lowerIndex = Math.floor(position);
  const upperIndex = Math.ceil(position);
  const lower = sorted.at(lowerIndex);
  const upper = sorted.at(upperIndex);
  if (lower === undefined || upper === undefined) {
    throw new Error("Cannot compute percentile of an empty series.");
  }
  if (lowerIndex === upperIndex) return lower;
  return lower + (upper - lower) * (position - lowerIndex);
}

function resolveTargetLines(
  size: EstimateSize | null | undefined,
  samples: readonly FinishedSample[],
): number | null {
  if (size === null || size === undefined) return null;
  if (
    size.estimatedLines !== null &&
    Number.isFinite(size.estimatedLines) &&
    size.estimatedLines > 0
  ) {
    return size.estimatedLines;
  }
  const bucketLines: number[] = [];
  for (const sample of samples) {
    if (sample.changedLines === null || sample.changedLines <= 0) continue;
    if (bucketForLines(sample.changedLines) === size.label) {
      bucketLines.push(sample.changedLines);
    }
  }
  if (bucketLines.length >= MIN_BUCKET_SAMPLES_FOR_LINES) {
    return percentile(bucketLines, 0.5);
  }
  return DEFAULT_BUCKET_LINES[size.label];
}

function fitOls(pairs: readonly PositivePair[]): OlsFit | null {
  let minLines = Number.POSITIVE_INFINITY;
  let maxLines = 0;
  let sumU = 0;
  let sumV = 0;
  for (const pair of pairs) {
    if (pair.lines < minLines) minLines = pair.lines;
    if (pair.lines > maxLines) maxLines = pair.lines;
    sumU += pair.lnLines;
    sumV += pair.lnValue;
  }
  if (minLines === maxLines) return null;

  const meanU = sumU / pairs.length;
  const meanV = sumV / pairs.length;
  let sxx = 0;
  let sxy = 0;
  for (const pair of pairs) {
    const du = pair.lnLines - meanU;
    sxx += du * du;
    sxy += du * (pair.lnValue - meanV);
  }
  if (sxx <= VARIANCE_EPSILON || !Number.isFinite(sxx) || !Number.isFinite(sxy)) {
    return null;
  }
  const beta = sxy / sxx;
  const alpha = meanV - beta * meanU;
  return { alpha, beta, maxLines };
}

function fitLogLogCurve(
  samples: readonly MetricSample[],
  targetLines: number,
): EstimateRange | null {
  const pairs: PositivePair[] = [];
  for (const sample of samples) {
    if (sample.value <= 0 || sample.changedLines === null || sample.changedLines <= 0) continue;
    pairs.push({
      lines: sample.changedLines,
      value: sample.value,
      lnLines: Math.log(sample.changedLines),
      lnValue: Math.log(sample.value),
    });
  }
  if (pairs.length < MIN_RUNS_FOR_CURVE) return null;

  const fit = fitOls(pairs);
  if (fit === null) return null;

  const upperBound = Math.max(MAX_CLAMP_FLOOR_LINES, fit.maxLines);
  const clampedLines = Math.min(Math.max(targetLines, MIN_CLAMP_LINES), upperBound);
  const median = Math.exp(fit.alpha + fit.beta * Math.log(clampedLines));
  const ratios = pairs.map((pair) => pair.value / Math.exp(fit.alpha + fit.beta * pair.lnLines));
  if (!Number.isFinite(median) || ratios.some((ratio) => !Number.isFinite(ratio) || ratio <= 0)) {
    return null;
  }

  const low = Math.min(percentile(ratios, 0.2) * median, median);
  const high = Math.max(percentile(ratios, 0.8) * median, median);
  if (!Number.isFinite(low) || !Number.isFinite(high)) return null;
  return { low, median, high };
}

function predictMetric(
  samples: readonly MetricSample[],
  targetLines: number | null,
): MetricPrediction | null {
  const positiveValues = samples.map((sample) => sample.value).filter((value) => value > 0);
  if (positiveValues.length < MIN_RUNS_FOR_ESTIMATE) return null;
  if (targetLines !== null) {
    const curve = fitLogLogCurve(samples, targetLines);
    if (curve !== null) return { range: curve, method: "curve" };
  }
  return {
    range: {
      low: percentile(positiveValues, 0.2),
      median: percentile(positiveValues, 0.5),
      high: percentile(positiveValues, 0.8),
    },
    method: "model",
  };
}

function nullableMetricSamples(
  samples: readonly FinishedSample[],
  pick: (sample: FinishedSample) => number | null,
): readonly MetricSample[] {
  const result: MetricSample[] = [];
  for (const sample of samples) {
    const value = pick(sample);
    if (value !== null) result.push({ value, changedLines: sample.changedLines });
  }
  return result;
}

function predictRangesFromHistory(
  history: readonly ComparableTicketRecord[],
  target: EstimateTarget & { readonly provider: string },
  measuredLines: ReadonlyMap<string, number> | undefined,
): TicketRangePrediction | null {
  const finished = extractFinishedSamples(history, measuredLines);
  if (finished.length < MIN_RUNS_FOR_ESTIMATE) return null;

  const targetLines = resolveTargetLines(target.size, finished);
  const durationPrediction = predictMetric(
    finished.map((sample) => ({ value: sample.durationMin, changedLines: sample.changedLines })),
    targetLines,
  );
  if (durationPrediction === null) return null;

  const outputPrediction = predictMetric(
    nullableMetricSamples(finished, (sample) => sample.outputTokens),
    targetLines,
  );
  const totalPrediction = predictMetric(
    nullableMetricSamples(finished, (sample) => sample.totalTokens),
    targetLines,
  );

  return {
    provider: target.provider,
    model: target.model,
    method: durationPrediction.method,
    sampleSize: finished.length,
    durationMin: durationPrediction.range,
    outputTokens: outputPrediction?.range ?? null,
    totalTokens: totalPrediction?.range ?? null,
  };
}

/**
 * Predicts duration, output token and total token ranges for a target ticket from comparable
 * project history and optional backfilled Git line counts.
 */
export function predictTicketRanges(
  records: readonly EstimateRecord[],
  target: EstimateTarget,
  measuredLines?: ReadonlyMap<string, number>,
): TicketRangePrediction | null {
  if (target.provider === null) return null;
  const history = selectComparableHistory(records, target);
  return predictRangesFromHistory(history, { ...target, provider: target.provider }, measuredLines);
}

function isFailureRateExcluded(ticket: EstimateTicketRecord): boolean {
  if (EXCLUDED_FAILURE_OUTCOMES.has(ticket.outcome)) return true;
  const kind = ticket.failure?.kind;
  return kind !== undefined && EXCLUDED_FAILURE_KINDS.has(kind);
}

function computeFailureRate(history: readonly ComparableTicketRecord[]): number | null {
  let eligible = 0;
  let failed = 0;
  for (const entry of history) {
    if (isFailureRateExcluded(entry.ticket)) continue;
    const isFailure = FAILURE_OUTCOMES.has(entry.ticket.outcome);
    if (!isFailure && !FINISHED_OUTCOMES.has(entry.ticket.outcome)) continue;
    eligible++;
    if (isFailure) failed++;
  }
  return eligible < MIN_RUNS_FOR_ESTIMATE ? null : failed / eligible;
}

/**
 * Computes the non-environment failure rate over comparable run-started Ticket records in the
 * recent cohort, or null when fewer than `MIN_RUNS_FOR_ESTIMATE` eligible records exist.
 */
export function failureRate(
  records: readonly EstimateRecord[],
  target: ComparableHistoryTarget,
): number | null {
  if (target.provider === null) return null;
  return computeFailureRate(selectComparableHistory(records, target));
}

function resolveCorrectionLines(
  key: string,
  reworked: boolean,
  measuredCorrectionLines: ReadonlyMap<string, number> | undefined,
): number | null {
  if (!reworked) return null;
  const measured = measuredCorrectionLines?.get(key);
  return measured !== undefined && Number.isFinite(measured) && measured >= 0 ? measured : null;
}

function extractReworkSamples(
  history: readonly ComparableTicketRecord[],
  measuredLines: ReadonlyMap<string, number> | undefined,
  measuredCorrectionLines: ReadonlyMap<string, number> | undefined,
): readonly ReworkSample[] {
  const samples: ReworkSample[] = [];
  for (const entry of history) {
    if (!FINISHED_OUTCOMES.has(entry.ticket.outcome)) continue;
    const reviewerRuns = entry.runs.filter((run) => run.role === "reviewer");
    if (reviewerRuns.length === 0) continue;
    const lines = resolveChangedLines(entry.ticket, entry.key, measuredLines);
    const bucket = lines !== null && lines >= 0 ? bucketForLines(lines) : null;
    const reworked = reviewerRuns.some((run) => run.outcome === "committed");
    samples.push({
      reworked,
      bucket,
      correctionLines: resolveCorrectionLines(entry.key, reworked, measuredCorrectionLines),
    });
  }
  return samples;
}

function ratioReworked(samples: readonly ReworkSample[]): number {
  let reworked = 0;
  for (const sample of samples) {
    if (sample.reworked) reworked++;
  }
  return reworked / samples.length;
}

function medianCorrectionSize(samples: readonly ReworkSample[]): number | null {
  const corrections: number[] = [];
  for (const sample of samples) {
    if (sample.reworked && sample.correctionLines !== null) {
      corrections.push(sample.correctionLines);
    }
  }
  return corrections.length < MIN_RUNS_FOR_ESTIMATE ? null : percentile(corrections, 0.5);
}

function selectReworkSamples(
  history: readonly ComparableTicketRecord[],
  size: EstimateSize | null | undefined,
  measuredLines: ReadonlyMap<string, number> | undefined,
  measuredCorrectionLines: ReadonlyMap<string, number> | undefined,
): readonly ReworkSample[] | null {
  const samples = extractReworkSamples(history, measuredLines, measuredCorrectionLines);
  if (samples.length < MIN_RUNS_FOR_ESTIMATE) return null;
  if (size !== null && size !== undefined) {
    const bucketSamples = samples.filter((sample) => sample.bucket === size.label);
    if (bucketSamples.length >= MIN_RUNS_FOR_ESTIMATE) {
      return bucketSamples;
    }
  }
  return samples;
}

function computeReworkStats(
  history: readonly ComparableTicketRecord[],
  size: EstimateSize | null | undefined,
  measuredLines: ReadonlyMap<string, number> | undefined,
  measuredCorrectionLines: ReadonlyMap<string, number> | undefined,
): ReworkStats {
  const selected = selectReworkSamples(history, size, measuredLines, measuredCorrectionLines);
  if (selected === null) return { reworkRate: null, reviewerCorrectionSize: null };
  return {
    reworkRate: ratioReworked(selected),
    reviewerCorrectionSize: medianCorrectionSize(selected),
  };
}

/**
 * Computes the reviewer rework rate over finished comparable tickets with a Reviewer Run record,
 * scoped to the target size bucket when at least `MIN_RUNS_FOR_ESTIMATE` eligible samples exist
 * there and falling back to the model cohort otherwise.
 */
export function reworkRate(
  records: readonly EstimateRecord[],
  target: EstimateTarget,
  measuredLines?: ReadonlyMap<string, number>,
): number | null {
  if (target.provider === null) return null;
  const history = selectComparableHistory(records, target);
  return computeReworkStats(history, target.size, measuredLines, undefined).reworkRate;
}

/**
 * Computes the median reviewer correction size over reworked tickets in the same comparable group
 * selected for `reworkRate`, returning null when fewer than `MIN_RUNS_FOR_ESTIMATE` reworked
 * tickets in that group have complete measured corrections.
 */
export function reviewerCorrectionSize(
  records: readonly EstimateRecord[],
  target: EstimateTarget,
  measuredLines?: ReadonlyMap<string, number>,
  measuredCorrectionLines?: ReadonlyMap<string, number>,
): number | null {
  if (target.provider === null) return null;
  const history = selectComparableHistory(records, target);
  return computeReworkStats(history, target.size, measuredLines, measuredCorrectionLines)
    .reviewerCorrectionSize;
}

/**
 * Computes the complete pre-run estimate (ranges plus failure rate, rework rate and typical
 * reviewer correction size) for a target ticket from one comparable history selection, or null
 * when ranges cannot be estimated.
 */
export function estimateTicket(
  records: readonly EstimateRecord[],
  target: EstimateTarget,
  measuredLines?: ReadonlyMap<string, number>,
  measuredCorrectionLines?: ReadonlyMap<string, number>,
): TicketEstimate | null {
  if (target.provider === null) return null;
  const history = selectComparableHistory(records, target);
  const ranges = predictRangesFromHistory(
    history,
    { ...target, provider: target.provider },
    measuredLines,
  );
  if (ranges === null) return null;
  const rework = computeReworkStats(history, target.size, measuredLines, measuredCorrectionLines);
  return {
    ...ranges,
    failureRate: computeFailureRate(history),
    reworkRate: rework.reworkRate,
    reviewerCorrectionSize: rework.reviewerCorrectionSize,
  };
}

function combineRangesQuadrature(ranges: readonly EstimateRange[]): EstimateRange {
  let median = 0;
  let lowDeviationSq = 0;
  let highDeviationSq = 0;
  for (const range of ranges) {
    median += range.median;
    const lowDev = range.median - range.low;
    const highDev = range.high - range.median;
    lowDeviationSq += lowDev * lowDev;
    highDeviationSq += highDev * highDev;
  }
  const low = Math.max(0, median - Math.sqrt(lowDeviationSq));
  const high = median + Math.sqrt(highDeviationSq);
  return { low, median, high };
}

function combineOptionalMetric(
  estimates: readonly FeatureEstimateRanges[],
  pick: (estimate: FeatureEstimateRanges) => EstimateRange | null,
): EstimateRange | null {
  const ranges: EstimateRange[] = [];
  for (const estimate of estimates) {
    const range = pick(estimate);
    if (range === null) return null;
    ranges.push(range);
  }
  return combineRangesQuadrature(ranges);
}

/**
 * Combines estimates across a feature's remaining agent tickets in quadrature, returning null when
 * none have estimates. A token metric is null if any estimated remaining ticket lacks it.
 */
export function combineFeatureEstimates(
  tickets: readonly FeatureTicketEstimateInput[],
): FeatureEstimate | null {
  let totalCount = 0;
  const contributing: FeatureEstimateRanges[] = [];
  for (const ticket of tickets) {
    if (!REMAINING_AGENT_STATES.has(ticket.state)) continue;
    totalCount++;
    if (ticket.estimate !== null) contributing.push(ticket.estimate);
  }
  if (contributing.length === 0) return null;
  return {
    estimatedCount: contributing.length,
    totalCount,
    durationMin: combineRangesQuadrature(contributing.map((estimate) => estimate.durationMin)),
    outputTokens: combineOptionalMetric(contributing, (estimate) => estimate.outputTokens),
    totalTokens: combineOptionalMetric(contributing, (estimate) => estimate.totalTokens),
  };
}
