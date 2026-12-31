import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  collectReviewerCorrectionCommits,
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
    expect(findTicket(jsonView, "f/01").estimate?.reviewerCorrectionSize).toBeNull();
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
    expect(Object.hasOwn(medLow, "reviewerCorrectionSize")).toBe(true);
    expect(medLow.reviewerCorrectionSize).toBeNull();
    expect(Object.hasOwn(medHigh, "reviewerCorrectionSize")).toBe(true);
    expect(medHigh.reviewerCorrectionSize).toBeNull();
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
    expect(Object.keys(requireDefined(feature.estimate, "feature estimate")).sort()).toEqual([
      "durationMin",
      "estimatedCount",
      "outputTokens",
      "totalCount",
      "totalTokens",
    ]);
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

const MISSING_COMMIT_SHA = "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef";

interface CorrectionTicketSpec {
  readonly session: string;
  readonly ticket: string;
  readonly index: number;
  readonly provider?: string;
  readonly model?: string;
  readonly implLines: number;
  readonly reviewerRuns: readonly {
    readonly role?: string;
    readonly outcome: "committed" | "no-commits";
    readonly commits: readonly string[];
    readonly retroCommits?: readonly string[];
  }[];
  readonly changedLines?: number;
  readonly startedBy?: string;
  readonly outcome?: string;
}

function makeRunEntry(
  spec: CorrectionTicketSpec,
  meta: {
    readonly schemaVersion: 11 | 12;
    readonly provider: string;
    readonly model: string;
    readonly startedAt: string;
    readonly endedAt: string;
  },
  run: {
    readonly role: string;
    readonly outcome: "committed" | "no-commits";
    readonly commits: readonly string[];
    readonly retroCommits?: readonly string[];
    readonly tokens: { readonly input: number; readonly output: number };
    readonly retroTokens: { readonly input: number; readonly output: number };
  },
): object {
  return {
    schemaVersion: meta.schemaVersion,
    kind: "run",
    session: spec.session,
    project: "demo",
    ticket: spec.ticket,
    ticketPath: `.scratch/hist/issues/${spec.ticket}.md`,
    role: run.role,
    roleHash: "abc123def456",
    provider: meta.provider,
    model: meta.model,
    startedAt: meta.startedAt,
    endedAt: meta.endedAt,
    outcome: run.outcome,
    start: "new",
    tokens: { ...run.tokens, cacheRead: 0, cacheWrite: 0 },
    branch: `sandcastle/hist/${spec.session}`,
    commits: [...run.commits],
    retro: {
      outcome: "done",
      tokens: { ...run.retroTokens, cacheRead: 0, cacheWrite: 0 },
      commits: [...(run.retroCommits ?? [])],
      findings: [],
    },
  };
}

function buildCorrectionTicketRows(dir: string, spec: CorrectionTicketSpec): object[] {
  const startMs = BASE_TIME_MS + spec.index * HOUR_MS;
  const schemaVersion: 11 | 12 = spec.changedLines === undefined ? 11 : 12;
  const meta = {
    schemaVersion,
    provider: spec.provider ?? "claude-code",
    model: spec.model ?? "opus",
    startedAt: new Date(startMs).toISOString(),
    endedAt: new Date(startMs + (10 + (spec.index % 8)) * MINUTE_MS).toISOString(),
  };
  const implSha = commitLines(
    dir,
    `src/impl-${spec.session}.txt`,
    spec.implLines,
    `impl ${spec.session}`,
  );
  const rows: object[] = [
    makeRunEntry(spec, meta, {
      role: "implementer",
      outcome: "committed",
      commits: [implSha],
      tokens: { input: 90_000, output: 10_000 },
      retroTokens: { input: 100, output: 50 },
    }),
  ];
  for (const rev of spec.reviewerRuns) {
    rows.push(
      makeRunEntry(spec, meta, {
        role: rev.role ?? "reviewer",
        outcome: rev.outcome,
        commits: rev.commits,
        ...(rev.retroCommits === undefined ? {} : { retroCommits: rev.retroCommits }),
        tokens: { input: 200, output: 100 },
        retroTokens: { input: 0, output: 0 },
      }),
    );
  }
  rows.push({
    schemaVersion: meta.schemaVersion,
    kind: "ticket",
    session: spec.session,
    project: "demo",
    ticket: spec.ticket,
    ticketPath: `.scratch/hist/issues/${spec.ticket}.md`,
    branch: `sandcastle/hist/${spec.session}`,
    startedAt: meta.startedAt,
    endedAt: meta.endedAt,
    ticketBlob: null,
    startedBy: spec.startedBy ?? "run",
    outcome: spec.outcome ?? "done",
    pullRequest: null,
    check: PASSING_CHECK,
    ...(spec.changedLines === undefined ? {} : { changedLines: spec.changedLines }),
  });
  return rows;
}

