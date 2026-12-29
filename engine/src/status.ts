import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ensureRecordsDir, RECORDS_DIR, type TicketOutcome } from "./records.ts";
import type { Ticket } from "./tickets.ts";

export const STATUS_SCHEMA_VERSION = 2;
export const STATUS_FILE = "status.json";
export const STATUS_REFRESH_MS = 15_000;

export type RoleProgress = "waiting" | "working" | "done" | "failed";

/** Which long step a merge is currently at, on `current` in the live status. */
export type MergeStep = "updating" | "checking" | "checking-base" | "resolving" | "waiting-for-github";

/** Progress or result of the project's check. Never carries command output. */
export interface LiveCheckStatus {
  state: "running" | "passed" | "failed";
  /** Failing command strings, only when `state` is `"failed"`. */
  failedCommands?: string[];
}

/** Progress or result of the project's Analysis. Never carries commands, findings or output. */
export interface LiveAnalysisStatus {
  state: "running" | "passed" | "refused" | "not-analyzed";
}

export interface TicketRef {
  ticket: string;
  path: string;
  title: string;
}

/** What a watch adds to the live status while it is alive. */
export interface WatchSection {
  pid: number;
  startedAt: string;
  lastCheckAt: string | null;
  nextCheckAt: string | null;
  intervalMinutes: number;
  /** Why the latest fetch failed and since when; null when the latest fetch worked. */
  fetchFailure: { reason: string; since: string } | null;
  /** Tickets the watch has started on the local calendar day, resumes included. */
  startedToday: number;
  maxTicketsPerDay: number;
  /** Ready tickets the latest check left out, and why. */
  skipped: { ticket: string; reason: string }[];
  /** The feature branch the watch started on, when the project sets `featureBranch`. */
  featureBranch?: string;
}

export interface LiveStatus {
  schemaVersion: typeof STATUS_SCHEMA_VERSION;
  session: string;
  startedAt: string;
  isengardVersion: string;
  pid: number;
  state: "running" | "ended";
  queue: TicketRef[];
  skipped: (TicketRef & { reason: string })[];
  current: (TicketRef & {
    role: string | null;
    startedAt: string;
    pipeline: { role: string; state: RoleProgress }[];
    check?: LiveCheckStatus;
    analysis?: LiveAnalysisStatus;
    mergeStep?: MergeStep;
  }) | null;
  finished: (TicketRef & {
    outcome: TicketOutcome;
    pullRequest: string | null;
    check?: LiveCheckStatus;
    analysis?: LiveAnalysisStatus;
  })[];
  updatedAt: string;
  /** Present while a watch is alive in the project, between sessions too. */
  watch?: WatchSection;
}

const ref = (t: Ticket): TicketRef => ({ ticket: t.id, path: t.path, title: t.title });

function isengardVersion(): string {
  try {
    const url = new URL("../package.json", import.meta.url);
    return JSON.parse(readFileSync(url, "utf8")).version;
  } catch {
    return "unknown";
  }
}

/** Keeps `.isengard/status.json` current for one session: rewritten whole, atomically, on every change and on a timer. */
export class StatusWriter {
  private status: LiveStatus;
  private timer: NodeJS.Timeout;
  private readonly projectDir: string;

  constructor(
    projectDir: string,
    session: string,
    queue: Ticket[],
    skipped: { ticket: Ticket; reason: string }[],
    refreshMs = STATUS_REFRESH_MS,
    watch?: WatchSection,
  ) {
    this.projectDir = projectDir;
    const now = new Date().toISOString();
    this.status = {
      schemaVersion: STATUS_SCHEMA_VERSION,
      session,
      startedAt: now,
      isengardVersion: isengardVersion(),
      pid: process.pid,
      state: "running",
      queue: queue.map(ref),
      skipped: skipped.map((s) => ({ ...ref(s.ticket), reason: s.reason })),
      current: null,
      finished: [],
      updatedAt: now,
      ...(watch ? { watch } : {}),
    };
    this.write();
    this.timer = setInterval(() => this.write(), refreshMs);
    this.timer.unref();
  }

