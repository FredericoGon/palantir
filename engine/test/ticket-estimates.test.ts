import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  collectSessionTicketCommits,
  computeTicketEstimates,
  readEstimateRecords,
  type ChangedLinesBatcher,
} from "../src/adapters/ticket-estimates.ts";
import { loadConfig } from "../src/config.ts";
import {
  RECENT_WINDOW,
  combineFeatureEstimates,
  sessionTicketKey,
  type EstimateRunRecord,
} from "../src/core/estimate.ts";
import {
  TICKETS_SCHEMA_VERSION,
  formatTickets,
  tickets,
  type FeatureEntry,
  type TicketEntry,
  type TicketsOverview,
} from "../src/overview.ts";

const CLI_PATH = join(import.meta.dirname, "../src/cli.ts");
const BASE_TIME_MS = Date.parse("2026-11-01T08:00:00.000Z");
const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

const PASSING_CHECK = {
  outcome: "passed",
  attempts: [
    { commands: [{ command: "npm test", exitCode: 0, timedOut: false, durationMs: 500 }] },
  ],
};

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function initRepo(prefix = "isengard-est-"): string {
  const dir = makeTempDir(prefix);
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  writeFileSync(join(dir, "README.md"), "# Demo\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
  return dir;
}

function writeConfig(dir: string, config: object): void {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify(config));
}

function writeTicketFile(
  dir: string,
  feature: string,
  name: string,
  opts: { title: string; status?: string; blockedBy?: string; size?: string; extra?: string },
): string {
  const relPath = `.scratch/${feature}/issues/${name}.md`;
  mkdirSync(dirname(join(dir, relPath)), { recursive: true });
  const lines = [
    `# ${opts.title}`,
    "",
    `**Blocked by:** ${opts.blockedBy ?? "None"}`,
    "",
    `**Status:** ${opts.status ?? "ready-for-agent"}`,
    ...(opts.size === undefined ? [] : ["", `**Size:** ${opts.size}`]),
    ...(opts.extra === undefined ? [] : ["", opts.extra]),
    "",
  ];
  writeFileSync(join(dir, relPath), lines.join("\n"));
  return relPath;
}

function commitLines(dir: string, filePath: string, lineCount: number, message: string): string {
  const fullPath = join(dir, filePath);
  mkdirSync(dirname(fullPath), { recursive: true });
  const content = Array.from({ length: lineCount }, (_, i) => `line-${String(i + 1)}`).join("\n");
  writeFileSync(fullPath, `${content}\n`);
  git(dir, "add", filePath);
  git(dir, "commit", "-qm", message);
  return git(dir, "rev-parse", "HEAD");
}

function commitBranchFile(dir: string, branch: string, relPath: string, content: string): void {
  git(dir, "checkout", "-q", "-b", branch);
  writeFileSync(join(dir, relPath), content);
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", `branch ${branch}`);
  git(dir, "checkout", "-q", "main");
}

interface HistorySampleInput {
  readonly schemaVersion: 11 | 12;
  readonly session: string;
  readonly ticket: string;
  readonly index: number;
  readonly provider: string;
  readonly model: string;
  readonly durationMin: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
  readonly implCommits: readonly string[];
  readonly retroCommits?: readonly string[];
  readonly reviewerCommits?: readonly string[];
  readonly reviewerOutcome?: "committed" | "no-commits";
  readonly changedLines?: number;
  readonly hasCheck?: boolean;
  readonly outcome?: string;
  readonly failureKind?: string;
  readonly omitImplementer?: boolean;
}

