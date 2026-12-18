import {
  CHECK_OUTPUT_TAIL_LIMIT,
  CHECK_TIMEOUT_MS,
  formatCheckTimeoutOutput,
  tailCheckOutput,
  type CheckAttempt,
  type CheckCommandResult,
} from "../core/check.ts";

export interface CheckExecResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

/** Minimal sandbox interface needed to execute check commands inside the ticket's sandbox. */
export interface CheckSandbox {
  exec(
    command: string,
    options?: {
      readonly onLine?: (line: string) => void;
    },
  ): Promise<CheckExecResult>;
}

const shellQuote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;

/**
 * Adds a sandbox-side GNU `timeout` guard slightly past the JS timeout so a timed-out command and
 * its child processes are terminated cleanly inside the sandbox rather than lingering in the
 * background. Falls back to plain `sh -c` where GNU `timeout` is unavailable (e.g. macOS).
 */
function withTimeoutGuard(command: string, timeoutMs: number): string {
  if (process.platform === "win32") return command;
  const graceMs = Math.min(1_000, Math.max(100, timeoutMs));
  const guardSeconds = ((timeoutMs + graceMs) / 1_000).toFixed(3);
  const quoted = shellQuote(command);
  return `if command -v timeout >/dev/null 2>&1 && timeout --version >/dev/null 2>&1; then exec timeout -k 2 ${guardSeconds} sh -c ${quoted}; else exec sh -c ${quoted}; fi`;
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new Error(
        typeof signal.reason === "string" ? signal.reason : "The session was stopped at once.",
      );
}

type RaceOutcome =
  | { readonly kind: "done"; readonly result: CheckExecResult }
  | { readonly kind: "timeout" }
  | { readonly kind: "aborted"; readonly error: Error };

function raceExec(
  execPromise: Promise<CheckExecResult>,
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<RaceOutcome> {
  return new Promise<RaceOutcome>((resolve, reject) => {
    let settled = false;
    const finish = (outcome: RaceOutcome) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(outcome);
    };
    const timer = setTimeout(() => {
      finish({ kind: "timeout" });
    }, timeoutMs);
    timer.unref();
    const onAbort = signal
      ? () => {
          finish({ kind: "aborted", error: abortError(signal) });
        }
      : undefined;
    if (signal && onAbort) signal.addEventListener("abort", onAbort, { once: true });

    const cleanup = () => {
      clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener("abort", onAbort);
    };

    execPromise.then(
      (result) => {
        finish({ kind: "done", result });
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

async function runSingleCommand(params: {
  readonly sandbox: CheckSandbox;
  readonly command: string;
  readonly timeoutMs: number;
  readonly signal: AbortSignal | undefined;
  readonly now: () => number;
}): Promise<CheckCommandResult> {
  if (params.signal?.aborted) throw abortError(params.signal);
  const started = params.now();
  let partialTail = "";
  const execPromise = params.sandbox.exec(withTimeoutGuard(params.command, params.timeoutMs), {
    onLine: (line) => {
      partialTail = tailCheckOutput(partialTail, line, CHECK_OUTPUT_TAIL_LIMIT);
    },
  });
  const outcome = await raceExec(execPromise, params.timeoutMs, params.signal);
  if (outcome.kind === "aborted") {
    void execPromise.catch(() => undefined);
    throw outcome.error;
  }
  const durationMs = Math.max(0, Math.round(params.now() - started));
  if (outcome.kind === "timeout") {
    void execPromise.catch(() => undefined);
    return {
      command: params.command,
      exitCode: null,
      timedOut: true,
      durationMs,
      output: formatCheckTimeoutOutput(params.timeoutMs, partialTail),
    };
  }
  const { exitCode, stdout, stderr } = outcome.result;
  if (exitCode === 0) {
    return { command: params.command, exitCode: 0, timedOut: false, durationMs };
  }
  return {
    command: params.command,
    exitCode,
    timedOut: false,
    durationMs,
    output: tailCheckOutput(stdout, stderr),
  };
}

/** Runs every check command in order inside the ticket's sandbox, continuing even after one fails. */
export async function runCheckAttempt(params: {
  readonly sandbox: CheckSandbox;
  readonly commands: readonly string[];
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly now?: () => number;
}): Promise<CheckAttempt> {
  const timeoutMs = params.timeoutMs ?? CHECK_TIMEOUT_MS;
  const now = params.now ?? (() => Date.now());
  const results: CheckCommandResult[] = [];
  for (const command of params.commands) {
    results.push(
      await runSingleCommand({
        sandbox: params.sandbox,
        command,
        timeoutMs,
        signal: params.signal,
        now,
      }),
    );
  }
  return { commands: results };
}
