import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeHostSessionPath } from "@ai-hero/sandcastle";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listChat } from "../src/adapters/chat.ts";
import { CHAT_LIST_SCHEMA_VERSION, type ChatList } from "../src/core/chat.ts";
import { holdClaim } from "./hold-claim.ts";

const cli = join(import.meta.dirname, "../src/cli.ts");
const FIXTURES = join(import.meta.dirname, "fixtures", "chat");

let root: string;
let project: string;
let home: string;
let bin: string;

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

function writeFakeProgram(dir: string, name: string): void {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, name);
  writeFileSync(file, "#!/bin/sh\nexit 0\n");
  chmodSync(file, 0o755);
}

function writeClaudeSession(sessionId: string): void {
  const projectsDir = join(home, ".claude", "projects");
  const file = claudeHostSessionPath(realpathSync(project), sessionId, projectsDir);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, '{"type":"system"}\n');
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
  writeFileSync(file, `${prev}${JSON.stringify({ schemaVersion: 10, kind: "run", ...record })}\n`);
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
    env: { ...process.env, HOME: home, PATH: pathEnv, ISENGARD_HOME: join(home, ".isengard") },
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
  root = mkdtempSync(join(tmpdir(), "isengard-chat-"));
  project = join(root, "project");
  home = join(root, "home");
  bin = join(root, "bin");
  mkdirSync(project, { recursive: true });
  mkdirSync(home, { recursive: true });
  writeFakeProgram(bin, "claude");
});

afterEach(() => {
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

  it("reports missing id, gone file, other provider, Antigravity not yet supported, and missing program on PATH", () => {
    seedReasonRuns();

    const withClaude = runCli(["chat", "feat/01", "--list", "--json"]);
    expect(withClaude.status).toBe(0);
    const list1 = JSON.parse(withClaude.stdout) as ChatList;
    expect(list1.conversations.map((c) => c.canOpen)).toEqual([true, false, false, false, false]);
    expect(list1.conversations.at(0)?.reason).toBeNull();
    expect(list1.conversations.at(1)?.reason).toMatch(/antigravity.*not supported yet/i);
    expect(list1.conversations.at(2)?.reason).toContain("codex");
    expect(list1.conversations.at(3)?.reason).toMatch(/not found|gone/i);
    expect(list1.conversations.at(4)?.reason).toContain("conversation id");

    const emptyBin = join(root, "empty-bin");
    mkdirSync(emptyBin, { recursive: true });
    const withoutClaude = runCli(["chat", "feat/01", "--list", "--json"], emptyBin);
    expect(withoutClaude.status).toBe(0);
    const list2 = JSON.parse(withoutClaude.stdout) as ChatList;
    expect(list2.conversations.at(0)?.canOpen).toBe(false);
    expect(list2.conversations.at(0)?.reason).toContain("claude");
    expect(list2.conversations.at(0)?.reason).toContain("PATH");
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

describe("isengard chat: stub without --list, flags, and project models", () => {
  it("says opening a chat comes later without --list and validates bad flag combinations", () => {
    writeTicket("feat", "01-a.md");
    const later = runCli(["chat", "feat/01"]);
    expect(later.status).toBe(1);
    expect(later.stderr).toMatch(/not implemented|comes later|later/i);

    const badJson = runCli(["chat", "feat/01", "--json"]);
    expect(badJson.status).toBe(2);
    expect(badJson.stderr).toContain("Usage: isengard chat");

    const badCombo = runCli(["chat", "feat/01", "--list", "--role", "implementer"]);
    expect(badCombo.status).toBe(2);

    const bothSelectors = runCli([
      "chat",
      "feat/01",
      "--role",
      "implementer",
      "--conversation",
      "x",
    ]);
    expect(bothSelectors.status).toBe(2);

    expect(runCli(["chat", "feat/01", "feat/01", "--list"]).status).toBe(2);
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
