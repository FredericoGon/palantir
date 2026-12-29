import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { constants as osConstants, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { claudeHostSessionPath } from "@ai-hero/sandcastle";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listChat, openChat } from "../src/adapters/chat.ts";
import type { Terminal } from "../src/choice.ts";
import {
  ANTIGRAVITY_INITIAL_PROMPT,
  CHAT_LIST_SCHEMA_VERSION,
  FOLLOW_UP_CHAT_NOTE,
  type ChatList,
} from "../src/core/chat.ts";
import { PACKAGE_CACHE_PATH } from "../src/core/package-cache.ts";
import { holdClaim } from "./hold-claim.ts";

const cli = join(import.meta.dirname, "../src/cli.ts");
const FIXTURES = join(import.meta.dirname, "fixtures", "chat");

let root: string;
let project: string;
let home: string;
let isengardDir: string;
let bin: string;
let callRecord: string;
let agyCallRecord: string;
let savedHome: string | undefined;
let savedIsengardHome: string | undefined;

function writeTicket(feature: string, file: string, title = "A ticket"): void {
  const dir = join(project, ".scratch", feature, "issues");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, file),
    `# ${title}\n\n**Blocked by:** None\n\n**Status:** ready-for-agent\n`,
  );
}

function writeSpec(feature: string): void {
  const dir = join(project, ".scratch", feature);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "spec.md"), `# Spec: ${feature}\n\n**Status:** planned\n`);
}

interface ClaudeInvocation {
  readonly cwd: string;
  readonly args: readonly string[];
}

function writeRecordingClaude(dir: string, recordFile: string): void {
  mkdirSync(dir, { recursive: true });
  const helper = join(dir, "record-claude.mjs");
  writeFileSync(
    helper,
    [
      'import { writeFileSync } from "node:fs";',
      `writeFileSync(${JSON.stringify(recordFile)}, JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2) }));`,
      "process.exit(Number(process.env.FAKE_CLAUDE_EXIT ?? 0));",
      "",
    ].join("\n"),
  );
  const file = join(dir, "claude");
  writeFileSync(
    file,
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(helper)} "$@"\n`,
  );
  chmodSync(file, 0o755);
}

interface AgyInvocation {
  readonly cwd: string;
  readonly args: readonly string[];
  readonly home: string | undefined;
  readonly dbus: string | undefined;
  readonly xdg: string | undefined;
}

function writeRecordingAgy(dir: string, recordFile: string): void {
  mkdirSync(dir, { recursive: true });
  const helper = join(dir, "record-agy.mjs");
  writeFileSync(
    helper,
    [
      'import { writeFileSync } from "node:fs";',
      `writeFileSync(${JSON.stringify(recordFile)}, JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2), home: process.env.HOME, dbus: process.env.DBUS_SESSION_BUS_ADDRESS, xdg: process.env.XDG_RUNTIME_DIR }));`,
      "process.exit(Number(process.env.FAKE_AGY_EXIT ?? 0));",
      "",
    ].join("\n"),
  );
  const file = join(dir, "agy");
  writeFileSync(
    file,
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(helper)} "$@"\n`,
  );
  chmodSync(file, 0o755);
}

function readAgyInvocation(): AgyInvocation {
  return JSON.parse(readFileSync(agyCallRecord, "utf8")) as AgyInvocation;
}

function readClaudeInvocation(): ClaudeInvocation {
  return JSON.parse(readFileSync(callRecord, "utf8")) as ClaudeInvocation;
}

function fakeTerminal(answers: string[] = []): {
  readonly printed: string[];
  readonly asked: string[];
  readonly terminal: Terminal;
} {
  const printed: string[] = [];
  const asked: string[] = [];
  const queue = [...answers];
  const terminal: Terminal = {
    print: (line) => {
      printed.push(line);
    },
    ask: (prompt) => {
      asked.push(prompt);
      const next = queue.shift();
      if (next === undefined) {
        return Promise.reject(new Error(`Unexpected prompt: ${prompt}`));
      }
      return Promise.resolve(next);
    },
  };
  return { printed, asked, terminal };
}

function chatEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    HOME: home,
    PATH: bin,
    ISENGARD_HOME: isengardDir,
    ...extra,
  };
}

function writeClaudeSession(sessionId: string): void {
  const projectsDir = join(home, ".claude", "projects");
  const file = claudeHostSessionPath(realpathSync(project), sessionId, projectsDir);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, '{"type":"system"}\n');
}

function agySourcePath(sessionId: string): string {
  return join(isengardDir, "sessions", "antigravity", `${sessionId}.db`);
}

function agyDeveloperPath(sessionId: string): string {
  return join(home, ".gemini", "antigravity-cli", "conversations", `${sessionId}.db`);
}

function writeAgySession(sessionId: string, content: Buffer | string = "sqlite-db-bytes"): string {
  const file = agySourcePath(sessionId);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, content);
  return file;
}

function appendRun(record: Record<string, unknown>): void {
  const dir = join(project, ".isengard");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "runs.jsonl");
  const prev = (() => {
    try {
      return readFileSync(file, "utf8");
    } catch {
      return "";
    }
  })();
  writeFileSync(file, `${prev}${JSON.stringify({ schemaVersion: 11, kind: "run", ...record })}\n`);
}

function copyLog(fixtureName: string, destName: string): void {
  const dir = join(project, ".sandcastle", "logs");
  mkdirSync(dir, { recursive: true });
  copyFileSync(join(FIXTURES, fixtureName), join(dir, destName));
}

function runCli(
  args: string[],
  pathEnv = bin,
): { status: number | null; stdout: string; stderr: string } {
  const res = spawnSync(process.execPath, [cli, ...args], {
    cwd: project,
    env: { ...process.env, HOME: home, PATH: pathEnv, ISENGARD_HOME: isengardDir },
    encoding: "utf8",
  });
  return { status: res.status, stdout: res.stdout, stderr: res.stderr };
}

function snapshotTree(dir: string): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  const walk = (current: string, prefix: string): void => {
    for (const entry of readdirSync(current).sort()) {
      const full = join(current, entry);
      const rel = prefix ? `${prefix}/${entry}` : entry;
      if (statSync(full).isDirectory()) walk(full, rel);
      else out.set(rel, readFileSync(full));
    }
  };
  walk(dir, "");
  return out;
}

