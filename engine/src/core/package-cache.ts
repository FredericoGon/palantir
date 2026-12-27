import { createHash } from "node:crypto";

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

const PACKAGE_CACHE_FORMAT_VERSION = 1;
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
