interface PackageCacheSettings {
  readonly packageCache: boolean;
  readonly sandbox: string;
  readonly setup: readonly string[];
  readonly check?: readonly string[];
}

export type PackageCacheEligibility =
  | { kind: "disabled" }
  | { kind: "unsupported-sandbox"; message: string }
  | { kind: "no-commands"; message: string }
  | { kind: "eligible" };

export function packageCacheEligibility(settings: PackageCacheSettings): PackageCacheEligibility {
  if (!settings.packageCache) return { kind: "disabled" };
  if (settings.sandbox !== "bwrap" && settings.sandbox !== "docker") {
    return {
      kind: "unsupported-sandbox",
      message: `packageCache has no effect in the ${settings.sandbox} sandbox.`,
    };
  }
  if (settings.setup.length === 0 && settings.check === undefined) {
    return {
      kind: "no-commands",
      message:
        "There is nothing to fill the package cache with because the project has no setup commands or check.",
    };
  }
  return { kind: "eligible" };
}