function seedSharedAndFailedRuns(): void {
  writeTicket("services", "01-weather.md");
  writeClaudeSession("sess-shared");
  writeClaudeSession("sess-rev");
  const base = {
    project: "project",
    ticket: "services/01",
    ticketPath: ".scratch/services/issues/01-weather.md",
    branch: "sandcastle/services/01-weather",
    provider: "claude-code",
  };
  appendRun({
    ...base,
    role: "implementer",
    model: "opus",
    startedAt: "2026-12-09T21:32:56.121Z",
    endedAt: "2026-12-09T21:33:10.643Z",
    outcome: "asked",
    agentSession: "sess-shared",
  });
  appendRun({
    ...base,
    role: "implementer",
    model: "opus",
    startedAt: "2026-12-09T21:33:43.708Z",
    endedAt: "2026-12-09T21:34:02.442Z",
    outcome: "committed",
    agentSession: "sess-shared",
  });
  appendRun({
    ...base,
    role: "reviewer",
    model: "sonnet",
    startedAt: "2026-12-10T00:29:33.500Z",
    endedAt: "2026-12-10T00:30:00.000Z",
    outcome: "failed",
    agentSession: "sess-rev",
  });
  copyLog("two-attempts.log", "sandcastle-services-01-weather-implementer-services-01.log");
  copyLog(
    "two-attempts-retro.log",
    "sandcastle-services-01-weather-implementer-services-01-retro.log",
  );
  copyLog("no-size.log", "sandcastle-services-01-weather-reviewer-services-01.log");
}

function seedReasonRuns(): void {
  writeTicket("feat", "01-a.md");
  writeClaudeSession("sess-present");
  writeAgySession("sess-agy");
  const runs = [
    {
      role: "implementer",
      provider: "claude-code",
      model: "opus",
      startedAt: "2026-12-09T10:00:00.000Z",
      endedAt: "2026-12-09T10:01:00.000Z",
      outcome: "failed",
    },
    {
      role: "implementer",
      provider: "claude-code",
      model: "opus",
      startedAt: "2026-12-09T11:00:00.000Z",
      endedAt: "2026-12-09T11:01:00.000Z",
      outcome: "committed",
      agentSession: "sess-gone",
    },
    {
      role: "implementer",
      provider: "codex",
      model: "o3",
      startedAt: "2026-12-09T12:00:00.000Z",
      endedAt: "2026-12-09T12:01:00.000Z",
      outcome: "committed",
      agentSession: "sess-codex",
    },
    {
      role: "implementer",
      provider: "antigravity",
      model: "claude-sonnet-5-5-medium",
      startedAt: "2026-12-09T13:00:00.000Z",
      endedAt: "2026-12-09T13:01:00.000Z",
      outcome: "committed",
      agentSession: "sess-agy",
    },
    {
      role: "reviewer",
      provider: "claude-code",
      model: "sonnet",
      startedAt: "2026-12-09T14:00:00.000Z",
      endedAt: "2026-12-09T14:01:00.000Z",
      outcome: "committed",
      agentSession: "sess-present",
    },
  ];
  for (const r of runs) appendRun({ ticket: "feat/01", ...r });
}

function writeMultiProviderConfig(): void {
  mkdirSync(join(project, ".isengard"), { recursive: true });
  writeFileSync(
    join(project, ".isengard", "config.json"),
    JSON.stringify({
      sandbox: "bwrap",
      providers: [
        {
          name: "claude-code",
          agents: { implementer: { model: "claude-opus-4-6" }, reviewer: { model: "sonnet" } },
        },
        {
          name: "antigravity",
          agents: {
            implementer: { model: "claude-sonnet-5-5-medium" },
            reviewer: { model: "claude-opus-5-5-medium" },
          },
        },
      ],
    }),
  );
}

beforeEach(() => {
  savedHome = process.env.HOME;
  savedIsengardHome = process.env.ISENGARD_HOME;
  root = mkdtempSync(join(tmpdir(), "isengard-chat-"));
  project = join(root, "project");
  home = join(root, "home");
  isengardDir = join(root, "isengard-home");
  bin = join(root, "bin");
  callRecord = join(root, "claude-call.json");
  agyCallRecord = join(root, "agy-call.json");
  mkdirSync(project, { recursive: true });
  mkdirSync(home, { recursive: true });
  mkdirSync(isengardDir, { recursive: true });
  process.env.HOME = home;
  process.env.ISENGARD_HOME = isengardDir;
  writeRecordingClaude(bin, callRecord);
  writeRecordingAgy(bin, agyCallRecord);
});

afterEach(() => {
  if (savedHome === undefined) delete process.env.HOME;
  else process.env.HOME = savedHome;
  if (savedIsengardHome === undefined) delete process.env.ISENGARD_HOME;
  else process.env.ISENGARD_HOME = savedIsengardHome;
  rmSync(root, { recursive: true, force: true });
});

describe("isengard chat --list: ordering, deduplication, and sizes", () => {
  it("lists committed and failed runs newest first, deduplicates shared conversations, and reads real log sizes", () => {
    seedSharedAndFailedRuns();

    const res = runCli(["chat", "services/1", "--list", "--json"]);
    expect(res.status).toBe(0);
    const parsed = JSON.parse(res.stdout) as ChatList;
    expect(parsed.schemaVersion).toBe(CHAT_LIST_SCHEMA_VERSION);
    expect(parsed.ticket).toBe("services/01");
    expect(parsed.working).toBe(false);
    expect(parsed.conversations).toHaveLength(2);
    expect(parsed.conversations.at(0)).toMatchObject({
      id: "sess-rev",
      role: "reviewer",
      provider: "claude-code",
      model: "sonnet",
      outcome: "failed",
      size: null,
      canOpen: true,
      reason: null,
      continuesEarlierChat: false,
      models: ["sonnet", "opus", "haiku"],
    });
    expect(parsed.conversations.at(1)).toMatchObject({
      id: "sess-shared",
      role: "implementer",
      provider: "claude-code",
      model: "opus",
      outcome: "committed",
      size: 26_000,
      canOpen: true,
      reason: null,
      continuesEarlierChat: false,
      models: ["opus", "sonnet", "haiku"],
    });

    const textRes = runCli(["chat", "services/01", "--list"]);
    expect(textRes.status).toBe(0);
    expect(textRes.stdout).toContain("reviewer");
    expect(textRes.stdout).toContain("size unknown");
    expect(textRes.stdout).toContain("implementer");
    expect(textRes.stdout).toContain("about 26,000 tokens");
  });

  it("matches each older attempt to its own window in a multi-attempt log", () => {
    writeTicket("services", "01-weather.md");
    writeClaudeSession("sess-old");
    writeClaudeSession("sess-new");
    appendRun({
      ticket: "services/01",
      role: "implementer",
      provider: "claude-code",
      model: "opus",
      startedAt: "2026-12-09T21:32:56.121Z",
      endedAt: "2026-12-09T21:33:10.643Z",
      outcome: "failed",
      agentSession: "sess-old",
    });
    appendRun({
      ticket: "services/01",
      role: "implementer",
      provider: "claude-code",
      model: "opus",
      startedAt: "2026-12-09T21:33:43.708Z",
      endedAt: "2026-12-09T21:34:02.442Z",
      outcome: "committed",
      agentSession: "sess-new",
    });
    copyLog("two-attempts.log", "sandcastle-services-01-weather-implementer-services-01.log");
    copyLog(
      "two-attempts-retro.log",
      "sandcastle-services-01-weather-implementer-services-01-retro.log",
    );

    const res = runCli(["chat", "services/01", "--list", "--json"]);
    expect(res.status).toBe(0);
    const parsed = JSON.parse(res.stdout) as ChatList;
    expect(parsed.conversations.map((c) => [c.id, c.size])).toEqual([
      ["sess-new", 26_000],
      ["sess-old", 22_000],
    ]);
  });
});

