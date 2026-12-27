import { describe, expect, it } from "vitest";
import { packageCacheEligibility } from "../src/core/package-cache.ts";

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
