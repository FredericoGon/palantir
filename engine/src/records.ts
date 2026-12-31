import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
  AnalysisAttempt,
  AnalysisOutcome,
  AnalysisRecord,
  AnalysisResult,
} from "./core/analysis.ts";
import type {
  CheckAttempt,
  CheckCommandResult,
  CheckOutcome,
  CheckRecord,
} from "./core/check.ts";
import type { FailureKind, RunFailure } from "./core/failure.ts";
import type { MergeQuestionStart, MergeRecord } from "./core/merge-check.ts";
import type { SwitchedFrom } from "./core/quota.ts";
import type { ReviewReport, ReviewVerdict } from "./core/review-report.ts";
import type { TicketSize } from "./tickets.ts";

export type {
  AnalysisAttempt,
  AnalysisOutcome,
  AnalysisRecord,
  AnalysisResult,
  CheckAttempt,
  CheckCommandResult,
  CheckOutcome,
  CheckRecord,
  FailureKind,
  MergeRecord,
  RunFailure,
  SwitchedFrom,
};

export const RECORD_SCHEMA_VERSION = 13;
export const RECORDS_DIR = ".isengard";
export const RECORDS_FILE = "runs.jsonl";

export interface Tokens {
  input: number | null;
  output: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
}

export const UNKNOWN_TOKENS: Tokens = { input: null, output: null, cacheRead: null, cacheWrite: null };

/** How a ticket's pipeline ended: the ticket's own outcome. */
/** `ready-for-human`: the work is finished but a human check remains, so a draft pull request was opened. */
/** `merged`, `look-again` and `not-merged` are the outcomes of `isengard merge`; `not-merged` is not `failed`. */
/** `fixed` and `not-fixed` are the outcomes of `isengard fix`; `not-fixed` is not `failed`, and a ticket keeps the state it had before it. `fixed` is not the check's own `fixed` result. */
export type TicketOutcome =
  | "done"
  | "ready-for-human"
  | "check-failed"
  | "blocked"
  | "no-commits"
  | "failed"
  | "asked"
  | "paused"
  | "merged"
  | "look-again"
  | "not-merged"
  | "fixed"
  | "not-fixed";

/** The low limit that paused a ticket before a later role started. */
export interface RecordedLowLimit {
  readonly limit: string;
  readonly remaining: number;
  readonly remainingPercent: number;
  readonly minQuotaPercent: number;
  /** ISO timestamp when the limit resets, omitted when unknown. */
  readonly resetsAt?: string;
  readonly reason: string;
}

/** Where a paused ticket continues from, recorded on a `paused` ticket record. */
export interface TicketPause {
  readonly role: string;
  readonly provider: string;
  /** The Question number when the pause happened while resuming after an answer. */
  readonly question?: number;
  /** Set when the ticket paused before or during the check fix-up: continuing runs the check first. */
  readonly checkFixUp?: true;
  /** Present while the ticket is in the Analysis phase, even before its first fix-up. */
  readonly analysisFixUpsUsed?: number;
}

/** A ticket's active pause state, derived from its latest ticket record. */
export interface PausedTicketRecord extends TicketPause {
  readonly limit: string | null;
  readonly resetsAt: string | null;
  readonly failure?: RunFailure;
  readonly lowLimit?: RecordedLowLimit;
}

export type StartedBy = "run" | "answer" | "watch" | "plan" | "merge" | "fix";

/** How one run ended: it committed, it ended without committing, it failed, or it asked a Question. Never a ticket outcome. */
export type RunOutcome = "committed" | "no-commits" | "failed" | "asked";

/** How a run started: `new` on a fresh branch, `resumed` in the asking run's agent session, `fresh` as that role again without it. */
export type RunStart = "new" | "resumed" | "fresh";

export type RetroOutcome = "done" | "skipped" | "failed";
export type FindingKind = "project-lesson" | "role-lesson" | "setup-issue" | "glossary-suggestion";

/** What a run's retro did. Its commits and tokens are kept apart from the run's. */
export interface RetroRecord {
  outcome: RetroOutcome;
  /** Why the retro was skipped or failed. */
  reason?: string;
  tokens: Tokens;
  commits: string[];
  findings: { kind: FindingKind; summary: string }[];
}

export interface RecordedReviewReport extends ReviewReport {
  readonly commit: string;
}

