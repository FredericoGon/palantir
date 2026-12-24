import { formatLocalDateTime } from "./quota.ts";

export const CHAT_LIST_SCHEMA_VERSION = 1;

/** Fixed instructions given to the agent at the start of every follow-up chat. */
export const FOLLOW_UP_CHAT_NOTE = [
  "This run is over, and a developer is asking you about it in a follow-up chat.",
  "This is a copy of the run's conversation: nothing said here reaches the ticket or Isengard's later runs.",
  "You are read-only here: you can read files, but you cannot edit or write files, run commands, or use connected services, whatever you remember being able to do during the run.",
  "You are now in the project's main folder, not the run's sandbox, so files may have changed since the run. Read them again before describing what is currently in them.",
].join(" ");

/** Read-only permission rules passed to `agy --settings` for one follow-up chat start. */
export const ANTIGRAVITY_READ_ONLY_SETTINGS = JSON.stringify({
  permissions: {
    deny: ["write_file(*)", "command(*)", "mcp(*)", "execute_url(*)"],
  },
});

/** First interactive message sent to `agy` on a new follow-up chat so it receives the note. */
export const ANTIGRAVITY_INITIAL_PROMPT = `${FOLLOW_UP_CHAT_NOTE} Reply in one short line to confirm you are ready for the developer's questions.`;

/** The fields of a run record that follow-up chat listing reads. */
export interface ChatRunRecord {
  readonly ticket: string;
  readonly role: string;
  readonly provider: string | null;
  readonly model: string | null;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly outcome: string;
  readonly agentSession: string | null;
  readonly branch?: string | undefined;
}

/** One entry in `isengard chat <ticket> --list --json`. */
export interface ChatConversation {
  readonly id: string | null;
  readonly role: string;
  readonly provider: string | null;
  readonly model: string | null;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly outcome: string;
  readonly size: number | null;
  readonly canOpen: boolean;
  readonly reason: string | null;
  readonly continuesEarlierChat: boolean;
  readonly models: readonly string[];
}

/** What `isengard chat <ticket> --list --json` outputs. */
export interface ChatList {
  readonly schemaVersion: typeof CHAT_LIST_SCHEMA_VERSION;
  readonly ticket: string;
  readonly working: boolean;
  readonly conversations: readonly ChatConversation[];
}

/** Host checks needed to decide whether a conversation can be opened. */
export interface ChatAvailability {
  readonly id: string | null;
  readonly provider: string | null;
  readonly sessionExists: boolean;
  readonly programOnPath: boolean;
}

/** One attempt section in a Sandcastle log file. */
export interface LogAttempt {
  readonly startedAtMs: number;
  readonly body: string;
}

const CLAUDE_CODE_DEFAULT_MODELS = ["sonnet", "haiku"] as const;
const RUN_STARTED_RE = /^--- Run started: ([^\r\n]+?) ---[ \t]*\r?$/gm;
const CONTEXT_WINDOW_RE = /^Context window:\s*(\d+(?:\.\d+)?)\s*([kKmM])?(?:\s*\/.*)?\s*$/;

/** The CLI program name for a provider that supports follow-up chats, or undefined for others. */
export function providerProgram(provider: string | null): string | undefined {
  if (provider === "claude-code") return "claude";
  if (provider === "antigravity") return "agy";
  return undefined;
}

function parseTimestampMs(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
}

/**
 * Selects the run records of `ticket`, newest first, whatever their outcome.
 * Records that share a non-null conversation id appear once, as the latest of them.
 */
export function selectConversations(
  records: readonly ChatRunRecord[],
  ticket: string,
): ChatRunRecord[] {
  const indexed = records
    .map((record, index) => ({ record, index }))
    .filter(({ record }) => record.ticket === ticket);
  indexed.sort((a, b) => {
    const byStart = parseTimestampMs(b.record.startedAt) - parseTimestampMs(a.record.startedAt);
    if (byStart !== 0) return byStart;
    const byEnd = parseTimestampMs(b.record.endedAt) - parseTimestampMs(a.record.endedAt);
    if (byEnd !== 0) return byEnd;
    return b.index - a.index;
  });
  const seen = new Set<string>();
  const selected: ChatRunRecord[] = [];
  for (const { record } of indexed) {
    if (record.agentSession !== null) {
      if (seen.has(record.agentSession)) continue;
      seen.add(record.agentSession);
    }
    selected.push(record);
  }
  return selected;
}

