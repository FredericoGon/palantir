import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "./config.ts";
import { watchSkip } from "./session.ts";
import { runningSession } from "./status.ts";
import { findReadyTickets, listTickets, type Ticket } from "./tickets.ts";
import { BASE_WORKTREE } from "./watch.ts";

export const TICKETS_SCHEMA_VERSION = 1;

export const TICKET_STATES = [
  "ready",
  "blocked",
  "waiting-for-answer",
  "answered",
  "awaiting-review",
  "done",
  "not-for-agent",
  "skipped",
] as const;
export type TicketState = (typeof TICKET_STATES)[number];

export interface TicketEntry {
  id: string;
  path: string;
  title: string;
  status: string;
  blockedBy: string[];
  ready: boolean;
  state: TicketState;
  reason: string | null;
}

export interface TicketsOverview {
  schemaVersion: number;
  base: string;
  source: "local" | "origin";
  features: { slug: string; specPath: string | null; tickets: TicketEntry[] }[];
}

/**
 * Every feature and ticket of the project with its readiness, worked out as the next session would: from
 * `.isengard/base/` and `origin/<base>` while a watch is alive (with the watch's skips), otherwise from the project
 * folder and the local base. Changes nothing and fetches nothing.
 */
export function tickets(options: { cwd: string }): TicketsOverview {
  const { cwd } = options;
  const config = loadConfig(cwd);
  const baseWorktree = join(cwd, BASE_WORKTREE);
  const watching = runningSession(cwd)?.watch !== undefined && existsSync(baseWorktree);
  const checkout = watching ? baseWorktree : cwd;
  const baseRef = watching ? `origin/${config.baseBranch}` : config.baseBranch;
  const found = findReadyTickets(cwd, config, {
    checkout,
    baseRef,
    skip: watching ? watchSkip(cwd, checkout, baseRef) : undefined,
  });

  const entry = (t: Ticket, state: TicketState, reason: string | null, ready = false): TicketEntry => ({
    id: t.id,
    path: t.path,
    title: t.title,
    status: t.status,
    blockedBy: t.blockedBy.map((n) => `${t.feature}/${n}`),
    ready,
    state,
    reason,
  });
  const entries = new Map<string, TicketEntry>();
  for (const t of found.ready) {
    entries.set(t.id, t.resume ? entry(t, "answered", null, true) : entry(t, "ready", null, true));
  }
  for (const s of found.blocked) entries.set(s.ticket.id, entry(s.ticket, "blocked", s.reason));
  for (const s of found.skipped) entries.set(s.ticket.id, entry(s.ticket, s.kind ?? "skipped", s.reason));

  const all = listTickets(checkout, config);
  const scratch = join(checkout, ".scratch");
  const slugs = existsSync(scratch)
    ? readdirSync(scratch).sort().filter((f) => existsSync(join(scratch, f, "issues")) || existsSync(join(scratch, f, "spec.md")))
    : [];
  return {
    schemaVersion: TICKETS_SCHEMA_VERSION,
    base: config.baseBranch,
    source: watching ? "origin" : "local",
    features: slugs.map((slug) => ({
      slug,
      specPath: existsSync(join(scratch, slug, "spec.md")) ? `.scratch/${slug}/spec.md` : null,
      tickets: all
        .filter((t) => t.feature === slug)
        .map((t) => {
          const known = entries.get(t.id);
          if (known) return known;
          if (t.status === "done") return entry(t, "done", "done");
          if (t.status === "needs-info") return entry(t, "waiting-for-answer", "waiting for an answer");
          return entry(t, "not-for-agent", `status is ${t.status || "missing"}, not ready-for-agent`);
        }),
    })),
  };
}

export function formatTickets(overview: TicketsOverview): string {
  const lines = [`Base ${overview.base} (${overview.source})`];
  for (const feature of overview.features) {
    lines.push("", `${feature.slug}${feature.specPath ? ` (${feature.specPath})` : ""}`);
    if (feature.tickets.length === 0) lines.push("  no tickets");
    for (const t of feature.tickets) {
      lines.push(`  ${t.id}  ${t.state}  ${t.title}${t.reason && t.reason !== t.state ? ` - ${t.reason}` : ""}`);
    }
  }
  if (overview.features.length === 0) lines.push("", "No features in .scratch/.");
  return lines.join("\n");
}
