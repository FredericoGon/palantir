import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { CheckRecord } from "../core/check.ts";
import { failingCheckText } from "../core/fix-report.ts";
import { RECORDS_DIR, RECORDS_FILE } from "../records.ts";

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** The check of a ticket record's line when the line is one of the ticket's records that isn't `not-fixed` and has a check. */
function checkOfLine(line: string, ticketId: string): CheckRecord | undefined {
  try {
    const parsed: unknown = JSON.parse(line);
    if (!isObject(parsed) || parsed.kind !== "ticket" || parsed.ticket !== ticketId)
      return undefined;
    if (parsed.outcome === "not-fixed" || !isObject(parsed.check)) return undefined;
    return parsed.check as unknown as CheckRecord;
  } catch {
    return undefined;
  }
}

/**
 * The output of the ticket's latest failing check, or null when its last check didn't fail. The check is the one in
 * the ticket's latest record that has a check and isn't `not-fixed`: an unsuccessful fix may have no check of its
 * own, or one of commits that were put back.
 */
export function latestFailingCheck(projectDir: string, ticketId: string): string | null {
  let text: string;
  try {
    text = readFileSync(join(projectDir, RECORDS_DIR, RECORDS_FILE), "utf8");
  } catch {
    return null;
  }
  let latest: CheckRecord | undefined;
  for (const line of text.split("\n")) {
    latest = checkOfLine(line, ticketId) ?? latest;
  }
  return latest ? failingCheckText(latest) : null;
}