/** One per run, appended as soon as the run ends. `outcome` is how the run itself ended, not the ticket. */
export interface RunRecord {
  schemaVersion: typeof RECORD_SCHEMA_VERSION;
  kind: "run";
  session: string;
  project: string;
  ticket: string;
  ticketPath: string;
  role: string;
  /** The first 12 hex characters of the SHA-256 of the role's assembled text, before the run's own details were added. */
  roleHash: string;
  provider: string | null;
  /** The configured model used for matching runs. */
  model: string | null;
  effort?: string;
  /** The exact model identifier reported by the Provider when it differs from the configured model. */
  resolvedModel?: string;
  /** When Antigravity ran the role on another model instead of its usual one, the usual model and why. */
  switchedFrom?: SwitchedFrom;
  startedAt: string;
  endedAt: string;
  outcome: RunOutcome;
  /** Why the run failed, when its outcome is `failed`. */
  failure?: RunFailure;
  /** The number of the Question the run asked, when its outcome is `asked`. */
  question?: number;
  /** The branch and start kept locally when the merger asks a Question. */
  mergeQuestion?: MergeQuestionStart;
  start: RunStart;
  /** Why the run started `fresh` instead of resuming. */
  startReason?: string;
  /** True for the one run that fixes a failing check. */
  checkFixUp?: true;
  /** True for an Analysis fix-up, including one spent on the Check or resumed after an answer. */
  analysisFixUp?: true;
  /** The agent session the run used, when the provider reported one. */
  agentSession?: string;
  tokens: Tokens;
  branch: string;
  commits: string[];
  retro: RetroRecord;
  /** The report for a ticket's reviewer run, or null when no report was accepted. */
  report?: RecordedReviewReport | null;
}

/** One per ticket per session, appended once the ticket's pipeline ends, after its run records. */
export interface TicketRecord {
  schemaVersion: typeof RECORD_SCHEMA_VERSION;
  kind: "ticket";
  session: string;
  project: string;
  ticket: string;
  ticketPath: string;
  /** The parsed ticket size when its pipeline started, if present and valid. */
  size?: TicketSize;
  /** Total added plus deleted lines across commits produced in this pipeline, excluding tickets, lockfiles, binary and generated files. */
  changedLines?: number;
  branch: string;
  /** When the ticket's pipeline started. */
  startedAt: string;
  /** The ticket file's blob id on the base ref when the pipeline started; null when it could not be read. */
  ticketBlob: string | null;
  /** What started the session: `isengard run`, `answer`, `watch`, `plan` or `merge`. */
  startedBy: StartedBy;
  endedAt: string;
  outcome: TicketOutcome;
  /** The ticket branch's head when this result was recorded. */
  commit?: string;
  /** The merge was allowed despite a recorded failure at the pull request's head. */
  acceptedFailure?: true;
  /** Why the ticket failed or paused, when a run failed. */
  failure?: RunFailure;
  /** The low limit that paused the ticket, when the role never started. */
  lowLimit?: RecordedLowLimit;
  /** Where a paused ticket continues from, when the outcome is `paused`. */
  pause?: TicketPause;
  /** Result of the project's check when it ran in this pipeline. */
  check?: CheckRecord;
  /** Result of the project's Analysis when it ran in this pipeline. */
  analysis?: AnalysisRecord;
  pullRequest: string | null;
  /** The verdict shown when a ticket's pipeline with a reviewer opened its pull request. */
  review?: { readonly verdict: ReviewVerdict | "none"; readonly reason?: string };
  /** The Question the pipeline stopped on, when the outcome is `asked`. */
  question?: RecordedQuestion;
  /** The answered analysis Question whose continuation failed before it finished. */
  analysisQuestion?: RecordedQuestion;
  /** Why the pull request was not merged or the ticket not fixed, when the outcome is `not-merged` or `not-fixed`. */
  reason?: string;
  /** What a merge's own check did, when Isengard ran it; not the same as `check`. */
  merge?: MergeRecord;
  /** What a fix did; present on the ticket record of an `isengard fix`. */
  fix?: FixRecord;
}

export interface RecordedQuestion {
  readonly number: number;
  readonly text: string;
  readonly role: string;
  readonly analysisFixUpsUsed?: number;
  readonly publicationStatus?: "done" | "ready-for-human";
}

/** A comment sent to the fixer, as the record keeps it. */
export interface FixCommentRecord {
  label: string;
  id: string;
  kind: "thread" | "review" | "comment";
  path: string | null;
  line: number | null;
  url: string;
  /** What the comment said, kept so that a fix resumed after a Question can start fresh with it. Absent in older records. */
  body?: string;
  /** Whether its thread was outdated. */
  outdated?: boolean;
  /** The diff lines GitHub shows above it. */
  diffHunk?: string;
}

