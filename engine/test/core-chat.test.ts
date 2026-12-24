import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CHAT_LIST_SCHEMA_VERSION,
  cannotOpenReason,
  conversationSize,
  formatChatList,
  modelChoices,
  nextRoleRunStartMs,
  parseContextWindowLine,
  selectConversations,
  type ChatConversation,
  type ChatList,
  type ChatRunRecord,
} from "../src/core/chat.ts";

const FIXTURES = join(import.meta.dirname, "fixtures", "chat");
const readFixture = (name: string): string => readFileSync(join(FIXTURES, name), "utf8");

function makeRun(overrides: Partial<ChatRunRecord>): ChatRunRecord {
  return {
    ticket: "feat/01",
    role: "implementer",
    provider: "claude-code",
    model: "opus",
    startedAt: "2026-12-09T21:32:56.121Z",
    endedAt: "2026-12-09T21:33:10.643Z",
    outcome: "committed",
    agentSession: "sess-1",
    branch: "sandcastle/feat/01-thing",
    ...overrides,
  };
}

describe("selectConversations", () => {
  it("keeps only the ticket's runs, newest first, whatever their outcome", () => {
    const runs: ChatRunRecord[] = [
      makeRun({
        role: "implementer",
        outcome: "failed",
        startedAt: "2026-12-09T10:00:00.000Z",
        agentSession: "s-old",
      }),
      makeRun({
        ticket: "other/01",
        startedAt: "2026-12-09T11:00:00.000Z",
        agentSession: "s-other",
      }),
      makeRun({
        role: "implementer",
        outcome: "committed",
        startedAt: "2026-12-09T12:00:00.000Z",
        agentSession: "s-impl",
      }),
      makeRun({
        role: "reviewer",
        outcome: "no-commits",
        startedAt: "2026-12-09T13:00:00.000Z",
        agentSession: "s-rev",
      }),
    ];
    const picked = selectConversations(runs, "feat/01");
    expect(picked.map((r) => [r.role, r.outcome, r.agentSession])).toEqual([
      ["reviewer", "no-commits", "s-rev"],
      ["implementer", "committed", "s-impl"],
      ["implementer", "failed", "s-old"],
    ]);
  });

  it("shows runs that share a conversation once, as the latest of them, while keeping separate null-id runs", () => {
    const runs: ChatRunRecord[] = [
      makeRun({
        outcome: "asked",
        startedAt: "2026-12-09T10:00:00.000Z",
        agentSession: "shared",
      }),
      makeRun({
        outcome: "failed",
        startedAt: "2026-12-09T11:00:00.000Z",
        agentSession: null,
      }),
      makeRun({
        outcome: "committed",
        startedAt: "2026-12-09T12:00:00.000Z",
        agentSession: "shared",
      }),
      makeRun({
        outcome: "failed",
        startedAt: "2026-12-09T13:00:00.000Z",
        agentSession: null,
      }),
    ];
    const picked = selectConversations(runs, "feat/01");
    expect(picked.map((r) => [r.startedAt, r.outcome, r.agentSession])).toEqual([
      ["2026-12-09T13:00:00.000Z", "failed", null],
      ["2026-12-09T12:00:00.000Z", "committed", "shared"],
      ["2026-12-09T11:00:00.000Z", "failed", null],
    ]);
  });
});

describe("parseContextWindowLine", () => {
  it("parses k, k with limit, M, and bare token counts", () => {
    expect(parseContextWindowLine("Context window: 173k")).toBe(173_000);
    expect(parseContextWindowLine("Context window: 173k / 200k")).toBe(173_000);
    expect(parseContextWindowLine("Context window: 1.5M")).toBe(1_500_000);
    expect(parseContextWindowLine("Context window: 500")).toBe(500);
    expect(parseContextWindowLine("Not a context window line")).toBeNull();
  });
});

describe("conversationSize with real scrubbed logs", () => {
  it("reads size from a one-attempt log", () => {
    const runLog = readFixture("one-attempt.log");
    const size = conversationSize({
      runLog,
      startedAt: "2026-12-09T21:33:11.190Z",
      nextRoleStartMs: Number.POSITIVE_INFINITY,
    });
    expect(size).toBe(22_000);
  });

  it("picks each attempt's own size in a multi-attempt log and prefers its retro log when present", () => {
    const runLog = readFixture("two-attempts.log");
    const retroLog = readFixture("two-attempts-retro.log");
    const first = makeRun({
      startedAt: "2026-12-09T21:32:56.121Z",
      agentSession: "a",
    });
    const second = makeRun({
      startedAt: "2026-12-09T21:33:43.708Z",
      agentSession: "b",
    });
    const nextAfterFirst = nextRoleRunStartMs([first, second], first);
    const nextAfterSecond = nextRoleRunStartMs([first, second], second);

    // First attempt had no retro (retro started after second run), so it reads attempt 1 (22k).
    expect(
      conversationSize({
        runLog,
        retroLog,
        startedAt: first.startedAt,
        nextRoleStartMs: nextAfterFirst,
      }),
    ).toBe(22_000);

    // Second attempt without retro reads attempt 2 (25k).
    expect(
      conversationSize({
        runLog,
        startedAt: second.startedAt,
        nextRoleStartMs: nextAfterSecond,
      }),
    ).toBe(25_000);

    // Second attempt with its retro log reads the retro's size (26k).
    expect(
      conversationSize({
        runLog,
        retroLog,
        startedAt: second.startedAt,
        nextRoleStartMs: nextAfterSecond,
      }),
    ).toBe(26_000);
  });

  it("returns null when the log has no Context window line", () => {
    const runLog = readFixture("no-size.log");
    expect(
      conversationSize({
        runLog,
        startedAt: "2026-12-10T00:29:33.500Z",
        nextRoleStartMs: Number.POSITIVE_INFINITY,
      }),
    ).toBeNull();
  });

  it("takes the last Context window line within the first matching attempt", () => {
    const log = [
      "--- Run started: 2026-12-09T10:00:01.000Z ---",
      "Context window: 10k",
      "Context window: 45k",
      "--- Run started: 2026-12-09T10:05:00.000Z ---",
      "Context window: 99k",
    ].join("\n");
    expect(
      conversationSize({
        runLog: log,
        startedAt: "2026-12-09T10:00:00.000Z",
        nextRoleStartMs: Date.parse("2026-12-09T11:00:00.000Z"),
      }),
    ).toBe(45_000);
  });
});