describe("isengard chat --list: plans and reasons", () => {
  it("lists plan runs for <feature>/plan", () => {
    writeSpec("services");
    writeClaudeSession("sess-plan");
    appendRun({
      project: "project",
      ticket: "services/plan",
      ticketPath: ".scratch/services/spec.md",
      branch: "sandcastle/services/plan",
      role: "planner",
      provider: "claude-code",
      model: "opus",
      startedAt: "2026-12-09T21:33:11.190Z",
      endedAt: "2026-12-09T21:33:26.585Z",
      outcome: "committed",
      agentSession: "sess-plan",
    });
    copyLog("one-attempt.log", "sandcastle-services-plan-planner-services-plan.log");

    const res = runCli(["chat", "services/plan", "--list", "--json"]);
    expect(res.status).toBe(0);
    const parsed = JSON.parse(res.stdout) as ChatList;
    expect(parsed.ticket).toBe("services/plan");
    expect(parsed.conversations).toHaveLength(1);
    expect(parsed.conversations.at(0)?.role).toBe("planner");
    expect(parsed.conversations.at(0)?.size).toBe(22_000);
    expect(parsed.conversations.at(0)?.canOpen).toBe(true);
  });

  it("reports missing id, gone file, other provider, and missing program on PATH for Claude Code and Antigravity", () => {
    seedReasonRuns();

    const withPrograms = runCli(["chat", "feat/01", "--list", "--json"]);
    expect(withPrograms.status).toBe(0);
    const list1 = JSON.parse(withPrograms.stdout) as ChatList;
    expect(list1.conversations.map((c) => c.canOpen)).toEqual([true, true, false, false, false]);
    const reasons1 = list1.conversations.map((c) => c.reason);
    expect(reasons1.at(0)).toBeNull();
    expect(reasons1.at(1)).toBeNull();
    expect(list1.conversations.map((c) => c.continuesEarlierChat)).toEqual([
      false,
      false,
      false,
      false,
      false,
    ]);
    expect(reasons1.at(2)).toContain("codex");
    expect(reasons1.at(3)).toMatch(/not found|gone/i);
    expect(reasons1.at(4)).toContain("conversation id");

    const emptyBin = join(root, "empty-bin");
    mkdirSync(emptyBin, { recursive: true });
    const withoutPrograms = runCli(["chat", "feat/01", "--list", "--json"], emptyBin);
    expect(withoutPrograms.status).toBe(0);
    const list2 = JSON.parse(withoutPrograms.stdout) as ChatList;
    expect(list2.conversations.slice(0, 2).map((c) => c.canOpen)).toEqual([false, false]);
    const reasons2 = list2.conversations.map((c) => c.reason);
    expect(reasons2.at(0)).toContain("claude");
    expect(reasons2.at(0)).toContain("PATH");
    expect(reasons2.at(1)).toContain("agy");
    expect(reasons2.at(1)).toContain("PATH");
  });
});

describe("isengard chat --list: unknown ticket, empty runs, and claims", () => {
  it("gives clear messages for unknown tickets/plans and tickets/plans without runs", () => {
    const unknown = runCli(["chat", "missing/01", "--list"]);
    expect(unknown.status).toBe(1);
    expect(unknown.stderr).toContain("missing/01");

    const unknownPlan = runCli(["chat", "missing/plan", "--list"]);
    expect(unknownPlan.status).toBe(1);
    expect(unknownPlan.stderr).toContain("missing/plan");

    writeTicket("feat", "01-empty.md");
    const emptyText = runCli(["chat", "feat/01", "--list"]);
    expect(emptyText.status).toBe(0);
    expect(emptyText.stdout).toContain("feat/01");
    expect(emptyText.stdout).toMatch(/no finished runs|no runs/i);

    const emptyJson = runCli(["chat", "feat/01", "--list", "--json"]);
    expect(emptyJson.status).toBe(0);
    expect(JSON.parse(emptyJson.stdout)).toEqual({
      schemaVersion: CHAT_LIST_SCHEMA_VERSION,
      ticket: "feat/01",
      working: false,
      conversations: [],
    });

    writeSpec("feat");
    const emptyPlan = runCli(["chat", "feat/plan", "--list", "--json"]);
    expect(emptyPlan.status).toBe(0);
    expect((JSON.parse(emptyPlan.stdout) as ChatList).conversations).toEqual([]);
  });

  it("changes no files and works while a live claim is held with working true", () => {
    writeTicket("feat", "01-a.md");
    writeClaudeSession("sess-1");
    appendRun({
      ticket: "feat/01",
      role: "implementer",
      provider: "claude-code",
      model: "opus",
      startedAt: "2026-12-09T21:33:11.190Z",
      endedAt: "2026-12-09T21:33:26.585Z",
      outcome: "committed",
      agentSession: "sess-1",
    });
    holdClaim(project, "run");

    const before = snapshotTree(project);
    const res = runCli(["chat", "feat/01", "--list", "--json"]);
    const after = snapshotTree(project);

    expect(res.status).toBe(0);
    expect((JSON.parse(res.stdout) as ChatList).working).toBe(true);
    expect([...after.keys()]).toEqual([...before.keys()]);
    for (const [key, bytes] of before) {
      expect(after.get(key)).toEqual(bytes);
    }
  });
});

