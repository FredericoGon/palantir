import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { AgentProvider } from "@ai-hero/sandcastle";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withAntigravitySwitches } from "../src/adapters/antigravity-switches.ts";
import { loadConfig } from "../src/config.ts";
import { checkQuota, formatLocalDateTime } from "../src/core/quota.ts";
import { formatQuotas, projectQuotas, readProviderQuota, readQuotas, withQuotaRecording, type ProviderQuota, type QuotaReport } from "../src/quota.ts";

const cli = join(import.meta.dirname, "../src/cli.ts");
const FIXTURES = join(import.meta.dirname, "fixtures/antigravity");
let dir: string;
let bin: string;
let home: string;
let project: string;

const token = () => join(home, "antigravity", ".gemini", "antigravity-cli", "antigravity-oauth-token");
function signIn() {
  mkdirSync(dirname(token()), { recursive: true });
  writeFileSync(token(), "dummy");
}
/** A stand-in `agy` whose `usage --json` prints a file, or exits with a code. */
function fakeAgy(body: string) {
  writeFileSync(join(bin, "agy"), `#!/bin/sh\n${body}\n`);
  chmodSync(join(bin, "agy"), 0o755);
}
const claudeFile = () => join(home, "quota", "claude-code.json");
const limitLine = () => readFileSync(join(FIXTURES, "claude-code-limit-event.jsonl"), "utf8").trim().split("\n")[0]!;

const quota = (args: string[] = [], path = `${bin}:${process.env.PATH}`) =>
  spawnSync(process.execPath, [cli, "quota", ...args], { cwd: project, encoding: "utf8", env: { ...process.env, ISENGARD_HOME: home, PATH: path } });
const json = (args: string[] = []) => JSON.parse(quota(["--json", ...args]).stdout);

