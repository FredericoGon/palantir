export const CHECK_OUTPUT_TAIL_LIMIT = 4_000;
export const CHECK_TIMEOUT_MS = 20 * 60 * 1000;

export type CheckOutcome = "passed" | "fixed" | "failed";

/** Result of running one check command in the ticket's sandbox. */
export interface CheckCommandResult {
  readonly command: string;
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly durationMs: number;
  /** Last 4,000 characters of stdout and stderr together, present only on failing commands. */
  readonly output?: string;
}

/** One full pass over the project's check commands. */
export interface CheckAttempt {
  readonly commands: readonly CheckCommandResult[];
}

/** Check summary recorded on a ticket record whenever the check ran. */
export interface CheckRecord {
  readonly outcome: CheckOutcome;
  readonly attempts: readonly CheckAttempt[];
}

/** Whether a single check command failed (non-zero exit or timed out). */
export function isCommandFailed(result: CheckCommandResult): boolean {
  return result.timedOut || result.exitCode !== 0;
}

/** The commands in an attempt that failed, in the order they ran. */
export function failingCommands(attempt: CheckAttempt): readonly CheckCommandResult[] {
  return attempt.commands.filter(isCommandFailed);
}

/** Whether every command in an attempt passed. */
export function attemptPassed(attempt: CheckAttempt): boolean {
  return attempt.commands.every((command) => !isCommandFailed(command));
}

/** Derives the ticket record's check outcome from the attempts that ran. */
export function checkOutcomeFromAttempts(attempts: readonly CheckAttempt[]): CheckOutcome {
  const last = attempts.at(-1);
  if (!last || !attemptPassed(last)) return "failed";
  const earlierFailed = attempts.slice(0, -1).some((attempt) => !attemptPassed(attempt));
  return earlierFailed ? "fixed" : "passed";
}

/** Builds a `CheckRecord` from the attempts that ran. */
export function buildCheckRecord(attempts: readonly CheckAttempt[]): CheckRecord {
  return {
    outcome: checkOutcomeFromAttempts(attempts),
    attempts,
  };
}

/** Combines stdout and stderr and keeps only the last `maxLength` characters. */
export function tailCheckOutput(
  stdout: string,
  stderr: string,
  maxLength = CHECK_OUTPUT_TAIL_LIMIT,
): string {
  const combined =
    stdout !== "" && stderr !== ""
      ? stdout.endsWith("\n")
        ? `${stdout}${stderr}`
        : `${stdout}\n${stderr}`
      : `${stdout}${stderr}`;
  return combined.length <= maxLength ? combined : combined.slice(-maxLength);
}

function formatTimeoutDuration(timeoutMs: number): string {
  if (timeoutMs % 60_000 === 0 && timeoutMs >= 60_000) {
    const minutes = timeoutMs / 60_000;
    return `${String(minutes)} ${minutes === 1 ? "minute" : "minutes"}`;
  }
  if (timeoutMs % 1_000 === 0 && timeoutMs >= 1_000) {
    const seconds = timeoutMs / 1_000;
    return `${String(seconds)} ${seconds === 1 ? "second" : "seconds"}`;
  }
  return `${String(Math.round(timeoutMs))}ms`;
}

/** Formats output for a timed-out check command, keeping any partial output and the timeout notice at the end. */
export function formatCheckTimeoutOutput(
  timeoutMs: number,
  partialOutput = "",
  maxLength = CHECK_OUTPUT_TAIL_LIMIT,
  redact = (text: string): string => text,
): string {
  const notice = `Command timed out after ${formatTimeoutDuration(timeoutMs)}.`;
  return tailCheckOutput(partialOutput, redact(notice), maxLength);
}

/** Describes where Isengard ran the check in public pull request text. */
export function checkExecutionNote(sandbox: string, context: string): string {
  const location = sandbox === "no-sandbox" ? "on the host" : "in its sandbox";
  return `Isengard ran the check ${location} ${context}, separately from the project's CI.`;
}

/** A check command's result in words: `passed`, `failed` or `timed out`. */
export function commandResultWord(result: CheckCommandResult): string {
  if (result.timedOut) return "timed out";
  return isCommandFailed(result) ? "failed" : "passed";
}

/** Lines for a pull request body: each command of the last attempt with its result. Never includes command output. */
export function checkResultLines(record: CheckRecord, sandbox: string): readonly string[] {
  const commands = record.attempts.at(-1)?.commands ?? [];
  return [
    "Check commands:",
    ...commands.map((result) => `- \`${result.command}\`: ${commandResultWord(result)}`),
    ...(record.outcome === "fixed" ? ["", "The check passed only after a fix-up."] : []),
    "",
    checkExecutionNote(sandbox, "before this pull request opened"),
  ];
}

/** Appends the check results to a pull request body when the check ran. */
export function withCheckResults(
  body: string,
  record: CheckRecord | undefined,
  sandbox: string,
): string {
  return record ? [body, "", ...checkResultLines(record, sandbox)].join("\n") : body;
}

/** Builds the draft pull request body when the check fails. Never includes command output. */
export function checkFailedPullRequestBody(
  ticketPath: string,
  record: CheckRecord,
  sandbox: string,
): string {
  return [
    `Implements \`${ticketPath}\`.`,
    "",
    "The project's check failed after one fix-up, so this pull request was opened as a draft.",
    "",
    ...checkResultLines(record, sandbox),
    "",
    "See the local ticket record in `.isengard/runs.jsonl` for the command output.",
  ].join("\n");
}
