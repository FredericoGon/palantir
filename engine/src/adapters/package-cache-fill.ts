import { randomUUID } from "node:crypto";
import {
  constants,
  createWriteStream,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { open, rename } from "node:fs/promises";
import { basename, join } from "node:path";
import { pipeline } from "node:stream/promises";
import type { Sandbox } from "@ai-hero/sandcastle";
import { buildSandboxWithoutAgent } from "../agents.ts";
import type { Config } from "../config.ts";
import { failingCommands, isCommandFailed } from "../core/check.ts";
import {
  PACKAGE_CACHE_PATH,
  PACKAGE_CACHE_SIZE_LIMIT,
  PACKAGE_CACHE_STATE_FILE,
  PACKAGE_CACHE_TOOLS,
  decidePackageCacheFill,
  packageCacheAvailability,
  packageCacheCheckWarning,
  packageCacheCleanupWarning,
  packageCacheCompleteMessage,
  packageCacheFailureMessage,
  packageCacheSetupFailure,
  packageCacheSizeFailure,
  packageCacheStartMessage,
  packageCacheStateWarning,
  type PackageCacheFill,
  type PackageCacheState,
  type PackageCacheTool,
} from "../core/package-cache.ts";
import { git } from "../git.ts";
import { ensureRecordsDir } from "../records.ts";
import {
  closeDiscarding,
  deleteCheckBranch,
  openCheckSandbox,
  type CheckSandboxParams,
} from "./check-sandbox.ts";
import type { FeatureConfig } from "./feature-config.ts";
import {
  readPackageCacheState,
  selectPackageCacheInputs,
  type PackageCacheInputs,
} from "./package-cache.ts";
import { runCheckAttempt, runSingleCommand } from "./run-check.ts";

interface PackageCacheFillOptions extends Pick<CheckSandboxParams, "cwd" | "sandbox"> {
  readonly config: Pick<Config, "packageCache" | "sandbox" | "copyToWorktree">;
  readonly projectDir: string;
  readonly baseBranch: string;
  readonly signal?: AbortSignal;
  readonly log: (line: string) => void;
  readonly timeoutMs?: number;
}

export type PackageCacheResult =
  | { readonly kind: "ready"; readonly directory: string; readonly archives: readonly string[] }
  | { readonly kind: "unavailable" }
  | { readonly kind: "stopped" };

interface SessionCacheOptions extends Pick<CheckSandboxParams, "cwd" | "sandbox"> {
  readonly signal?: AbortSignal | undefined;
  readonly stopBeforeTicketSignal?: AbortSignal | undefined;
}

/** Uses the original project folder, including when a watch reads tickets from its own checkout. */
export async function prepareSessionPackageCache(
  options: SessionCacheOptions,
  { config, feature }: FeatureConfig,
  log: (line: string) => void,
): Promise<PackageCacheResult> {
  if (!config.packageCache) return { kind: "unavailable" };
  const signals = [options.stopBeforeTicketSignal, options.signal].filter(
    (signal) => signal !== undefined,
  );
  const signal = AbortSignal.any(signals);
  if (signal.aborted) return { kind: "stopped" };
  const { cwd } = options;
  // The bwrap factory checks host readiness before a failed attempt could be recorded.
  const sandbox =
    options.sandbox ??
    (config.sandbox === "bwrap" ? await buildSandboxWithoutAgent("bwrap") : undefined);
  if (
    (config.sandbox === "bwrap" || config.sandbox === "docker") &&
    sandbox !== undefined &&
    sandbox.name !== config.sandbox
  ) {
    const eligibility = packageCacheAvailability({ packageCache: true, sandbox: sandbox.name });
    if (eligibility.kind === "unsupported-sandbox") log(eligibility.message);
    return { kind: "unavailable" };
  }
  return fillPackageCache({
    cwd,
    projectDir: cwd,
    baseBranch: feature?.into ?? config.baseBranch,
    config,
    sandbox,
    signal,
    log,
  });
}

function usable(root: string, active?: PackageCacheFill): PackageCacheResult {
  if (active === undefined) return { kind: "unavailable" };
  const directory = join(root, active.directory);
  return {
    kind: "ready",
    directory,
    archives: active.archives.map((name) => join(directory, name)),
  };
}

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

function cleanup(target: string, log: PackageCacheFillOptions["log"], remove: () => void): void {
  try {
    remove();
  } catch (error) {
    log(packageCacheCleanupWarning(target, errorMessage(error)));
  }
}

function replaceState(
  root: string,
  state: PackageCacheState,
  options: PackageCacheFillOptions,
): void {
  const temp = join(root, `state-${randomUUID()}.tmp`);
  try {
    writeFileSync(temp, `${JSON.stringify(state)}\n`, { flag: "wx" });
    options.signal?.throwIfAborted();
    renameSync(temp, join(root, PACKAGE_CACHE_STATE_FILE));
  } catch (error) {
    cleanup(temp, options.log, () => {
      rmSync(temp, { force: true });
    });
    throw error;
  }
}

function ensureRoot(root: string, projectDir: string): void {
  ensureRecordsDir(projectDir);
  mkdirSync(root, { recursive: true });
  if (!lstatSync(root).isDirectory()) throw new Error(`${PACKAGE_CACHE_PATH} must be a directory`);
}

async function runFillCommands(
  sandbox: Sandbox,
  inputs: PackageCacheInputs,
  { signal, timeoutMs, log }: PackageCacheFillOptions,
): Promise<void> {
  for (const command of inputs.setup) {
    const result = await runSingleCommand({ sandbox, command, timeoutMs, signal });
    if (isCommandFailed(result)) throw new Error(packageCacheSetupFailure(result));
  }
  const attempt = await runCheckAttempt({
    sandbox,
    commands: inputs.check ?? [],
    ...(signal === undefined ? {} : { signal }),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
  for (const failure of failingCommands(attempt)) log(packageCacheCheckWarning(failure));
}

const mavenPrune = String.raw`-path '.m2/repository/*' -type d -exec sh -c '
  marker=$1/_remote.repositories
  [ -f "$marker" ] && [ ! -L "$marker" ] || exit 1
  grep -E "^[^#![:space:]>][^>]*>[^=]+=" "$marker" >/dev/null
  case $? in
    0) exit 1 ;;
    1) exit 0 ;;
    *) touch "$2"; exit 0 ;;
  esac
' sh {} "$sizes.error" \; -prune -o`;
const gradleExclude = String.raw`\( -name '*.lock' -o -name gc.properties \) ! -type d -o`;

function selectRoot(folder: string): string {
  const checks = folder.split("/").map((_, index, parts) => {
    return `[ ! -L '${parts.slice(0, index + 1).join("/")}' ]`;
  });
  return `if ${checks.join(" && ")} && [ -d '${folder}' ]; then set -- "$@" '${folder}'; fi`;
}

/** The same NUL-delimited list drives both measurement and packing, even for unusual file names. */
async function measureTool(
  sandbox: Sandbox,
  cache: PackageCacheTool,
  staging: string,
  signal?: AbortSignal,
): Promise<number | undefined> {
  const { tool, folders } = cache;
  const filter = tool === "maven" ? mavenPrune : tool === "gradle" ? gradleExclude : "";
  const command = String.raw`members="$PWD/${staging}/${tool}.members"
sizes="$PWD/${staging}/${tool}.sizes"
cd "$HOME" || exit 1
set --
${folders.map(selectRoot).join("\n")}
[ "$#" -gt 0 ] || exit 0
find "$@" ${filter} \( -type d -o -type f -o -type l \) -fprint0 "$members" -type f -fprintf "$sizes" '%s\n' || exit 1
[ ! -e "$sizes.error" ] || exit 1
awk '{ total += $1 } END { printf "%.0f\n", total }' "$sizes"`;
  const result = await sandbox.exec(command, signal === undefined ? {} : { signal });
  if (result.exitCode !== 0)
    throw new Error(`Could not measure the ${tool} package cache: ${result.stderr.trim()}`);
  const output = result.stdout.trim();
  if (output === "") return undefined;
  const size = /^\d+$/.test(output) ? Number(output) : NaN;
  if (!Number.isSafeInteger(size))
    throw new Error(`Could not read the measured ${tool} package cache size`);
  return size;
}

async function moveArchive(
  source: string,
  destination: string,
  tool: string,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  if (!lstatSync(source).isFile())
    throw new Error(`The staged ${tool} archive is not a regular file`);
  try {
    await rename(source, destination);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EXDEV")) throw error;
    const file = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW);
    await pipeline(file.createReadStream(), createWriteStream(destination, { flags: "wx" }), {
      signal,
    });
    // The source is discarded with the worktree.
  }
  signal?.throwIfAborted();
  if (!lstatSync(destination).isFile())
    throw new Error(`The moved ${tool} archive is not a regular file`);
}

async function packTool(
  sandbox: Sandbox,
  cache: PackageCacheTool,
  staging: string,
  directory: string,
  signal?: AbortSignal,
): Promise<void> {
  const { tool, archive } = cache;
  const result = await sandbox.exec(
    `tar -cf './${staging}/${archive}' -C "$HOME" --no-recursion --null --files-from="$PWD/${staging}/${tool}.members"`,
    signal === undefined ? {} : { signal },
  );
  if (result.exitCode !== 0)
    throw new Error(`Could not pack the ${tool} package cache: ${result.stderr.trim()}`);
  await moveArchive(
    join(sandbox.worktreePath, staging, archive),
    join(directory, archive),
    tool,
    signal,
  );
}

async function packDownloads(
  sandbox: Sandbox,
  directory: string,
  signal?: AbortSignal,
): Promise<Pick<PackageCacheFill, "archives" | "size">> {
  signal?.throwIfAborted();
  const staging = basename(mkdtempSync(join(sandbox.worktreePath, ".isengard-package-cache-")));
  const retained: PackageCacheTool[] = [];
  let size = 0;
  for (const cache of PACKAGE_CACHE_TOOLS) {
    const bytes = await measureTool(sandbox, cache, staging, signal);
    if (bytes === undefined) continue;
    size += bytes;
    retained.push(cache);
  }
  if (size > PACKAGE_CACHE_SIZE_LIMIT) throw new Error(packageCacheSizeFailure(size));
  for (const cache of retained) {
    await packTool(sandbox, cache, staging, directory, signal);
  }
  return { size, archives: retained.map(({ archive }) => archive) };
}

async function fillFromBase(
  options: PackageCacheFillOptions,
  inputs: PackageCacheInputs,
  directory: string,
): Promise<PackageCacheFill> {
  const { cwd, log, signal, config } = options;
  const branch = `isengard/package-cache-${randomUUID()}`;
  git(cwd, "branch", "--no-track", branch, inputs.baseCommit);
  try {
    const sandbox = await openCheckSandbox(
      { cwd, sandbox: options.sandbox, config: { ...config, setup: [] } },
      branch,
    );
    try {
      // Sandcastle startup has no signal. Wait for the handle so a stop can still close it.
      signal?.throwIfAborted();
      await runFillCommands(sandbox, inputs, options);
      const packed = await packDownloads(sandbox, directory, signal);
      return {
        ...packed,
        directory: basename(directory),
        baseCommit: inputs.baseCommit,
        fingerprint: inputs.fingerprint,
        date: new Date().toISOString(),
      };
    } finally {
      await closeDiscarding(sandbox, log);
    }
  } finally {
    deleteCheckBranch(cwd, branch, log);
  }
}

function removeObsoleteFills(
  root: string,
  active: PackageCacheFill,
  log: PackageCacheFillOptions["log"],
): void {
  cleanup(root, log, () => {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === active.directory) continue;
      const path = join(root, entry.name);
      cleanup(path, log, () => {
        rmSync(path, { recursive: true, force: true });
      });
    }
  });
}