const config = (providers: unknown) => {
  mkdirSync(join(project, ".isengard"), { recursive: true });
  writeFileSync(join(project, ".isengard", "config.json"), JSON.stringify({ sandbox: "bwrap", providers }));
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-quota-"));
  bin = join(dir, "bin");
  home = join(dir, "home");
  project = join(dir, "project");
  mkdirSync(bin);
  mkdirSync(project);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("isengard quota: Antigravity", () => {
  it("gives one limit per bucket of each group from the real usage.json", () => {
    config([{ name: "antigravity" }]);
    signIn();
    fakeAgy(`[ "$1 $2" = "usage --json" ] || exit 1\ncat "${FIXTURES}/usage.json"`);
    const report = json();
    expect(report.schemaVersion).toBe(1);
    const [agy] = report.quotas;
    expect(agy.provider).toBe("antigravity");
    expect(agy.limits.map((l: { label: string }) => l.label)).toEqual([
      "Gemini Models: Weekly Limit Remaining",
      "Gemini Models: Five Hour Limit Remaining",
      "Claude and GPT models: Weekly Limit Remaining",
      "Claude and GPT models: Five Hour Limit Remaining",
    ]);
    expect(agy.limits[0].remaining).toBeCloseTo(0.9383756518363953);
    expect(agy.limits[0].resetsAt).toBe("2026-12-13T11:19:22Z");
    expect(agy.limits[3].remaining).toBe(1);
    expect(agy.limits[3].resetsAt).toBeNull();
    expect(typeof agy.limits[3].readAt).toBe("string");

    // Feed the real usage.json reading straight into checkQuota: Gemini Weekly is 93.8%, Claude Weekly is 97.6%.
    const typed: ProviderQuota | undefined = (report as QuotaReport).quotas.at(0);
    expect(typed?.limits.map((l) => l.group)).toEqual([
      "Gemini Models",
      "Gemini Models",
      "Claude and GPT models",
      "Claude and GPT models",
    ]);
    const beforeReset = new Date("2026-12-12T10:00:00.000Z");
    const geminiCheck = checkQuota({ provider: "antigravity", model: "gemini-4-neon-high", minQuotaPercent: 95, now: beforeReset, quota: typed });
    expect(geminiCheck.ok).toBe(false);
    if (!geminiCheck.ok) expect(geminiCheck.low.limit).toBe("Gemini Models: Weekly Limit Remaining");
    expect(
      checkQuota({ provider: "antigravity", model: "claude-sonnet-5-5-medium", minQuotaPercent: 95, now: beforeReset, quota: typed }),
    ).toEqual({ ok: true });
  });

  it("prints text with the reset unknown for a bucket without reset_time", () => {
    config([{ name: "antigravity" }]);
    signIn();
    fakeAgy(`cat "${FIXTURES}/usage.json"`);
    const out = quota();
    expect(out.status).toBe(0);
    expect(out.stdout).toContain("Gemini Models: Weekly Limit Remaining: 94% left, resets " + formatLocalDateTime("2026-12-13T11:19:22Z"));
    expect(out.stdout).toMatch(/Five Hour Limit Remaining: 100% left, reset unknown/);
  });

  it("is unknown and names the login command without a sign-in, exit 0", () => {
    config([{ name: "antigravity" }]);
    fakeAgy(`cat "${FIXTURES}/usage.json"`);
    const out = quota();
    expect(out.status).toBe(0);
    expect(out.stdout).toContain("isengard login antigravity");
    expect(json().quotas[0].unknown).toContain("isengard login antigravity");
  });

  it("is unknown when agy is missing, exit 0", () => {
    config([{ name: "antigravity" }]);
    signIn();
    const out = quota([], "/nonexistent");
    expect(out.status).toBe(0);
    expect(out.stdout).toContain("agy was not found");
  });

  it("is unknown with the reason when agy usage fails, exit 0", () => {
    config([{ name: "antigravity" }]);
    signIn();
    fakeAgy(`echo "token expired" >&2\nexit 3`);
    const out = quota();
    expect(out.status).toBe(0);
    expect(json().quotas[0].unknown).toContain("token expired");
  });
});

it("stops an in-flight Antigravity quota command when the caller aborts", async () => {
  signIn();
  const started = join(dir, "usage-started");
  fakeAgy(`touch "${started}"\nexec sleep 2`);
  vi.stubEnv("ISENGARD_HOME", home);
  vi.stubEnv("PATH", `${bin}:${process.env.PATH ?? ""}`);
  const controller = new AbortController();
  try {
    const reading = readProviderQuota("antigravity", new Date(), controller.signal);
    await vi.waitFor(() => {
      expect(existsSync(started)).toBe(true);
    });
    controller.abort();
    expect(await reading).toEqual({ provider: "antigravity", limits: [], unknown: "Antigravity quota reading stopped" });
  } finally {
    controller.abort();
    vi.unstubAllEnvs();
  }
});

describe("isengard quota: Claude Code", () => {
  it("is unknown when no limit event was seen", () => {
    config([{ name: "claude-code" }]);
    const out = quota();
    expect(out.status).toBe(0);
    expect(json().quotas[0]).toMatchObject({ provider: "claude-code", limits: [] });
    expect(json().quotas[0].unknown).toContain("no Claude Code limit event");
  });

  it("reads the five-hour and seven-day windows from a limit event saved by the stream wrapper", async () => {
    config([{ name: "claude-code" }]);
    const seen: string[] = [];
    const base = { name: "claude-code", parseStreamLine: (line: string) => (seen.push(line), []) } as unknown as AgentProvider;
    process.env.ISENGARD_HOME = home;
    const wrapped = withQuotaRecording(base, () => new Date("2026-12-12T10:00:00Z"));
    wrapped.parseStreamLine(limitLine());
    expect(seen).toEqual([limitLine()]);
    // A fixed "now" before the fixture's reset times, which are real dates that pass.
    const cc = (await readQuotas(["claude-code"], new Date("2026-12-11T20:00:00Z"))).quotas.at(0);
    expect(cc?.limits).toEqual([
      { label: "5-hour", remaining: 0.34, resetsAt: new Date(1797031800 * 1000).toISOString(), readAt: "2026-12-12T10:00:00.000Z" },
      { label: "7-day", remaining: 0.72, resetsAt: new Date(1797544800 * 1000).toISOString(), readAt: "2026-12-12T10:00:00.000Z" },
    ]);
  });

  it("keeps the last event, and ignores other lines and other providers", () => {
    process.env.ISENGARD_HOME = home;
    const base = { name: "claude-code", parseStreamLine: () => [] } as unknown as AgentProvider;
    const wrapped = withQuotaRecording(base);
    wrapped.parseStreamLine('{"type":"assistant"}');
    wrapped.parseStreamLine("not json rate_limit_event");
    expect(existsSync(claudeFile())).toBe(false);
    const other = { name: "antigravity", parseStreamLine: () => [] } as unknown as AgentProvider;
    expect(withQuotaRecording(other)).toBe(other);
  });

  it("shows a missing percentage as unknown, with the time it was seen", async () => {
    config([{ name: "claude-code" }]);
    process.env.ISENGARD_HOME = home;
    mkdirSync(dirname(claudeFile()), { recursive: true });
    writeFileSync(
      claudeFile(),
      JSON.stringify({ seenAt: "2026-12-12T09:00:00.000Z", info: { status: "allowed", rateLimitType: "five_hour", resetsAt: 1797031800, somethingNew: 1 } }),
    );
    const cc = (await readQuotas(["claude-code"], new Date("2026-12-11T20:00:00Z"))).quotas.at(0);
    expect(cc?.limits).toEqual([{ label: "5-hour", remaining: null, resetsAt: new Date(1797031800 * 1000).toISOString(), readAt: "2026-12-12T09:00:00.000Z" }]);
    expect(quota().stdout).toContain("5-hour: unknown");
    expect(quota().stdout).toContain(`read ${formatLocalDateTime("2026-12-12T09:00:00.000Z")}`);
  });

  it("shows a limit whose reset has passed as unknown, saying it reset since it was seen", async () => {
    process.env.ISENGARD_HOME = home;
    const base = { name: "claude-code", parseStreamLine: () => [] } as unknown as AgentProvider;
    withQuotaRecording(base, () => new Date("2026-12-11T20:00:00Z")).parseStreamLine(limitLine());
    // Between the 5-hour reset (2026-12-11T23:30Z) and the 7-day one (2026-12-17T22:00Z).
    const cc = (await readQuotas(["claude-code"], new Date("2026-12-12T08:00:00Z"))).quotas.at(0);
    expect(cc?.limits.at(0)).toEqual({ label: "5-hour", remaining: null, resetsAt: "2026-12-11T23:30:00.000Z", readAt: "2026-12-11T20:00:00.000Z", note: "reset since this figure was seen" });
    expect(cc?.limits.at(1)?.remaining).toBe(0.72);
    // Today's clock is past the 5-hour reset, so the command says so.
    expect(quota().stdout).toContain("5-hour: unknown (reset since this figure was seen)");
  });

  it("is unknown with the time of the last figure when the event has no limits", () => {
    config([{ name: "claude-code" }]);
    mkdirSync(dirname(claudeFile()), { recursive: true });
    writeFileSync(claudeFile(), JSON.stringify({ seenAt: "2026-12-12T09:00:00.000Z", info: { status: "allowed" } }));
    const [cc] = json().quotas;
    expect(cc.unknown).toBeDefined();
    expect(cc.lastSeenAt).toBe("2026-12-12T09:00:00.000Z");
  });
});

describe("isengard quota: command", () => {
  it("lists every listed provider, unknown for others never fails", () => {
    config([{ name: "claude-code" }, { name: "antigravity" }]);
    const out = quota();
    expect(out.status).toBe(0);
    expect(json().quotas.map((q: { provider: string }) => q.provider)).toEqual(["claude-code", "antigravity"]);
  });

  it("shows the one provider when there is no list", () => {
    expect(json().quotas.map((q: { provider: string }) => q.provider)).toEqual(["claude-code"]);
  });

  it("refuses unknown arguments", () => {
    const out = quota(["--nope"]);
    expect(out.status).toBe(2);
    expect(out.stderr).toContain("Usage: isengard quota [--json]");
  });
});

describe("formatQuotas", () => {
  const refusal = "Codex has no sign-in for Isengard (auth.json is missing). Run `isengard login codex`.";
  const signedOut: QuotaReport = { schemaVersion: 1, quotas: [{ provider: "codex", limits: [], unknown: refusal }] };

  it("shows reset, read and last-seen times in local time", () => {
    const iso = "2026-12-12T09:00:00.000Z";
    const local = formatLocalDateTime(iso);
    const text = formatQuotas({
      schemaVersion: 1,
      quotas: [
        { provider: "codex", limits: [{ label: "5-hour", remaining: 0.5, resetsAt: iso, readAt: iso }] },
        { provider: "claude-code", limits: [], unknown: "no figure", lastSeenAt: iso },
      ],
    });
    expect(text).toContain(`5-hour: 50% left, resets ${local}, read ${local}`);
    expect(text).toContain(`unknown: no figure (last figure seen ${local})`);
  });

  it("shows a time it cannot read as it came", () => {
    const text = formatQuotas({
      schemaVersion: 1,
      quotas: [{ provider: "antigravity", limits: [{ label: "Weekly", remaining: 1, resetsAt: "soon", readAt: null }] }],
    });
    expect(text).toContain("Weekly: 100% left, resets soon");
  });

  it("points to the reason below when it already says why the quota is unknown", () => {
    const reason = `Suggesting reserve: ${refusal.replace(/\.$/, "")}.`;
    expect(formatQuotas(signedOut, reason)).toBe("codex\n  unknown: see the reason below");
  });

  it("keeps the full sentence without a reason, or when the reason says something else", () => {
    expect(formatQuotas(signedOut)).toBe(`codex\n  unknown: ${refusal}`);
    expect(formatQuotas(signedOut, "Suggesting reserve: both low.")).toBe(`codex\n  unknown: ${refusal}`);
  });
});

const NOW = new Date("2026-12-12T10:00:00.000Z");
const RESET = "2026-12-18T14:35:51.000Z";
const OPUS = "claude-opus-5-5-medium";
const SONNET = "claude-sonnet-5-5-medium";
const GEMINI = "gemini-4-neon-high";

/** An Antigravity reading taken at NOW with one weekly limit for each model group. */
const agyReading = (gemini: number, claude: number): ProviderQuota => ({
  provider: "antigravity",
  limits: [
    { label: "Gemini Models: Weekly Limit Remaining", group: "Gemini Models", remaining: gemini, resetsAt: RESET, readAt: NOW.toISOString() },
    { label: "Claude and GPT models: Weekly Limit Remaining", group: "Claude and GPT models", remaining: claude, resetsAt: RESET, readAt: NOW.toISOString() },
  ],
});
const agyProject = (extra: object = {}, agents: object = {}) => {
  mkdirSync(join(project, ".isengard"), { recursive: true });
  const providers = [{ name: "claude-code" }, { name: "antigravity", agents }];
  writeFileSync(join(project, ".isengard", "config.json"), JSON.stringify({ sandbox: "bwrap", providers, ...extra }));
};
const switchesFor = (reading: ProviderQuota, ignoreQuota?: boolean) =>
  withAntigravitySwitches([reading], loadConfig(project), project, NOW, ignoreQuota).at(0)?.switches;
/** A run cut off by a limit on the Claude and GPT group, recorded an hour before NOW. */
const recordClaudeHit = () => {
  const failure = { kind: "limit-reached", message: "limit hit", limit: "Claude and GPT models: Weekly Limit Remaining", resetsAt: RESET };
  const hit = { kind: "run", session: "s", provider: "antigravity", model: SONNET, endedAt: "2026-12-12T09:00:00.000Z", outcome: "failed", failure };
  writeFileSync(join(project, ".isengard", "runs.jsonl"), `${JSON.stringify(hit)}\n`);
};
const lowReason = (group: string, percent: number) =>
  `antigravity's ${group}: Weekly Limit Remaining is at ${String(percent)}% (minimum 10%), resets ${formatLocalDateTime(RESET)}`;

describe("withAntigravitySwitches: roles that would switch", () => {
  it("lists every configured role, the pipeline first and in its order", () => {
    agyProject({ pipeline: ["reviewer", "implementer"] });
    const reason = lowReason("Claude and GPT models", 3);
    const switches = switchesFor(agyReading(0.42, 0.03));
    expect(switches?.slice(0, 2)).toEqual([
      { role: "reviewer", from: SONNET, to: GEMINI, reason },
      { role: "implementer", from: SONNET, to: GEMINI, reason },
    ]);
    expect(switches?.slice(2).map((s) => [s.role, s.from, s.to]).sort()).toEqual([
      ["fixer", OPUS, GEMINI],
      ["merger", OPUS, GEMINI],
      ["planner", OPUS, GEMINI],
    ]);
  });

  it("lists only the roles on the low group, and leaves out one with secondModel false", () => {
    agyProject({}, { planner: { model: GEMINI }, implementer: { model: GEMINI, secondModel: false } });
    expect(switchesFor(agyReading(0.05, 0.9))).toEqual([
      { role: "planner", from: GEMINI, to: OPUS, reason: lowReason("Gemini Models", 5) },
    ]);
  });

  it("counts a recorded limit hit as used up, also when the quota can't be read", () => {
    agyProject();
    recordClaudeHit();
    const unread: ProviderQuota = { provider: "antigravity", limits: [], unknown: "agy usage timed out" };
    const switches = switchesFor(unread);
    expect(switches?.map((s) => s.role).sort()).toEqual(["fixer", "implementer", "merger", "planner", "reviewer"]);
    expect(switches?.at(0)?.reason).toBe(lowReason("Claude and GPT models", 0));
  });
});

describe("withAntigravitySwitches: no switches", () => {
  it("omits switches when both groups are enough, both are low, or the check is off", () => {
    agyProject();
    for (const reading of [agyReading(0.5, 0.1), agyReading(0.02, 0.03)]) {
      expect(withAntigravitySwitches([reading], loadConfig(project), project, NOW)).toEqual([reading]);
    }
    expect(switchesFor(agyReading(0.5, 0.03), true)).toBeUndefined();
    agyProject({ minQuotaPercent: 0 });
    expect(switchesFor(agyReading(0.5, 0.03))).toBeUndefined();
  });

  it("leaves other providers alone", () => {
    agyProject();
    const low: ProviderQuota = { provider: "claude-code", limits: [{ label: "7-day", remaining: 0.01, resetsAt: RESET, readAt: NOW.toISOString() }] };
    expect(withAntigravitySwitches([low], loadConfig(project), project, NOW)).toEqual([low]);
  });
});

describe("projectQuotas and formatQuotas: Antigravity switches", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("reports switches from agy's own output next to the limits, with schema version 1", async () => {
    agyProject();
    signIn();
    const usage = readFileSync(join(FIXTURES, "usage.json"), "utf8");
    const low = usage.replace('"remaining_fraction": 0.9756604433059692', '"remaining_fraction": 0.03');
    expect(low).not.toBe(usage);
    writeFileSync(join(dir, "usage.json"), low);
    fakeAgy(`cat "${join(dir, "usage.json")}"`);
    vi.stubEnv("ISENGARD_HOME", home);
    vi.stubEnv("PATH", `${bin}:${process.env.PATH ?? ""}`);
    const report = await projectQuotas(project, NOW);
    expect(report.schemaVersion).toBe(1);
    expect(report.quotas.map((q) => "switches" in q)).toEqual([false, true]);
    expect(report.quotas.at(1)?.switches?.at(0)).toMatchObject({ role: "implementer", from: SONNET, to: GEMINI });
    expect(formatQuotas(report)).toContain(`\n  implementer would run on ${GEMINI} instead of ${SONNET}: antigravity's Claude`);
  });

  it("prints one indented line per switch, also under an unknown quota, and nothing without switches", () => {
    const switches = [
      { role: "planner", from: OPUS, to: GEMINI, reason: "first reason" },
      { role: "reviewer", from: SONNET, to: GEMINI, reason: "second reason" },
    ];
    const lines = `  planner would run on ${GEMINI} instead of ${OPUS}: first reason\n  reviewer would run on ${GEMINI} instead of ${SONNET}: second reason`;
    const unread: ProviderQuota = { provider: "antigravity", limits: [], unknown: "timed out" };
    for (const quota of [agyReading(0.5, 0.03), unread]) {
      const plain = formatQuotas({ schemaVersion: 1, quotas: [quota] });
      expect(formatQuotas({ schemaVersion: 1, quotas: [{ ...quota, switches }] })).toBe(`${plain}\n${lines}`);
      expect(formatQuotas({ schemaVersion: 1, quotas: [{ ...quota, switches: [] }] })).toBe(plain);
      expect(plain).not.toContain("would run on");
    }
  });
});
