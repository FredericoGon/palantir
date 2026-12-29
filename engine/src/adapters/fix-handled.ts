import { readFileSync } from "node:fs";
import type { HandledThread, LabelledComment } from "../core/fix-comments.ts";
import type { AnalysisRecord } from "../core/analysis.ts";
import type { CheckRecord } from "../core/check.ts";
import { storedFixReport, type FixReport } from "../core/fix-report.ts";
import { join } from "node:path";
import { RECORDS_DIR, RECORDS_FILE, storedAnalysis } from "../records.ts";

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** The comment ids a ticket record's `fix` object holds. */
function commentIds(fix: unknown): string[] {
  if (!isObject(fix) || !Array.isArray(fix.comments)) return [];
  return fix.comments.flatMap((c: unknown) =>
    isObject(c) && typeof c.id === "string" ? [c.id] : [],
  );
}

/** What the ticket's earlier fixes did with the comments they were given. */
export interface EarlierFixes {
  /** Ids of the comments in records with outcome `fixed`: a fix that ended `check-failed` or `not-fixed` handled nothing. */
  handled: Set<string>;
  /** Ids of the comments whose latest fix, unsuccessful ones aside, ended `check-failed`. */
  checkFailed: Set<string>;
}

/** Counts one fix, in the records' order: a `fixed` one settles what a `check-failed` one before it left. */
function countFix(result: EarlierFixes, outcome: unknown, ids: readonly string[]): void {
  for (const id of ids) {
    if (outcome === "fixed") {
      result.handled.add(id);
      result.checkFailed.delete(id);
    } else if (outcome === "check-failed") {
      result.checkFailed.add(id);
    }
  }
}

/** Reads the ticket's fix records. Lines that can't be read are ignored. */
export function earlierFixes(projectDir: string, ticketId: string): EarlierFixes {
  const result: EarlierFixes = { handled: new Set(), checkFailed: new Set() };
  let text: string;
  try {
    text = readFileSync(join(projectDir, RECORDS_DIR, RECORDS_FILE), "utf8");
  } catch {
    return result;
  }
  for (const line of text.split("\n")) {
    try {
      const parsed: unknown = JSON.parse(line);
      if (!isObject(parsed) || parsed.kind !== "ticket" || parsed.ticket !== ticketId) continue;
      countFix(result, parsed.outcome, commentIds(parsed.fix));
    } catch {
      // A torn or foreign line says nothing about a ticket.
    }
  }
  return result;
}

/** What a fix that asked a Question left for its resume: the Question and what the fix was given. */
export interface AskedFix {
  question: { number: number; text: string };
  note: string | null;
  comments: LabelledComment[];
  handledThreads: HandledThread[];
  earlierCheckFailed: boolean;
  checkFailed: boolean;
  /** The ticket branch's commit the fix that asked started from. */
  startCommit: string;
  analysisProgress?: {
    used: number;
    record: AnalysisRecord;
    report: FixReport;
    checkRecord?: CheckRecord;
  };
}

const asString = (v: unknown): string => (typeof v === "string" ? v : "");
const asLine = (v: unknown): number | null => (typeof v === "number" ? v : null);

function savedComment(c: unknown): LabelledComment[] {
  if (!isObject(c) || typeof c.id !== "string" || typeof c.label !== "string") return [];
  const kind = c.kind === "thread" || c.kind === "review" ? c.kind : "comment";
  return [
    {
      id: c.id,
      label: c.label,
      kind,
      path: typeof c.path === "string" ? c.path : null,
      line: asLine(c.line),
      outdated: c.outdated === true,
      author: "",
      body: asString(c.body),
      url: asString(c.url),
      diffHunk: asString(c.diffHunk),
    },
  ];
}

function savedThread(t: unknown): HandledThread[] {
  if (!isObject(t) || typeof t.id !== "string") return [];
  const comments = Array.isArray(t.comments) ? (t.comments as unknown[]) : [];
  return [
    {
      id: t.id,
      path: asString(t.path),
      line: asLine(t.line),
      outdated: t.outdated === true,
      comments: comments.flatMap((c) =>
        isObject(c) && typeof c.id === "string"
          ? [{ id: c.id, body: asString(c.body), url: asString(c.url) }]
          : [],
      ),
    },
  ];
}

function savedFailedCheck(raw: unknown): CheckRecord | undefined {
  if (!isObject(raw) || raw.outcome !== "failed" || !Array.isArray(raw.attempts)) return undefined;
  const last: unknown = raw.attempts.at(-1);
  if (!isObject(last) || !Array.isArray(last.commands) || !last.commands.every(isObject)) {
    return undefined;
  }
  return raw as unknown as CheckRecord;
}

function analysisProgressOf(
  parsed: Record<string, unknown>,
  question: Record<string, unknown>,
  fix: Record<string, unknown>,
): AskedFix["analysisProgress"] {
  const record = storedAnalysis(parsed.analysis);
  const used = question.analysisFixUpsUsed;
  if (!record || typeof used !== "number") return undefined;
  const checkRecord = savedFailedCheck(parsed.check);
  return { used, record, report: storedFixReport(fix.report), ...(checkRecord && { checkRecord }) };
}

function askedFixOf(parsed: Record<string, unknown>): AskedFix | undefined {
  const { question, fix } = parsed;
  if (!isObject(question) || typeof question.number !== "number" || !isObject(fix))
    return undefined;
  if (typeof fix.startCommit !== "string") return undefined;
  const analysisProgress = analysisProgressOf(parsed, question, fix);
  return {
    question: { number: question.number, text: asString(question.text) },
    note: typeof fix.note === "string" ? fix.note : null,
    comments: Array.isArray(fix.comments) ? (fix.comments as unknown[]).flatMap(savedComment) : [],
    handledThreads: Array.isArray(fix.handledThreads)
      ? (fix.handledThreads as unknown[]).flatMap(savedThread)
      : [],
    earlierCheckFailed: fix.earlierCheckFailed === true,
    checkFailed: fix.checkFailed === true,
    startCommit: fix.startCommit,
    ...(analysisProgress && { analysisProgress }),
  };
}

/** The ticket's latest `asked` record of a fix, which the resume of its Question uses. Lines that can't be read are ignored. */
export function askedFix(projectDir: string, ticketId: string): AskedFix | undefined {
  let text: string;
  try {
    text = readFileSync(join(projectDir, RECORDS_DIR, RECORDS_FILE), "utf8");
  } catch {
    return undefined;
  }
  let found: AskedFix | undefined;
  for (const line of text.split("\n")) {
    try {
      const parsed: unknown = JSON.parse(line);
      if (!isObject(parsed) || parsed.kind !== "ticket" || parsed.ticket !== ticketId) continue;
      if (parsed.outcome === "asked") found = askedFixOf(parsed);
    } catch {
      // A torn or foreign line says nothing about a ticket.
    }
  }
  return found;
}
