import { createSandbox, type CreateSandboxOptions, type Sandbox } from "@ai-hero/sandcastle";

const shellQuote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;

/** Printed to stderr before each command, so a failure can be traced to the command and to its own output. */
const MARKER = "isengard-ready-command=";
const MARKER_LINE = new RegExp(`^${MARKER}(\\d+)\\n`, "gm");

/**
 * One shell script that runs the commands strictly in order and stops at the first failure, with its exit code. Each
 * runs in a shell of its own, as it would as a separate hook, so nothing in one (`cd`, `exit`, an open quote, a
 * trailing comment) reaches the next.
 */
function inOrder(commands: readonly string[]): string {
  return commands
    .map(
      (command, index) =>
        `printf '\\n${MARKER}${String(index)}\\n' >&2; sh -c ${shellQuote(command)} || exit $?`,
    )
    .join("\n");
}

/**
 * Sandcastle's message for a failed hook quotes the whole script, then everything it printed to stderr. This gives the
 * message the failing command would have had as a hook of its own, or undefined when the error is something else.
 */
function failedCommandMessage(
  error: unknown,
  script: string,
  commands: readonly string[],
): string | undefined {
  if (!(error instanceof Error)) return undefined;
  const prefix = /^Command failed \(exit \d+\): /.exec(error.message)?.at(0);
  if (prefix === undefined || !error.message.startsWith(script, prefix.length)) return undefined;
  const stderr = error.message.slice(prefix.length + script.length);
  const last = [...stderr.matchAll(MARKER_LINE)].at(-1);
  const command = commands.at(Number(last?.[1]));
  if (last === undefined || command === undefined) return undefined;
  const output = stderr.slice(last.index + last[0].length);
  return `${prefix}${command}\n${output}`;
}

/**
 * Creates a sandbox and runs `commands` in it, in order, before anything else does. It rejects at the first command
 * that fails, naming it, and the sandbox is then gone.
 *
 * Sandcastle runs the `onSandboxReady` hooks it is given all at the same time, so several commands go in as one hook.
 */
export async function createReadySandbox(
  options: Omit<CreateSandboxOptions, "hooks">,
  commands: readonly string[],
): Promise<Sandbox> {
  if (commands.length === 0) return createSandbox(options);
  // A single command needs no script, and stays usable where there is no `sh` (Windows without a sandbox).
  const script = commands.length === 1 ? commands.join("") : inOrder(commands);
  try {
    return await createSandbox({
      ...options,
      hooks: { sandbox: { onSandboxReady: [{ command: script }] } },
    });
  } catch (error) {
    const message = failedCommandMessage(error, script, commands);
    if (message === undefined) throw error;
    throw new Error(message, { cause: error });
  }
}