/** The start time (ms) of the next run of the same role on the same ticket, or `Infinity` when there is none. */
export function nextRoleRunStartMs(
  records: readonly ChatRunRecord[],
  record: ChatRunRecord,
): number {
  const startMs = Date.parse(record.startedAt);
  if (!Number.isFinite(startMs)) return Number.POSITIVE_INFINITY;
  let next = Number.POSITIVE_INFINITY;
  for (const candidate of records) {
    if (candidate.ticket !== record.ticket || candidate.role !== record.role) continue;
    const candidateMs = Date.parse(candidate.startedAt);
    if (Number.isFinite(candidateMs) && candidateMs > startMs && candidateMs < next) {
      next = candidateMs;
    }
  }
  return next;
}

/** Parses one `Context window:` line into a token count (`173k` -> `173000`), or null. */
export function parseContextWindowLine(line: string): number | null {
  const match = CONTEXT_WINDOW_RE.exec(line.trimEnd());
  if (!match) return null;
  const raw = Number(match.at(1));
  if (!Number.isFinite(raw)) return null;
  const unit = match.at(2)?.toLowerCase();
  if (unit === "k") return Math.round(raw * 1_000);
  if (unit === "m") return Math.round(raw * 1_000_000);
  return Math.round(raw);
}

/** Splits a Sandcastle log into its timestamped attempts. */
export function parseLogAttempts(logText: string): LogAttempt[] {
  const headers: { startedAtMs: number; bodyStart: number; headerStart: number }[] = [];
  for (const match of logText.matchAll(RUN_STARTED_RE)) {
    const ts = match.at(1)?.trim() ?? "";
    const startedAtMs = Date.parse(ts);
    if (!Number.isFinite(startedAtMs)) continue;
    headers.push({
      startedAtMs,
      headerStart: match.index,
      bodyStart: match.index + match[0].length,
    });
  }
  return headers.map((header, i) => {
    const next = headers.at(i + 1);
    const bodyEnd = next ? next.headerStart : logText.length;
    return { startedAtMs: header.startedAtMs, body: logText.slice(header.bodyStart, bodyEnd) };
  });
}

/** The token count from the last `Context window:` line in one attempt's body, or null. */
export function sizeFromAttempt(body: string): number | null {
  let size: number | null = null;
  for (const line of body.split("\n")) {
    const parsed = parseContextWindowLine(line);
    if (parsed !== null) size = parsed;
  }
  return size;
}

/**
 * The size from the first attempt in `logText` that starts at or after `recordStartMs`
 * and before `nextRoleStartMs`, or null when no matching attempt has a `Context window:` line.
 */
export function sizeFromLog(
  logText: string | undefined,
  recordStartMs: number,
  nextRoleStartMs: number,
): number | null {
  if (logText === undefined || !Number.isFinite(recordStartMs)) return null;
  const attempt = parseLogAttempts(logText).find(
    (entry) => entry.startedAtMs >= recordStartMs && entry.startedAtMs < nextRoleStartMs,
  );
  return attempt ? sizeFromAttempt(attempt.body) : null;
}

/**
 * Approximate conversation size for a run: prefers the retro log when a matching attempt
 * has a `Context window:` line, otherwise falls back to the run's log.
 */
export function conversationSize(params: {
  readonly runLog?: string | undefined;
  readonly retroLog?: string | undefined;
  readonly startedAt: string;
  readonly nextRoleStartMs: number;
}): number | null {
  const startMs = Date.parse(params.startedAt);
  const fromRetro = sizeFromLog(params.retroLog, startMs, params.nextRoleStartMs);
  if (fromRetro !== null) return fromRetro;
  return sizeFromLog(params.runLog, startMs, params.nextRoleStartMs);
}

/** Why a conversation cannot be opened, or null when it can. */
export function cannotOpenReason(availability: ChatAvailability): string | null {
  if (availability.id === null) return "the run recorded no conversation id";
  if (availability.provider === null) return "the run recorded no provider";
  if (availability.provider !== "claude-code" && availability.provider !== "antigravity") {
    return `follow-up chats are not supported for ${availability.provider}`;
  }
  if (!availability.sessionExists) {
    return "the conversation file was not found on this computer";
  }
  if (!availability.programOnPath) {
    const program = providerProgram(availability.provider) ?? availability.provider;
    return `\`${program}\` was not found on your PATH`;
  }
  return null;
}

/**
 * Model choices for a conversation: the run's own model first, then the project's other role
 * models for that provider, then `sonnet` and `haiku` for Claude Code, without duplicates.
 */
