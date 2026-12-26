import {
  createSandbox,
  type CreateSandboxOptions,
  type Sandbox,
  type SandboxProvider,
} from "@ai-hero/sandcastle";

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
 * Sandcastle's `bwrap` runs each command in a new sandbox and keeps only `$HOME` between them. Java ignores `$HOME`: it
 * takes its home from the user database, a folder that is empty again for each command, so Maven would download
 * everything every time. Maven's launcher reads this start-up file, which points Java at `$HOME`. The project's own
 * `MAVEN_OPTS` comes after it, so it wins.
 */
const KEEP_MAVEN_HOME = `echo 'MAVEN_OPTS="-Duser.home=$HOME $MAVEN_OPTS"' > ~/.mavenrc`;

/**
 * The commands a sandbox runs before anything else. Only `bwrap` gets the start-up file: its home is always one of its
 * own, while a sandbox on the host (`noSandbox()`) would write it to the developer's.
 */
function withMavenHome(provider: SandboxProvider, commands: readonly string[]): readonly string[] {
  return provider.name === "bwrap" ? [KEEP_MAVEN_HOME, ...commands] : commands;
}

/**
 * Creates a sandbox and runs `setup` in it, in order, before anything else does. It rejects at the first command
 * that fails, naming it, and the sandbox is then gone.
 *
 * Sandcastle runs the `onSandboxReady` hooks it is given all at the same time, so several commands go in as one hook.
 */
export async function createReadySandbox(
  options: Omit<CreateSandboxOptions, "hooks">,
  setup: readonly string[],
): Promise<Sandbox> {
  const commands = withMavenHome(options.sandbox, setup);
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