/** A thread already handled that the fixer was told to leave alone, as the record keeps it. */
export interface FixHandledThreadRecord {
  id: string;
  path: string;
  line: number | null;
  outdated: boolean;
  comments: { id: string; body: string; url: string }[];
}

/** What `isengard fix` keeps of a fix in the ticket record. The note stays in the local records and goes nowhere else. */
export interface FixRecord {
  /** The developer's note, or null when the fix had none. */
  note: string | null;
  /** The comments sent to the fixer, by label (`C1`, `C2`, …); later fixes read their ids to know what was handled. Absent in older records. */
  comments?: FixCommentRecord[];
  /** The fixer's report by label, or null when it never gave one. */
  report: Record<string, { result: string; explanation: string }> | null;
  /** The ticket branch's commit the fix started from; a resumed fix keeps the asking fix's. */
  startCommit: string;
  /** What the fix was given besides the comments, kept for a resume after its Question: the threads left alone, an earlier `check-failed` fix and whether the ticket was `check-failed`. */
  handledThreads?: FixHandledThreadRecord[];
  earlierCheckFailed?: boolean;
  checkFailed?: boolean;
  /** Whether this fix carried on after its own Question: an unsuccessful one then passes over the `asked` record of the fix that asked. */
  resumed?: boolean;
  /** The summary comment's URL, when it was posted and GitHub told it. */
  summaryComment: string | null;
  /** Where the commits of an unsuccessful fix were kept (ADR 0015), when it made any; absent on a successful one. */
  failedRef?: string | null;
  /** What went wrong after the push, such as a comment that failed, or commits of an unsuccessful fix that couldn't be kept. */
  warnings: string[];
}

/** Adds usage across turns, keeping a count unknown when neither turn reports it. */
export function addTokens(a: Tokens | undefined, b: Tokens): Tokens {
  if (!a) return b;
  const add = (x: number | null, y: number | null) =>
    x === null && y === null ? null : (x ?? 0) + (y ?? 0);
  return {
    input: add(a.input, b.input),
    output: add(a.output, b.output),
    cacheRead: add(a.cacheRead, b.cacheRead),
    cacheWrite: add(a.cacheWrite, b.cacheWrite),
  };
}

/** Sandcastle's per-iteration usage figures, added up; unknown when no iteration reported any. */
export function sumUsage(
  iterations: readonly {
    usage?: {
      inputTokens: number;
      outputTokens: number;
      cacheReadInputTokens: number;
      cacheCreationInputTokens: number;
    };
  }[],
): Tokens {
  const reported = iterations.flatMap((i) => (i.usage ? [i.usage] : []));
  if (reported.length === 0) return { ...UNKNOWN_TOKENS };
  const add = (pick: (u: (typeof reported)[number]) => number) => reported.reduce((n, u) => n + pick(u), 0);
  return {
    input: add((u) => u.inputTokens),
    output: add((u) => u.outputTokens),
    cacheRead: add((u) => u.cacheReadInputTokens),
    cacheWrite: add((u) => u.cacheCreationInputTokens),
  };
}

const IGNORE_CONTENT = "*\n";

/**
 * Creates the folder and its own ignore file, which hides everything in it from git. An ignore file that is already
 * there stays as it is: it may be committed, and changing it would leave the checkout with uncommitted changes.
 */
export function ensureRecordsDir(projectDir: string): string {
  const dir = join(projectDir, RECORDS_DIR);
  mkdirSync(dir, { recursive: true });
  const ignore = join(dir, ".gitignore");
  if (!existsSync(ignore)) writeFileSync(ignore, IGNORE_CONTENT);
  return dir;
}

/** One per answer given to a Question. It closes that Question: a Question is open until an answer record names it. */
export interface AnswerRecord {
  schemaVersion: typeof RECORD_SCHEMA_VERSION;
  kind: "answer";
  project: string;
  ticket: string;
  /** The number of the Question answered. */
  question: number;
  text: string;
  answeredAt: string;
  /** The answer commit, kept for a merger's resume. */
  commit?: string;
  /** Whether answering started a resume. */
  resumed: boolean;
}