function buildRunRow(
  sample: HistorySampleInput,
  role: "implementer" | "reviewer",
  times: { startedAt: string; endedAt: string },
): object {
  const isImpl = role === "implementer";
  const inputTokens = isImpl ? Math.max(0, sample.totalTokens - sample.outputTokens) : 200;
  return {
    schemaVersion: sample.schemaVersion,
    kind: "run",
    session: sample.session,
    project: "demo",
    ticket: sample.ticket,
    ticketPath: `.scratch/hist/issues/${sample.ticket}.md`,
    role,
    roleHash: "abc123def456",
    provider: sample.provider,
    model: sample.model,
    startedAt: times.startedAt,
    endedAt: times.endedAt,
    outcome: isImpl ? "committed" : (sample.reviewerOutcome ?? "no-commits"),
    start: "new",
    tokens: {
      input: inputTokens,
      output: isImpl ? sample.outputTokens : 100,
      cacheRead: 0,
      cacheWrite: 0,
    },
    branch: `sandcastle/hist/${sample.session}`,
    commits: [...(isImpl ? sample.implCommits : (sample.reviewerCommits ?? []))],
    retro: {
      outcome: "done",
      tokens: isImpl
        ? { input: 100, output: 50, cacheRead: 0, cacheWrite: 0 }
        : { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      commits: isImpl ? [...(sample.retroCommits ?? [])] : [],
      findings: [],
    },
  };
}

function buildSampleRecords(sample: HistorySampleInput): object[] {
  const startMs = BASE_TIME_MS + sample.index * HOUR_MS;
  const times = {
    startedAt: new Date(startMs).toISOString(),
    endedAt: new Date(startMs + sample.durationMin * MINUTE_MS).toISOString(),
  };
  const rows: object[] = [];
  if (sample.omitImplementer !== true) rows.push(buildRunRow(sample, "implementer", times));
  if (sample.reviewerOutcome !== undefined) rows.push(buildRunRow(sample, "reviewer", times));
  rows.push({
    schemaVersion: sample.schemaVersion,
    kind: "ticket",
    session: sample.session,
    project: "demo",
    ticket: sample.ticket,
    ticketPath: `.scratch/hist/issues/${sample.ticket}.md`,
    branch: `sandcastle/hist/${sample.session}`,
    startedAt: times.startedAt,
    endedAt: times.endedAt,
    ticketBlob: null,
    startedBy: "run",
    outcome: sample.outcome ?? "done",
    pullRequest: null,
    ...(sample.hasCheck === true ? { check: PASSING_CHECK } : {}),
    ...(sample.changedLines === undefined ? {} : { changedLines: sample.changedLines }),
    ...(sample.failureKind === undefined
      ? {}
      : { failure: { kind: sample.failureKind, message: "err" } }),
  });
  return rows;
}

function writeRunsJsonl(dir: string, records: readonly object[]): string {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  const file = join(dir, ".isengard/runs.jsonl");
  const text = `${records.map((r) => JSON.stringify(r)).join("\n")}\n`;
  writeFileSync(file, text);
  return text;
}

function findTicket(overview: TicketsOverview, id: string): TicketEntry {
  const found = overview.features.flatMap((f) => f.tickets).find((t) => t.id === id);
  if (found === undefined) throw new Error(`Ticket ${id} not found`);
  return found;
}

function findFeature(overview: TicketsOverview, slug: string): FeatureEntry {
  const found = overview.features.find((f) => f.slug === slug);
  if (found === undefined) throw new Error(`Feature ${slug} not found`);
  return found;
}

function makeGitSpyBin(logFile: string): string {
  const binDir = makeTempDir("isengard-git-spy-");
  const realGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  const wrapper = join(binDir, "git");
  writeFileSync(
    wrapper,
    `#!/bin/sh\nprintf '%s\\n' "$*" >> '${logFile}'\nexec '${realGit}' "$@"\n`,
  );
  chmodSync(wrapper, 0o755);
  return binDir;
}

function runCliTickets(
  cwd: string,
  args: readonly string[],
  envExtra?: Record<string, string>,
): string {
  return execFileSync(process.execPath, [CLI_PATH, "tickets", ...args], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      ISENGARD_HOME: join(cwd, ".test-home"),
      ...envExtra,
    },
  });
}

function seedScopingHistory(dir: string): void {
  const rows: object[] = [];
  for (let i = 1; i <= RECENT_WINDOW + 2; i += 1) {
    const saved = i === 10 ? 0 : i === 11 ? 250 : undefined;
    rows.push(
      ...buildSampleRecords({
        schemaVersion: saved === undefined ? 11 : 12,
        session: `opus-${String(i)}`,
        ticket: `h/${String(i).padStart(2, "0")}`,
        index: i,
        provider: "claude-code",
        model: "opus",
        durationMin: 10 + (i % 10),
        outputTokens: 5_000 + i * 100,
        totalTokens: 100_000 + i * 1_000,
        implCommits: [`opus-impl-${String(i)}`, `opus-shared-${String(i)}`],
        retroCommits: [`opus-shared-${String(i)}`, `opus-retro-${String(i)}`],
        hasCheck: true,
        ...(saved === undefined ? {} : { changedLines: saved }),
      }),
    );
  }
  for (let i = 1; i <= 6; i += 1) {
    rows.push(
      ...buildSampleRecords({
        schemaVersion: 11,
        session: `haiku-${String(i)}`,
        ticket: `hs/${String(i).padStart(2, "0")}`,
        index: 100 + i,
        provider: "claude-code",
        model: "haiku",
        durationMin: 5 + i,
        outputTokens: 2_000 + i * 200,
        totalTokens: 40_000 + i * 2_000,
        implCommits: [`haiku-sha-${String(i)}`],
        hasCheck: true,
      }),
    );
  }
  rows.push(...buildIneligibleHistoryRows(), ...providerHistoryRows("codex", "gpt-6.2-sol", 6));
  writeRunsJsonl(dir, rows);
}

