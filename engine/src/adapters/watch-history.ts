import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { FailureKind } from "../core/failure.ts";
import {
  buildWatchTicketStates,
  type WatchHistoryEvent,
  type WatchTicketState,
} from "../core/watch.ts";
import { RECORDS_DIR, RECORDS_FILE } from "../records.ts";

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function asFailureKind(v: unknown): FailureKind | undefined {
  if (
    v === "limit-reached" ||
    v === "went-silent" ||
    v === "did-not-start" ||
    v === "stopped" ||
    v === "other"
  ) {
    return v;
  }
  return undefined;
}

const asString = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

function parseJsonObject(line: string): Record<string, unknown> | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return undefined;
  }
  return isRecord(parsed) ? parsed : undefined;
}

const asRecord = (v: unknown): Record<string, unknown> | undefined => (isRecord(v) ? v : undefined);

function parseTicketEvent(
  parsed: Record<string, unknown>,
  ticket: string,
  outcome: string,
): WatchHistoryEvent {
  const failure = asRecord(parsed.failure);
  const lowLimit = asRecord(parsed.lowLimit);
  const pause = asRecord(parsed.pause);
  const failureKind = asFailureKind(failure?.kind);
  const resetsAt = asString(lowLimit?.resetsAt) ?? asString(failure?.resetsAt);
  const pauseRole = asString(pause?.role);
  const pauseProvider = asString(pause?.provider);

  return {
    kind: "ticket",
    ticket,
    outcome,
    ticketBlob: asString(parsed.ticketBlob) ?? null,
    ...(failureKind !== undefined ? { failureKind } : {}),
    ...(resetsAt !== undefined ? { resetsAt } : {}),
    ...(pauseRole !== undefined ? { pauseRole } : {}),
    ...(pauseProvider !== undefined ? { pauseProvider } : {}),
  };
}

function parseWatchEvent(line: string): WatchHistoryEvent | undefined {
  const parsed = parseJsonObject(line);
  const ticket = asString(parsed?.ticket);
  if (!parsed || ticket === undefined) return undefined;
  if (parsed.kind === "retry") return { kind: "retry", ticket };
  const outcome = asString(parsed.outcome);
  if (parsed.kind !== "ticket" || outcome === undefined) return undefined;
  // An unsuccessful fix leaves the ticket as it was, so it says nothing to a watch.
  if (outcome === "not-fixed") return undefined;
  return parseTicketEvent(parsed, ticket, outcome);
}

/**
 * Reads each ticket's watch state from `.isengard/runs.jsonl`. Unreadable lines are ignored,
 * and older records without `failure`, `lowLimit` or `pause` fields are read safely.
 */
export function readWatchTicketStates(projectDir: string): Map<string, WatchTicketState> {
  let text: string;
  try {
    text = readFileSync(join(projectDir, RECORDS_DIR, RECORDS_FILE), "utf8");
  } catch {
    return new Map();
  }
  const events: WatchHistoryEvent[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const event = parseWatchEvent(line);
    if (event) events.push(event);
  }
  return buildWatchTicketStates(events);
}