/** One per `isengard retry`: lifts the watch's skip of a ticket whose last attempt needed a human. */
export interface RetryRecord {
  schemaVersion: typeof RECORD_SCHEMA_VERSION;
  kind: "retry";
  project: string;
  ticket: string;
  when: string;
}

/** Appends one record to the project's run log, creating the folder and its own ignore file first. */
export function appendRecord(projectDir: string, record: RunRecord | TicketRecord | AnswerRecord | RetryRecord): void {
  appendFileSync(join(ensureRecordsDir(projectDir), RECORDS_FILE), `${JSON.stringify(record)}\n`);
}

/** Each ticket's outcome in its latest ticket record that isn't `not-fixed`, by ticket id. Lines that can't be read are ignored. */
export function lastTicketOutcomes(projectDir: string): Map<string, string> {
  const outcomes = new Map<string, string>();
  let text: string;
  try {
    text = readFileSync(join(projectDir, RECORDS_DIR, RECORDS_FILE), "utf8");
  } catch {
    return outcomes;
  }
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const record = JSON.parse(line);
      if (record?.kind === "ticket" && typeof record.ticket === "string" && !isNotFixed(record)) outcomes.set(record.ticket, record.outcome);
    } catch {
      // A torn or foreign line says nothing about a ticket.
    }
  }
  return outcomes;
}

/** How a ticket's latest fix ended, as `isengard tickets` shows it; never carries the developer's note. */
export interface LastFixSummary {
  readonly outcome: "fixed" | "not-fixed";
  readonly reason: string | null;
  readonly failedRef: string | null;
}

export interface LatestTicketSummary {
  /** Null when the only records of the ticket are unsuccessful fixes, as when its pull request was made on another computer. */
  readonly outcome: string | null;
  readonly pullRequest: string | null;
  /** The ticket's latest fix: set by a `fixed` or `not-fixed` record and cleared by any later record of another outcome. */
  readonly lastFix: LastFixSummary | null;
  /** Analysis history and Question metadata for continuing an unfinished Analysis phase. */
  readonly analysis?: AnalysisRecord;
  readonly analysisQuestion?: RecordedQuestion | undefined;
}

export function storedAnalysis(raw: unknown): AnalysisRecord | undefined {
  if (!isJsonObject(raw) || !Array.isArray(raw.attempts)) return undefined;
  if (!raw.attempts.every(isJsonObject)) return undefined;
  if (raw.outcome !== "passed" && raw.outcome !== "fixed" && raw.outcome !== "refused" && raw.outcome !== "not-analyzed") {
    return undefined;
  }
  return raw as unknown as AnalysisRecord;
}

/** The failure on the latest ticket record for this exact head, if that record reports one. */
export function recordedFailureAtHead(projectDir: string, ticketId: string, commit: string): "analysis" | "check" | undefined {
  let text: string;
  try {
    text = readFileSync(join(projectDir, RECORDS_DIR, RECORDS_FILE), "utf8");
  } catch {
    return undefined;
  }
  for (const line of text.trimEnd().split("\n").reverse()) {
    try {
      const record: unknown = JSON.parse(line);
      if (!isJsonObject(record) || record.kind !== "ticket" || record.ticket !== ticketId || record.commit !== commit) continue;
      return recordedFailure(record);
    } catch {
      // A torn or foreign line says nothing about a ticket.
    }
  }
  return undefined;
}

function recordedFailure(record: Record<string, unknown>): "analysis" | "check" | undefined {
  if (record.outcome !== "check-failed") return undefined;
  const analysis = storedAnalysis(record.analysis);
  if (analysis?.outcome === "refused") return "analysis";
  if (isJsonObject(record.check) && record.check.outcome === "failed") return "check";
  return undefined;
}

function storedQuestion(raw: unknown): RecordedQuestion | undefined {
  if (!isJsonObject(raw) || typeof raw.number !== "number" || typeof raw.text !== "string" || typeof raw.role !== "string") {
    return undefined;
  }
  const { number, text, role, analysisFixUpsUsed, publicationStatus } = raw;
  return {
    number, text, role,
    ...(typeof analysisFixUpsUsed === "number" ? { analysisFixUpsUsed } : {}),
    ...(publicationStatus === "done" || publicationStatus === "ready-for-human" ? { publicationStatus } : {}),
  };
}