function commitExcludedOnly(dir: string, tag: string): string {
  writeFileSync(join(dir, ".gitattributes"), "*.gen.ts linguist-generated\n");
  mkdirSync(join(dir, ".scratch/hist/issues"), { recursive: true });
  const ticketFile = `.scratch/hist/issues/${tag}.md`;
  const binFile = `asset-${tag}.bin`;
  const genFile = `schema-${tag}.gen.ts`;
  writeFileSync(join(dir, ticketFile), "ticket note\nline 2\n");
  writeFileSync(join(dir, "package-lock.json"), `{"tag":"${tag}"}\nline2\n`);
  writeFileSync(join(dir, binFile), Buffer.from([0, 1, 2, 0, 3]));
  writeFileSync(join(dir, genFile), "gen1\ngen2\ngen3\n");
  git(dir, "add", ".gitattributes");
  git(dir, "commit", "-qm", `attrs ${tag}`);
  git(dir, "add", ticketFile, "package-lock.json", binFile, genFile);
  git(dir, "commit", "-qm", `excluded-only ${tag}`);
  return git(dir, "rev-parse", "HEAD");
}

function removeCommitTreeObject(dir: string, sha: string): void {
  const treeSha = git(dir, "rev-parse", `${sha}^{tree}`);
  const treePath = join(
    dir,
    git(dir, "rev-parse", "--git-path", `objects/${treeSha.slice(0, 2)}/${treeSha.slice(2)}`),
  );
  rmSync(treePath);
}

function reviewedSpec(
  index: number,
  changedLines: number,
  reviewerRuns: CorrectionTicketSpec["reviewerRuns"],
): CorrectionTicketSpec {
  return {
    session: `r${String(index)}`,
    ticket: `h/${String(index).padStart(2, "0")}`,
    index,
    implLines: 180 + index * 20,
    changedLines,
    reviewerRuns,
  };
}

function eightReviewedSpecs(
  shas: {
    readonly c2: string;
    readonly c8: string;
    readonly c12: string;
    readonly c16a: string;
    readonly c16b: string;
    readonly c100: string;
    readonly retroOnly: string;
    readonly secondRevSha: string;
    readonly zeroSha: string;
  },
  includeZeroSixth: boolean,
): CorrectionTicketSpec[] {
  const accepted: CorrectionTicketSpec["reviewerRuns"] = [{ outcome: "no-commits", commits: [] }];
  return [
    reviewedSpec(1, 202, [
      { outcome: "committed", commits: [shas.c2], retroCommits: [shas.retroOnly] },
    ]),
    reviewedSpec(2, 228, [
      { outcome: "no-commits", commits: [] },
      { outcome: "committed", commits: [shas.c8] },
      { role: "second-reviewer", outcome: "committed", commits: [shas.secondRevSha] },
    ]),
    reviewedSpec(3, 252, [
      { outcome: "committed", commits: [shas.c12, shas.c12, shas.c12.slice(0, 8)] },
    ]),
    reviewedSpec(4, 276, [
      { outcome: "committed", commits: [shas.c16a] },
      { outcome: "committed", commits: [shas.c16a, shas.c16b] },
    ]),
    reviewedSpec(5, 380, [{ outcome: "committed", commits: [shas.c100] }]),
    reviewedSpec(
      6,
      300,
      includeZeroSixth ? [{ outcome: "committed", commits: [shas.zeroSha] }] : accepted,
    ),
    reviewedSpec(7, 320, accepted),
    reviewedSpec(8, 340, accepted),
    {
      session: "fix-1",
      ticket: "h/09",
      index: 9,
      implLines: 200,
      startedBy: "fix",
      reviewerRuns: [{ role: "fixer", outcome: "committed", commits: [shas.secondRevSha] }],
    },
    {
      session: "merge-1",
      ticket: "h/10",
      index: 10,
      implLines: 200,
      startedBy: "merge",
      reviewerRuns: [{ role: "merger", outcome: "committed", commits: [shas.secondRevSha] }],
    },
  ];
}

