import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { branchFor, type Config } from "./config.ts";
import type { AnalysisRecord } from "./core/analysis.ts";
import type { MergeQuestionStart } from "./core/merge-check.ts";
import { issuesDir, specPath, ticketPath } from "./core/ticket-paths.ts";
import { git, gitOk } from "./git.ts";
import {
  lastAnswerRecord,
  lastAskedRun,
  lastTicketRecords,
  pausedTicketRecords,
  type LatestTicketSummary,
  type PausedTicketRecord,
  type RecordedQuestion,
  type TicketPause,
} from "./records.ts";

export type TicketSizeLabel = "small" | "medium" | "large";

export interface TicketSize {
  readonly label: TicketSizeLabel;
  readonly estimatedLines: number | null;
}

export interface TicketPauseInfo extends TicketPause {
  readonly limit: string | null;
  readonly resetsAt: string | null;
}

export interface Ticket {
  feature: string;
  number: string;
  /** `<feature>/<NN>` */
  id: string;
  /** `<NN>-<slug>` */
  name: string;
  /** Repo-relative path of the ticket file. */
  path: string;
  title: string;
  status: string;
  /** Full ticket ids. */
  blockedBy: string[];
  /** Parsed `Size` field when present and valid. */
  size?: TicketSize;
  /** Set when the ticket's parsed size label is `small`: its implementer runs on the role's small model. */
  small?: true;
  branch: string;
  /** Set on the stand-in ticket of a planning session: its path is the spec's and its id is `<feature>/plan`. */
  plan?: true;
  /** Set on a ready ticket whose Question was answered: where its pipeline picks up again. */
  resume?: { role: string; question: number; agentSession?: string | undefined; answer: string; provider?: string; model?: string; mergeQuestion?: MergeQuestionStart; analysisQuestion?: RecordedQuestion };
  /** Set on a paused ticket whose branch still exists: where its pipeline continues from. */
  pause?: TicketPauseInfo;
  /** Redacted Analysis history when continuing an unfinished Analysis phase. */
  analysis?: AnalysisRecord;
}

export interface Skipped {
  ticket: Ticket;
  reason: string;
  /** Why a ticket marked ready is left out, when it is not a skip by the watch. */
  kind?: "waiting-for-answer" | "awaiting-review" | "check-failed" | "branch-kept";
  /** For a `branch-kept` ticket: commits on the branch beyond the base, null when git could not count them. */
  commitsAhead?: number | null;
}

export interface Readiness {
  ready: Ticket[];
  skipped: Skipped[];
  /** Tickets marked ready whose blockers are not done; not logged, but part of the live status. */
  blocked: Skipped[];
  warnings: string[];
}

/** Matches `**Status:** x`, `Status: x` and `**Status**: x`. */
function readField(text: string, name: string): string | undefined {
  const match = text.match(new RegExp(`^\\*{0,2}${name}(?::\\*{0,2}|\\*{1,2}:)[ \\t]*(.*)$`, "im"));
  return match?.at(1)?.replace(/\*/g, "").trim();
}

export function parseStatus(text: string): string {
  return readField(text, "Status")?.split(/\s/, 1).at(0)?.toLowerCase() ?? "";
}

const SMALL_MAX_LINES = 150;
const MEDIUM_MAX_LINES = 500;
const BARE_SIZE_RE = /^(small|medium|large)$/i;
const LABELED_SIZE_RE = /^(small|medium|large)\s+(?:\(\s*~?(\d+)\s+lines?\s*\)|~(\d+)\s+lines?)$/i;
const NUMBER_SIZE_RE = /^(?:(\d+)|\(\s*~?(\d+)\s+lines?\s*\)|~?(\d+)\s+lines?)$/i;

function sizeLabelForLines(lines: number): TicketSizeLabel {
  if (lines <= SMALL_MAX_LINES) return "small";
  if (lines <= MEDIUM_MAX_LINES) return "medium";
  return "large";
}