describe("isengard chat: no terminal, flags, and project models", () => {
  it("refuses without a terminal, points to --list, starts nothing, and validates bad flag combinations", () => {
    seedSharedAndFailedRuns();
    const noTty = runCli(["chat", "services/01"]);
    expect(noTty.status).toBe(1);
    expect(noTty.stderr).toContain("--list");
    expect(existsSync(callRecord)).toBe(false);

    const noTtyRole = runCli(["chat", "services/01", "--role", "implementer"]);
    expect(noTtyRole.status).toBe(1);
    expect(noTtyRole.stderr).toContain("--list");
    expect(existsSync(callRecord)).toBe(false);

    const badJson = runCli(["chat", "services/01", "--json"]);
    expect(badJson.status).toBe(2);
    expect(badJson.stderr).toContain("Usage: isengard chat");

    const badCombo = runCli(["chat", "services/01", "--list", "--role", "implementer"]);
    expect(badCombo.status).toBe(2);

    const bothSelectors = runCli([
      "chat",
      "services/01",
      "--role",
      "implementer",
      "--conversation",
      "x",
    ]);
    expect(bothSelectors.status).toBe(2);

    expect(runCli(["chat", "services/01", "services/01", "--list"]).status).toBe(2);
    expect(runCli(["chat", "../feat/plan", "--list"]).status).toBe(2);
    expect(runCli(["chat", "a/b/01", "--list"]).status).toBe(2);
  });

  it("builds models starting with the run's model, then project role models, without duplicates", async () => {
    writeTicket("feat", "01-a.md");
    writeMultiProviderConfig();
    appendRun({
      ticket: "feat/01",
      role: "implementer",
      provider: "claude-code",
      model: "claude-opus-4-6",
      startedAt: "2026-12-09T10:00:00.000Z",
      endedAt: "2026-12-09T10:01:00.000Z",
      outcome: "committed",
      agentSession: "s-cc",
    });
    appendRun({
      ticket: "feat/01",
      role: "implementer",
      provider: "antigravity",
      model: "claude-sonnet-5-5-medium",
      startedAt: "2026-12-09T11:00:00.000Z",
      endedAt: "2026-12-09T11:01:00.000Z",
      outcome: "committed",
      agentSession: "s-ag",
    });

    const list = await listChat({ cwd: project, ticket: "feat/01", pathEnv: bin });
    expect(list.conversations.at(0)?.models).toEqual([
      "claude-sonnet-5-5-medium",
      "claude-opus-5-5-medium",
    ]);
    expect(list.conversations.at(1)?.models).toEqual([
      "claude-opus-4-6",
      "sonnet",
      "opus",
      "haiku",
    ]);
  });
});

function seedOlderAndGoneImplementerRuns(): void {
  writeTicket("feat", "01-a.md");
  writeClaudeSession("sess-old");
  appendRun({
    ticket: "feat/01",
    role: "implementer",
    provider: "claude-code",
    model: "opus",
    startedAt: "2026-12-09T10:00:00.000Z",
    endedAt: "2026-12-09T10:01:00.000Z",
    outcome: "committed",
    agentSession: "sess-old",
  });
  appendRun({
    ticket: "feat/01",
    role: "implementer",
    provider: "claude-code",
    model: "opus",
    startedAt: "2026-12-09T12:00:00.000Z",
    endedAt: "2026-12-09T12:01:00.000Z",
    outcome: "committed",
    agentSession: "sess-gone",
  });
}

function seedTwoOpenableImplementerRuns(): void {
  writeTicket("feat", "01-a.md");
  writeClaudeSession("sess-older");
  writeClaudeSession("sess-latest");
  appendRun({
    ticket: "feat/01",
    role: "implementer",
    provider: "claude-code",
    model: "opus",
    startedAt: "2026-12-09T10:00:00.000Z",
    endedAt: "2026-12-09T10:01:00.000Z",
    outcome: "committed",
    agentSession: "sess-older",
  });
  appendRun({
    ticket: "feat/01",
    role: "implementer",
    provider: "claude-code",
    model: "sonnet",
    startedAt: "2026-12-09T12:00:00.000Z",
    endedAt: "2026-12-09T12:01:00.000Z",
    outcome: "committed",
    agentSession: "sess-latest",
  });
}

function seedTwoTicketRuns(): void {
  writeTicket("feat", "01-a.md");
  writeTicket("feat", "02-b.md");
  writeClaudeSession("sess-1");
  writeClaudeSession("sess-2");
  appendRun({
    ticket: "feat/01",
    role: "implementer",
    provider: "claude-code",
    model: "opus",
    startedAt: "2026-12-09T10:00:00.000Z",
    endedAt: "2026-12-09T10:01:00.000Z",
    outcome: "committed",
    agentSession: "sess-1",
  });
  appendRun({
    ticket: "feat/02",
    role: "implementer",
    provider: "claude-code",
    model: "opus",
    startedAt: "2026-12-09T11:00:00.000Z",
    endedAt: "2026-12-09T11:01:00.000Z",
    outcome: "committed",
    agentSession: "sess-2",
  });
}

describe("openChat: Claude Code arguments and folder", () => {
  it("opens a follow-up chat without using the project's package cache", async () => {
    seedSharedAndFailedRuns();
    writeFileSync(
      join(project, ".isengard", "config.json"),
      JSON.stringify({ sandbox: "bwrap", packageCache: true, check: ["true"] }),
    );
    const { printed, terminal } = fakeTerminal();
    const code = await openChat({
      cwd: project,
      ticket: "services/01",
      role: "implementer",
      terminal,
      pathEnv: bin,
      env: chatEnv(),
    });
    expect(code).toBe(0);
    expect(existsSync(join(project, PACKAGE_CACHE_PATH))).toBe(false);
    expect(printed.join("\n")).not.toContain("package cache");
  });

  it("passes the complete read-only and note arguments to claude in the project's main folder", async () => {
    seedSharedAndFailedRuns();
    const { printed, asked, terminal } = fakeTerminal();

    const code = await openChat({
      cwd: project,
      ticket: "services/01",
      role: "implementer",
      terminal,
      pathEnv: bin,
      env: chatEnv(),
    });

    expect(code).toBe(0);
    expect(asked).toEqual([]);
    const banner = printed.join("\n");
    expect(banner).toContain("implementer");
    expect(banner).toContain("opus");
    expect(banner).toContain("about 26,000 tokens");

    const call = readClaudeInvocation();
    expect(call.cwd).toBe(realpathSync(project));
    expect(call.args).toEqual([
      "--resume",
      "sess-shared",
      "--fork-session",
      "--model",
      "opus",
      "--tools",
      "Read,Grep,Glob",
      "--strict-mcp-config",
      "--disallowedTools",
      "mcp__*",
      "--append-system-prompt",
      FOLLOW_UP_CHAT_NOTE,
      "--system-prompt-snapshot",
      "off",
    ]);
  });
});