/** The ticket's latest fix after `parsed`: a `not-fixed` one is added to the state, a `fixed` one is the state. */
function lastFixAfter(parsed: Record<string, unknown>): LastFixSummary | null {
  if (parsed.outcome === "fixed") return { outcome: "fixed", reason: null, failedRef: null };
  if (parsed.outcome !== "not-fixed") return null;
  const fix = isJsonObject(parsed.fix) ? parsed.fix : {};
  return {
    outcome: "not-fixed",
    reason: typeof parsed.reason === "string" ? parsed.reason : null,
    failedRef: typeof fix.failedRef === "string" ? fix.failedRef : null,
  };
}

/** Whether a ticket record is a fix that asked a Question. */
const isAskedFix = (parsed: Record<string, unknown>): boolean =>
  parsed.outcome === "asked" && isJsonObject(parsed.fix) && parsed.fix.resumed !== true;

/** Whether a ticket record is an unsuccessful fix that carried on after its own Question: the state is then the one before the fix that asked. */
const isResumedNotFixed = (parsed: Record<string, unknown>): boolean =>
  parsed.outcome === "not-fixed" && isJsonObject(parsed.fix) && parsed.fix.resumed === true;

/** The summary after one ticket record: an unsuccessful fix leaves the ticket as it was, and only adds its `lastFix`. */
function summaryAfter(
  parsed: Record<string, unknown>,
  outcome: string,
  before: LatestTicketSummary | undefined,
): LatestTicketSummary {
  const lastFix = lastFixAfter(parsed);
  if (outcome === "not-fixed") return { outcome: null, pullRequest: null, ...before, lastFix };
  const pullRequest = typeof parsed.pullRequest === "string" ? parsed.pullRequest : null;
  const question = analysisQuestionAfter(parsed, outcome, before?.analysisQuestion);
  const analysis = outcome === "paused" || outcome === "asked" || question !== undefined
    ? storedAnalysis(parsed.analysis) : undefined;
  return {
    outcome, pullRequest, lastFix,
    ...(analysis ? { analysis } : {}),
    ...(question?.publicationStatus !== undefined ? { analysisQuestion: question } : {}),
  };
}

function analysisQuestionAfter(
  parsed: Record<string, unknown>, outcome: string, before: RecordedQuestion | undefined,
): RecordedQuestion | undefined {
  if (outcome === "asked") return storedQuestion(parsed.question);
  if (outcome === "failed") return storedQuestion(parsed.analysisQuestion);
  if (outcome === "paused" && before !== undefined && isJsonObject(parsed.pause) && parsed.pause.question === before.number) {
    return before;
  }
  return undefined;
}

function clearRetriedAnalysisQuestion(records: Map<string, LatestTicketSummary | undefined>, ticketId: string): void {
  const record = records.get(ticketId);
  if (record?.analysisQuestion) records.set(ticketId, { ...record, analysisQuestion: undefined });
}

/**
 * Each ticket's outcome and pull request link in its latest ticket record that isn't `not-fixed` (an unsuccessful fix
 * leaves the ticket as it was), by ticket id, with the ticket's latest fix. Lines that can't be read are ignored.
 */
export function lastTicketRecords(projectDir: string): Map<string, LatestTicketSummary> {
  const latest = new Map<string, LatestTicketSummary>();
  const beforeAsked = new Map<string, LatestTicketSummary | undefined>();
  let text: string;
  try {
    text = readFileSync(join(projectDir, RECORDS_DIR, RECORDS_FILE), "utf8");
  } catch {
    return latest;
  }
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (!isJsonObject(parsed) || typeof parsed.ticket !== "string") continue;
      if (parsed.kind === "retry") {
        clearRetriedAnalysisQuestion(latest, parsed.ticket);
        clearRetriedAnalysisQuestion(beforeAsked, parsed.ticket);
      }
      if (parsed.kind !== "ticket" || typeof parsed.outcome !== "string") continue;
      const before = latest.get(parsed.ticket);
      if (isAskedFix(parsed)) beforeAsked.set(parsed.ticket, before);
      const base = isResumedNotFixed(parsed) ? beforeAsked.get(parsed.ticket) : before;
      latest.set(parsed.ticket, summaryAfter(parsed, parsed.outcome, base));
    } catch {
      // A torn or foreign line says nothing about a ticket.
    }
  }
  return latest;
}

/**
 * The Question each ticket has open, by ticket id: an `asked` ticket record with no later `answer` record for the
 * same ticket and number. Lines that can't be read are ignored.
 */