function buildIneligibleHistoryRows(): object[] {
  const rows: object[] = [
    ...buildSampleRecords({
      schemaVersion: 11,
      session: "pre-check",
      ticket: "h/99",
      index: 200,
      provider: "claude-code",
      model: "opus",
      durationMin: 12,
      outputTokens: 4_000,
      totalTokens: 80_000,
      implCommits: ["pre-check-sha"],
      hasCheck: false,
    }),
    ...buildSampleRecords({
      schemaVersion: 11,
      session: "opus-failed",
      ticket: "h/98",
      index: 201,
      provider: "claude-code",
      model: "opus",
      durationMin: 12,
      outputTokens: 4_000,
      totalTokens: 80_000,
      implCommits: ["failed-sha"],
      hasCheck: true,
      outcome: "failed",
      failureKind: "other",
    }),
    ...buildSampleRecords({
      schemaVersion: 11,
      session: "cont-no-impl",
      ticket: "h/97",
      index: 202,
      provider: "claude-code",
      model: "opus",
      durationMin: 12,
      outputTokens: 4_000,
      totalTokens: 80_000,
      implCommits: [],
      reviewerOutcome: "committed",
      reviewerCommits: ["cont-sha"],
      hasCheck: true,
      omitImplementer: true,
    }),
  ];
  return rows;
}

function providerHistoryRows(provider: string, model: string, samples: number): object[] {
  const rows: object[] = [];
  for (let i = 1; i <= samples; i += 1) {
    rows.push(
      ...buildSampleRecords({
        schemaVersion: 11,
        session: `${provider}-${String(i)}`,
        ticket: `c/${String(i).padStart(2, "0")}`,
        index: 300 + i,
        provider,
        model,
        durationMin: 8 + i,
        outputTokens: 3_000,
        totalTokens: 60_000,
        implCommits: [`${provider}-sha-${String(i)}`],
        hasCheck: true,
      }),
    );
  }
  return rows;
}

const OPUS_COMMIT_PLAN = [
  { lines: 60, durationMin: 8, out: 6_000, total: 120_000, schema: 11 as const },
  { lines: 90, durationMin: 10, out: 8_000, total: 160_000, schema: 11 as const },
  { lines: 130, durationMin: 12, out: 10_000, total: 200_000, schema: 11 as const },
  { lines: 180, durationMin: 15, out: 13_000, total: 260_000, schema: 11 as const },
  { lines: 260, durationMin: 19, out: 17_000, total: 340_000, schema: 11 as const },
  { lines: 360, durationMin: 23, out: 22_000, total: 440_000, schema: 12 as const, saved: 360 },
  { lines: 500, durationMin: 28, out: 28_000, total: 560_000, schema: 12 as const, saved: 500 },
  { lines: 700, durationMin: 35, out: 36_000, total: 720_000, schema: 11 as const },
];

function seedOpusHistoryCommits(dir: string): object[] {
  const rows: object[] = [];
  for (const [idx, item] of OPUS_COMMIT_PLAN.entries()) {
    const n = idx + 1;
    const implLines = Math.floor(item.lines * 0.7);
    const shaImpl = commitLines(
      dir,
      `src/opus-${String(n)}-a.txt`,
      implLines,
      `opus impl ${String(n)}`,
    );
    const shaRetro = commitLines(
      dir,
      `src/opus-${String(n)}-b.txt`,
      item.lines - implLines,
      `opus retro ${String(n)}`,
    );
    rows.push(
      ...buildSampleRecords({
        schemaVersion: item.schema,
        session: `opus-${String(n)}`,
        ticket: `hist/${String(n).padStart(2, "0")}`,
        index: n,
        provider: "claude-code",
        model: "opus",
        durationMin: item.durationMin,
        outputTokens: item.out,
        totalTokens: item.total,
        implCommits: [shaImpl],
        retroCommits: [shaRetro],
        reviewerOutcome: n % 2 === 0 ? "committed" : "no-commits",
        hasCheck: true,
        ...(item.saved === undefined ? {} : { changedLines: item.saved }),
      }),
    );
  }
  const hugeCommit = commitLines(dir, "src/saved-zero.txt", 900, "saved zero commit");
  rows.push(
    ...buildSampleRecords({
      schemaVersion: 12,
      session: "opus-saved-zero",
      ticket: "hist/09",
      index: 9,
      provider: "claude-code",
      model: "opus",
      durationMin: 6,
      outputTokens: 4_000,
      totalTokens: 90_000,
      implCommits: [hugeCommit],
      reviewerOutcome: "no-commits",
      hasCheck: true,
      changedLines: 0,
    }),
    ...buildSampleRecords({
      schemaVersion: 11,
      session: "opus-missing-obj",
      ticket: "hist/10",
      index: 10,
      provider: "claude-code",
      model: "opus",
      durationMin: 18,
      outputTokens: 15_000,
      totalTokens: 300_000,
      implCommits: ["deadbeefdeadbeefdeadbeefdeadbeefdeadbeef"],
      reviewerOutcome: "no-commits",
      hasCheck: true,
    }),
  );
  return rows;
}