describe("openChat: picking from the list, --conversation, and --model", () => {
  it("shows a numbered list even with one conversation, picks from it, and applies --model", async () => {
    writeTicket("feat", "01-one.md");
    writeClaudeSession("sess-only");
    appendRun({
      ticket: "feat/01",
      role: "implementer",
      provider: "claude-code",
      model: "opus",
      startedAt: "2026-12-09T21:33:11.190Z",
      endedAt: "2026-12-09T21:33:26.585Z",
      outcome: "committed",
      agentSession: "sess-only",
    });
    const { printed, asked, terminal } = fakeTerminal(["1"]);

    const code = await openChat({
      cwd: project,
      ticket: "feat/01",
      model: "haiku",
      terminal,
      pathEnv: bin,
      env: chatEnv(),
    });

    expect(code).toBe(0);
    expect(asked).toHaveLength(1);
    expect(printed.join("\n")).toContain("1. implementer");
    expect(printed.join("\n")).toContain("haiku");
    const call = readClaudeInvocation();
    expect(call.args).toContain("sess-only");
    expect(call.args).toContain("haiku");
    expect(call.args).not.toContain("opus");
  });

  it("opens the exact conversation for --conversation with --model", async () => {
    seedSharedAndFailedRuns();
    const { terminal } = fakeTerminal();

    await openChat({
      cwd: project,
      ticket: "services/01",
      conversation: "sess-rev",
      model: "haiku",
      terminal,
      pathEnv: bin,
      env: chatEnv(),
    });
    expect(readClaudeInvocation().args.slice(0, 5)).toEqual([
      "--resume",
      "sess-rev",
      "--fork-session",
      "--model",
      "haiku",
    ]);
  });

  it("opens that role's latest conversation for --role when several exist", async () => {
    seedTwoOpenableImplementerRuns();

    await openChat({
      cwd: project,
      ticket: "feat/01",
      role: "implementer",
      terminal: fakeTerminal().terminal,
      pathEnv: bin,
      env: chatEnv(),
    });
    expect(readClaudeInvocation().args.slice(0, 5)).toEqual([
      "--resume",
      "sess-latest",
      "--fork-session",
      "--model",
      "sonnet",
    ]);
  });
});

describe("openChat: unopenable conversations and wrong ids", () => {
  it("refuses picking an unopenable conversation, and --role/--conversation report its reason without fallback", async () => {
    seedOlderAndGoneImplementerRuns();

    const { printed, terminal } = fakeTerminal(["1", "2"]);
    await openChat({ cwd: project, ticket: "feat/01", terminal, pathEnv: bin, env: chatEnv() });
    expect(printed.join("\n")).toMatch(/cannot be opened.*not found/i);
    expect(readClaudeInvocation().args.slice(0, 2)).toEqual(["--resume", "sess-old"]);

    await expect(
      openChat({
        cwd: project,
        ticket: "feat/01",
        role: "implementer",
        terminal: fakeTerminal().terminal,
        pathEnv: bin,
        env: chatEnv(),
      }),
    ).rejects.toThrow(/not found/);

    await expect(
      openChat({
        cwd: project,
        ticket: "feat/01",
        conversation: "sess-gone",
        terminal: fakeTerminal().terminal,
        pathEnv: bin,
        env: chatEnv(),
      }),
    ).rejects.toThrow(/not found/);
  });

  it("prints reasons and refuses without asking when no conversation can be opened", async () => {
    writeTicket("feat", "01-a.md");
    appendRun({
      ticket: "feat/01",
      role: "implementer",
      provider: "claude-code",
      model: "opus",
      startedAt: "2026-12-09T10:00:00.000Z",
      endedAt: "2026-12-09T10:01:00.000Z",
      outcome: "committed",
      agentSession: "sess-missing",
    });
    const { printed, asked, terminal } = fakeTerminal();

    await expect(
      openChat({ cwd: project, ticket: "feat/01", terminal, pathEnv: bin, env: chatEnv() }),
    ).rejects.toThrow(/can be opened/i);
    expect(asked).toEqual([]);
    expect(printed.join("\n")).toContain("not found");
    expect(existsSync(callRecord)).toBe(false);
  });

  it("refuses --conversation for an id belonging to another ticket and refuses without a terminal", async () => {
    seedTwoTicketRuns();

    await expect(
      openChat({
        cwd: project,
        ticket: "feat/01",
        conversation: "sess-2",
        terminal: fakeTerminal().terminal,
        pathEnv: bin,
        env: chatEnv(),
      }),
    ).rejects.toThrow(/feat\/01/);
    expect(existsSync(callRecord)).toBe(false);

    await expect(
      openChat({
        cwd: project,
        ticket: "feat/01",
        role: "implementer",
        terminal: undefined,
        pathEnv: bin,
        env: chatEnv(),
      }),
    ).rejects.toThrow(/--list/);
    expect(existsSync(callRecord)).toBe(false);
  });
});

describe("openChat: exit code and byte-for-byte preservation under a claim", () => {
  it("exits with claude's exit code and leaves claim, live status, records and original conversation unchanged", async () => {
    seedSharedAndFailedRuns();
    holdClaim(project, "run");
    writeFileSync(
      join(project, ".isengard", "status.json"),
      JSON.stringify({ schemaVersion: 2, state: "running", updatedAt: "2026-12-10T00:00:00.000Z" }),
    );
    const beforeProject = snapshotTree(project);
    const beforeHome = snapshotTree(home);

    const code = await openChat({
      cwd: project,
      ticket: "services/01",
      role: "implementer",
      terminal: fakeTerminal().terminal,
      pathEnv: bin,
      env: chatEnv({ FAKE_CLAUDE_EXIT: "7" }),
    });

    expect(code).toBe(7);
    const afterProject = snapshotTree(project);
    const afterHome = snapshotTree(home);
    expect([...afterProject.keys()]).toEqual([...beforeProject.keys()]);
    for (const [key, bytes] of beforeProject) expect(afterProject.get(key)).toEqual(bytes);
    expect([...afterHome.keys()]).toEqual([...beforeHome.keys()]);
    for (const [key, bytes] of beforeHome) expect(afterHome.get(key)).toEqual(bytes);
  });
});