async function attemptFill(
  options: PackageCacheFillOptions,
  root: string,
  inputs: PackageCacheInputs,
  previous?: PackageCacheFill,
): Promise<PackageCacheResult> {
  const { log, signal, projectDir } = options;
  const started = Date.now();
  log(packageCacheStartMessage(options.baseBranch, previous !== undefined));
  let directory: string | undefined;
  let active: PackageCacheFill;
  try {
    signal?.throwIfAborted();
    ensureRoot(root, projectDir);
    directory = mkdtempSync(join(root, "fill-"));
    active = await fillFromBase(options, inputs, directory);
    replaceState(root, { active }, options);
  } catch (error) {
    if (directory !== undefined) {
      const unfinished = directory;
      cleanup(unfinished, log, () => {
        rmSync(unfinished, { recursive: true, force: true });
      });
    }
    if (signal?.aborted === true) return { kind: "stopped" };
    const reason = errorMessage(error);
    const failed = { fingerprint: inputs.fingerprint, reason, date: new Date().toISOString() };
    try {
      ensureRoot(root, projectDir);
      replaceState(
        root,
        { ...(previous === undefined ? {} : { active: previous }), failed },
        options,
      );
    } catch (stateError) {
      log(packageCacheStateWarning(errorMessage(stateError)));
    }
    log(packageCacheFailureMessage(reason, previous !== undefined));
    return usable(root, previous);
  }
  // The state now names this fill. Cleanup failures must leave it available.
  removeObsoleteFills(root, active, log);
  log(
    packageCacheCompleteMessage(
      Date.now() - started,
      active.size,
      PACKAGE_CACHE_TOOLS.filter(({ archive }) => active.archives.includes(archive)).map(
        ({ tool }) => tool,
      ),
    ),
  );
  return usable(root, active);
}