function seedHaikuHistoryCommits(dir: string): object[] {
  const rows: object[] = [];
  for (let i = 1; i <= 5; i += 1) {
    const sha = commitLines(dir, `src/haiku-${String(i)}.txt`, 40 + i * 10, `haiku ${String(i)}`);
    rows.push(
      ...buildSampleRecords({
        schemaVersion: 11,
        session: `haiku-${String(i)}`,
        ticket: `small/${String(i).padStart(2, "0")}`,
        index: 20 + i,
        provider: "claude-code",
        model: "haiku",
        durationMin: 3 + i,
        outputTokens: 2_000 + i * 300,
        totalTokens: 45_000 + i * 3_000,
        implCommits: [sha],
        hasCheck: true,
      }),
    );
  }
  return rows;
}

function seedGitHistoryCommits(dir: string): object[] {
  git(dir, "checkout", "-q", "-b", "history-commits");
  const rows = [...seedOpusHistoryCommits(dir), ...seedHaikuHistoryCommits(dir)];
  git(dir, "checkout", "-q", "main");
  return rows;
}

function seedFeatureTickets(dir: string): object[] {
  mkdirSync(join(dir, ".scratch/f"), { recursive: true });
  writeFileSync(join(dir, ".scratch/f/spec.md"), "# Feature f\n\n**Status:** planned\n");
  writeTicketFile(dir, "f", "01-done", {
    title: "Done ticket",
    status: "done",
    size: "small (~50 lines)",
  });
  writeTicketFile(dir, "f", "02-med-low", { title: "Medium lower", size: "medium (~200 lines)" });
  writeTicketFile(dir, "f", "03-med-high", { title: "Medium higher", size: "medium (~450 lines)" });
  writeTicketFile(dir, "f", "04-small", { title: "Small ticket", size: "small (~80 lines)" });
  writeTicketFile(dir, "f", "05-blocked", {
    title: "Blocked ticket",
    blockedBy: "02",
    size: "medium (~300 lines)",
  });
  const reviewPath = writeTicketFile(dir, "f", "06-review", {
    title: "In review",
    size: "small (~70 lines)",
  });
  writeTicketFile(dir, "f", "07-human", {
    title: "Human work",
    status: "ready-for-human",
    size: "large (~600 lines)",
  });
  const pausedPath = writeTicketFile(dir, "f", "08-paused", {
    title: "Paused ticket",
    size: "medium (~250 lines)",
  });
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "feature tickets");

  commitBranchFile(dir, "sandcastle/f/06-review", reviewPath, "# In review\n\n**Status:** done\n");
  commitBranchFile(
    dir,
    "sandcastle/f/08-paused",
    pausedPath,
    "# Paused ticket\n\n**Status:** ready-for-agent\n\n**Size:** medium (~250 lines)\n",
  );
  return [
    {
      schemaVersion: 12,
      kind: "ticket",
      session: "pause-sess",
      project: "demo",
      ticket: "f/08",
      ticketPath: pausedPath,
      branch: "sandcastle/f/08-paused",
      startedAt: "2026-12-01T00:00:00.000Z",
      endedAt: "2026-12-01T00:05:00.000Z",
      ticketBlob: null,
      startedBy: "run",
      outcome: "paused",
      pause: { role: "reviewer", provider: "claude-code" },
      failure: { kind: "limit-reached", message: "rate limited", limit: "5-hour" },
      pullRequest: null,
    },
  ];
}