export function openQuestionRecords(projectDir: string): Map<string, RecordedQuestion> {
  const open = new Map<string, RecordedQuestion>();
  let text: string;
  try {
    text = readFileSync(join(projectDir, RECORDS_DIR, RECORDS_FILE), "utf8");
  } catch {
    return open;
  }
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const record: unknown = JSON.parse(line);
      if (!isJsonObject(record) || typeof record.ticket !== "string") continue;
      if (record.kind === "ticket" && record.outcome === "asked") {
        const question = storedQuestion(record.question);
        if (question) open.set(record.ticket, question);
      } else if (record.kind === "answer" && open.get(record.ticket)?.number === record.question) {
        open.delete(record.ticket);
      }
    } catch {
      // A torn or foreign line says nothing about a Question.
    }
  }
  return open;
}

export interface RoleSession {
  readonly sessionId: string;
  readonly model?: string;
}

function recordModel(raw: unknown): string | undefined {
  return isJsonObject(raw) && typeof raw.model === "string" && raw.model !== "" ? raw.model : undefined;
}

/** The agent session and model of a ticket's latest run record of a role and provider that has a session. */
export function lastRoleSession(
  projectDir: string,
  ticketId: string,
  role: string,
  provider: string,
): RoleSession | undefined {
  let text: string;
  try {
    text = readFileSync(join(projectDir, RECORDS_DIR, RECORDS_FILE), "utf8");
  } catch {
    return undefined;
  }
  let found: RoleSession | undefined;
  for (const line of text.split("\n")) {
    try {
      const r: unknown = JSON.parse(line);
      if (!isJsonObject(r)) continue;
      const match = r.kind === "run" && r.ticket === ticketId && r.role === role && r.provider === provider;
      if (match && typeof r.agentSession === "string" && r.agentSession !== "") {
        const model = recordModel(r);
        found = { sessionId: r.agentSession, ...(model !== undefined ? { model } : {}) };
      }
    } catch {
      // A torn or foreign line says nothing about a run.
    }
  }
  return found;
}

/** Reports from the current attempt, newest first. A pause keeps the attempt open. */
export function reviewReportsForAttempt(projectDir: string, ticketId: string): Record<string, unknown>[] {
  let text: string;
  try {
    text = readFileSync(join(projectDir, RECORDS_DIR, RECORDS_FILE), "utf8");
  } catch {
    return [];
  }
  const reports: Record<string, unknown>[] = [];
  for (const line of text.split("\n").reverse()) {
    try {
      const record: unknown = JSON.parse(line);
      if (!isJsonObject(record) || record.ticket !== ticketId) continue;
      if (record.kind === "ticket" && typeof record.outcome === "string" && record.outcome !== "paused") break;
      if (record.kind === "run" && record.role === "reviewer" && isJsonObject(record.report)) {
        reports.push(record.report);
      }
    } catch {
      // A torn or foreign line says nothing about a reviewer's report.
    }
  }
  return reports;
}

interface AskedRun {
  role: string;
  question?: number;
  agentSession?: string;
  provider?: string;
  model?: string;
  mergeQuestion?: MergeQuestionStart;
}

function parseMergeQuestion(run: unknown): MergeQuestionStart | undefined {
  if (!isJsonObject(run) || !isJsonObject(run.mergeQuestion)) return undefined;
  const { head, originHead, failedCommands } = run.mergeQuestion;
  if (typeof head !== "string" || typeof originHead !== "string") return undefined;
  return {
    head,
    originHead,
    ...(Array.isArray(failedCommands) && failedCommands.every((command): command is string => typeof command === "string")
      ? { failedCommands } : {}),
  };
}

function parseAskedRun(raw: unknown): AskedRun | undefined {
  if (!isJsonObject(raw) || raw.kind !== "run" || raw.outcome !== "asked" || typeof raw.role !== "string") {
    return undefined;
  }
  const mergeQuestion = parseMergeQuestion(raw);
  const model = recordModel(raw);
  return {
    role: raw.role,
    ...(typeof raw.question === "number" ? { question: raw.question } : {}),
    ...(typeof raw.agentSession === "string" ? { agentSession: raw.agentSession } : {}),
    ...(typeof raw.provider === "string" ? { provider: raw.provider } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(mergeQuestion ? { mergeQuestion } : {}),
  };
}

/** The role, provider, model and agent session of a ticket's latest run record that asked a Question. */
export function lastAskedRun(
  projectDir: string,
  ticketId: string,
): AskedRun | undefined {
  let text: string;
  try {
    text = readFileSync(join(projectDir, RECORDS_DIR, RECORDS_FILE), "utf8");
  } catch {
    return undefined;
  }
  let found: AskedRun | undefined;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const r: unknown = JSON.parse(line);
      if (isJsonObject(r) && r.ticket === ticketId) {
        const asked = parseAskedRun(r);
        if (asked) found = asked;
      }
    } catch {
      // A torn or foreign line says nothing about a run.
    }
  }
  return found;
}

