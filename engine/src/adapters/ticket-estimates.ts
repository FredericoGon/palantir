import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "../config.ts";
import {
  MIN_RUNS_FOR_ESTIMATE,
  estimateTicket,
  selectComparableHistory,
  type ComparableHistoryTarget,
  type ComparableTicketRecord,
  type EstimateRecord,
  type EstimateRetroRecord,
  type EstimateRunRecord,
  type EstimateTicketRecord,
  type EstimateTokens,
  type TicketEstimate,
} from "../core/estimate.ts";
import { RECORDS_DIR, RECORDS_FILE } from "../records.ts";
import type { ProviderName } from "../roles.ts";
import { modelForRole } from "../session.ts";
import type { TicketSize } from "../tickets.ts";
import { batchChangedLinesDetailed, type ChangedLinesMeasurement } from "./changed-lines.ts";

export const ESTIMATABLE_TICKET_STATES: ReadonlySet<string> = new Set([
  "ready",
  "paused",
  "answered",
  "waiting-for-answer",
  "branch-kept",
  "skipped",
]);

const FINISHED_OUTCOMES: ReadonlySet<string> = new Set(["done", "ready-for-human"]);
const CORRECTION_KEY_PREFIX = "correction:";

export type ChangedLinesBatcher = (
  cwd: string,
  commitLists: ReadonlyMap<string, readonly string[]>,
  ticketsDir: string,
) => ReadonlyMap<string, number | ChangedLinesMeasurement>;

export interface TicketEstimateSubject {
  readonly id: string;
  readonly state: string;
  readonly size: TicketSize | null;
  readonly small: boolean;
}

export interface ComputeTicketEstimatesOptions {
  readonly cwd: string;
  readonly config: Config;
  readonly tickets: readonly TicketEstimateSubject[];
  readonly measureChangedLines?: ChangedLinesBatcher;
}

interface ProviderCohort extends ComparableHistoryTarget {
  readonly provider: ProviderName;
}

interface ResolvedSubject {
  readonly id: string;
  readonly cohorts: readonly ProviderCohort[];
  readonly size: TicketSize | null;
}

interface CollectedCommitLists {
  readonly commitLists: Map<string, readonly string[]>;
  readonly backfillKeys: Set<string>;
  readonly correctionKeys: Map<string, string>;
}

