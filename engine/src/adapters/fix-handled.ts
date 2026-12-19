import { readFileSync } from "node:fs";
import { join } from "node:path";
import { RECORDS_DIR, RECORDS_FILE } from "../records.ts";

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
  /** Ids of the comments of fixes that pushed commits but ended `check-failed`. */
  checkFailed: Set<string>;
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
      const target =
        parsed.outcome === "fixed"
          ? result.handled
          : parsed.outcome === "check-failed"
            ? result.checkFailed
            : undefined;
      for (const id of commentIds(parsed.fix)) target?.add(id);
    } catch {
      // A torn or foreign line says nothing about a ticket.
    }
  }
  return result;
}