/** Called under the session's project claim, before opening any ticket sandbox. */
export async function fillPackageCache(
  options: PackageCacheFillOptions,
): Promise<PackageCacheResult> {
  const { config, cwd, projectDir, baseBranch, log, signal } = options;
  if (signal?.aborted === true) return { kind: "stopped" };
  const root = join(projectDir, PACKAGE_CACHE_PATH);
  let inputs: ReturnType<typeof selectPackageCacheInputs>;
  try {
    inputs = selectPackageCacheInputs({ ...config, gitDir: cwd, projectDir, baseBranch });
  } catch (error) {
    const state = readPackageCacheState(projectDir);
    log(packageCacheFailureMessage(errorMessage(error), state.active !== undefined));
    return usable(root, state.active);
  }
  if (inputs.kind === "disabled") return { kind: "unavailable" };
  if (inputs.kind !== "eligible") {
    log(inputs.message);
    return { kind: "unavailable" };
  }
  const state = readPackageCacheState(projectDir);
  const decision = decidePackageCacheFill(state, inputs.fingerprint);
  if (decision.kind === "fill") return attemptFill(options, root, inputs, decision.active);
  if (decision.kind === "previously-failed") {
    log(packageCacheFailureMessage(decision.failed.reason, decision.active !== undefined, true));
  }
  return usable(root, decision.active);
}
