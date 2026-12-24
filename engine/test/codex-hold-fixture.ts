import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CODEX_HOLD_SCHEMA_VERSION,
  codexHoldHolder,
  codexHoldPath,
  holdCodex,
  type CodexHold,
  type CodexHoldHandle,
} from "../src/adapters/codex-hold.ts";

/** A `providers` entry for Codex with a model for every role. */
export const CODEX_ENTRY = {
  name: "codex",
  agents: {
    implementer: { model: "gpt-6.2-sol" },
    reviewer: { model: "gpt-6.2-sol" },
    planner: { model: "gpt-6.2-sol" },
    merger: { model: "gpt-6.2-sol" },
    fixer: { model: "gpt-6.2-sol" },
  },
};

/** The other project's folder and ticket that `holdForOtherProject` holds Codex for. */
export const OTHER_PROJECT = "project-b";
export const OTHER_REFUSAL = `Codex is in use by ${OTHER_PROJECT} (ticket g/02).`;

/** Points `ISENGARD_HOME` at a fresh folder shared by every project of the test; returns the previous value. */
export function useScratchIsengardHome(): string | undefined {
  const saved = process.env.ISENGARD_HOME;
  const home = join(mkdtempSync(join(tmpdir(), "isengard-codex-hold-")), "home");
  mkdirSync(home, { recursive: true, mode: 0o700 });
  process.env.ISENGARD_HOME = home;
  return saved;
}

/** Puts back the `ISENGARD_HOME` that `useScratchIsengardHome` replaced. */
export function restoreIsengardHome(saved: string | undefined): void {
  if (saved === undefined) delete process.env.ISENGARD_HOME;
  else process.env.ISENGARD_HOME = saved;
}

/** Holds Codex, live, as another project's ticket work in the shared Isengard home would. */
export function holdForOtherProject(): CodexHoldHandle {
  return holdCodex({ kind: "work", project: join(tmpdir(), OTHER_PROJECT), ticket: "g/02" });
}

/** Leaves the hold of a process that crashed, for a later command to take over. */
export async function leaveStaleHold(): Promise<void> {
  const child = spawn(process.execPath, ["-e", "0"], { stdio: "ignore" });
  await new Promise((resolve) => child.once("exit", resolve));
  const hold: CodexHold = {
    schemaVersion: CODEX_HOLD_SCHEMA_VERSION,
    pid: child.pid ?? 0,
    processStart: "crashed",
    claimedAt: "2026-12-24T09:00:00.000Z",
    kind: "work",
    project: OTHER_PROJECT,
    ticket: "g/02",
  };
  writeFileSync(codexHoldPath(), JSON.stringify(hold));
}

/** Who holds Codex now, as `[project, ticket, held by this process]`, or undefined when no one does. */
export function holderNow(): [string, string, boolean] | undefined {
  const holder = codexHoldHolder();
  if (!holder) return undefined;
  return [holder.project ?? "", holder.ticket ?? "", holder.pid === process.pid];
}