/**
 * The provider of the most recent run record of a ticket or a plan's planner/reviewer (when `ticketId` is given, of
 * that ticket only, plans excluded), merges and fixes excluded; undefined with none. Lines that can't be read are
 * ignored.
 */
export function latestTicketProvider(projectDir: string, ticketId?: string): string | undefined {
  let text: string;
  try {
    text = readFileSync(join(projectDir, RECORDS_DIR, RECORDS_FILE), "utf8");
  } catch {
    return undefined;
  }
  let found: string | undefined;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const r: unknown = JSON.parse(line);
      if (!isJsonObject(r) || r.kind !== "run" || typeof r.provider !== "string" || typeof r.ticket !== "string") continue;
      if (!countsForLatestProvider(r.ticket, r.role, ticketId)) continue;
      found = r.provider;
    } catch {
      // A torn or foreign line says nothing about a run.
    }
  }
  return found;
}

/**
 * Each ticket's latest ticket record, by ticket id, with whether a `retry` record came after it. Records are
 * ordered by their place in the file. Lines that can't be read are ignored.
 */
export function latestAttempts(
  projectDir: string,
): Map<string, { outcome: string; ticketBlob: string | null; retried: boolean }> {
  const attempts = new Map<string, { outcome: string; ticketBlob: string | null; retried: boolean }>();
  let text: string;
  try {
    text = readFileSync(join(projectDir, RECORDS_DIR, RECORDS_FILE), "utf8");
  } catch {
    return attempts;
  }
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const record = JSON.parse(line);
      if (typeof record?.ticket !== "string") continue;
      if (record.kind === "ticket" && !isNotFixed(record)) {
        attempts.set(record.ticket, { outcome: record.outcome, ticketBlob: record.ticketBlob ?? null, retried: false });
      } else if (record.kind === "retry") {
        const attempt = attempts.get(record.ticket);
        if (attempt) attempt.retried = true;
      }
    } catch {
      // A torn or foreign line says nothing about an attempt.
    }
  }
  return attempts;
}

/** The local calendar day of a moment, as `YYYY-MM-DD`. */
export function localDay(date: Date): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/** How many ticket sessions the watch started on the local day of `now`, resumes included. */
export function watchStartsOnDay(projectDir: string, now: Date): number {
  let text: string;
  try {
    text = readFileSync(join(projectDir, RECORDS_DIR, RECORDS_FILE), "utf8");
  } catch {
    return 0;
  }
  const today = localDay(now);
  let count = 0;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const record = JSON.parse(line);
      if (record?.kind === "ticket" && record.startedBy === "watch" && localDay(new Date(record.startedAt)) === today) count++;
    } catch {
      // A torn or foreign line says nothing about the day.
    }
  }
  return count;
}

const isJsonObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Whether a record is the ticket record of an unsuccessful fix, which leaves the ticket as it was. */
const isNotFixed = (record: unknown): boolean => isJsonObject(record) && record.outcome === "not-fixed";

/** The roles whose runs say nothing of a ticket's own provider: they run on the primary, or on the provider the ticket already has. */
const NOT_TICKET_ROLES = new Set(["planner", "merger", "merge", "fixer"]);

/** The roles of a plan whose runs count in the turn of providers. */
const PLAN_ROLES = new Set(["planner", "reviewer"]);

function countsForLatestProvider(ticket: string, role: unknown, ticketId?: string): boolean {
  if (ticketId !== undefined && ticket !== ticketId) return false;
  if (ticket.endsWith("/plan")) {
    return ticketId === undefined && typeof role === "string" && PLAN_ROLES.has(role);
  }
  return typeof role !== "string" || !NOT_TICKET_ROLES.has(role);
}