export function modelChoices(
  runModel: string | null,
  provider: string | null,
  roleModels: readonly string[],
): string[] {
  const choices: string[] = [];
  const add = (model: string | null | undefined): void => {
    if (model !== null && model !== undefined && model !== "" && !choices.includes(model)) {
      choices.push(model);
    }
  };
  add(runModel);
  for (const model of roleModels) add(model);
  if (provider === "claude-code") {
    for (const model of CLAUDE_CODE_DEFAULT_MODELS) add(model);
  }
  return choices;
}

/** Log filename patterns matching Sandcastle's `buildLogFilename` for a run and its retro. */
export function logFileNames(
  role: string,
  ticket: string,
  branch?: string,
): {
  readonly runSuffix: string;
  readonly retroSuffix: string;
  readonly exactRun?: string | undefined;
  readonly exactRetro?: string | undefined;
} {
  const runName = `${role}-${ticket.replace("/", "-")}`
    .toLowerCase()
    .replaceAll(/[^a-z0-9_.-]/gu, (ch) => "-".repeat(ch.length));
  const runSuffix = `${runName}.log`;
  const retroSuffix = `${runName}-retro.log`;
  if (branch === undefined || branch === "") return { runSuffix, retroSuffix };
  const sanitizedBranch = branch.replaceAll(/[/\\:*?"<>|]/gu, "-");
  return {
    runSuffix,
    retroSuffix,
    exactRun: `${sanitizedBranch}-${runSuffix}`,
    exactRetro: `${sanitizedBranch}-${retroSuffix}`,
  };
}

const formatCount = (n: number): string => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** Approximate conversation size for human display, or `"size unknown"`. */
export function formatSize(size: number | null): string {
  return size === null ? "size unknown" : `about ${formatCount(size)} tokens`;
}

function formatRunTime(iso: string): string {
  return Number.isFinite(Date.parse(iso)) ? formatLocalDateTime(iso) : iso;
}

function formatConversationSummary(item: ChatConversation): string {
  const provider = item.provider ?? "unknown provider";
  const model = item.model ?? "unknown model";
  const parts = [
    item.role,
    formatRunTime(item.startedAt),
    item.outcome,
    `${provider} / ${model}`,
    formatSize(item.size),
  ];
  if (!item.canOpen && item.reason !== null) parts.push(`(cannot open: ${item.reason})`);
  else if (item.continuesEarlierChat) parts.push("(continues earlier chat)");
  return parts.join("  ");
}

function formatListHeader(list: ChatList): string {
  return list.working ? `${list.ticket} (Isengard is working in this project):` : `${list.ticket}:`;
}

/** Human-readable rendering of `isengard chat <ticket> --list`. */
export function formatChatList(list: ChatList): string {
  if (list.conversations.length === 0) return `No finished runs for ${list.ticket}.`;
  const lines = [formatListHeader(list)];
  for (const item of list.conversations) {
    lines.push(`  ${formatConversationSummary(item)}`);
  }
  return lines.join("\n");
}

/** Numbered list shown before asking the developer which conversation to open. */
export function formatChatPicker(list: ChatList): string {
  if (list.conversations.length === 0) return `No finished runs for ${list.ticket}.`;
  const lines = [formatListHeader(list)];
  for (const [index, item] of list.conversations.entries()) {
    lines.push(`  ${String(index + 1)}. ${formatConversationSummary(item)}`);
  }
  return lines.join("\n");
}

/** Result of parsing one answer to the numbered conversation picker. */
export type ChatPickAnswer =
  | { readonly kind: "pick"; readonly conversation: ChatConversation }
  | { readonly kind: "invalid"; readonly message: string };

/** Parses a conversation number from the picker; refuses numbers that cannot be opened. */
export function parseChatPick(
  line: string,
  conversations: readonly ChatConversation[],
): ChatPickAnswer {
  const text = line.trim();
  if (/^\d+$/.test(text)) {
    const number = Number(text);
    const picked = number >= 1 ? conversations.at(number - 1) : undefined;
    if (picked !== undefined) {
      if (!picked.canOpen) {
        const why = picked.reason ?? "it cannot be opened";
        return {
          kind: "invalid",
          message: `Conversation ${String(number)} cannot be opened: ${why}.`,
        };
      }
      return { kind: "pick", conversation: picked };
    }
  }
  const range = conversations.length === 1 ? "1" : `1-${String(conversations.length)}`;
  return {
    kind: "invalid",
    message: `Enter a conversation number (${range}) that can be opened.`,
  };
}

/** Resolves `--role` (latest of that role, never falling back) or `--conversation` (exact id of this ticket). */
export function resolveChatSelection(
  list: ChatList,
  selector: { readonly role?: string | undefined; readonly conversation?: string | undefined },
): ChatConversation {
  if (selector.role !== undefined) {
    const latest = list.conversations.find((c) => c.role === selector.role);
    if (latest === undefined) {
      throw new Error(`No finished runs for role ${selector.role} on ${list.ticket}.`);
    }
    if (!latest.canOpen) {
      throw new Error(
        `Cannot open latest ${selector.role} conversation for ${list.ticket}: ${latest.reason ?? "unavailable"}.`,
      );
    }
    return latest;
  }
  if (selector.conversation !== undefined) {
    const match = list.conversations.find((c) => c.id === selector.conversation);
    if (match === undefined) {
      throw new Error(`Conversation ${selector.conversation} is not among ${list.ticket}'s runs.`);
    }
    if (!match.canOpen) {
      throw new Error(
        `Cannot open conversation ${selector.conversation} for ${list.ticket}: ${match.reason ?? "unavailable"}.`,
      );
    }
    return match;
  }
  throw new Error("A role or conversation selector is required.");
}

/** Arguments passed directly to `claude` for a read-only forked follow-up chat. */
export function claudeCodeChatArgs(params: {
  readonly id: string;
  readonly model: string | null;
  readonly note?: string;
}): string[] {
  const note = params.note ?? FOLLOW_UP_CHAT_NOTE;
  const args = ["--resume", params.id, "--fork-session"];
  if (params.model !== null && params.model !== "") {
    args.push("--model", params.model);
  }
  args.push(
    "--tools",
    "Read,Grep,Glob",
    "--strict-mcp-config",
    // Tools a plugin registers itself pass both options above.
    "--disallowedTools",
    "mcp__*",
    "--append-system-prompt",
    note,
    "--system-prompt-snapshot",
    "off",
  );
  return args;
}

/** Arguments passed directly to `agy` for a read-only follow-up chat. */
export function antigravityChatArgs(params: {
  readonly id: string;
  readonly model: string | null;
  readonly continuesEarlierChat: boolean;
  readonly prompt?: string;
}): string[] {
  const args = ["--conversation", params.id];
  if (params.model !== null && params.model !== "") {
    args.push("--model", params.model);
  }
  args.push("--settings", ANTIGRAVITY_READ_ONLY_SETTINGS);
  if (!params.continuesEarlierChat) {
    args.push("--prompt-interactive", params.prompt ?? ANTIGRAVITY_INITIAL_PROMPT);
  }
  return args;
}

/** Program, arguments, and effective model for opening one follow-up chat. */
export interface ChatLaunchSpec {
  readonly program: string;
  readonly args: readonly string[];
  readonly model: string | null;
}

/** Builds the direct-exec launch specification for a chosen conversation. */
export function chatLaunchSpec(
  conversation: ChatConversation,
  requestedModel?: string,
): ChatLaunchSpec {
  if (conversation.id === null) {
    throw new Error("Cannot open a conversation with no conversation id.");
  }
  const model =
    requestedModel !== undefined && requestedModel !== "" ? requestedModel : conversation.model;
  if (conversation.provider === "claude-code") {
    return {
      program: "claude",
      args: claudeCodeChatArgs({ id: conversation.id, model }),
      model,
    };
  }
  if (conversation.provider === "antigravity") {
    return {
      program: "agy",
      args: antigravityChatArgs({
        id: conversation.id,
        model,
        continuesEarlierChat: conversation.continuesEarlierChat,
      }),
      model,
    };
  }
  throw new Error(
    `Follow-up chats are not supported for ${conversation.provider ?? "unknown provider"}.`,
  );
}

/** Summary line printed immediately before handing the terminal over to the provider program. */
export function formatChatOpening(conversation: ChatConversation, model: string | null): string {
  const parts = [
    conversation.role,
    formatRunTime(conversation.startedAt),
    model ?? "default model",
    formatSize(conversation.size),
  ];
  if (conversation.provider === "antigravity" && conversation.continuesEarlierChat) {
    parts.push("continues earlier chat");
  }
  const lines = [`Opening follow-up chat: ${parts.join("  ")}`];
  if (conversation.provider === "antigravity" && !conversation.continuesEarlierChat) {
    lines.push("The conversation is sent as soon as the chat opens.");
  }
  return lines.join("\n");
}