describe("cannotOpenReason", () => {
  it("returns null when claude-code conversation exists and program is on PATH", () => {
    expect(
      cannotOpenReason({
        id: "sess-1",
        provider: "claude-code",
        sessionExists: true,
        programOnPath: true,
      }),
    ).toBeNull();
  });

  it("reports each reason a conversation cannot be opened", () => {
    const noId = cannotOpenReason({
      id: null,
      provider: "claude-code",
      sessionExists: false,
      programOnPath: true,
    });
    expect(noId).toContain("conversation id");

    const otherProvider = cannotOpenReason({
      id: "sess-1",
      provider: "codex",
      sessionExists: true,
      programOnPath: true,
    });
    expect(otherProvider).toContain("codex");

    const agy = cannotOpenReason({
      id: "sess-1",
      provider: "antigravity",
      sessionExists: true,
      programOnPath: true,
    });
    expect(agy).toMatch(/antigravity/i);
    expect(agy).toMatch(/not supported yet/i);

    const gone = cannotOpenReason({
      id: "sess-1",
      provider: "claude-code",
      sessionExists: false,
      programOnPath: true,
    });
    expect(gone).toMatch(/not found|gone/i);

    const noProgram = cannotOpenReason({
      id: "sess-1",
      provider: "claude-code",
      sessionExists: true,
      programOnPath: false,
    });
    expect(noProgram).toContain("claude");
    expect(noProgram).toContain("PATH");
  });
});

describe("modelChoices", () => {
  it("puts the run's model first, then role models, then sonnet and haiku for claude-code, with no duplicates", () => {
    expect(modelChoices("opus", "claude-code", ["opus", "sonnet", "opus"])).toEqual([
      "opus",
      "sonnet",
      "haiku",
    ]);
    expect(modelChoices("sonnet", "claude-code", ["opus", "sonnet"])).toEqual([
      "sonnet",
      "opus",
      "haiku",
    ]);
    expect(modelChoices("claude-sonnet-4-5", "claude-code", ["opus", "sonnet"])).toEqual([
      "claude-sonnet-4-5",
      "opus",
      "sonnet",
      "haiku",
    ]);
  });

  it("does not append claude-code defaults for other providers", () => {
    expect(
      modelChoices("claude-sonnet-5-5-medium", "antigravity", [
        "claude-sonnet-5-5-medium",
        "claude-opus-5-5-medium",
      ]),
    ).toEqual(["claude-sonnet-5-5-medium", "claude-opus-5-5-medium"]);
  });
});

describe("formatChatList", () => {
  it("shows a clear message when a ticket has no runs", () => {
    const empty: ChatList = {
      schemaVersion: CHAT_LIST_SCHEMA_VERSION,
      ticket: "feat/01",
      working: false,
      conversations: [],
    };
    expect(formatChatList(empty)).toContain("feat/01");
    expect(formatChatList(empty)).toMatch(/no finished runs|no runs/i);
  });

  it("formats each conversation with role, time, outcome, provider, model, approximate size, and reason", () => {
    const convs: ChatConversation[] = [
      {
        id: "s-1",
        role: "implementer",
        provider: "claude-code",
        model: "opus",
        startedAt: "2026-12-09T21:33:43.708Z",
        endedAt: "2026-12-09T21:34:02.442Z",
        outcome: "committed",
        size: 173_000,
        canOpen: true,
        reason: null,
        continuesEarlierChat: false,
        models: ["opus", "sonnet", "haiku"],
      },
      {
        id: null,
        role: "reviewer",
        provider: "claude-code",
        model: "sonnet",
        startedAt: "2026-12-09T21:30:00.000Z",
        endedAt: "2026-12-09T21:31:00.000Z",
        outcome: "failed",
        size: null,
        canOpen: false,
        reason: "the run recorded no conversation id",
        continuesEarlierChat: false,
        models: ["sonnet", "opus", "haiku"],
      },
    ];
    const text = formatChatList({
      schemaVersion: CHAT_LIST_SCHEMA_VERSION,
      ticket: "feat/01",
      working: false,
      conversations: convs,
    });
    expect(text).toContain("implementer");
    expect(text).toContain("committed");
    expect(text).toContain("claude-code");
    expect(text).toContain("opus");
    expect(text).toContain("about 173,000 tokens");
    expect(text).toContain("reviewer");
    expect(text).toContain("failed");
    expect(text).toContain("size unknown");
    expect(text).toContain("the run recorded no conversation id");
  });
});
