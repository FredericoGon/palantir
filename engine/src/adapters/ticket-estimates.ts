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
import { batchChangedLines } from "./changed-lines.ts";

export const ESTIMATABLE_TICKET_STATES: ReadonlySet<string> = new Set([
  "ready",
  "paused",
  "answered",
  "waiting-for-answer",
  "branch-kept",
  "skipped",
]);

const FINISHED_OUTCOMES: ReadonlySet<string> = new Set(["done", "ready-for-human"]);

export type ChangedLinesBatcher = (
  cwd: string,
  commitLists: ReadonlyMap<string, readonly string[]>,
  ticketsDir: string,
) => Map<string, number>;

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

function parseCommits(raw: unknown): readonly string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const commits: string[] = [];
  for (const item of raw) {
    if (typeof item === "string" && item !== "") commits.push(item);
  }
  return commits;
}

function parseRetro(raw: unknown): EstimateRetroRecord | undefined {
  if (!isJsonObject(raw)) return undefined;
  const tokens = parseTokens(raw.tokens);
  const commits = parseCommits(raw.commits);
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
  const commits = parseCommits(raw.commits);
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
  commitLists: Map<string, readonly string[]>,
  history: readonly ComparableTicketRecord[],
): void {
  for (const entry of history) {
    if (!FINISHED_OUTCOMES.has(entry.ticket.outcome)) continue;
    if (entry.ticket.changedLines !== undefined) continue;
    if (commitLists.has(entry.key)) continue;
    const commits = collectSessionTicketCommits(entry.runs);
    if (commits.length > 0) commitLists.set(entry.key, commits);
  }
}

function collectMissingCommitLists(
  records: readonly EstimateRecord[],
  cohorts: readonly ComparableHistoryTarget[],
): Map<string, readonly string[]> {
  const commitLists = new Map<string, readonly string[]>();
  for (const cohort of cohorts) {
    const history = selectComparableHistory(records, cohort);
    if (!hasEnoughFinishedSamples(history)) continue;
    addMissingHistoryCommits(commitLists, history);
  }
  return commitLists;
}

function measureMissingChangedLines(
  cwd: string,
  commitLists: ReadonlyMap<string, readonly string[]>,
  ticketsDir: string,
  measureChangedLines: ChangedLinesBatcher | undefined,
): Map<string, number> {
  if (commitLists.size === 0) return new Map<string, number>();
  const batcher = measureChangedLines ?? batchChangedLines;
  try {
    return batcher(cwd, commitLists, ticketsDir);
  } catch {
    return new Map<string, number>();
  }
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

  const commitLists = collectMissingCommitLists(records, cohorts);
  const measuredLines = measureMissingChangedLines(
    options.cwd,
    commitLists,
    options.config.ticketsDir,
    options.measureChangedLines,
  );

  for (const item of resolved) {
    const byProvider = new Map<string, TicketEstimate | null>();
    for (const cohort of item.cohorts) {
      byProvider.set(
        cohort.provider,
        estimateTicket(records, { ...cohort, size: item.size }, measuredLines),
      );
    }
    estimates.set(item.id, byProvider);
  }
  return estimates;
}
