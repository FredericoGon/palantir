import {
  attemptPassed,
  buildCheckRecord,
  failingCommands,
  type CheckAttempt,
  type CheckRecord,
} from "../core/check.ts";
import type { RecordedLowLimit } from "../records.ts";
import { buildCheckFixUpPrompt } from "../roles.ts";
import type { LiveCheckStatus } from "../status.ts";
import type { Ticket } from "../tickets.ts";
import { runCheckAttempt, type CheckSandbox } from "./run-check.ts";

/** What the check reports about itself while it runs. */
export interface CheckLive {
  setCheck(check: LiveCheckStatus): void;
}

/** How the role's check fix-up run ended; the caller runs it, since only the caller knows how its roles run. */
export interface FixUpRun {
  /** The run paused, asked a Question or hit a limit: the second check does not run. */
  readonly stopped: boolean;
  /** The run record fields the caller wrote for it, if it keeps them. */
  readonly record?: unknown;
  readonly commits: readonly string[];
}

export interface CheckFixUpParams {
  readonly sandbox: CheckSandbox;
  readonly commands: readonly string[];
  readonly ticket: Ticket;
  readonly live: CheckLive;
  readonly log: (line: string) => void;
  readonly checkTimeoutSeconds?: number;
  readonly signal?: AbortSignal;
  /** Runs the role once more, resuming its agent session, with the prompt given. Recorded as `checkFixUp: true`. */
  readonly runFixUp: (prompt: string) => Promise<FixUpRun>;
  /**
   * Asked before the fix-up: returns the low limit to stop at instead of running it. Absent means never stop,
   * which is what a caller without a paused state wants.
   */
  readonly pauseBeforeFixUp?: (prompt: string) => RecordedLowLimit | undefined;
}

export interface CheckFixUpResult {
  readonly attempts: readonly CheckAttempt[];
  readonly record: CheckRecord;
  readonly passed: boolean;
  readonly fixUp?: FixUpRun;
  /** The low limit that stopped the fix-up, when `pauseBeforeFixUp` stopped it. */
  readonly paused?: RecordedLowLimit;
}

export interface ProjectCheckParams {
  readonly sandbox: CheckSandbox;
  readonly commands: readonly string[];
  readonly ticketPath: string;
  readonly live: CheckLive;
  readonly log: (line: string) => void;
  readonly checkTimeoutSeconds?: number;
  readonly signal?: AbortSignal;
}

/** Runs the project's check once in the sandbox, reporting live status and logging the result. */
export async function runProjectCheck(params: ProjectCheckParams): Promise<CheckAttempt> {
  const ticketPath = params.ticketPath;
  params.live.setCheck({ state: "running" });
  params.log(`Running check for ${ticketPath}...`);
  const attempt = await runCheckAttempt({
    sandbox: params.sandbox,
    commands: params.commands,
    ...(params.checkTimeoutSeconds !== undefined
      ? { timeoutMs: params.checkTimeoutSeconds * 1000 }
      : {}),
    ...(params.signal ? { signal: params.signal } : {}),
  });
  const failed = failingCommands(attempt).map((command) => command.command);
  if (failed.length === 0) {
    params.live.setCheck({ state: "passed" });
    params.log(`Check passed for ${ticketPath}.`);
  } else {
    params.live.setCheck({ state: "failed", failedCommands: failed });
    params.log(`Check failed for ${ticketPath}: ${failed.join(", ")}`);
  }
  return attempt;
}

/** The prompt for the one fix-up after a first check that failed; undefined when it passed or a fix-up already ran. */
export function checkFixUpPrompt(
  attempts: readonly CheckAttempt[],
  ticket: Ticket,
): string | undefined {
  const last = attempts.at(-1);
  if (last === undefined || attempts.length > 1 || attemptPassed(last)) return undefined;
  return buildCheckFixUpPrompt(ticket, failingCommands(last));
}

const result = (
  attempts: readonly CheckAttempt[],
  extra: Partial<CheckFixUpResult> = {},
): CheckFixUpResult => ({
  attempts,
  record: buildCheckRecord(attempts),
  passed: attemptPassed(attempts.at(-1) ?? { commands: [] }),
  ...extra,
});

/**
 * Runs the project's check in the sandbox the role ran in. When it fails, runs the one check fix-up
 * by that role, then the check again.
 */
export async function runCheckWithFixUp(params: CheckFixUpParams): Promise<CheckFixUpResult> {
  const checkParams = { ...params, ticketPath: params.ticket.path };
  const first = await runProjectCheck(checkParams);
  const prompt = checkFixUpPrompt([first], params.ticket);
  if (prompt === undefined) return result([first]);
  const paused = params.pauseBeforeFixUp?.(prompt);
  if (paused !== undefined) return result([first], { paused });
  params.log(`Check failed for ${params.ticket.path}; running the role once more to fix it.`);
  const fixUp = await params.runFixUp(prompt);
  if (fixUp.stopped) return result([first], { fixUp });
  const second = await runProjectCheck(checkParams);
  return result([first, second], { fixUp });
}
