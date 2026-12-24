import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ANTIGRAVITY_INITIAL_PROMPT,
  ANTIGRAVITY_READ_ONLY_SETTINGS,
  CHAT_LIST_SCHEMA_VERSION,
  FOLLOW_UP_CHAT_NOTE,
  antigravityChatArgs,
  cannotOpenReason,
  chatLaunchSpec,
  claudeCodeChatArgs,
  conversationSize,
  formatChatList,
  formatChatOpening,
  formatChatPicker,
  modelChoices,
  nextRoleRunStartMs,
  parseChatPick,
  parseContextWindowLine,
  resolveChatSelection,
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
  it("returns null when claude-code or antigravity conversation exists and program is on PATH", () => {
    expect(
      cannotOpenReason({
        id: "sess-1",
        provider: "claude-code",
        sessionExists: true,
        programOnPath: true,
      }),
    ).toBeNull();
    expect(
      cannotOpenReason({
        id: "sess-2",
        provider: "antigravity",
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

    const gone = cannotOpenReason({
      id: "sess-1",
      provider: "claude-code",
      sessionExists: false,
      programOnPath: true,
    });
    expect(gone).toMatch(/not found|gone/i);

    const agyGone = cannotOpenReason({
      id: "sess-1",
      provider: "antigravity",
      sessionExists: false,
      programOnPath: true,
    });
    expect(agyGone).toMatch(/not found|gone/i);

    const noProgram = cannotOpenReason({
      id: "sess-1",
      provider: "claude-code",
      sessionExists: true,
      programOnPath: false,
    });
    expect(noProgram).toContain("claude");
    expect(noProgram).toContain("PATH");

    const noAgy = cannotOpenReason({
      id: "sess-1",
      provider: "antigravity",
      sessionExists: true,
      programOnPath: false,
    });
    expect(noAgy).toContain("agy");
    expect(noAgy).toContain("PATH");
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

function makeConversation(overrides: Partial<ChatConversation> = {}): ChatConversation {
  return {
    id: "sess-1",
    role: "implementer",
    provider: "claude-code",
    model: "opus",
    startedAt: "2026-12-09T21:33:43.708Z",
    endedAt: "2026-12-09T21:34:02.442Z",
    outcome: "committed",
    size: 144_000,
    canOpen: true,
    reason: null,
    continuesEarlierChat: false,
    models: ["opus", "sonnet", "haiku"],
    ...overrides,
  };
}

describe("FOLLOW_UP_CHAT_NOTE and claudeCodeChatArgs", () => {
  it("writes the fixed note covering copy, read-only, and main folder freshness", () => {
    expect(FOLLOW_UP_CHAT_NOTE).toMatch(/over/i);
    expect(FOLLOW_UP_CHAT_NOTE).toMatch(/copy/i);
    expect(FOLLOW_UP_CHAT_NOTE).toMatch(/read/i);
    expect(FOLLOW_UP_CHAT_NOTE).toMatch(/main folder/i);
    expect(FOLLOW_UP_CHAT_NOTE).toMatch(/changed|differ/i);
  });

  it("builds the complete Claude Code arguments including both read-only and note flags", () => {
    const args = claudeCodeChatArgs({ id: "sess-42", model: "sonnet" });
    expect(args).toEqual([
      "--resume",
      "sess-42",
      "--fork-session",
      "--model",
      "sonnet",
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

  it("uses --model when given, otherwise the conversation's own model", () => {
    const conv = makeConversation({ id: "sess-9", model: "opus" });
    expect(chatLaunchSpec(conv)).toEqual({
      program: "claude",
      model: "opus",
      args: claudeCodeChatArgs({ id: "sess-9", model: "opus" }),
    });
    expect(chatLaunchSpec(conv, "haiku")).toEqual({
      program: "claude",
      model: "haiku",
      args: claudeCodeChatArgs({ id: "sess-9", model: "haiku" }),
    });
  });
});

describe("antigravityChatArgs and chatLaunchSpec", () => {
  it("builds complete Antigravity arguments with all deny rules and sends the note only on the first chat", () => {
    expect(ANTIGRAVITY_READ_ONLY_SETTINGS).toBe(
      '{"permissions":{"deny":["write_file(*)","command(*)","mcp(*)","execute_url(*)"]}}',
    );
    expect(ANTIGRAVITY_INITIAL_PROMPT).toContain(FOLLOW_UP_CHAT_NOTE);
    expect(ANTIGRAVITY_INITIAL_PROMPT).toMatch(/one.*line/i);

    const firstArgs = antigravityChatArgs({
      id: "conv-1",
      model: "claude-sonnet-5-5-medium",
      continuesEarlierChat: false,
    });
    expect(firstArgs).toEqual([
      "--conversation",
      "conv-1",
      "--model",
      "claude-sonnet-5-5-medium",
      "--settings",
      '{"permissions":{"deny":["write_file(*)","command(*)","mcp(*)","execute_url(*)"]}}',
      "--prompt-interactive",
      ANTIGRAVITY_INITIAL_PROMPT,
    ]);
    expect(firstArgs).not.toContain("--mode");

    const continuedArgs = antigravityChatArgs({
      id: "conv-1",
      model: "claude-sonnet-5-5-medium",
      continuesEarlierChat: true,
    });
    expect(continuedArgs).toEqual([
      "--conversation",
      "conv-1",
      "--model",
      "claude-sonnet-5-5-medium",
      "--settings",
      '{"permissions":{"deny":["write_file(*)","command(*)","mcp(*)","execute_url(*)"]}}',
    ]);
    expect(continuedArgs).not.toContain("--prompt-interactive");
    expect(continuedArgs).not.toContain("--mode");

    const agyConv = makeConversation({
      id: "conv-1",
      provider: "antigravity",
      model: "claude-sonnet-5-5-medium",
      continuesEarlierChat: false,
    });
    expect(chatLaunchSpec(agyConv, "gemini-4-carbon-high")).toEqual({
      program: "agy",
      model: "gemini-4-carbon-high",
      args: antigravityChatArgs({
        id: "conv-1",
        model: "gemini-4-carbon-high",
        continuesEarlierChat: false,
      }),
    });
  });
});

describe("chat picking, selection, and opening banner", () => {
  it("numbers every conversation and refuses picking an unopenable one with its reason", () => {
    const convs = [
      makeConversation({
        id: "sess-gone",
        role: "implementer",
        canOpen: false,
        reason: "the conversation file was not found on this computer",
      }),
      makeConversation({ id: "sess-ok", role: "reviewer", model: "sonnet", size: null }),
    ];
    const list: ChatList = {
      schemaVersion: CHAT_LIST_SCHEMA_VERSION,
      ticket: "feat/01",
      working: false,
      conversations: convs,
    };
    const picker = formatChatPicker(list);
    expect(picker).toContain("1. implementer");
    expect(picker).toContain("the conversation file was not found on this computer");
    expect(picker).toContain("2. reviewer");

    const blocked = parseChatPick("1", convs);
    expect(blocked.kind).toBe("invalid");
    if (blocked.kind === "invalid") {
      expect(blocked.message).toContain("not found");
    }
    expect(parseChatPick("2", convs)).toEqual({ kind: "pick", conversation: convs.at(1) });
    expect(parseChatPick("", convs).kind).toBe("invalid");
    expect(parseChatPick("9", convs).kind).toBe("invalid");
  });

  it("resolves --role to the latest run of that role without falling back, and checks --conversation", () => {
    const list: ChatList = {
      schemaVersion: CHAT_LIST_SCHEMA_VERSION,
      ticket: "feat/01",
      working: false,
      conversations: [
        makeConversation({
          id: "sess-new",
          role: "implementer",
          canOpen: false,
          reason: "the conversation file was not found on this computer",
        }),
        makeConversation({ id: "sess-old", role: "implementer", canOpen: true }),
      ],
    };
    expect(() => resolveChatSelection(list, { role: "implementer" })).toThrow(/not found/);
    expect(() => resolveChatSelection(list, { role: "merger" })).toThrow(/merger/);
    expect(resolveChatSelection(list, { conversation: "sess-old" }).id).toBe("sess-old");
    expect(() => resolveChatSelection(list, { conversation: "sess-new" })).toThrow(/not found/);
    expect(() => resolveChatSelection(list, { conversation: "other-ticket-id" })).toThrow(
      /feat\/01/,
    );
  });
});

describe("formatChatOpening and continued list display", () => {
  it("formats the opening banner for Claude Code and Antigravity (first and continued)", () => {
    const banner = formatChatOpening(
      makeConversation({ role: "reviewer", size: 144_000 }),
      "haiku",
    );
    expect(banner).toContain("reviewer");
    expect(banner).toMatch(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
    expect(banner).toContain("haiku");
    expect(banner).toContain("about 144,000 tokens");

    const agyFirst = formatChatOpening(
      makeConversation({
        role: "implementer",
        provider: "antigravity",
        model: "claude-sonnet-5-5-medium",
        size: 80_000,
        continuesEarlierChat: false,
      }),
      "claude-sonnet-5-5-medium",
    );
    expect(agyFirst).toContain("implementer");
    expect(agyFirst).toContain("about 80,000 tokens");
    expect(agyFirst).toMatch(/sent.*opens/i);
    expect(agyFirst).not.toMatch(/continues/i);

    const agyContinued = formatChatOpening(
      makeConversation({
        role: "implementer",
        provider: "antigravity",
        model: "claude-sonnet-5-5-medium",
        size: 80_000,
        continuesEarlierChat: true,
      }),
      "claude-opus-5-5-medium",
    );
    expect(agyContinued).toContain("claude-opus-5-5-medium");
    expect(agyContinued).toMatch(/continues earlier chat/i);
    expect(agyContinued).not.toMatch(/sent.*opens/i);
  });

  it("notes continues earlier chat in the text list and picker", () => {
    const list: ChatList = {
      schemaVersion: CHAT_LIST_SCHEMA_VERSION,
      ticket: "feat/01",
      working: false,
      conversations: [
        makeConversation({
          provider: "antigravity",
          model: "claude-sonnet-5-5-medium",
          continuesEarlierChat: true,
        }),
      ],
    };
    expect(formatChatList(list)).toContain("(continues earlier chat)");
    expect(formatChatPicker(list)).toContain("(continues earlier chat)");
  });
});