function setupMixedHistoryRepo(extraHistory: readonly object[] = []): {
  readonly dir: string;
  readonly rawJsonl: string;
} {
  const dir = initRepo("isengard-cli-est-");
  writeConfig(dir, {
    sandbox: "bwrap",
    check: ["npm test"],
    providers: [{ name: "claude-code" }],
  });
  const historyRows = seedGitHistoryCommits(dir);
  const ticketRows = seedFeatureTickets(dir);
  const rawJsonl = writeRunsJsonl(dir, [...historyRows, ...extraHistory, ...ticketRows]);
  return { dir, rawJsonl };
}

function requireDefined<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) throw new Error(`Expected ${label} to be defined`);
  return value;
}

describe("ticket-estimates adapter: record reading and commit collection", () => {
  it("reads mixed schema records, preserves saved zero, skips torn lines, and handles unreadable files", () => {
    const dir = makeTempDir("isengard-read-");
    expect(readEstimateRecords(dir)).toEqual([]);

    mkdirSync(join(dir, ".isengard/runs.jsonl"), { recursive: true });
    expect(readEstimateRecords(dir)).toEqual([]);
    rmSync(join(dir, ".isengard/runs.jsonl"), { recursive: true, force: true });

    const rows = [
      JSON.stringify({ kind: "answer", ticket: "f/01", question: 1, text: "yes" }),
      "{broken json line",
      ...buildSampleRecords({
        schemaVersion: 11,
        session: "s1",
        ticket: "h/01",
        index: 1,
        provider: "claude-code",
        model: "opus",
        durationMin: 12,
        outputTokens: 5_000,
        totalTokens: 100_000,
        implCommits: ["aaa"],
        retroCommits: ["bbb"],
      }).map((r) => JSON.stringify(r)),
      ...buildSampleRecords({
        schemaVersion: 12,
        session: "s2",
        ticket: "h/02",
        index: 2,
        provider: "claude-code",
        model: "opus",
        durationMin: 15,
        outputTokens: 6_000,
        totalTokens: 120_000,
        implCommits: ["ccc"],
        changedLines: 0,
      }).map((r) => JSON.stringify(r)),
    ];
    writeFileSync(join(dir, ".isengard/runs.jsonl"), `${rows.join("\n")}\n`);

    const parsed = readEstimateRecords(dir);
    expect(parsed).toHaveLength(4);
    const savedZero = parsed.find((r) => r.kind === "ticket" && r.session === "s2");
    expect(savedZero).toMatchObject({ kind: "ticket", changedLines: 0 });
  });

  it("deduplicates paired Run and Retro commit SHAs in order within a session and ticket", () => {
    const runs: EstimateRunRecord[] = [
      {
        kind: "run",
        session: "s1",
        ticket: "h/01",
        role: "implementer",
        provider: "claude-code",
        model: "opus",
        outcome: "committed",
        commits: ["sha-1", "sha-2", "sha-1"],
        retro: { commits: ["sha-2", "sha-3"] },
      },
      {
        kind: "run",
        session: "s1",
        ticket: "h/01",
        role: "reviewer",
        provider: "claude-code",
        model: "sonnet",
        outcome: "committed",
        commits: ["sha-3", "sha-4"],
        retro: { commits: ["sha-4", "sha-5"] },
      },
    ];
    expect(collectSessionTicketCommits(runs)).toEqual([
      "sha-1",
      "sha-2",
      "sha-3",
      "sha-4",
      "sha-5",
    ]);
  });
});