describe("openChat: Ctrl-C handling", () => {
  it("cancels cleanly on Ctrl-C at the picker without starting claude", async () => {
    seedSharedAndFailedRuns();
    const listenersBefore = process.listenerCount("SIGINT");
    let closed = false;
    const terminal: Terminal = {
      print: () => undefined,
      ask: () =>
        new Promise<string>((_resolve, reject) => {
          queueMicrotask(() => {
            process.emit("SIGINT");
            reject(new Error("closed"));
          });
        }),
      close: () => {
        closed = true;
      },
    };

    const code = await openChat({
      cwd: project,
      ticket: "services/01",
      terminal,
      pathEnv: bin,
      env: chatEnv(),
    });

    expect(code).toBe(128 + osConstants.signals.SIGINT);
    expect(closed).toBe(true);
    expect(existsSync(callRecord)).toBe(false);
    expect(process.listenerCount("SIGINT")).toBe(listenersBefore);
  });

  it("ignores parent SIGINT while claude runs and returns claude's exit code", async () => {
    seedSharedAndFailedRuns();
    const listenersBefore = process.listenerCount("SIGINT");
    let listenersDuringChild = -1;
    const terminal: Terminal = {
      print: () => {
        queueMicrotask(() => {
          listenersDuringChild = process.listenerCount("SIGINT");
          process.emit("SIGINT");
        });
      },
      ask: () => Promise.reject(new Error("Unexpected prompt")),
    };
    const code = await openChat({
      cwd: project,
      ticket: "services/01",
      role: "implementer",
      terminal,
      pathEnv: bin,
      env: chatEnv({ FAKE_CLAUDE_EXIT: "3" }),
    });
    expect(listenersDuringChild).toBe(listenersBefore + 1);
    expect(code).toBe(3);
    expect(process.listenerCount("SIGINT")).toBe(listenersBefore);
  });
});

function seedAntigravityRun(sessionId = "agy-conv-1", content?: Buffer): Buffer {
  const bytes = content ?? Buffer.from([0x53, 0x51, 0x4c, 0x69, 0x74, 0x65, 0x00, 0x01, 0x02]);
  writeTicket("services", "01-weather.md");
  writeMultiProviderConfig();
  writeAgySession(sessionId, bytes);
  appendRun({
    project: "project",
    ticket: "services/01",
    ticketPath: ".scratch/services/issues/01-weather.md",
    branch: "sandcastle/services/01-weather",
    role: "implementer",
    provider: "antigravity",
    model: "claude-sonnet-5-5-medium",
    startedAt: "2026-12-09T21:33:11.190Z",
    endedAt: "2026-12-09T21:33:26.585Z",
    outcome: "committed",
    agentSession: sessionId,
  });
  copyLog("one-attempt.log", "sandcastle-services-01-weather-implementer-services-01.log");
  return bytes;
}

describe("openChat: Antigravity copy, arguments, home, and continuation", () => {
  it("copies to the developer home, passes all read-only deny rules and note, and uses the developer home", async () => {
    const originalBytes = seedAntigravityRun("agy-first");
    const devCopy = agyDeveloperPath("agy-first");
    const { printed, terminal } = fakeTerminal();

    const code = await openChat({
      cwd: project,
      ticket: "services/01",
      role: "implementer",
      terminal,
      pathEnv: bin,
      env: chatEnv({
        DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
        XDG_RUNTIME_DIR: "/run/user/1000",
        FAKE_AGY_EXIT: "4",
      }),
    });

    expect(code).toBe(4);
    expect(readFileSync(devCopy)).toEqual(originalBytes);
    expect(readFileSync(agySourcePath("agy-first"))).toEqual(originalBytes);
    expect(readdirSync(join(devCopy, ".."))).toEqual(["agy-first.db"]);

    const call = readAgyInvocation();
    expect(call.cwd).toBe(realpathSync(project));
    expect(call.home).toBe(home);
    expect(call.home).not.toContain(isengardDir);
    expect(call.dbus).toBe("unix:path=/run/user/1000/bus");
    expect(call.xdg).toBe("/run/user/1000");
    expect(call.args).toEqual([
      "--conversation",
      "agy-first",
      "--model",
      "claude-sonnet-5-5-medium",
      "--settings",
      '{"permissions":{"deny":["write_file(*)","command(*)","mcp(*)","execute_url(*)"]}}',
      "--prompt-interactive",
      ANTIGRAVITY_INITIAL_PROMPT,
    ]);
    expect(call.args).not.toContain("--mode");

    const banner = printed.join("\n");
    expect(banner).toContain("implementer");
    expect(banner).toContain("claude-sonnet-5-5-medium");
    expect(banner).toContain("about 22,000 tokens");
    expect(banner).toMatch(/sent.*opens/i);
  });
});