function parseRecordedLowLimit(raw: unknown): RecordedLowLimit | undefined {
  if (!isJsonObject(raw)) return undefined;
  if (
    typeof raw.limit !== "string" ||
    typeof raw.remaining !== "number" ||
    typeof raw.remainingPercent !== "number" ||
    typeof raw.minQuotaPercent !== "number" ||
    typeof raw.reason !== "string"
  ) {
    return undefined;
  }
  return {
    limit: raw.limit,
    remaining: raw.remaining,
    remainingPercent: raw.remainingPercent,
    minQuotaPercent: raw.minQuotaPercent,
    ...(typeof raw.resetsAt === "string" ? { resetsAt: raw.resetsAt } : {}),
    reason: raw.reason,
  };
}

function parseRunFailure(raw: unknown): RunFailure | undefined {
  if (!isJsonObject(raw)) return undefined;
  if (typeof raw.kind !== "string" || typeof raw.message !== "string") return undefined;
  if (
    raw.kind !== "limit-reached" &&
    raw.kind !== "went-silent" &&
    raw.kind !== "did-not-start" &&
    raw.kind !== "stopped" &&
    raw.kind !== "other"
  ) {
    return undefined;
  }
  return {
    kind: raw.kind,
    message: raw.message,
    ...(typeof raw.limit === "string" ? { limit: raw.limit } : {}),
    ...(typeof raw.resetsAt === "string" ? { resetsAt: raw.resetsAt } : {}),
  };
}

function pauseMetadata(
  failure: RunFailure | undefined,
  lowLimit: RecordedLowLimit | undefined,
): Pick<PausedTicketRecord, "limit" | "resetsAt" | "failure" | "lowLimit"> {
  return {
    limit: lowLimit?.limit ?? failure?.limit ?? null,
    resetsAt: lowLimit?.resetsAt ?? failure?.resetsAt ?? null,
    ...(failure ? { failure } : {}),
    ...(lowLimit ? { lowLimit } : {}),
  };
}

function parsePausedTicketRecord(record: Record<string, unknown>): PausedTicketRecord | undefined {
  const pause = isJsonObject(record.pause) ? record.pause : undefined;
  if (!pause || typeof pause.role !== "string" || typeof pause.provider !== "string") return undefined;
  const meta = pauseMetadata(parseRunFailure(record.failure), parseRecordedLowLimit(record.lowLimit));
  return {
    role: pause.role,
    provider: pause.provider,
    ...meta,
    ...(typeof pause.question === "number" ? { question: pause.question } : {}),
    ...(pause.checkFixUp === true ? { checkFixUp: true as const } : {}),
    ...(typeof pause.analysisFixUpsUsed === "number" ? { analysisFixUpsUsed: pause.analysisFixUpsUsed } : {}),
  };
}

/**
 * Each ticket whose latest ticket record has outcome `paused`, by ticket id.
 * Any newer ticket record with another outcome clears the pause. Lines that can't be read are ignored.
 */
export function pausedTicketRecords(projectDir: string): Map<string, PausedTicketRecord> {
  const paused = new Map<string, PausedTicketRecord>();
  let text: string;
  try {
    text = readFileSync(join(projectDir, RECORDS_DIR, RECORDS_FILE), "utf8");
  } catch {
    return paused;
  }
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (!isJsonObject(parsed) || parsed.kind !== "ticket" || typeof parsed.ticket !== "string") continue;
      if (parsed.outcome === "not-fixed") continue;
      if (parsed.outcome === "paused") {
        const entry = parsePausedTicketRecord(parsed);
        if (entry) paused.set(parsed.ticket, entry);
        else paused.delete(parsed.ticket);
      } else {
        paused.delete(parsed.ticket);
      }
    } catch {
      // A torn or foreign line says nothing about a paused ticket.
    }
  }
  return paused;
}

/** The latest answer for a ticket and Question number, or undefined when none is recorded. */
export function lastAnswerRecord(projectDir: string, ticketId: string, question: number): Pick<AnswerRecord, "text" | "commit"> | undefined {
  let text: string;
  try {
    text = readFileSync(join(projectDir, RECORDS_DIR, RECORDS_FILE), "utf8");
  } catch {
    return undefined;
  }
  let found: Pick<AnswerRecord, "text" | "commit"> | undefined;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (
        isJsonObject(parsed) &&
        parsed.kind === "answer" &&
        parsed.ticket === ticketId &&
        parsed.question === question &&
        typeof parsed.text === "string"
      ) {
        found = { text: parsed.text, ...(typeof parsed.commit === "string" ? { commit: parsed.commit } : {}) };
      }
    } catch {
      // A torn or foreign line says nothing about an answer.
    }
  }
  return found;
}