describe("ticket-estimates adapter: cohort scoping and shared batching", () => {
  it("batches missing counts once across eligible cohorts, scoped to recent comparable finished runs", () => {
    const dir = makeTempDir("isengard-scope-");
    writeConfig(dir, {
      sandbox: "bwrap",
      check: ["npm test"],
      providers: [{ name: "claude-code" }, { name: "codex" }],
    });
    seedScopingHistory(dir);

    const calls: ReadonlyMap<string, readonly string[]>[] = [];
    const spyBatcher: ChangedLinesBatcher = (_cwd, commitLists) => {
      calls.push(commitLists);
      const out = new Map<string, number>();
      let n = 100;
      for (const key of commitLists.keys()) {
        out.set(key, n);
        n += 20;
      }
      return out;
    };

    const result = computeTicketEstimates({
      cwd: dir,
      config: loadConfig(dir),
      tickets: [
        {
          id: "f/01",
          state: "ready",
          size: { label: "medium", estimatedLines: 300 },
          small: false,
        },
        {
          id: "f/02",
          state: "ready",
          size: { label: "small", estimatedLines: 80 },
          small: true,
        },
        {
          id: "f/03",
          state: "blocked",
          size: { label: "medium", estimatedLines: 200 },
          small: false,
        },
      ],
      measureChangedLines: spyBatcher,
    });

    expect(calls).toHaveLength(1);
    const measuredKeys = requireDefined(calls.at(0), "batch call");
    expect(measuredKeys.has(sessionTicketKey("opus-1", "h/01"))).toBe(false);
    expect(measuredKeys.has(sessionTicketKey("opus-2", "h/02"))).toBe(false);
    expect(measuredKeys.has(sessionTicketKey("opus-3", "h/03"))).toBe(false);
    expect(measuredKeys.has(sessionTicketKey("opus-10", "h/10"))).toBe(false);
    expect(measuredKeys.has(sessionTicketKey("opus-11", "h/11"))).toBe(false);
    expect(measuredKeys.has(sessionTicketKey("pre-check", "h/99"))).toBe(false);
    expect(measuredKeys.has(sessionTicketKey("opus-failed", "h/98"))).toBe(false);
    expect(measuredKeys.has(sessionTicketKey("cont-no-impl", "h/97"))).toBe(false);
    expect(measuredKeys.get(sessionTicketKey("codex-1", "c/01"))).toEqual(["codex-sha-1"]);
    expect(measuredKeys.get(sessionTicketKey("opus-52", "h/52"))).toEqual([
      "opus-impl-52",
      "opus-shared-52",
      "opus-retro-52",
    ]);
    expect(measuredKeys.get(sessionTicketKey("haiku-6", "hs/06"))).toEqual(["haiku-sha-6"]);
    expect(result.get("f/01")?.get("claude-code")).toMatchObject({
      model: "opus",
      method: "curve",
    });
    expect(result.get("f/02")?.get("claude-code")).toMatchObject({
      model: "haiku",
      method: "model",
    });
    expect(result.has("f/03")).toBe(false);
  });
});

describe("ticket-estimates adapter: opt-out and fallback safety", () => {
  it("skips backfill on includeEstimates: false and continues cleanly if Git measurement throws", () => {
    const dir = initRepo("isengard-nobackfill-");
    writeTicketFile(dir, "f", "01-ready", { title: "Ready", size: "medium (~250 lines)" });
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "ticket");

    const rows: object[] = [];
    for (let i = 1; i <= 6; i += 1) {
      rows.push(
        ...buildSampleRecords({
          schemaVersion: 11,
          session: `s-${String(i)}`,
          ticket: `h/${String(i).padStart(2, "0")}`,
          index: i,
          provider: "claude-code",
          model: "opus",
          durationMin: 10 + i,
          outputTokens: 5_000,
          totalTokens: 100_000,
          implCommits: [`sha-${String(i)}`],
        }),
      );
    }
    writeRunsJsonl(dir, rows);

    let batchCalls = 0;
    const throwingBatcher: ChangedLinesBatcher = () => {
      batchCalls += 1;
      throw new Error("git unavailable");
    };

    const terminalView = tickets({
      cwd: dir,
      includeEstimates: false,
      measureChangedLines: throwingBatcher,
    });
    expect(batchCalls).toBe(0);
    expect(findTicket(terminalView, "f/01").estimate).toBeNull();
    expect(findTicket(terminalView, "f/01")).toMatchObject({ estimatesByProvider: null });
    expect(findFeature(terminalView, "f").estimate).toBeNull();

    const jsonView = tickets({
      cwd: dir,
      includeEstimates: true,
      measureChangedLines: throwingBatcher,
    });
    expect(batchCalls).toBe(1);
    expect(findTicket(jsonView, "f/01").estimate?.method).toBe("model");
  });
});