function parsePositiveInt(digits: string | undefined): number | null {
  if (digits === undefined) return null;
  const value = Number(digits);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

function toSizeLabel(raw: string): TicketSizeLabel {
  const lower = raw.toLowerCase();
  if (lower === "small" || lower === "medium") return lower;
  return "large";
}

function parseLabeledSize(value: string): TicketSize | null {
  const bare = BARE_SIZE_RE.exec(value);
  if (bare) {
    const labelText = bare.at(1);
    return labelText === undefined ? null : { label: toSizeLabel(labelText), estimatedLines: null };
  }
  const labeled = LABELED_SIZE_RE.exec(value);
  if (!labeled) return null;
  const labelText = labeled.at(1);
  const estimatedLines = parsePositiveInt(labeled.at(2) ?? labeled.at(3));
  return labelText === undefined || estimatedLines === null
    ? null
    : { label: toSizeLabel(labelText), estimatedLines };
}

function parseNumberedSize(value: string): TicketSize | null {
  const numbered = NUMBER_SIZE_RE.exec(value);
  if (!numbered) return null;
  const estimatedLines = parsePositiveInt(numbered.at(1) ?? numbered.at(2) ?? numbered.at(3));
  return estimatedLines === null ? null : { label: sizeLabelForLines(estimatedLines), estimatedLines };
}

/** Parses a ticket's `Size` field into its label and optional positive line estimate, or null when missing or invalid. */
export function parseSize(text: string): TicketSize | null {
  const value = readField(text, "Size");
  if (!value) return null;
  return parseLabeledSize(value) ?? parseNumberedSize(value);
}

/** Whether a ticket's parsed `Size` label is `small`. Any other value, or no line, is not small. */
export function parseSmall(text: string): boolean {
  return parseSize(text)?.label === "small";
}

function sizeFields(text: string): Pick<Ticket, "size" | "small"> {
  const size = parseSize(text);
  if (!size) return {};
  return size.label === "small" ? { size, small: true as const } : { size };
}

function parseBlockedBy(value: string | undefined, feature: string): string[] {
  if (!value || /^none\b(?![\p{L}\p{M}\p{N}_.-]*\/\d)/iu.test(value)) return [];
  return Array.from(value.matchAll(/[\p{L}\p{M}\p{N}_.-]+\/\d+\b|\b\d{1,3}\b/gu), ([id]) =>
    normalizeId(id.includes("/") ? id : `${feature}/${id}`),
  );
}

function blockerLabel(id: string, feature: string): string {
  const prefix = `${feature}/`;
  return id.startsWith(prefix) ? id.slice(prefix.length) : id;
}

function ticketNumber(file: string): string | undefined {
  return /^(\d+)-.+\.md$/.exec(file)?.at(1)?.padStart(2, "0");
}

function ticketTitle(text: string, fallback: string): string {
  return /^#\s+(.+)$/m.exec(text)?.at(1)?.trim() ?? fallback;
}

export function listTickets(projectDir: string, config: Config): Ticket[] {
  const { ticketsDir } = config;
  const root = join(projectDir, ticketsDir);
  if (!existsSync(root)) return [];
  const tickets: Ticket[] = [];
  for (const feature of readdirSync(root).sort()) {
    if (config.feature !== undefined && feature !== config.feature) continue;
    const dir = join(projectDir, issuesDir(ticketsDir, feature));
    if (!existsSync(dir)) continue;
    for (const file of readdirSync(dir).sort()) {
      const number = ticketNumber(file);
      if (number === undefined) continue;
      const path = ticketPath(ticketsDir, feature, file);
      const text = readFileSync(join(projectDir, path), "utf8");
      const name = file.replace(/\.md$/, "");
      tickets.push({
        feature,
        number,
        id: `${feature}/${number}`,
        name,
        path,
        title: ticketTitle(text, name),
        status: parseStatus(text),
        blockedBy: parseBlockedBy(readField(text, "Blocked by"), feature),
        ...sizeFields(text),
        branch: branchFor(config, feature, name),
      });
    }
  }
  return tickets.sort(
    (a, b) => a.feature.localeCompare(b.feature) || Number(a.number) - Number(b.number),
  );
}

/** A ticket's status as committed on a branch, or undefined if it isn't there. */
export function statusOnBranch(projectDir: string, branch: string, ticket: Ticket): string | undefined {
  try {
    return parseStatus(git(projectDir, "show", `${branch}:${ticket.path}`));
  } catch {
    return undefined;
  }
}

export interface OpenQuestion {
  number: number;
  /** The entry's text, without its heading. */
  text: string;
}

/** The ticket's open Question: its status is `needs-info` and its last `### Question <n>` entry has no `**Answer**`. */
export function parseOpenQuestion(ticketText: string): OpenQuestion | undefined {
  if (parseStatus(ticketText) !== "needs-info") return undefined;
  const entries = [...ticketText.matchAll(/^### Question (\d+)[^\n]*\n([\s\S]*?)(?=^#{1,3} |(?![\s\S]))/gm)];
  const last = entries.at(-1);
  const number = last?.at(1);
  const text = last?.at(2)?.trim();
  if (number === undefined || text === undefined || /^\*\*Answer\*\*/m.test(text)) return undefined;
  return { number: Number(number), text };
}

/** The status an answer sets on a ticket, and on a spec. */
export const ANSWERED_STATUS = "ready-for-agent";
export const ANSWERED_PLAN_STATUS = "ready-for-planner";

/** The ticket file with the answer written under Question `number`'s entry and its status line set to `readyStatus` (`ANSWERED_PLAN_STATUS` for a spec). */
export function withAnswer(ticketText: string, number: number, answer: string, date: string, readyStatus = ANSWERED_STATUS): string {
  const entry = [...ticketText.matchAll(/^### Question (\d+)[^\n]*\n([\s\S]*?)(?=^#{1,3} |(?![\s\S]))/gm)].find(
    (m) => Number(m[1]) === number,
  );
  if (!entry) throw new Error(`Question ${number} not found in the ticket file`);
  const end = entry.index + entry[0].trimEnd().length;
  const rest = ticketText.slice(end);
  const answered = `${ticketText.slice(0, end)}\n\n**Answer** (${date}):\n\n${answer.trim()}${rest.trim() === "" ? "\n" : rest}`;
  return answered.replace(
    /^(\*{0,2}Status(?::\*{0,2}|\*{1,2}:)[ \t]*)(.*)$/im,
    (_all, prefix: string) => `${prefix}${readyStatus}`,
  );
}

/** The ticket's last Question when it has an answer and the status is back to `ready-for-agent`. */
export function parseAnsweredQuestion(
  ticketText: string,
  readyStatus = "ready-for-agent",
): { number: number; answer: string } | undefined {
  if (parseStatus(ticketText) !== readyStatus) return undefined;
  const entries = [...ticketText.matchAll(/^### Question (\d+)[^\n]*\n([\s\S]*?)(?=^#{1,3} |(?![\s\S]))/gm)];
  const last = entries.at(-1);
  const number = last?.at(1);
  const answer = last?.at(2)?.match(/^\*\*Answer\*\*[^\n]*\n?([\s\S]*)$/m)?.at(1)?.trim();
  if (number === undefined || answer === undefined) return undefined;
  return { number: Number(number), answer };
}

/** A ticket's open Question as committed on a branch. */
export function openQuestionOnBranch(projectDir: string, branch: string, ticket: Ticket): OpenQuestion | undefined {
  try {
    return parseOpenQuestion(git(projectDir, "show", `${branch}:${ticket.path}`));
  } catch {
    return undefined;
  }
}

/** "1 commit" or "N commits". */
const commitCount = (n: number): string => `${String(n)} ${n === 1 ? "commit" : "commits"}`;

/**
 * Why a ticket whose branch exists is not run: it waits for an answer, its check failed (draft pull request open),
 * its pipeline last stopped without finishing or asking (so its branch was kept with no pull request for a human
 * to look at: a kept branch), or it is awaiting review.
 */
function existingBranchReason(
  status: string | undefined,
  lastRecord: LatestTicketSummary | undefined,
  branch: string,
  ticketId: string,
  commitsAhead: () => number | null,
): Omit<Skipped, "ticket"> {
  if (status === "needs-info") return { reason: "waiting for an answer", kind: "waiting-for-answer" };
  const lastOutcome = lastRecord?.outcome;
  if (lastOutcome === "check-failed") {
    const target = lastRecord?.pullRequest ? `draft pull request ${lastRecord.pullRequest}` : `branch ${branch}`;
    return { reason: `check failed; see ${target}`, kind: "check-failed" };
  }
  if (lastOutcome === "look-again") {
    return { reason: `branch ${branch} was updated by a merge; look again and merge once more`, kind: "awaiting-review" };
  }
  if (lastOutcome === "failed" || lastOutcome === "blocked") {
    const count = commitsAhead();
    const kept = count === null ? `branch ${branch} kept, no pull request` : `branch ${branch} kept with ${commitCount(count)}, no pull request`;
    const retry = `Run \`isengard retry ${ticketId}\` to start over.`;
    const reason =
      lastOutcome === "failed"
        ? `failed after committing; ${kept}. ${retry}`
        : `stopped without finishing or asking (status ${status ?? "unknown"}); ${kept}. ${retry}`;
    return { reason, kind: "branch-kept", commitsAhead: count };
  }
  return { reason: `branch ${branch} already exists, awaiting review`, kind: "awaiting-review" };
}

/** Commits on the branch beyond the base, or null when git cannot count them. */
function commitsBeyond(checkout: string, baseRef: string, branch: string): number | null {
  try {
    const count = Number(git(checkout, "rev-list", "--count", `${baseRef}..refs/heads/${branch}`));
    return Number.isInteger(count) ? count : null;
  } catch {
    return null;
  }
}

export function branchExists(projectDir: string, branch: string): boolean {
  if (gitOk(projectDir, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`)) return true;
  try {
    return git(projectDir, "ls-remote", "--heads", "origin", branch) !== "";
  } catch {
    return false;
  }
}

export function branchExistsOffline(projectDir: string, branch: string): boolean {
  return (
    gitOk(projectDir, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`) ||
    gitOk(projectDir, "rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`)
  );
}

function askedSessionFields(
  asked: ReturnType<typeof lastAskedRun>,
  question: number,
): { agentSession?: string; model?: string } {
  if (asked?.question !== question) return {};
  return {
    ...(asked.agentSession !== undefined ? { agentSession: asked.agentSession } : {}),
    ...(asked.model !== undefined ? { model: asked.model } : {}),
  };
}

export function resumeForPausedAnswer(
  projectDir: string,
  checkout: string,
  ticket: Ticket,
  pauseRecord: PausedTicketRecord,
  analysisQuestion?: RecordedQuestion,
): Ticket["resume"] {
  if (pauseRecord.question === undefined) return undefined;
  if (pauseRecord.analysisFixUpsUsed !== undefined && analysisQuestion === undefined) return undefined;
  const fromBranch = resumeFor(projectDir, checkout, ticket, analysisQuestion);
  if (fromBranch?.question === pauseRecord.question) {
    return { ...fromBranch, role: pauseRecord.role, provider: pauseRecord.provider };
  }
  const asked = lastAskedRun(projectDir, ticket.id);
  const answered = lastAnswerRecord(projectDir, ticket.id, pauseRecord.question);
  return {
    role: pauseRecord.role,
    question: pauseRecord.question,
    ...askedSessionFields(asked, pauseRecord.question),
    answer: answered?.text ?? "",
    provider: pauseRecord.provider,
    ...(analysisQuestion ? { analysisQuestion } : {}),
  };
}

function answeredForTicket(text: string, ticket: Ticket, analysisQuestion: RecordedQuestion | undefined) {
  const readyStatus = analysisQuestion?.publicationStatus ?? (ticket.plan ? ANSWERED_PLAN_STATUS : ANSWERED_STATUS);
  const answered = parseAnsweredQuestion(text, readyStatus);
  return analysisQuestion && analysisQuestion.number !== answered?.number ? undefined : answered;
}

export function resumeFor(
  projectDir: string,
  checkout: string,
  ticket: Ticket,
  analysisQuestion?: RecordedQuestion,
): Ticket["resume"] {
  let text: string;
  try {
    text = git(checkout, "show", `${ticket.branch}:${ticket.path}`);
  } catch {
    return undefined;
  }
  const answered = answeredForTicket(text, ticket, analysisQuestion);
  const asked = lastAskedRun(projectDir, ticket.id);
  if (!answered || !asked) return undefined;
  const mergeQuestion = asked.question === answered.number ? asked.mergeQuestion : undefined;
  if (asked.mergeQuestion && !mergeQuestion) return undefined;
  return {
    role: asked.role, question: answered.number, agentSession: asked.agentSession, answer: answered.answer,
    ...(asked.provider === undefined ? {} : { provider: asked.provider }),
    ...(asked.model === undefined ? {} : { model: asked.model }),
    ...(mergeQuestion ? { mergeQuestion } : {}),
    ...(analysisQuestion ? { analysisQuestion } : {}),
  };
}

export interface ReadinessSource {
  /** Where tickets are read and branches looked up: the project folder, or the watch's own checkout. */
  checkout?: string;
  /** The ref a blocker must be done on: the base branch, or `origin/<base>` for a watch. */
  baseRef?: string;
  /** Why a ticket that is otherwise ready is left out (a watch's skips), or undefined to take it. */
  skip?: (ticket: Ticket) => string | undefined;
  /** When true, inspect local refs only and make no network calls (used by `isengard tickets`). */
  offline?: boolean;
}

/** `<feature>/<n>` with the number padded the way ticket ids are. */
export function normalizeId(id: string): string {
  const trimmed = id.trim();
  const match = trimmed.match(/^(.+)\/(\d+)$/);
  const feature = match?.at(1);
  const number = match?.at(2);
  return feature === undefined || number === undefined ? trimmed : `${feature}/${number.padStart(2, "0")}`;
}

export function blockerStatus(
  checkout: string,
  baseRef: string,
  ticketsDir: string,
  all: Ticket[],
  feature: string,
  id: string,
): string | undefined {
  const blockerFeature = id.slice(0, id.lastIndexOf("/"));
  if (blockerFeature !== feature) {
    // The feature filter only limits what a session can list and run.
    return ticketsOnBranch(checkout, baseRef, blockerFeature, ticketsDir).find((t) => t.id === id)?.status;
  }
  const blocker = all.find((t) => t.id === id);
  return blocker ? statusOnBranch(checkout, baseRef, blocker) ?? "" : undefined;
}

/** Records are always read from `projectDir`; tickets, branches and the base ref from `source`'s checkout. */
export function findReadyTickets(projectDir: string, config: Config, source: ReadinessSource = {}): Readiness {
  const checkout = source.checkout ?? projectDir;
  const baseRef = source.baseRef ?? config.baseBranch;
  const all = listTickets(checkout, config);
  const result: Readiness = { ready: [], skipped: [], blocked: [], warnings: [] };
  const latestRecords = lastTicketRecords(projectDir);
  const paused = pausedTicketRecords(projectDir);
  const hasBranch = source.offline ? branchExistsOffline : branchExists;
  for (const ticket of all) {
    if (ticket.status !== "ready-for-agent") continue;
    let blocked = false;
    const reasons: string[] = [];
    for (const id of ticket.blockedBy) {
      const label = blockerLabel(id, ticket.feature);
      const status = blockerStatus(checkout, baseRef, config.ticketsDir, all, ticket.feature, id);
      if (status === undefined) {
        result.warnings.push(`${ticket.path}: blocker ${label} not found, treating ticket as not ready`);
        reasons.push(`blocker ${label} missing`);
        blocked = true;
      } else if (status !== "done") {
        reasons.push(`blocked by ${label}`);
        blocked = true;
      }
    }
    if (blocked) {
      result.blocked.push({ ticket, reason: reasons.join(", ") });
      continue;
    }
    const skipReason = source.skip?.(ticket);
    if (skipReason) {
      result.skipped.push({ ticket, reason: skipReason });
      continue;
    }
    if (hasBranch(checkout, ticket.branch)) {
      const latest = latestRecords.get(ticket.id);
      const history = latest?.analysis ? { analysis: latest.analysis } : {};
      const pauseRecord = paused.get(ticket.id);
      if (pauseRecord && config.pipeline.includes(pauseRecord.role)) {
        const pause: TicketPauseInfo = {
          role: pauseRecord.role,
          provider: pauseRecord.provider,
          limit: pauseRecord.limit,
          resetsAt: pauseRecord.resetsAt,
          ...(pauseRecord.question !== undefined ? { question: pauseRecord.question } : {}),
          ...(pauseRecord.checkFixUp ? { checkFixUp: true as const } : {}),
          ...(pauseRecord.analysisFixUpsUsed !== undefined ? { analysisFixUpsUsed: pauseRecord.analysisFixUpsUsed } : {}),
        };
        const resume = resumeForPausedAnswer(projectDir, checkout, ticket, pauseRecord, latest?.analysisQuestion);
        result.ready.push({ ...ticket, ...history, pause, ...(resume ? { resume } : {}) });
        continue;
      }
      const resume = resumeFor(projectDir, checkout, ticket, latest?.analysisQuestion);
      if (resume) {
        result.ready.push({ ...ticket, ...history, resume });
        continue;
      }
      result.skipped.push({
        ticket,
        ...existingBranchReason(
          statusOnBranch(checkout, ticket.branch, ticket),
          latest,
          ticket.branch,
          ticket.id,
          () => commitsBeyond(checkout, baseRef, ticket.branch),
        ),
      });
      continue;
    }
    result.ready.push(ticket);
  }
  return result;
}

export const PLAN_PIPELINE = ["planner", "reviewer"];

/** The stand-in ticket of a planning session: the spec is its file and `<feature>/plan` its id. */
export function planTicket(config: Config, feature: string): Ticket {
  return {
    feature,
    number: "plan",
    id: `${feature}/plan`,
    name: "plan",
    path: specPath(config.ticketsDir, feature),
    title: `${feature}: tickets`,
    status: "",
    blockedBy: [],
    branch: branchFor(config, feature, "plan"),
    plan: true,
  };
}

export interface BranchTicket {
  id: string;
  path: string;
  title: string;
  number: string;
  status: string;
  /** Full ticket ids. */
  blockedBy: string[];
}

/** The ticket files committed on a branch for a feature, with their titles, statuses and blockers, in number order. */
export function ticketsOnBranch(projectDir: string, branch: string, feature: string, ticketsDir: string): BranchTicket[] {
  const dir = issuesDir(ticketsDir, feature);
  let listing: string;
  try {
    listing = git(projectDir, "ls-tree", "-z", "--name-only", `${branch}:${dir}`);
  } catch {
    return [];
  }
  const found: BranchTicket[] = [];
  for (const file of listing.split("\0").sort()) {
    const number = ticketNumber(file);
    if (number === undefined) continue;
    const path = ticketPath(ticketsDir, feature, file);
    const text = git(projectDir, "show", `${branch}:${path}`);
    found.push({
      id: `${feature}/${number}`,
      path,
      number,
      title: ticketTitle(text, file.replace(/\.md$/, "")),
      status: parseStatus(text),
      blockedBy: parseBlockedBy(readField(text, "Blocked by"), feature),
    });
  }
  return found.sort((a, b) => Number(a.number) - Number(b.number));
}

/** The body of a plan's pull request: its tickets with their blockers. */
export function planPullRequestBody(spec: string, found: ReturnType<typeof ticketsOnBranch>): string {
  const lines = found.map((t) => {
    const feature = t.id.slice(0, t.id.lastIndexOf("/"));
    const blockers = t.blockedBy.map((id) => blockerLabel(id, feature));
    return `- \`${t.path}\`: ${t.title} (blocked by: ${blockers.length ? blockers.join(", ") : "none"})`;
  });
  return [
    `Tickets for \`${spec}\`, written by the planner and checked by the reviewer.`,
    "",
    ...(lines.length ? lines : ["(no ticket files found on the branch)"]),
    "",
    "Review the split and merge it to make the tickets ready. Nothing runs on them until you start a run or a watch.",
  ].join("\n");
}
