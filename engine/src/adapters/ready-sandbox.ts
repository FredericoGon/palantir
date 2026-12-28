import { existsSync } from "node:fs";
import { basename, posix } from "node:path";
import {
  createSandbox,
  type CreateSandboxOptions,
  type Sandbox,
  type SandboxProvider,
} from "@ai-hero/sandcastle";
import { PACKAGE_CACHE_TOOLS, packageCacheUnpackWarning } from "../core/package-cache.ts";
import { gitOk } from "../git.ts";

const shellQuote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;

/** An active fill selected on the host. A factory attaches it only when configuring its mount. */
export interface PackageCacheCopy {
  readonly directory: string;
  readonly archives: readonly string[];
}

/** A selected fill with the warning sink shared by all of the session's sandboxes. */
export interface SessionPackageCache {
  readonly copy: PackageCacheCopy;
  readonly warn: (line: string) => void;
}

interface MountedPackageCache extends PackageCacheCopy {
  readonly sandboxPath: string;
  readonly cold: () => SandboxProvider;
}

export const packageCacheMount = Symbol("package cache mount");

type ReadySandboxOptions = Omit<CreateSandboxOptions, "hooks" | "sandbox"> & {
  readonly sandbox: SandboxProvider & { readonly [packageCacheMount]?: MountedPackageCache };
};

/** Sandcastle's shutdown handler exits the process, so a session that already owns SIGINT must keep it from startup. */
async function withSessionInterrupts(open: () => Promise<Sandbox>): Promise<Sandbox> {
  const onListener = (event: string | symbol, listener: () => void) => {
    if (event !== "SIGINT") return;
    // Node emits newListener before it adds the listener. Remove it before the next signal can be dispatched.
    queueMicrotask(() => {
      process.off("SIGINT", listener);
    });
  };
  process.on("newListener", onListener);
  try {
    return await open();
  } finally {
    process.off("newListener", onListener);
  }
}

/** Reuse the returned sink for all sandboxes in a session. */
export function packageCacheWarningScope(warn: (line: string) => void): (line: string) => void {
  let warned = false;
  return (line) => {
    if (warned) return;
    warned = true;
    warn(line);
  };
}

const UNPACK_FAILED = "isengard-package-cache-unpack-failed=";
const unpackWarnings = new Map(
  PACKAGE_CACHE_TOOLS.map(({ tool }) => [UNPACK_FAILED + tool, packageCacheUnpackWarning(tool)]),
);

function unpackCommands(cache: MountedPackageCache): string[] {
  const archives = new Set(cache.archives.map((archive) => basename(archive)));
  return PACKAGE_CACHE_TOOLS.filter(({ archive }) => archives.has(archive)).map(
    ({ tool, archive, folders }) => {
      const path = shellQuote(posix.join(cache.sandboxPath, archive));
      const targets = folders.map((folder) => `"$HOME"/${shellQuote(folder)}`).join(" ");
      return [
        `if ! tar -xf ${path} -C "$HOME" --no-same-owner 2>/dev/null; then`,
        `  chmod -R u+rwX -- ${targets} 2>/dev/null`,
        `  rm -rf -- ${targets}`,
        `  printf '%s\\n' ${shellQuote(UNPACK_FAILED + tool)} >&2`,
        "fi",
      ].join("\n");
    },
  );
}

/** Printed to stderr before each command, so a failure can be traced to the command and to its own output. */
const MARKER = "isengard-ready-command=";
const MARKER_LINE = new RegExp(`^${MARKER}(\\d+)\\n`, "gm");

function reportUnpackWarnings(stderr: string, warn: (line: string) => void): void {
  const unpackOutput = stderr.split(`\n${MARKER}0\n`, 1).at(0) ?? "";
  for (const line of unpackOutput.split("\n")) {
    const warning = unpackWarnings.get(line);
    if (warning !== undefined) warn(warning);
  }
}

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

async function closeFailedStartup(sandbox: Sandbox): Promise<void> {
  try {
    const { preservedWorktreePath } = await sandbox.close();
    if (
      preservedWorktreePath !== undefined &&
      !gitOk(preservedWorktreePath, "worktree", "remove", "--force", preservedWorktreePath)
    ) {
      console.warn("Warning: could not remove the worktree after sandbox setup failed.");
    }
  } catch (error) {
    console.warn("Warning: could not close the sandbox after setup failed.", error);
  }
}

async function startWithPackageCache(
  options: ReadySandboxOptions,
  cache: MountedPackageCache,
): Promise<Sandbox | undefined> {
  if (options.sandbox.name !== "docker") return createSandbox(options);
  // Docker's volume flag can recreate a missing source as an empty host directory.
  if (!existsSync(cache.directory)) return undefined;
  try {
    return await createSandbox(options);
  } catch (error) {
    if (existsSync(cache.directory)) throw error;
    return undefined;
  }
}

async function createWithPackageCache(
  options: ReadySandboxOptions,
  setup: readonly string[],
  cache: MountedPackageCache,
  warn: (line: string) => void,
): Promise<Sandbox> {
  const commands = withMavenHome(options.sandbox, setup);
  const script = [
    'git config --global --add safe.directory "$PWD"',
    ...unpackCommands(cache),
    inOrder(commands),
  ].join("\n");
  const cold = () => createReadySandbox({ ...options, sandbox: cache.cold() }, setup, warn);
  const sandbox = await startWithPackageCache(options, cache);
  if (sandbox === undefined) return cold();
  try {
    // Sandcastle's streaming mode can truncate the marker that identifies a failing setup command.
    const result = await sandbox.exec(script);
    reportUnpackWarnings(result.stderr, warn);
    if (result.exitCode === 0) return sandbox;
    // bwrap resolves required mount sources before it starts the shell.
    const fillDeleted =
      options.sandbox.name === "bwrap" &&
      !existsSync(cache.directory) &&
      result.stderr.startsWith(`bwrap: Can't find source path ${cache.directory}:`);
    if (!fillDeleted) {
      const error = new Error(
        `Command failed (exit ${String(result.exitCode)}): ${script}\n${result.stderr}`,
      );
      throw new Error(failedCommandMessage(error, script, commands) ?? error.message, {
        cause: error,
      });
    }
  } catch (error) {
    await closeFailedStartup(sandbox);
    throw error;
  }
  await closeFailedStartup(sandbox);
  return cold();
}

/**
 * Creates a sandbox and runs `setup` in it, in order, before anything else does. It rejects at the first command
 * that fails, naming it, and the sandbox is then gone.
 *
 * Sandcastle runs the `onSandboxReady` hooks it is given all at the same time, so several commands go in as one hook.
 */
export async function createReadySandbox(
  { keepInterrupts, ...options }: ReadySandboxOptions & { readonly keepInterrupts?: boolean },
  setup: readonly string[],
  warn: (line: string) => void = console.warn,
): Promise<Sandbox> {
  if (keepInterrupts === true) {
    return withSessionInterrupts(() => createReadySandbox(options, setup, warn));
  }
  const cache = options.sandbox[packageCacheMount];
  if (
    cache !== undefined &&
    (options.sandbox.name === "bwrap" || options.sandbox.name === "docker")
  ) {
    return createWithPackageCache(options, setup, cache, packageCacheWarningScope(warn));
  }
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