function setupEightReviewedRepo(includeZeroSixth: boolean): {
  readonly dir: string;
  readonly rawJsonl: string;
} {
  const dir = initRepo("isengard-rev-corr-");
  writeConfig(dir, {
    sandbox: "bwrap",
    check: ["npm test"],
    providers: [{ name: "claude-code" }],
  });
  git(dir, "checkout", "-q", "-b", "history-branch");
  const shas = {
    c2: commitLines(dir, "src/rev-2.txt", 2, "rev 2"),
    c8: commitLines(dir, "src/rev-8.txt", 8, "rev 8"),
    c12: commitLines(dir, "src/rev-12.txt", 12, "rev 12"),
    c16a: commitLines(dir, "src/rev-16a.txt", 10, "rev 16a"),
    c16b: commitLines(dir, "src/rev-16b.txt", 6, "rev 16b"),
    c100: commitLines(dir, "src/rev-100.txt", 100, "rev 100"),
    retroOnly: commitLines(dir, "src/retro-lesson.txt", 50, "retro lesson"),
    secondRevSha: commitLines(dir, "src/second-rev.txt", 77, "second reviewer"),
    zeroSha: commitExcludedOnly(dir, "zero"),
  };
  const rows = eightReviewedSpecs(shas, includeZeroSixth).flatMap((spec) =>
    buildCorrectionTicketRows(dir, spec),
  );
  git(dir, "checkout", "-q", "main");
  writeTicketFile(dir, "f", "01-ready", { title: "Target", size: "medium (~250 lines)" });
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "target ticket");
  const rawJsonl = writeRunsJsonl(dir, rows);
  return { dir, rawJsonl };
}

describe("reviewer correction size: commit collection rules", () => {
  it("collects unique built-in reviewer work commits and rejects missing or invalid refs", () => {
    const base: Omit<EstimateRunRecord, "role" | "outcome" | "commits" | "retro"> = {
      kind: "run",
      session: "s1",
      ticket: "h/01",
      provider: "claude-code",
      model: "opus",
    };
    const validRuns: EstimateRunRecord[] = [
      { ...base, role: "implementer", outcome: "committed", commits: ["impl-1"] },
      { ...base, role: "reviewer", outcome: "no-commits", commits: [] },
      {
        ...base,
        role: "reviewer",
        outcome: "committed",
        commits: ["rev-1", "rev-2", "rev-1"],
        retro: { commits: ["retro-1"] },
      },
      { ...base, role: "reviewer", outcome: "committed", commits: ["rev-2", "rev-3"] },
      { ...base, role: "second-reviewer", outcome: "committed", commits: ["second-1"] },
      { ...base, role: "fixer", outcome: "committed", commits: ["fix-1"] },
      { ...base, role: "merger", outcome: "committed", commits: ["merge-1"] },
    ];
    expect(collectReviewerCorrectionCommits(validRuns)).toEqual(["rev-1", "rev-2", "rev-3"]);
    expect(
      collectReviewerCorrectionCommits([
        { ...base, role: "reviewer", outcome: "no-commits", commits: [] },
      ]),
    ).toBeNull();
    expect(
      collectReviewerCorrectionCommits([
        { ...base, role: "reviewer", outcome: "committed", commits: ["rev-1"] },
        { ...base, role: "reviewer", outcome: "committed", commits: [] },
      ]),
    ).toBeNull();

    const dir = makeTempDir("isengard-invalid-ref-");
    writeRunsJsonl(dir, [
      {
        kind: "run",
        session: "s1",
        ticket: "h/01",
        role: "reviewer",
        provider: "claude-code",
        model: "opus",
        outcome: "committed",
        commits: ["rev-1", ""],
      },
    ]);
    const parsedRuns = readEstimateRecords(dir).filter((r) => r.kind === "run");
    expect(collectReviewerCorrectionCommits(parsedRuns)).toBeNull();
  });
});

