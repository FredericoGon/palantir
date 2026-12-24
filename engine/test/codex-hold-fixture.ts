import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  CODEX_HOLD_SCHEMA_VERSION,
  codexHoldHolder,
  codexHoldPath,
  holdCodex,
  type CodexHold,
  type CodexHoldHandle,
} from "../src/adapters/codex-hold.ts";
import { codexAuthFile, codexHome } from "../src/home.ts";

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

let pathBeforeSignIn: string | undefined;

/**
 * Signs Codex in for Isengard in the current `ISENGARD_HOME`, so that the check of its program and sign-in passes: a
 * dummy `auth.json`, and a stand-in `codex` put first on `PATH` until `restoreIsengardHome`.
 */
export function signInCodexForTest(): void {
  mkdirSync(codexHome(), { recursive: true, mode: 0o700 });
  writeFileSync(codexAuthFile(), "dummy-auth");
  const bin = join(dirname(codexHome()), "test-bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "codex"), "#!/bin/sh\nexit 1\n");
  chmodSync(join(bin, "codex"), 0o755);
  pathBeforeSignIn ??= process.env.PATH;
  process.env.PATH = `${bin}:${pathBeforeSignIn ?? ""}`;
}

/**
 * Points `ISENGARD_HOME` at a fresh folder shared by every project of the test, with Codex signed in (see
 * `signInCodexForTest`); returns the previous value.
 */
export function useScratchIsengardHome(): string | undefined {
  const saved = process.env.ISENGARD_HOME;
  const home = join(mkdtempSync(join(tmpdir(), "isengard-codex-hold-")), "home");
  mkdirSync(home, { recursive: true, mode: 0o700 });
  process.env.ISENGARD_HOME = home;
  signInCodexForTest();
  return saved;
}

/** Puts back the `ISENGARD_HOME` that `useScratchIsengardHome` replaced, and the `PATH` from before the sign-in. */
export function restoreIsengardHome(saved: string | undefined): void {
  if (saved === undefined) delete process.env.ISENGARD_HOME;
  else process.env.ISENGARD_HOME = saved;
  restoreCodexPath();
}

/** Puts back the `PATH` from before `signInCodexForTest`. */
export function restoreCodexPath(): void {
  if (pathBeforeSignIn !== undefined) process.env.PATH = pathBeforeSignIn;
  pathBeforeSignIn = undefined;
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
