import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { codexHoldHolder, holdCodex } from "../src/adapters/codex-hold.ts";
import { checkQuotaBeforeRun } from "../src/adapters/quota-check.ts";
import { codexAuthFile, codexHome } from "../src/home.ts";
import { readQuotas } from "../src/quota.ts";
import { restoreIsengardHome, useScratchIsengardHome } from "./codex-hold-fixture.ts";
import { fakeCodexAppServer, trialLimits, trialReadAt, trialReply } from "./codex-quota-fixture.ts";
import { timeLimit } from "./time-limit.ts";

let previousHome: string | undefined;
beforeEach(() => {
  previousHome = useScratchIsengardHome();
});
afterEach(() => {
  rmSync(dirname(dirname(codexHome())), { recursive: true, force: true });
  restoreIsengardHome(previousHome);
  vi.unstubAllEnvs();
});

it("reads the real trial reply through the handshake in the cleaned sign-in home", async () => {
  const trace = fakeCodexAppServer(trialReply);
  const debris = join(codexHome(), "discard-me");
  writeFileSync(debris, "left by a role");
  vi.stubEnv("OPENAI_API_KEY", "dummy");
  vi.stubEnv("CODEX_API_KEY", "dummy");

  const report = await readQuotas(["codex"], trialReadAt);

  expect(report.quotas).toEqual([
    {
      provider: "codex",
      limits: trialLimits.map((limit) => ({ ...limit, readAt: trialReadAt.toISOString() })),
    },
  ]);
  expect(existsSync(debris)).toBe(false);
  expect(readFileSync(trace, "utf8")).toBe("initialize\ninitialized\naccount/rateLimits/read\n");
  expect(codexHoldHolder()).toBeUndefined();
});

it.each(["initialize-error", "exit", "unusable"])(
  "returns unknown and frees Codex after %s",
  async (mode) => {
    fakeCodexAppServer(trialReply, mode);
    const report = await readQuotas(["codex"], trialReadAt);
    expect(report.quotas.at(0)?.unknown).toBeDefined();
    expect(codexHoldHolder()).toBeUndefined();
  },
);

it("reads between roles using the existing work hold", async () => {
  const held = holdCodex({ kind: "work", project: "project-a", ticket: "f/01" });
  try {
    fakeCodexAppServer(trialReply);
    const report = await readQuotas(["codex"], trialReadAt);
    expect(report.quotas.at(0)?.limits).toHaveLength(2);
    expect(codexHoldHolder()).toEqual(held.hold);
  } finally {
    held.release();
  }
});

it("stops the app-server when its reply stream closes", async () => {
  fakeCodexAppServer(trialReply, "closed-output");
  const report = await readQuotas(["codex"], trialReadAt);
  expect(report.quotas.at(0)?.unknown).toBe("Codex app-server did not return usable limits");
  expect(codexHoldHolder()).toBeUndefined();
});

it("releases the hold when the caller stops a pre-role quota check", async () => {
  const trace = fakeCodexAppServer(trialReply, "hang");
  const abort = new AbortController();
  const reading = checkQuotaBeforeRun({
    cwd: codexHome(),
    provider: "codex",
    model: null,
    minQuotaPercent: 10,
    now: trialReadAt,
    signal: abort.signal,
  });
  try {
    await vi.waitFor(
      () => {
        expect(existsSync(trace)).toBe(true);
      },
      { timeout: timeLimit(10_000) },
    );
    expect(codexHoldHolder()?.kind).toBe("quota");
  } finally {
    abort.abort();
    await reading;
  }
  expect(codexHoldHolder()).toBeUndefined();
});

it("returns unknown when the isolated Codex sign-in is unavailable", async () => {
  const trace = fakeCodexAppServer(trialReply);
  rmSync(codexAuthFile());
  const report = await readQuotas(["codex"], trialReadAt);
  expect(report.quotas.at(0)?.unknown).toContain("isengard login codex");
  expect(existsSync(trace)).toBe(false);
  expect(codexHoldHolder()).toBeUndefined();
});
