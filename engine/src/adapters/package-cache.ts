import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_PATH, readPackageCacheCommands } from "../config.ts";
import {
  packageCacheAvailability,
  packageCacheEligibility,
  packageCacheFingerprint,
  type PackageCacheCommands,
  type PackageCacheEligibility,
  type PackageCacheFailure,
  type PackageCacheFill,
  type PackageCacheGitEntry,
  type PackageCacheSettings,
  type PackageCacheState,
} from "../core/package-cache.ts";
import { git } from "../git.ts";

export const PACKAGE_CACHE_PATH = ".isengard/package-cache";
export const PACKAGE_CACHE_STATE_FILE = "state.json";

interface PackageCacheInputOptions extends PackageCacheSettings {
  readonly gitDir: string;
  readonly projectDir: string;
  /** The project's base branch, or Feature.into in a feature-branch project. */
  readonly baseBranch: string;
}

interface PackageCacheInputs extends PackageCacheCommands {
  readonly kind: "eligible";
  readonly baseCommit: string;
  readonly fingerprint: string;
}

type PackageCacheInputSelection =
  Exclude<PackageCacheEligibility, { kind: "eligible" }> | PackageCacheInputs;

function resolveBase({ gitDir, baseBranch }: PackageCacheInputOptions): string {
  const hasOrigin = git(gitDir, "remote").split("\n").includes("origin");
  const baseRef = hasOrigin ? `refs/remotes/origin/${baseBranch}` : `refs/heads/${baseBranch}`;
  return git(gitDir, "show-ref", "--verify", "--hash", baseRef);
}

function committedConfig(gitDir: string, baseCommit: string): string | undefined {
  const listing = git(gitDir, "ls-tree", "--full-tree", baseCommit, "--", CONFIG_PATH);
  if (listing === "") return undefined;
  if (!/^100(?:644|755) blob /.test(listing)) {
    throw new Error(`${CONFIG_PATH} at ${baseCommit} must be a regular file`);
  }
  return git(gitDir, "show", `${baseCommit}:${CONFIG_PATH}`);
}

function packageFiles(gitDir: string, baseCommit: string): PackageCacheGitEntry[] {
  // Git paths can contain non-UTF-8 bytes. Latin-1 preserves each byte and the ASCII patterns.
  const listing = execFileSync("git", ["ls-tree", "--full-tree", "-r", "-z", baseCommit], {
    cwd: gitDir,
    encoding: "latin1",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
  return listing.split("\0").flatMap((entry) => {
    const header = /^\d+ blob ([0-9a-f]+)\t/.exec(entry);
    const blobId = header?.at(1);
    if (header === null || blobId === undefined) return [];
    return [{ path: entry.slice(header[0].length), blobId }];
  });
}

/** Uses the last fetched base and the project's local commands. Read errors reach the fill's warning path. */
export function selectPackageCacheInputs(
  options: PackageCacheInputOptions,
): PackageCacheInputSelection {
  const availability = packageCacheAvailability(options);
  if (availability.kind !== "eligible") return availability;

  const { gitDir, projectDir, sandbox } = options;
  const baseCommit = resolveBase(options);
  const commands = readPackageCacheCommands(projectDir, committedConfig(gitDir, baseCommit));
  const eligibility = packageCacheEligibility({ ...options, ...commands });
  if (eligibility.kind !== "eligible") return eligibility;

  const fingerprint = packageCacheFingerprint(
    { sandbox, ...commands },
    packageFiles(gitDir, baseCommit),
  );
  return { kind: "eligible", baseCommit, fingerprint, ...commands };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

function isDate(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function isCacheName(value: unknown): value is string {
  return nonempty(value) && value !== "." && value !== ".." && !/[/\\:\0]/.test(value);
}

function isFill(value: unknown): value is PackageCacheFill {
  return (
    isObject(value) &&
    isCacheName(value.directory) &&
    nonempty(value.fingerprint) &&
    nonempty(value.baseCommit) &&
    isDate(value.date) &&
    typeof value.size === "number" &&
    Number.isSafeInteger(value.size) &&
    value.size >= 0 &&
    Array.isArray(value.archives) &&
    value.archives.every(isCacheName)
  );
}

function isFailure(value: unknown): value is PackageCacheFailure {
  return (
    isObject(value) && nonempty(value.fingerprint) && nonempty(value.reason) && isDate(value.date)
  );
}

function activeFillExists(root: string, fill: PackageCacheFill): boolean {
  const directory = join(root, fill.directory);
  try {
    return (
      lstatSync(directory).isDirectory() &&
      fill.archives.every((name) => lstatSync(join(directory, name)).isFile())
    );
  } catch {
    return false;
  }
}

/** Reading state never creates the package cache. A missing archive leaves failure history usable. */
export function readPackageCacheState(projectDir: string): PackageCacheState {
  const root = join(projectDir, PACKAGE_CACHE_PATH);
  const stateFile = join(root, PACKAGE_CACHE_STATE_FILE);
  let raw: unknown;
  try {
    if (!lstatSync(root).isDirectory() || !lstatSync(stateFile).isFile()) return {};
    raw = JSON.parse(readFileSync(stateFile, "utf8"));
  } catch {
    return {};
  }
  if (!isObject(raw)) return {};
  const { active, failed } = raw;
  if (active !== undefined && !isFill(active)) return {};
  if (failed !== undefined && !isFailure(failed)) return {};

  const history = failed === undefined ? {} : { failed };
  return active !== undefined && activeFillExists(root, active) ? { active, ...history } : history;
}