describe("isengard tickets --json: real Git repo integration", () => {
  it("publishes schema 10 estimates via lazy backfill, saved counts, missing objects, partial totals, and old terminal output", () => {
    const { dir, rawJsonl } = setupMixedHistoryRepo();
    const gitLog = join(makeTempDir("isengard-git-log-"), "git.log");
    const spyBin = makeGitSpyBin(gitLog);
    const spyEnv = { PATH: `${spyBin}${delimiter}${process.env.PATH ?? ""}` };

    const terminalOut = runCliTickets(dir, [], spyEnv).trimEnd();
    const terminalNumstats = readFileSync(gitLog, "utf8")
      .split("\n")
      .filter((line) => line.includes("--numstat"));
    expect(terminalNumstats).toHaveLength(0);

    writeFileSync(gitLog, "");
    const jsonOut = runCliTickets(dir, ["--json"], spyEnv);
    const jsonNumstats = readFileSync(gitLog, "utf8")
      .split("\n")
      .filter((line) => line.includes("--numstat"));
    expect(jsonNumstats).toHaveLength(1);
    expect(readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8")).toBe(rawJsonl);

    const overview = JSON.parse(jsonOut) as TicketsOverview;
    expect(overview.schemaVersion).toBe(TICKETS_SCHEMA_VERSION);
    expect(overview.schemaVersion).toBe(10);
    expect(terminalOut).toBe(formatTickets(overview, ".scratch"));

    const medLow = requireDefined(findTicket(overview, "f/02").estimate, "f/02 estimate");
    const medHigh = requireDefined(findTicket(overview, "f/03").estimate, "f/03 estimate");
    expect(findTicket(overview, "f/02").size).toEqual({ label: "medium", estimatedLines: 200 });
    expect(findTicket(overview, "f/03").size).toEqual({ label: "medium", estimatedLines: 450 });
    expect(medLow).toMatchObject({
      provider: "claude-code",
      model: "opus",
      method: "curve",
      sampleSize: 10,
    });
    expect(medHigh).toMatchObject({
      provider: "claude-code",
      model: "opus",
      method: "curve",
      sampleSize: 10,
    });
    expect(medLow.durationMin.median).toBeLessThan(medHigh.durationMin.median);
    expect(requireDefined(medLow.outputTokens, "f/02 outputTokens").median).toBeLessThan(
      requireDefined(medHigh.outputTokens, "f/03 outputTokens").median,
    );
    expect(medLow.durationMin.median).toBeGreaterThan(12);
    expect(medLow.durationMin.median).toBeLessThan(22);

    expect(findTicket(overview, "f/04").estimate).toMatchObject({
      provider: "claude-code",
      model: "haiku",
      method: "model",
      sampleSize: 5,
    });
    expect(findTicket(overview, "f/08").estimate).toMatchObject({
      provider: "claude-code",
      model: "opus",
      method: "curve",
    });

    const blocked = findTicket(overview, "f/05");
    expect(blocked.state).toBe("blocked");
    expect(blocked.size).toEqual({ label: "medium", estimatedLines: 300 });
    expect(blocked.estimate).toBeNull();
    expect(findTicket(overview, "f/01").estimate).toBeNull();
    expect(findTicket(overview, "f/06").estimate).toBeNull();
    expect(findTicket(overview, "f/07").estimate).toBeNull();

    const feature = findFeature(overview, "f");
    expect(feature.estimate).toEqual(combineFeatureEstimates(feature.tickets));
    expect(feature.estimate?.estimatedCount).toBe(4);
    expect(feature.estimate?.totalCount).toBe(5);
  });
});

describe("isengard tickets --json: per-provider estimates", () => {
  it("publishes each configured provider's estimate, including for a ticket without a provider", () => {
    const { dir } = setupMixedHistoryRepo([
      ...providerHistoryRows("codex", "gpt-6.2-sol", 5),
      ...providerHistoryRows("antigravity", "claude-sonnet-5-5-medium", 4),
    ]);
    writeConfig(dir, {
      sandbox: "bwrap",
      check: ["npm test"],
      providers: [
        { name: "claude-code" },
        { name: "codex", reserve: true },
        { name: "antigravity", reserve: true },
      ],
    });
    writeTicketFile(dir, "f", "09-waiting", {
      title: "Waiting for an answer",
      status: "needs-info",
      size: "medium (~200 lines)",
    });

    const overview = JSON.parse(runCliTickets(dir, ["--json"])) as TicketsOverview;
    const ready = findTicket(overview, "f/02");
    const ownEstimate = requireDefined(ready.estimate, "ready ticket estimate");
    const byProvider = requireDefined(ready.estimatesByProvider, "ready ticket provider estimates");
    const codex = requireDefined(
      new Map(Object.entries(byProvider)).get("codex"),
      "Codex estimate",
    );
    expect(ready.provider).toBe("claude-code");
    expect(byProvider).toEqual({ "claude-code": ownEstimate, codex, antigravity: null });
    expect(codex).toMatchObject({ provider: "codex", model: "gpt-6.2-sol", sampleSize: 5 });
    expect(codex.durationMin.median).not.toBe(ownEstimate.durationMin.median);
    expect(findTicket(overview, "f/04")).toMatchObject({
      estimatesByProvider: { "claude-code": { model: "haiku" }, codex: { model: "gpt-6.2-sol" } },
    });
    expect(findTicket(overview, "f/05")).toMatchObject({ estimatesByProvider: null });
    expect(findTicket(overview, "f/09")).toMatchObject({
      state: "waiting-for-answer",
      provider: null,
      estimate: null,
      estimatesByProvider: {
        "claude-code": ownEstimate,
        codex: { provider: "codex" },
        antigravity: null,
      },
    });
  });
});

describe("isengard tickets --json: model routing and check cohorts", () => {
  it("leaves ticket and feature estimates null when the pipeline has no implementer", () => {
    const { dir } = setupMixedHistoryRepo();
    const withImplementer = tickets({ cwd: dir, includeEstimates: true });
    expect(findTicket(withImplementer, "f/02").estimate).not.toBeNull();

    writeConfig(dir, {
      sandbox: "bwrap",
      check: ["npm test"],
      providers: [{ name: "claude-code" }],
      pipeline: ["reviewer"],
    });

    const overview = tickets({ cwd: dir, includeEstimates: true });
    const ready = findTicket(overview, "f/02");
    expect(ready.state).toBe("ready");
    expect(ready.provider).toBe("claude-code");
    expect(ready.estimate).toBeNull();
    expect(ready).toMatchObject({ estimatesByProvider: null });
    expect(findFeature(overview, "f").estimate).toBeNull();
  });

  it("honors project model overrides and check-presence cohort separation", () => {
    const { dir } = setupMixedHistoryRepo();

    writeConfig(dir, {
      sandbox: "bwrap",
      check: ["npm test"],
      providers: [{ name: "claude-code", agents: { implementer: { model: "opus" } } }],
    });
    const overridden = JSON.parse(runCliTickets(dir, ["--json"])) as TicketsOverview;
    expect(findTicket(overridden, "f/04").estimate).toMatchObject({
      provider: "claude-code",
      model: "opus",
      method: "curve",
    });

    writeConfig(dir, {
      sandbox: "bwrap",
      providers: [{ name: "claude-code" }],
    });
    const noCheck = JSON.parse(runCliTickets(dir, ["--json"])) as TicketsOverview;
    expect(findTicket(noCheck, "f/02").estimate).toBeNull();
    expect(findTicket(noCheck, "f/04").estimate).toBeNull();
    expect(findFeature(noCheck, "f").estimate).toBeNull();
  });

  it("selects the assigned provider's estimate for alternating tickets", () => {
    const { dir } = setupMixedHistoryRepo(providerHistoryRows("codex", "gpt-6.2-sol", 5));
    writeConfig(dir, {
      sandbox: "bwrap",
      check: ["npm test"],
      providers: [{ name: "claude-code" }, { name: "codex" }],
    });
    const askedPath = writeTicketFile(dir, "f", "09-asked", {
      title: "Waiting on answer",
      size: "small (~90 lines)",
    });
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "add asked ticket");
    commitBranchFile(
      dir,
      "sandcastle/f/09-asked",
      askedPath,
      "# Waiting on answer\n\n**Status:** needs-info\n\n## Questions\n\n### Question 1\n\n**What**: which?\n",
    );

    const overview = JSON.parse(runCliTickets(dir, ["--json"])) as TicketsOverview;
    expect(findTicket(overview, "f/02").estimate).toMatchObject({ provider: "claude-code" });
    const secondary = findTicket(overview, "f/03");
    const secondaryEstimate = requireDefined(secondary.estimate, "assigned Codex estimate");
    expect(secondary.provider).toBe("codex");
    expect(secondaryEstimate).toMatchObject({ provider: "codex", model: "gpt-6.2-sol" });
    expect(secondary.estimatesByProvider).toMatchObject({ codex: secondaryEstimate });
    expect(findTicket(overview, "f/04").estimate).toMatchObject({
      provider: "claude-code",
      model: "haiku",
    });
    // Paused f/08 retains claude-code and gets an opus estimate.
    expect(findTicket(overview, "f/08").provider).toBe("claude-code");
    expect(findTicket(overview, "f/08").estimate?.model).toBe("opus");
    // f/09 is waiting-for-answer with provider: null -> estimate: null, still counted in feature totalCount.
    expect(findTicket(overview, "f/09").state).toBe("waiting-for-answer");
    expect(findTicket(overview, "f/09").provider).toBeNull();
    expect(findTicket(overview, "f/09").estimate).toBeNull();
    expect(findFeature(overview, "f").estimate?.estimatedCount).toBe(4);
    expect(findFeature(overview, "f").estimate?.totalCount).toBe(6);
  });
});