describe("reviewer correction size: completeness guard for custom batchers", () => {
  it("ignores bare numeric batcher outputs without completeness evidence for corrections", () => {
    const dir = makeTempDir("isengard-bare-batcher-");
    writeConfig(dir, {
      sandbox: "bwrap",
      check: ["npm test"],
      providers: [{ name: "claude-code" }],
    });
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
          implCommits: [`impl-${String(i)}`],
          reviewerOutcome: "committed",
          reviewerCommits: [`rev-${String(i)}`],
          hasCheck: true,
        }),
      );
    }
    writeRunsJsonl(dir, rows);

    const bareBatcher: ChangedLinesBatcher = (_cwd, commitLists) => {
      const out = new Map<string, number>();
      let n = 100;
      for (const key of commitLists.keys()) {
        out.set(key, n);
        n += 10;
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
          size: { label: "medium", estimatedLines: 250 },
          small: false,
        },
      ],
      measureChangedLines: bareBatcher,
    });
    const est = requireDefined(result.get("f/01")?.get("claude-code"), "estimate");
    expect(est.reworkRate).toBe(1);
    expect(est.reviewerCorrectionSize).toBeNull();
  });
});

describe("reviewer correction size: CLI median, multi-commit, duplicates, and exclusions", () => {
  it("reports rate 5/8 and size 12 with multi-commit, duplicate refs, exclusions, and intact records", () => {
    const { dir, rawJsonl } = setupEightReviewedRepo(false);
    const overview = JSON.parse(runCliTickets(dir, ["--json"])) as TicketsOverview;
    const est = requireDefined(findTicket(overview, "f/01").estimate, "f/01 estimate");

    expect(overview.schemaVersion).toBe(10);
    expect(est.reworkRate).toBeCloseTo(5 / 8, 10);
    expect(est.reviewerCorrectionSize).toBe(12);
    expect(findTicket(overview, "f/01").estimatesByProvider).toEqual({ "claude-code": est });
    expect(readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8")).toBe(rawJsonl);
  });

  it("reports rate 6/8 and size 10 when a complete excluded-only correction measures zero lines", () => {
    const { dir } = setupEightReviewedRepo(true);
    const overview = JSON.parse(runCliTickets(dir, ["--json"])) as TicketsOverview;
    const est = requireDefined(findTicket(overview, "f/01").estimate, "f/01 estimate");

    expect(est.reworkRate).toBeCloseTo(6 / 8, 10);
    expect(est.reviewerCorrectionSize).toBe(10);
  });
});

function seedCodexBucketRows(dir: string): object[] {
  const rows: object[] = [];
  for (const [idx, size] of [2, 4, 6, 8, 50].entries()) {
    const revSha = commitLines(dir, `src/s-rev-${String(idx)}.txt`, size, `s rev ${String(idx)}`);
    rows.push(
      ...buildCorrectionTicketRows(dir, {
        session: `codex-s-${String(idx)}`,
        ticket: `cs/${String(idx)}`,
        index: idx + 1,
        provider: "codex",
        model: "gpt-6.2-sol",
        implLines: 50 + idx * 10,
        changedLines: 50 + idx * 10,
        reviewerRuns: [
          { outcome: "committed", commits: idx === 4 ? [revSha, MISSING_COMMIT_SHA] : [revSha] },
        ],
      }),
    );
  }
  for (const [idx, size] of [10, 20, 30, 40, 50].entries()) {
    const revSha = commitLines(dir, `src/m-rev-${String(idx)}.txt`, size, `m rev ${String(idx)}`);
    rows.push(
      ...buildCorrectionTicketRows(dir, {
        session: `codex-m-${String(idx)}`,
        ticket: `cm/${String(idx)}`,
        index: 20 + idx,
        provider: "codex",
        model: "gpt-6.2-sol",
        implLines: 200 + idx * 20,
        changedLines: 200 + idx * 20,
        reviewerRuns: [{ outcome: "committed", commits: [revSha] }],
      }),
    );
  }
  for (let idx = 0; idx < 2; idx += 1) {
    rows.push(
      ...buildCorrectionTicketRows(dir, {
        session: `codex-l-${String(idx)}`,
        ticket: `cl/${String(idx)}`,
        index: 40 + idx,
        provider: "codex",
        model: "gpt-6.2-sol",
        implLines: 600 + idx * 50,
        changedLines: 600 + idx * 50,
        reviewerRuns: [{ outcome: "no-commits", commits: [] }],
      }),
    );
  }
  return rows;
}

function setupBucketAndProviderRepo(): string {
  const dir = initRepo("isengard-bucket-prov-");
  writeConfig(dir, {
    sandbox: "bwrap",
    check: ["npm test"],
    providers: [{ name: "claude-code" }, { name: "codex" }],
  });
  git(dir, "checkout", "-q", "-b", "history-branch");
  const rows = seedCodexBucketRows(dir);
  for (let idx = 0; idx < 5; idx += 1) {
    const revSha = commitLines(dir, `src/cc-rev-${String(idx)}.txt`, 5 + idx, `cc ${String(idx)}`);
    rows.push(
      ...buildCorrectionTicketRows(dir, {
        session: `cc-m-${String(idx)}`,
        ticket: `cc/${String(idx)}`,
        index: 60 + idx,
        provider: "claude-code",
        model: "opus",
        implLines: 210 + idx * 25,
        changedLines: 210 + idx * 25,
        reviewerRuns:
          idx < 4
            ? [{ outcome: "committed", commits: [revSha] }]
            : [{ outcome: "no-commits", commits: [] }],
      }),
    );
  }
  git(dir, "checkout", "-q", "main");
  writeTicketFile(dir, "f", "01-small", { title: "Small", size: "small (~70 lines)" });
  writeTicketFile(dir, "f", "02-medium", { title: "Medium", size: "medium (~250 lines)" });
  writeTicketFile(dir, "f", "03-large", { title: "Large", size: "large (~700 lines)" });
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "bucket tickets");
  writeRunsJsonl(dir, rows);
  return dir;
}

