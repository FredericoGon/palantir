import { createHash } from "node:crypto";
import { commandResultWord, type CheckCommandResult } from "./check.ts";

export const PACKAGE_CACHE_PATH = ".isengard/package-cache";
export const PACKAGE_CACHE_STATE_FILE = "state.json";
export const PACKAGE_CACHE_SIZE_LIMIT = 2_000_000_000;
export const PACKAGE_CACHE_TOOLS = [
  { tool: "uv", archive: "uv.tar", folders: [".cache/uv"] },
  { tool: "maven", archive: "maven.tar", folders: [".m2/repository", ".m2/wrapper"] },
  {
    tool: "gradle",
    archive: "gradle.tar",
    folders: [".gradle/caches/modules-2", ".gradle/wrapper/dists"],
  },
  { tool: "npm", archive: "npm.tar", folders: [".npm/_cacache"] },
] as const;

export type PackageCacheTool = (typeof PACKAGE_CACHE_TOOLS)[number];

export interface PackageCacheSettings {
  readonly packageCache: boolean;
  readonly sandbox: string;
}

export interface PackageCacheCommands {
  readonly setup: readonly string[];
  readonly check?: readonly string[];
}

type PackageCacheAvailability =
  { kind: "disabled" } | { kind: "unsupported-sandbox"; message: string } | { kind: "eligible" };

export type PackageCacheEligibility =
  PackageCacheAvailability | { kind: "no-commands"; message: string };

export function packageCacheAvailability(settings: PackageCacheSettings): PackageCacheAvailability {
  if (!settings.packageCache) return { kind: "disabled" };
  if (settings.sandbox !== "bwrap" && settings.sandbox !== "docker") {
    return {
      kind: "unsupported-sandbox",
      message: `packageCache has no effect in the ${settings.sandbox} sandbox.`,
    };
  }
  return { kind: "eligible" };
}

export function packageCacheEligibility(
  settings: PackageCacheSettings & PackageCacheCommands,
): PackageCacheEligibility {
  const availability = packageCacheAvailability(settings);
  if (availability.kind !== "eligible") return availability;
  if (settings.setup.length === 0 && settings.check === undefined) {
    return {
      kind: "no-commands",
      message:
        "There is nothing to fill the package cache with because the project has no setup commands or check.",
    };
  }
  return availability;
}

const PACKAGE_CACHE_FORMAT_VERSION = 2;
const PACKAGE_FILES = new Set([
  "uv.lock",
  "uv.toml",
  "pyproject.toml",
  "pom.xml",
  "gradle.properties",
  "gradle.lockfile",
  "gradle-wrapper.properties",
  "package.json",
  "package-lock.json",
  "npm-shrinkwrap.json",
]);

function isPackageFile(path: string): boolean {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const absolute = `/${path}`;
  return (
    PACKAGE_FILES.has(name) ||
    (name.startsWith("requirements") && name.endsWith(".txt")) ||
    [".gradle", ".gradle.kts", ".versions.toml"].some((suffix) => name.endsWith(suffix)) ||
    absolute.endsWith("/.mvn/extensions.xml") ||
    absolute.endsWith("/.mvn/wrapper/maven-wrapper.properties")
  );
}

export interface PackageCacheGitEntry {
  readonly path: string;
  readonly blobId: string;
}

export function packageCacheFingerprint(
  inputs: PackageCacheCommands & Pick<PackageCacheSettings, "sandbox">,
  entries: readonly PackageCacheGitEntry[],
): string {
  const files = entries
    .filter(({ path }) => isPackageFile(path))
    .sort((a, b) => (a.path === b.path ? 0 : a.path < b.path ? -1 : 1))
    .map(({ path, blobId }) => [path, blobId]);
  const data = [
    PACKAGE_CACHE_FORMAT_VERSION,
    inputs.sandbox,
    inputs.setup,
    inputs.check ?? [],
    files,
  ];
  return createHash("sha256").update(JSON.stringify(data)).digest("hex");
}

export interface PackageCacheFill {
  readonly directory: string;
  readonly fingerprint: string;
  readonly baseCommit: string;
  readonly date: string;
  readonly size: number;
  readonly archives: readonly string[];
}

export interface PackageCacheFailure {
  readonly fingerprint: string;
  readonly reason: string;
  readonly date: string;
}

export interface PackageCacheState {
  readonly active?: PackageCacheFill;
  readonly failed?: PackageCacheFailure;
}

export type PackageCacheFillDecision =
  | { readonly kind: "current"; readonly active: PackageCacheFill }
  | {
      readonly kind: "previously-failed";
      readonly active?: PackageCacheFill;
      readonly failed: PackageCacheFailure;
    }
  | { readonly kind: "fill"; readonly active?: PackageCacheFill };

export function decidePackageCacheFill(
  { active, failed }: PackageCacheState,
  fingerprint: string,
): PackageCacheFillDecision {
  if (active?.fingerprint === fingerprint) return { kind: "current", active };
  const previous = active === undefined ? {} : { active };
  if (failed?.fingerprint === fingerprint)
    return { kind: "previously-failed", failed, ...previous };
  return { kind: "fill", ...previous };
}

export function packageCacheStartMessage(baseBranch: string, previous: boolean): string {
  const reason = previous
    ? "package files, setup, check or the sandbox changed"
    : "there is no usable package cache";
  return `Filling the package cache from base branch ${baseBranch} because ${reason}. This can take minutes and runs only when needed.`;
}

export function packageCacheCompleteMessage(
  durationMs: number,
  size: number,
  tools: readonly string[],
): string {
  return `Filled the package cache in ${(durationMs / 1000).toFixed(1)} seconds (${String(size)} bytes, tools: ${tools.length === 0 ? "none" : tools.join(", ")}).`;
}

export function packageCacheFailureMessage(
  reason: string,
  previous: boolean,
  skipped = false,
): string {
  const outcome = skipped ? "Skipping a repeat package cache fill" : "Package cache fill failed";
  const fallback = previous
    ? "using the previous package cache"
    : "going on without a package cache";
  const detail = reason.trim().replace(/\s*\r?\n\s*/g, " ");
  return `${outcome} (${detail}). Isengard is ${fallback}. A change to package files, setup or check allows another attempt. Delete ${PACKAGE_CACHE_PATH} to try sooner.`;
}

export function packageCacheCheckWarning(result: CheckCommandResult): string {
  return `Package cache check ${commandResultWord(result)}: ${result.command}. The package cache may be incomplete. Delete ${PACKAGE_CACHE_PATH} to fill it again.`;
}

export function packageCacheSetupFailure(result: CheckCommandResult): string {
  return `Setup ${commandResultWord(result)}: ${result.command}${result.output ? `\n${result.output}` : ""}`;
}

export function packageCacheSizeFailure(size: number): string {
  return `The package cache measured ${String(size)} bytes and exceeds the 2 GB limit`;
}

export function packageCacheCleanupWarning(target: string, reason: string): string {
  return `Warning: could not clean up ${target} for the package cache: ${reason}`;
}

export function packageCacheStateWarning(reason: string): string {
  return `Warning: could not record the package cache failure: ${reason}`;
}

export function packageCacheUnpackWarning(tool: string): string {
  return `Warning: could not unpack the ${tool} package cache. The sandbox will download those packages as needed.`;
}
