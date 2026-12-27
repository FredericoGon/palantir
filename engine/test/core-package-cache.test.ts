import { describe, expect, it } from "vitest";
import {
  decidePackageCacheFill,
  packageCacheEligibility,
  packageCacheFingerprint,
  type PackageCacheFill,
} from "../src/core/package-cache.ts";

describe("package cache eligibility", () => {
  it("is silent when disabled, even with an unsupported sandbox and no commands", () => {
    expect(
      packageCacheEligibility({ packageCache: false, sandbox: "no-sandbox", setup: [] }),
    ).toEqual({
      kind: "disabled",
    });
  });

  it.each(["podman", "seatbelt", "no-sandbox"])(
    "reports that the setting has no effect in %s before checking commands",
    (sandbox) => {
      const result = packageCacheEligibility({ packageCache: true, sandbox, setup: [] });
      expect(result).toEqual({
        kind: "unsupported-sandbox",
        message: `packageCache has no effect in the ${sandbox} sandbox.`,
      });
    },
  );

  it.each(["bwrap", "docker"])("looks for setup or a check with %s", (sandbox) => {
    const config = { packageCache: true, sandbox, setup: [] };
    expect(packageCacheEligibility(config)).toEqual({
      kind: "no-commands",
      message:
        "There is nothing to fill the package cache with because the project has no setup commands or check.",
    });
    expect(packageCacheEligibility({ ...config, setup: ["npm ci"] })).toEqual({ kind: "eligible" });
    expect(packageCacheEligibility({ ...config, check: ["npm test"] })).toEqual({
      kind: "eligible",
    });
  });
});

const packageFiles = [
  "uv.lock",
  "uv.toml",
  "pyproject.toml",
  "requirements.txt",
  "requirements-dev.txt",
  "pom.xml",
  ".mvn/extensions.xml",
  ".mvn/wrapper/maven-wrapper.properties",
  "build.gradle",
  "settings.gradle.kts",
  "libs.versions.toml",
  "gradle.properties",
  "gradle.lockfile",
  "gradle-wrapper.properties",
  "package.json",
  "package-lock.json",
  "npm-shrinkwrap.json",
];
const commands = { setup: ["npm ci", "npm run prepare"], check: ["npm test", "npm run lint"] };
const settings = { sandbox: "bwrap", ...commands };
const entries = [
  { path: "sub/package.json", blobId: "first" },
  { path: "uv.lock", blobId: "second" },
];

describe("package cache fingerprint", () => {
  it.each(packageFiles)("includes a changed %s at the root and in subfolders", (file) => {
    for (const path of [file, `packages/app/${file}`]) {
      expect(packageCacheFingerprint(settings, [{ path, blobId: "changed" }])).not.toBe(
        packageCacheFingerprint(settings, [{ path, blobId: "original" }]),
      );
    }
  });

  it.each([
    "src/index.ts",
    "package.json.bak",
    "src/requirements.txt.bak",
    "sub/extensions.xml",
    "test/wrapper/maven-wrapper.properties",
    "sub/not.mvn/extensions.xml",
  ])("ignores %s", (path) => {
    expect(packageCacheFingerprint(settings, [...entries, { path, blobId: "unrelated" }])).toBe(
      packageCacheFingerprint(settings, entries),
    );
  });

  it("uses the paths but ignores the order of the Git entries", () => {
    const fingerprint = packageCacheFingerprint(settings, entries);
    expect(packageCacheFingerprint(settings, [...entries].reverse())).toBe(fingerprint);
    expect(
      packageCacheFingerprint(
        settings,
        entries.map(({ path, blobId }) => ({ path: `nested/${path}`, blobId })),
      ),
    ).not.toBe(fingerprint);
  });

  it.each([
    { setup: ["npm install"] },
    { check: ["npm run test:all"] },
    { sandbox: "docker" },
    { setup: [...commands.setup].reverse() },
    { check: [...commands.check].reverse() },
  ])("includes changes to %j", (change) => {
    expect(packageCacheFingerprint({ ...settings, ...change }, entries)).not.toBe(
      packageCacheFingerprint(settings, entries),
    );
  });
});

describe("package cache fill decision", () => {
  const active: PackageCacheFill = {
    directory: "fill-1",
    fingerprint: "old",
    baseCommit: "base",
    date: "2026-01-01T00:00:00.000Z",
    size: 0,
    archives: [],
  };
  const failed = { fingerprint: "new", reason: "setup failed", date: active.date };

  it("reuses a current fill even if a failure has the same fingerprint", () => {
    expect(
      decidePackageCacheFill({ active, failed: { ...failed, fingerprint: "old" } }, "old"),
    ).toEqual({
      kind: "current",
      active,
    });
  });

  it("skips a matching failed fingerprint with or without a previous fill", () => {
    expect(decidePackageCacheFill({ active, failed }, "new")).toEqual({
      kind: "previously-failed",
      active,
      failed,
    });
    expect(decidePackageCacheFill({ failed }, "new")).toMatchObject({
      kind: "previously-failed",
      failed,
    });
    expect(decidePackageCacheFill({ failed }, "new")).not.toHaveProperty("active");
  });

  it("requests a fill when there is no state or the fingerprint changed", () => {
    expect(decidePackageCacheFill({}, "new")).toEqual({ kind: "fill" });
    expect(decidePackageCacheFill({ active, failed }, "newer")).toEqual({ kind: "fill", active });
  });
});