describe("reviewer correction size: sparse buckets, model fallback, and per-provider JSON", () => {
  it("keeps sparse bucket size null, uses model-wide fallback when rate falls back, and emits per-provider JSON", () => {
    const dir = setupBucketAndProviderRepo();
    const overview = JSON.parse(runCliTickets(dir, ["--json"])) as TicketsOverview;

    const smallCodex = requireDefined(
      new Map(
        Object.entries(requireDefined(findTicket(overview, "f/01").estimatesByProvider, "f/01")),
      ).get("codex"),
      "f/01 codex",
    );
    expect(smallCodex.reworkRate).toBe(1);
    expect(Object.hasOwn(smallCodex, "reviewerCorrectionSize")).toBe(true);
    expect(smallCodex.reviewerCorrectionSize).toBeNull();

    const medByProv = new Map(
      Object.entries(requireDefined(findTicket(overview, "f/02").estimatesByProvider, "f/02")),
    );
    const medCodex = requireDefined(medByProv.get("codex"), "f/02 codex");
    const medClaude = requireDefined(medByProv.get("claude-code"), "f/02 claude-code");
    expect(medCodex.reworkRate).toBe(1);
    expect(medCodex.reviewerCorrectionSize).toBe(30);
    expect(medClaude.reworkRate).toBeCloseTo(4 / 5, 10);
    expect(Object.hasOwn(medClaude, "reviewerCorrectionSize")).toBe(true);
    expect(medClaude.reviewerCorrectionSize).toBeNull();

    // Large bucket (<5 reviewed) falls back to model-wide: 10/12 reworked, 9 complete [2,4,6,8,10,20,30,40,50] -> median 10.
    const largeCodex = requireDefined(
      new Map(
        Object.entries(requireDefined(findTicket(overview, "f/03").estimatesByProvider, "f/03")),
      ).get("codex"),
      "f/03 codex",
    );
    expect(largeCodex.reworkRate).toBeCloseTo(10 / 12, 10);
    expect(largeCodex.reviewerCorrectionSize).toBe(10);
  });
});

