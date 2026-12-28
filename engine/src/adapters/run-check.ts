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

interface CommandOutput {
  readonly redact: (text: string) => string;
  readonly limit: number;
  readonly onLine: ((line: string) => void) | undefined;
}

function commandOutput(output?: CommandOutput) {
  const redact = output?.redact ?? ((text: string) => text);
  const limit = output?.limit ?? CHECK_OUTPUT_TAIL_LIMIT;
  let tail: string | undefined;
  return {
    redact,
    stream: (line: string) => {
      const safe = redact(line);
      tail =
        output === undefined
          ? tailCheckOutput(tail ?? "", safe, limit)
          : (tail === undefined ? safe : `${tail}\n${safe}`).slice(-limit);
      output?.onLine?.(safe);
    },
    failure(stdout: string, stderr: string): string {
      const safeStdout = output === undefined ? stdout : (tail ?? redact(stdout));
      return tailCheckOutput(safeStdout, redact(stderr), limit);
    },
    timeout(timeoutMs: number): string {
      return formatCheckTimeoutOutput(timeoutMs, tail, limit, redact);
    },
  };
}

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
  readonly output?: CommandOutput;
}): Promise<CheckCommandResult> {
  const { sandbox, command, signal, timeoutMs = CHECK_TIMEOUT_MS, now = Date.now, output } = params;
  throwIfStopped(signal);
  const started = now();
  const duration = () => Math.max(0, Math.round(now() - started));
  const deadline = new AbortController();
  const timer = setTimeout(() => {
    deadline.abort();
  }, timeoutMs);
  timer.unref();
  const commandSignal = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
  // Sandcastle streams stdout only. Include stderr in the Analysis stream before its raw tail can be truncated.
  const script =
    process.platform === "win32"
      ? command
      : `exec sh -c ${shellQuote(command)}${output === undefined ? "" : " 2>&1"}`;
  const collected = commandOutput(output);
  try {
    // Sandcastle cancels the command's process tree before settling exec.
    const { exitCode, stdout, stderr } = await sandbox.exec(script, {
      signal: commandSignal,
      onLine: collected.stream,
    });
    commandSignal.throwIfAborted();
    return {
      command: collected.redact(command),
      exitCode,
      timedOut: false,
      durationMs: duration(),
      ...(exitCode === 0 ? {} : { output: collected.failure(stdout, stderr) }),
    };
  } catch (error) {
    throwIfStopped(signal);
    if (!deadline.signal.aborted) throw error;
    return {
      command: collected.redact(command),
      exitCode: null,
      timedOut: true,
      durationMs: duration(),
      output: collected.timeout(timeoutMs),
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