interface MeasuredEstimateLines {
  readonly changedLines: Map<string, number>;
  readonly correctionLines: Map<string, number>;
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finiteNumberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function parseTokens(raw: unknown): EstimateTokens | undefined {
  if (!isJsonObject(raw)) return undefined;
  return {
    input: finiteNumberOrNull(raw.input),
    output: finiteNumberOrNull(raw.output),
    cacheRead: finiteNumberOrNull(raw.cacheRead),
    cacheWrite: finiteNumberOrNull(raw.cacheWrite),
  };
}

function parseCommits(raw: unknown): {
  readonly commits: readonly string[] | undefined;
  readonly hasInvalidRef: boolean;
} {
  if (raw === undefined) return { commits: undefined, hasInvalidRef: false };
  if (!Array.isArray(raw)) return { commits: undefined, hasInvalidRef: true };
  const commits: string[] = [];
  let hasInvalidRef = false;
  for (const item of raw) {
    if (typeof item === "string" && item !== "") commits.push(item);
    else hasInvalidRef = true;
  }
  return { commits, hasInvalidRef };
}

function parseRetro(raw: unknown): EstimateRetroRecord | undefined {
  if (!isJsonObject(raw)) return undefined;
  const tokens = parseTokens(raw.tokens);
  const commits = parseCommits(raw.commits).commits;
  if (tokens === undefined && commits === undefined) return undefined;
  return {
    ...(tokens === undefined ? {} : { tokens }),
    ...(commits === undefined ? {} : { commits }),
  };
}

function parseRunRecord(raw: Record<string, unknown>): EstimateRunRecord | undefined {
  if (
    typeof raw.session !== "string" ||
    typeof raw.ticket !== "string" ||
    typeof raw.role !== "string" ||
    typeof raw.outcome !== "string"
  ) {
    return undefined;
  }
  const tokens = parseTokens(raw.tokens);
  const { commits, hasInvalidRef } = parseCommits(raw.commits);
  const retro = parseRetro(raw.retro);
  return {
    kind: "run",
    session: raw.session,
    ticket: raw.ticket,
    role: raw.role,
    provider: typeof raw.provider === "string" ? raw.provider : null,
    model: typeof raw.model === "string" ? raw.model : null,
    outcome: raw.outcome,
    ...(tokens === undefined ? {} : { tokens }),
    ...(commits === undefined ? {} : { commits }),
    ...(hasInvalidRef ? { hasInvalidCommitRef: true } : {}),
    ...(retro === undefined ? {} : { retro }),
  };
}

function parseFailure(raw: unknown): { readonly kind?: string | undefined } | undefined {
  if (!isJsonObject(raw)) return undefined;
  return typeof raw.kind === "string" ? { kind: raw.kind } : undefined;
}

function parseSavedChangedLines(raw: unknown): number | undefined {
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? raw : undefined;
}

function parseTicketRecord(raw: Record<string, unknown>): EstimateTicketRecord | undefined {
  if (
    typeof raw.session !== "string" ||
    typeof raw.ticket !== "string" ||
    typeof raw.outcome !== "string"
  ) {
    return undefined;
  }
  const changedLines = parseSavedChangedLines(raw.changedLines);
  const failure = parseFailure(raw.failure);
  return {
    kind: "ticket",
    session: raw.session,
    ticket: raw.ticket,
    ...(typeof raw.startedBy === "string" ? { startedBy: raw.startedBy } : {}),
    startedAt: typeof raw.startedAt === "string" ? raw.startedAt : "",
    endedAt: typeof raw.endedAt === "string" ? raw.endedAt : "",
    outcome: raw.outcome,
    ...(raw.check !== undefined && raw.check !== null ? { check: raw.check } : {}),
    ...(changedLines === undefined ? {} : { changedLines }),
    ...(failure === undefined ? {} : { failure }),
  };
}

function parseEstimateRecordLine(line: string): EstimateRecord | undefined {
  if (line.trim() === "") return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (!isJsonObject(parsed)) return undefined;
  if (parsed.kind === "run") return parseRunRecord(parsed);
  if (parsed.kind === "ticket") return parseTicketRecord(parsed);
  return undefined;
}

/** Reads Run and Ticket records from this project's `.isengard/runs.jsonl` without modifying it. */
export function readEstimateRecords(projectDir: string): EstimateRecord[] {
  let text: string;
  try {
    text = readFileSync(join(projectDir, RECORDS_DIR, RECORDS_FILE), "utf8");
  } catch {
    return [];
  }
  const records: EstimateRecord[] = [];
  for (const line of text.split("\n")) {
    const record = parseEstimateRecordLine(line);
    if (record !== undefined) records.push(record);
  }
  return records;
}

function addUniqueCommits(
  target: string[],
  seen: Set<string>,
  shas: readonly string[] | undefined,
): void {
  if (shas === undefined) return;
  for (const sha of shas) {
    if (sha === "" || seen.has(sha)) continue;
    seen.add(sha);
    target.push(sha);
  }
}

/** Collects deduplicated commit SHAs from paired Run records and their Retro records in one `(session, ticket)`. */
export function collectSessionTicketCommits(runs: readonly EstimateRunRecord[]): string[] {
  const seen = new Set<string>();
  const commits: string[] = [];
  for (const run of runs) {
    addUniqueCommits(commits, seen, run.commits);
    addUniqueCommits(commits, seen, run.retro?.commits);
  }
  return commits;
}

/**
 * Collects deduplicated work commit SHAs from built-in `reviewer` Run records in one
 * `(session, ticket)`, excluding `retro.commits`. Returns null when no reviewer run committed
 * or any reviewer run has missing or invalid commit references.
 */
export function collectReviewerCorrectionCommits(
  runs: readonly EstimateRunRecord[],
): string[] | null {
  const reviewerRuns = runs.filter((run) => run.role === "reviewer");
  if (!reviewerRuns.some((run) => run.outcome === "committed")) return null;
  const seen = new Set<string>();
  const commits: string[] = [];
  for (const run of reviewerRuns) {
    if (run.hasInvalidCommitRef === true) return null;
    if (run.outcome === "committed" && (run.commits === undefined || run.commits.length === 0)) {
      return null;
    }
    addUniqueCommits(commits, seen, run.commits);
  }
  return commits.length > 0 ? commits : null;
}

function hasValidDuration(ticket: EstimateTicketRecord): boolean {
  const startMs = Date.parse(ticket.startedAt);
  const endMs = Date.parse(ticket.endedAt);
  return Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs;
}

function hasEnoughFinishedSamples(history: readonly ComparableTicketRecord[]): boolean {
  let count = 0;
  for (const entry of history) {
    if (!FINISHED_OUTCOMES.has(entry.ticket.outcome)) continue;
    if (!hasValidDuration(entry.ticket)) continue;
    count += 1;
    if (count >= MIN_RUNS_FOR_ESTIMATE) return true;
  }
  return false;
}

function addMissingHistoryCommits(
  collected: CollectedCommitLists,
  history: readonly ComparableTicketRecord[],
): void {
  for (const entry of history) {
    if (!FINISHED_OUTCOMES.has(entry.ticket.outcome)) continue;
    if (entry.ticket.changedLines !== undefined) continue;
    if (collected.backfillKeys.has(entry.key)) continue;
    const commits = collectSessionTicketCommits(entry.runs);
    if (commits.length === 0) continue;
    collected.commitLists.set(entry.key, commits);
    collected.backfillKeys.add(entry.key);
  }
}

function addCohortCorrectionCommits(
  collected: CollectedCommitLists,
  history: readonly ComparableTicketRecord[],
): void {
  const candidates: { readonly key: string; readonly commits: readonly string[] }[] = [];
  for (const entry of history) {
    if (!FINISHED_OUTCOMES.has(entry.ticket.outcome)) continue;
    const commits = collectReviewerCorrectionCommits(entry.runs);
    if (commits !== null) candidates.push({ key: entry.key, commits });
  }
  if (candidates.length < MIN_RUNS_FOR_ESTIMATE) return;
  for (const candidate of candidates) {
    const corrKey = `${CORRECTION_KEY_PREFIX}${candidate.key}`;
    if (collected.correctionKeys.has(corrKey)) continue;
    collected.commitLists.set(corrKey, candidate.commits);
    collected.correctionKeys.set(corrKey, candidate.key);
  }
}

function collectCommitLists(
  records: readonly EstimateRecord[],
  cohorts: readonly ComparableHistoryTarget[],
): CollectedCommitLists {
  const collected: CollectedCommitLists = {
    commitLists: new Map<string, readonly string[]>(),
    backfillKeys: new Set<string>(),
    correctionKeys: new Map<string, string>(),
  };
  for (const cohort of cohorts) {
    const history = selectComparableHistory(records, cohort);
    if (!hasEnoughFinishedSamples(history)) continue;
    addMissingHistoryCommits(collected, history);
    addCohortCorrectionCommits(collected, history);
  }
  return collected;
}

function splitMeasuredLines(
  raw: ReadonlyMap<string, number | ChangedLinesMeasurement>,
  collected: CollectedCommitLists,
): MeasuredEstimateLines {
  const changedLines = new Map<string, number>();
  for (const key of collected.backfillKeys) {
    const value = raw.get(key);
    if (value === undefined) continue;
    changedLines.set(key, typeof value === "number" ? value : value.lines);
  }
  const correctionLines = new Map<string, number>();
  for (const [corrKey, entryKey] of collected.correctionKeys) {
    const value = raw.get(corrKey);
    if (value !== undefined && typeof value !== "number" && value.complete) {
      correctionLines.set(entryKey, value.lines);
    }
  }
  return { changedLines, correctionLines };
}

function measureEstimateLines(
  cwd: string,
  collected: CollectedCommitLists,
  ticketsDir: string,
  measureChangedLines: ChangedLinesBatcher | undefined,
): MeasuredEstimateLines {
  const empty: MeasuredEstimateLines = {
    changedLines: new Map<string, number>(),
    correctionLines: new Map<string, number>(),
  };
  if (collected.commitLists.size === 0) return empty;
  const batcher: ChangedLinesBatcher = measureChangedLines ?? batchChangedLinesDetailed;
  let raw: ReadonlyMap<string, number | ChangedLinesMeasurement>;
  try {
    raw = batcher(cwd, collected.commitLists, ticketsDir);
  } catch {
    return empty;
  }
  return splitMeasuredLines(raw, collected);
}

function resolveSubjects(
  config: Config,
  subjects: readonly TicketEstimateSubject[],
): {
  readonly resolved: ResolvedSubject[];
  readonly cohorts: ComparableHistoryTarget[];
} {
  if (!config.pipeline.includes("implementer")) return { resolved: [], cohorts: [] };
  const hasCheck = (config.check?.length ?? 0) > 0;
  const resolved: ResolvedSubject[] = [];
  const uniqueCohorts = new Map<string, ComparableHistoryTarget>();
  for (const subject of subjects) {
    if (!ESTIMATABLE_TICKET_STATES.has(subject.state)) continue;
    const cohorts = config.providers.map((provider): ProviderCohort => {
      const model = modelForRole(config, provider, "implementer", undefined, subject.small);
      const cohort = { provider, model, hasCheck };
      uniqueCohorts.set(JSON.stringify([provider, model, hasCheck]), cohort);
      return cohort;
    });
    resolved.push({ id: subject.id, cohorts, size: subject.size });
  }
  return { resolved, cohorts: [...uniqueCohorts.values()] };
}

/**
 * Computes pre-run estimates for eligible tickets from this project's `.isengard/runs.jsonl`,
 * running at most one shared Git changed-lines batch across all eligible comparable cohorts.
 */
export function computeTicketEstimates(
  options: ComputeTicketEstimatesOptions,
): Map<string, ReadonlyMap<string, TicketEstimate | null>> {
  const { resolved, cohorts } = resolveSubjects(options.config, options.tickets);
  const estimates = new Map<string, ReadonlyMap<string, TicketEstimate | null>>();
  if (resolved.length === 0) return estimates;

  const records = readEstimateRecords(options.cwd);

  const collected = collectCommitLists(records, cohorts);
  const measured = measureEstimateLines(
    options.cwd,
    collected,
    options.config.ticketsDir,
    options.measureChangedLines,
  );

  for (const item of resolved) {
    const byProvider = new Map<string, TicketEstimate | null>();
    for (const cohort of item.cohorts) {
      byProvider.set(
        cohort.provider,
        estimateTicket(
          records,
          { ...cohort, size: item.size },
          measured.changedLines,
          measured.correctionLines,
        ),
      );
    }
    estimates.set(item.id, byProvider);
  }
  return estimates;
}