describe("reviewer correction size: Git spy deduplication", () => {
  it("deduplicates commit lookups in one numstat batch across tickets, providers, and legacy backfill", () => {
    const dir = initRepo("isengard-dedup-spy-");
    writeConfig(dir, {
      sandbox: "bwrap",
      check: ["npm test"],
      providers: [{ name: "claude-code" }, { name: "codex" }],
    });
    git(dir, "checkout", "-q", "-b", "history-branch");
    const revShas = [2, 8, 12, 16, 100].map((n, i) =>
      commitLines(dir, `src/shared-rev-${String(i)}.txt`, n, `rev ${String(n)}`),
    );
    const rows: object[] = [];
    for (const [idx, revSha] of revShas.entries()) {
      rows.push(
        ...buildCorrectionTicketRows(dir, {
          session: `cc-${String(idx)}`,
          ticket: `h/${String(idx)}`,
          index: idx + 1,
          provider: "claude-code",
          model: "opus",
          implLines: 150 + idx * 40,
          reviewerRuns: [{ outcome: "committed", commits: [revSha] }],
        }),
        ...buildCorrectionTicketRows(dir, {
          session: `cx-${String(idx)}`,
          ticket: `c/${String(idx)}`,
          index: 20 + idx,
          provider: "codex",
          model: "gpt-6.2-sol",
          implLines: 160 + idx * 40,
          reviewerRuns: [{ outcome: "committed", commits: [revSha] }],
        }),
      );
    }
    git(dir, "checkout", "-q", "main");
    writeTicketFile(dir, "f", "01-a", { title: "A", size: "medium (~250 lines)" });
    writeTicketFile(dir, "f", "02-b", { title: "B", size: "medium (~350 lines)" });
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "tickets");
    writeRunsJsonl(dir, rows);

    const gitLog = join(makeTempDir("isengard-dedup-log-"), "git.log");
    const spyEnv = { PATH: `${makeGitSpyBin(gitLog)}${delimiter}${process.env.PATH ?? ""}` };
    const overview = JSON.parse(runCliTickets(dir, ["--json"], spyEnv)) as TicketsOverview;

    const numstatCalls = readFileSync(gitLog, "utf8")
      .split("\n")
      .filter((line) => line.includes("--numstat"));
    expect(numstatCalls).toHaveLength(1);
    const args = requireDefined(numstatCalls.at(0), "numstat line").split(/\s+/);
    for (const sha of revShas) {
      expect(args.filter((token) => token === sha)).toHaveLength(1);
    }
    expect(findTicket(overview, "f/01").estimate?.reviewerCorrectionSize).toBe(12);
    expect(findTicket(overview, "f/02").estimate?.reviewerCorrectionSize).toBe(12);
  });
});

describe("reviewer correction size: post-lookup measurement failure recovery", () => {
  it("keeps other corrections and legacy backfill curve when a resolved reviewer-only commit fails during measurement", () => {
    const dir = initRepo("isengard-bad-tree-");
    writeConfig(dir, {
      sandbox: "bwrap",
      check: ["npm test"],
      providers: [{ name: "claude-code" }],
    });
    git(dir, "checkout", "-q", "-b", "history-branch");
    const goodRevShas = [2, 8, 12, 16, 100].map((n, i) =>
      commitLines(dir, `src/good-rev-${String(i)}.txt`, n, `good rev ${String(n)}`),
    );
    const rows: object[] = goodRevShas.flatMap((revSha, idx) =>
      buildCorrectionTicketRows(dir, {
        session: `ok-${String(idx)}`,
        ticket: `h/${String(idx)}`,
        index: idx + 1,
        implLines: 60 + idx * 90,
        reviewerRuns: [{ outcome: "committed", commits: [revSha] }],
      }),
    );
    rows.push(
      ...buildCorrectionTicketRows(dir, {
        session: "acc-1",
        ticket: "h/06",
        index: 7,
        implLines: 610,
        reviewerRuns: [{ outcome: "no-commits", commits: [] }],
      }),
      ...buildCorrectionTicketRows(dir, {
        session: "acc-2",
        ticket: "h/07",
        index: 8,
        implLines: 700,
        reviewerRuns: [{ outcome: "no-commits", commits: [] }],
      }),
    );
    const badRevSha = commitLines(dir, "src/bad-rev.txt", 42, "bad rev");
    git(dir, "checkout", "-q", "history-branch~1");
    rows.push(
      ...buildCorrectionTicketRows(dir, {
        session: "bad-rev",
        ticket: "h/05",
        index: 6,
        implLines: 520,
        reviewerRuns: [{ outcome: "committed", commits: [badRevSha] }],
      }),
    );
    git(dir, "checkout", "-q", "main");
    writeTicketFile(dir, "f", "01-ready", { title: "Ready", size: "medium (~300 lines)" });
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "ticket");
    removeCommitTreeObject(dir, badRevSha);
    expect(git(dir, "cat-file", "-t", badRevSha)).toBe("commit");
    writeRunsJsonl(dir, rows);

    const overview = JSON.parse(runCliTickets(dir, ["--json"])) as TicketsOverview;
    const est = requireDefined(findTicket(overview, "f/01").estimate, "f/01 estimate");
    expect(est.method).toBe("curve");
    expect(est.sampleSize).toBe(8);
    expect(est.failureRate).toBe(0);
    expect(est.reworkRate).toBeCloseTo(6 / 8, 10);
    expect(est.reviewerCorrectionSize).toBe(12);
  });
});