describe("openChat: Antigravity continuation and byte preservation", () => {
  it("keeps the existing copy on a second chat, omits the note, reports continuesEarlierChat, and preserves original bytes", async () => {
    const originalBytes = seedAntigravityRun("agy-second");
    const devCopy = agyDeveloperPath("agy-second");
    holdClaim(project, "run");
    const beforeProject = snapshotTree(project);

    const beforeList = JSON.parse(
      runCli(["chat", "services/01", "--list", "--json"]).stdout,
    ) as ChatList;
    expect(beforeList.conversations.at(0)?.canOpen).toBe(true);
    expect(beforeList.conversations.at(0)?.continuesEarlierChat).toBe(false);

    await openChat({
      cwd: project,
      ticket: "services/01",
      conversation: "agy-second",
      terminal: fakeTerminal().terminal,
      pathEnv: bin,
      env: chatEnv(),
    });
    const evolvedBytes = Buffer.from("developer-follow-up-chat-turn-2");
    writeFileSync(devCopy, evolvedBytes);

    const afterList = JSON.parse(
      runCli(["chat", "services/01", "--list", "--json"]).stdout,
    ) as ChatList;
    expect(afterList.conversations.at(0)?.continuesEarlierChat).toBe(true);

    const { printed, terminal } = fakeTerminal();
    let copyCalled = false;
    await openChat({
      cwd: project,
      ticket: "services/01",
      role: "implementer",
      model: "claude-opus-5-5-medium",
      terminal,
      pathEnv: bin,
      env: chatEnv(),
      copyFile: () => {
        copyCalled = true;
      },
    });

    expect(copyCalled).toBe(false);
    expect(readFileSync(devCopy)).toEqual(evolvedBytes);
    expect(readFileSync(agySourcePath("agy-second"))).toEqual(originalBytes);
    expect(printed.join("\n")).toMatch(/continues earlier chat/i);
    expect(printed.join("\n")).not.toMatch(/sent.*opens/i);

    const call = readAgyInvocation();
    expect(call.args).toEqual([
      "--conversation",
      "agy-second",
      "--model",
      "claude-opus-5-5-medium",
      "--settings",
      '{"permissions":{"deny":["write_file(*)","command(*)","mcp(*)","execute_url(*)"]}}',
    ]);
    expect(call.args).not.toContain("--prompt-interactive");

    const afterProject = snapshotTree(project);
    expect([...afterProject.keys()]).toEqual([...beforeProject.keys()]);
    for (const [key, bytes] of beforeProject) expect(afterProject.get(key)).toEqual(bytes);
  });
});

describe("openChat: Antigravity copy failure and concurrent creation", () => {
  it("leaves no file behind and starts nothing when the copy fails halfway", async () => {
    const originalBytes = seedAntigravityRun("agy-fail");
    const devCopy = agyDeveloperPath("agy-fail");
    const convDir = join(devCopy, "..");

    await expect(
      openChat({
        cwd: project,
        ticket: "services/01",
        role: "implementer",
        terminal: fakeTerminal().terminal,
        pathEnv: bin,
        env: chatEnv(),
        copyFile: (_from, to) => {
          writeFileSync(to, "half-written");
          throw new Error("simulated disk full");
        },
      }),
    ).rejects.toThrow(/simulated disk full/);

    expect(existsSync(devCopy)).toBe(false);
    expect(existsSync(convDir) ? readdirSync(convDir) : []).toEqual([]);
    expect(existsSync(agyCallRecord)).toBe(false);
    expect(readFileSync(agySourcePath("agy-fail"))).toEqual(originalBytes);
  });

  it("never overwrites a file created concurrently during copy, and continues it without the note", async () => {
    seedAntigravityRun("agy-race");
    const devCopy = agyDeveloperPath("agy-race");
    const concurrentBytes = Buffer.from("created-by-other-process");
    const { printed, terminal } = fakeTerminal();

    await openChat({
      cwd: project,
      ticket: "services/01",
      role: "implementer",
      terminal,
      pathEnv: bin,
      env: chatEnv(),
      copyFile: (_from, to) => {
        writeFileSync(to, "temp-copy");
        writeFileSync(devCopy, concurrentBytes);
      },
    });

    expect(readFileSync(devCopy)).toEqual(concurrentBytes);
    expect(readdirSync(join(devCopy, ".."))).toEqual(["agy-race.db"]);
    expect(printed.join("\n")).toMatch(/continues earlier chat/i);
    expect(readAgyInvocation().args).not.toContain("--prompt-interactive");
  });

  it("opens Antigravity via the numbered picker", async () => {
    seedAntigravityRun("agy-pick");
    const { printed, asked, terminal } = fakeTerminal(["1"]);

    const code = await openChat({
      cwd: project,
      ticket: "services/01",
      terminal,
      pathEnv: bin,
      env: chatEnv(),
    });

    expect(code).toBe(0);
    expect(asked).toHaveLength(1);
    expect(printed.join("\n")).toContain("1. implementer");
    expect(readAgyInvocation().args.slice(0, 2)).toEqual(["--conversation", "agy-pick"]);
  });
});

function noSandboxSessionLines(worktreeDir: string, sessionId: string): string {
  return [
    JSON.stringify({
      type: "user",
      cwd: worktreeDir,
      sessionId,
      message: { role: "user", content: "Implement the ticket" },
    }),
    JSON.stringify({
      type: "assistant",
      cwd: worktreeDir,
      sessionId,
      message: { role: "assistant", content: "Implemented" },
    }),
    JSON.stringify({
      type: "file-history-snapshot",
      snapshot: { trackedFileBackups: {} },
    }),
    "",
  ].join("\n");
}

function seedNoSandboxClaudeRun(
  sessionId: string,
  targetHome: string,
): {
  readonly worktreeDir: string;
  readonly originalPath: string;
  readonly mainPath: string;
  readonly originalBytes: Buffer;
} {
  writeTicket("feat", "01-nosandbox.md");
  const realProject = realpathSync(project);
  // Worktree path need not exist on disk: the worktree may already be gone.
  const worktreeDir = join(realProject, ".sandcastle", "worktrees", "sandcastle-feat-01-nosandbox");
  const projectsDir = join(targetHome, ".claude", "projects");
  const originalPath = claudeHostSessionPath(worktreeDir, sessionId, projectsDir);
  const mainPath = claudeHostSessionPath(realProject, sessionId, projectsDir);
  mkdirSync(dirname(originalPath), { recursive: true });
  writeFileSync(originalPath, noSandboxSessionLines(worktreeDir, sessionId), "utf8");
  appendRun({
    project: "project",
    ticket: "feat/01",
    ticketPath: ".scratch/feat/issues/01-nosandbox.md",
    branch: "sandcastle/feat/01-nosandbox",
    role: "implementer",
    provider: "claude-code",
    model: "opus",
    startedAt: "2026-12-09T21:33:11.190Z",
    endedAt: "2026-12-09T21:33:26.585Z",
    outcome: "committed",
    agentSession: sessionId,
  });
  return {
    worktreeDir,
    originalPath,
    mainPath,
    originalBytes: readFileSync(originalPath),
  };
}

