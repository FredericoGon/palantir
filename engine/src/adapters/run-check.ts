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
      readonly signal?: AbortSignal;
    },
  ): Promise<CheckExecResult>;
}

const shellQuote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new Error(
        typeof signal.reason === "string" ? signal.reason : "The session was stopped at once.",
      );
}

function throwIfStopped(signal?: AbortSignal): void {
  if (signal?.aborted === true) throw abortError(signal);
}

export async function runSingleCommand(params: {
  readonly sandbox: CheckSandbox;
  readonly command: string;
  readonly timeoutMs?: number | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly now?: () => number;
}): Promise<CheckCommandResult> {
  const { sandbox, command, signal, timeoutMs = CHECK_TIMEOUT_MS, now = Date.now } = params;
  throwIfStopped(signal);
  const started = now();
  const duration = () => Math.max(0, Math.round(now() - started));
  const deadline = new AbortController();
  const timer = setTimeout(() => {
    deadline.abort();
  }, timeoutMs);
  timer.unref();
  const commandSignal = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
  const script = process.platform === "win32" ? command : `exec sh -c ${shellQuote(command)}`;
  let partialTail = "";
  try {
    // Sandcastle cancels the command's process tree before settling exec.
    const { exitCode, stdout, stderr } = await sandbox.exec(script, {
      signal: commandSignal,
      onLine: (line) => {
        partialTail = tailCheckOutput(partialTail, line, CHECK_OUTPUT_TAIL_LIMIT);
      },
    });
    commandSignal.throwIfAborted();
    return {
      command,
      exitCode,
      timedOut: false,
      durationMs: duration(),
      ...(exitCode === 0 ? {} : { output: tailCheckOutput(stdout, stderr) }),
    };
  } catch (error) {
    throwIfStopped(signal);
    if (!deadline.signal.aborted) throw error;
    return {
      command,
      exitCode: null,
      timedOut: true,
      durationMs: duration(),
      output: formatCheckTimeoutOutput(timeoutMs, partialTail),
    };
  } finally {
    clearTimeout(timer);
  }
}

/** Runs every check command in order inside the ticket's sandbox, continuing even after one fails. */
export async function runCheckAttempt(params: {
  readonly sandbox: CheckSandbox;
  readonly commands: readonly string[];
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly now?: () => number;
}): Promise<CheckAttempt> {
  const results: CheckCommandResult[] = [];
  for (const command of params.commands) {
    results.push(await runSingleCommand({ ...params, command }));
  }
  return { commands: results };
}
