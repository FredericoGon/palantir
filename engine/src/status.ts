import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ensureRecordsDir, RECORDS_DIR, type TicketOutcome } from "./records.ts";
import type { Ticket } from "./tickets.ts";

export const STATUS_SCHEMA_VERSION = 1;
export const STATUS_FILE = "status.json";
export const STATUS_REFRESH_MS = 15_000;

export type RoleProgress = "waiting" | "working" | "done" | "failed";

export interface TicketRef {
  ticket: string;
  path: string;
  title: string;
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
  current: (TicketRef & { role: string | null; startedAt: string; pipeline: { role: string; state: RoleProgress }[] }) | null;
  finished: (TicketRef & { outcome: TicketOutcome; pullRequest: string | null })[];
  updatedAt: string;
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

  setRole(role: string, state: RoleProgress): void {
    const current = this.status.current;
    if (!current) return;
    const step = current.pipeline.find((p) => p.role === role);
    if (step) step.state = state;
    if (state === "working") current.role = role;
    this.write();
  }

  finishTicket(ticket: Ticket, outcome: TicketOutcome, pullRequest: string | null): void {
    this.status.current = null;
    this.status.finished.push({ ...ref(ticket), outcome, pullRequest });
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
    this.status.updatedAt = new Date().toISOString();
    const file = join(ensureRecordsDir(this.projectDir), STATUS_FILE);
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify(this.status, null, 2)}\n`);
    renameSync(temp, file);
  }
}

/** The live status of a session that is still running in the project, or `null` when none is. */
export function runningSession(projectDir: string): LiveStatus | null {
  try {
    const status: LiveStatus = JSON.parse(readFileSync(join(projectDir, RECORDS_DIR, STATUS_FILE), "utf8"));
    if (status.state !== "running") return null;
    process.kill(status.pid, 0);
    return status;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM" ? ({ state: "running" } as LiveStatus) : null;
  }
}