  startTicket(ticket: Ticket, pipeline: string[]): void {
    this.status.queue = this.status.queue.filter((q) => q.ticket !== ticket.id);
    this.status.current = {
      ...ref(ticket),
      role: null,
      startedAt: new Date().toISOString(),
      pipeline: pipeline.map((role) => ({ role, state: "waiting" })),
    };
    this.write();
  }

  skipTicket(ticket: Ticket, reason: string): void {
    this.status.queue = this.status.queue.filter((q) => q.ticket !== ticket.id);
    this.status.skipped.push({ ...ref(ticket), reason });
    this.status.skipped.sort((a, b) => a.path.localeCompare(b.path));
    this.write();
  }

  setRole(role: string, state: RoleProgress): void {
    const current = this.status.current;
    if (!current) return;
    const step = current.pipeline.find((p) => p.role === role);
    if (step) step.state = state;
    if (state === "working") current.role = role;
    this.write();
  }

  /** Replaces the current ticket's pipeline with one role in `state`, updating `role` when `working`. */
  switchRole(role: string, state: RoleProgress): void {
    const current = this.status.current;
    if (!current) return;
    current.pipeline = [{ role, state }];
    if (state === "working") current.role = role;
    this.write();
  }

  setCheck(check: LiveCheckStatus): void {
    const current = this.status.current;
    if (!current) return;
    current.check = check;
    if (check.state === "running") current.role = "check";
    this.write();
  }

  /** Sets or, with `null`, clears the analysis status on the ticket currently at work. */
  setAnalysis(analysis: LiveAnalysisStatus | null): void {
    const current = this.status.current;
    if (!current) return;
    if (analysis === null) {
      delete current.analysis;
    } else {
      current.analysis = analysis;
      if (analysis.state === "running") current.role = "analysis";
    }
    this.write();
  }

  /** Sets or, with `null`, clears the merge step on the ticket currently at work. */
  setMergeStep(step: MergeStep | null): void {
    const current = this.status.current;
    if (!current) return;
    if (step === null) delete current.mergeStep;
    else current.mergeStep = step;
    this.write();
  }

  finishTicket(ticket: Ticket, outcome: TicketOutcome, pullRequest: string | null): void {
    const check = this.status.current?.check;
    const analysis = this.status.current?.analysis;
    this.status.current = null;
    this.status.finished.push({
      ...ref(ticket),
      outcome,
      pullRequest,
      ...(check && check.state !== "running" ? { check } : {}),
      ...(analysis && analysis.state !== "running" ? { analysis } : {}),
    });
    this.write();
  }

  /** Marks the session ended; the file stays until the next session replaces it. */
  end(): void {
    clearInterval(this.timer);
    this.status.state = "ended";
    this.status.current = null;
    this.status.queue = [];
    this.write();
  }

  private write(): void {
    writeStatus(this.projectDir, this.status);
  }
}

/** The live status file as written, or undefined when there is none or it cannot be read. */
export function readStatus(projectDir: string): LiveStatus | undefined {
  try {
    return JSON.parse(readFileSync(join(projectDir, RECORDS_DIR, STATUS_FILE), "utf8"));
  } catch {
    return undefined;
  }
}

function writeStatus(projectDir: string, status: LiveStatus): void {
  status.updatedAt = new Date().toISOString();
  const file = join(ensureRecordsDir(projectDir), STATUS_FILE);
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(status, null, 2)}\n`);
  renameSync(temp, file);
}

/**
 * Sets or, with `null`, removes the `watch` section of the live status between sessions, keeping what the last
 * session left there. Without a file a status that says no session is running is written.
 */
export function setWatchSection(projectDir: string, watch: WatchSection | null): void {
  let status = readStatus(projectDir);
  if (!status) {
    if (!watch) return;
    status = {
      schemaVersion: STATUS_SCHEMA_VERSION,
      session: "",
      startedAt: watch.startedAt,
      isengardVersion: isengardVersion(),
      pid: process.pid,
      state: "ended",
      queue: [],
      skipped: [],
      current: null,
      finished: [],
      updatedAt: watch.startedAt,
    };
  }
  status.schemaVersion = STATUS_SCHEMA_VERSION;
  if (watch) status.watch = watch;
  else delete status.watch;
  writeStatus(projectDir, status);
}