function parseJsonlRecords(file: string): Record<string, unknown>[] {
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe("no-sandbox Claude Code sessions: listing and opening", () => {
  it("lists a no-sandbox session as openable without creating any file, honouring homeDir", async () => {
    const customHome = join(root, "custom-home");
    mkdirSync(customHome, { recursive: true });
    const { mainPath } = seedNoSandboxClaudeRun("sess-ns-list", customHome);
    const before = snapshotTree(customHome);

    const list = await listChat({
      cwd: project,
      ticket: "feat/01",
      pathEnv: bin,
      homeDir: customHome,
    });

    expect(list.conversations).toHaveLength(1);
    expect(list.conversations.at(0)).toMatchObject({
      id: "sess-ns-list",
      canOpen: true,
      reason: null,
    });
    expect(existsSync(mainPath)).toBe(false);
    const after = snapshotTree(customHome);
    expect([...after.keys()]).toEqual([...before.keys()]);
    for (const [key, bytes] of before) expect(after.get(key)).toEqual(bytes);
    expect(existsSync(join(home, ".claude"))).toBe(false);
  });

  it("opens a no-sandbox session by copying under the main folder with rewritten cwd and untouched original", async () => {
    const customHome = join(root, "custom-home-open");
    mkdirSync(customHome, { recursive: true });
    const { originalPath, mainPath, originalBytes } = seedNoSandboxClaudeRun(
      "sess-ns-open",
      customHome,
    );

    const code = await openChat({
      cwd: project,
      ticket: "feat/01",
      role: "implementer",
      terminal: fakeTerminal().terminal,
      pathEnv: bin,
      homeDir: customHome,
    });

    expect(code).toBe(0);
    const realProject = realpathSync(project);
    const call = readClaudeInvocation();
    expect(call.cwd).toBe(realProject);
    expect(call.args.slice(0, 3)).toEqual(["--resume", "sess-ns-open", "--fork-session"]);

    expect(existsSync(mainPath)).toBe(true);
    expect(readdirSync(dirname(mainPath))).toEqual(["sess-ns-open.jsonl"]);
    const copiedEntries = parseJsonlRecords(mainPath);
    expect(copiedEntries).toHaveLength(3);
    expect(copiedEntries.at(0)?.cwd).toBe(realProject);
    expect(copiedEntries.at(1)?.cwd).toBe(realProject);
    expect(copiedEntries.at(2)).toEqual({
      type: "file-history-snapshot",
      snapshot: { trackedFileBackups: {} },
    });
    expect(readFileSync(originalPath)).toEqual(originalBytes);
    expect(existsSync(join(home, ".claude"))).toBe(false);
  });
});

describe("no-sandbox Claude Code sessions: refresh on growth", () => {
  it("refreshes the copy when opening again after the original grew, and skips rewriting while unchanged", async () => {
    const customHome = join(root, "custom-home-grow");
    mkdirSync(customHome, { recursive: true });
    const { worktreeDir, originalPath, mainPath } = seedNoSandboxClaudeRun(
      "sess-ns-grow",
      customHome,
    );

    const openOnce = (): Promise<number> =>
      openChat({
        cwd: project,
        ticket: "feat/01",
        role: "implementer",
        terminal: fakeTerminal().terminal,
        pathEnv: bin,
        homeDir: customHome,
      });

    expect(await openOnce()).toBe(0);
    expect(parseJsonlRecords(mainPath)).toHaveLength(3);
    const firstCopyMtime = statSync(mainPath, { bigint: true }).mtimeNs;

    // Opening again before the original changes leaves the copy untouched.
    expect(await openOnce()).toBe(0);
    expect(statSync(mainPath, { bigint: true }).mtimeNs).toBe(firstCopyMtime);

    const continuedEntry = JSON.stringify({
      type: "assistant",
      cwd: worktreeDir,
      sessionId: "sess-ns-grow",
      message: { role: "assistant", content: "Continued after answered Question" },
    });
    writeFileSync(originalPath, `${readFileSync(originalPath, "utf8")}${continuedEntry}\n`, "utf8");
    const later = new Date(Math.max(Date.now(), statSync(mainPath).mtimeMs) + 2_000);
    utimesSync(originalPath, later, later);
    const grownBytes = readFileSync(originalPath);

    expect(await openOnce()).toBe(0);
    expect(readdirSync(dirname(mainPath))).toEqual(["sess-ns-grow.jsonl"]);

    const refreshedEntries = parseJsonlRecords(mainPath);
    expect(refreshedEntries).toHaveLength(4);
    expect(refreshedEntries.at(3)).toEqual({
      type: "assistant",
      cwd: realpathSync(project),
      sessionId: "sess-ns-grow",
      message: { role: "assistant", content: "Continued after answered Question" },
    });
    expect(readFileSync(originalPath)).toEqual(grownBytes);
  });
});

describe("no-sandbox Claude Code sessions: missing and invalid ids", () => {
  it("reports missing sessions and refuses session ids containing path separators", async () => {
    const customHome = join(root, "custom-home-bad");
    const projectsDir = join(customHome, ".claude", "projects");
    const mainDir = dirname(
      claudeHostSessionPath(realpathSync(project), "placeholder", projectsDir),
    );
    mkdirSync(join(projectsDir, "other-dir"), { recursive: true });
    writeFileSync(join(projectsDir, "other-dir", "escaped.jsonl"), '{"type":"system"}\n');
    mkdirSync(join(mainDir, "sub"), { recursive: true });
    writeFileSync(join(mainDir, "sub", "nested.jsonl"), '{"type":"system"}\n');
    writeTicket("feat", "01-bad.md");

    const badIds = ["sess-nowhere", "../other-dir/escaped", "sub/nested", "sub\\nested", ".."];
    for (const [index, badId] of badIds.entries()) {
      appendRun({
        ticket: "feat/01",
        role: "implementer",
        provider: "claude-code",
        model: "opus",
        startedAt: `2026-12-09T1${String(index)}:00:00.000Z`,
        endedAt: `2026-12-09T1${String(index)}:01:00.000Z`,
        outcome: "committed",
        agentSession: badId,
      });
    }

    const list = await listChat({
      cwd: project,
      ticket: "feat/01",
      pathEnv: bin,
      homeDir: customHome,
    });
    expect(list.conversations.every((c) => !c.canOpen)).toBe(true);
    expect(list.conversations.every((c) => c.reason !== null && /not found/i.test(c.reason))).toBe(
      true,
    );

    for (const badId of ["sess-nowhere", "../other-dir/escaped", "sub/nested"]) {
      await expect(
        openChat({
          cwd: project,
          ticket: "feat/01",
          conversation: badId,
          terminal: fakeTerminal().terminal,
          pathEnv: bin,
          homeDir: customHome,
        }),
      ).rejects.toThrow(/not found/i);
    }
    expect(existsSync(callRecord)).toBe(false);
  });
});
