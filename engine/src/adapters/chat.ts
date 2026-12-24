import { claudeCode, type AgentProvider } from "@ai-hero/sandcastle";
import {
  accessSync,
  constants,
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { delimiter, join } from "node:path";
import { antigravity } from "../antigravity.ts";
import { loadConfig, type Config } from "../config.ts";
import {
  CHAT_LIST_SCHEMA_VERSION,
  cannotOpenReason,
  logFileNames,
  modelChoices,
  nextRoleRunStartMs,
  providerProgram,
  selectConversations,
  sizeFromLog,
  type ChatConversation,
  type ChatList,
  type ChatRunRecord,
} from "../core/chat.ts";
import { RECORDS_DIR, RECORDS_FILE } from "../records.ts";
import { listTickets, normalizeId } from "../tickets.ts";
import { BASE_WORKTREE } from "../watch.ts";
import { claimHolder } from "./project-claim.ts";

export interface ListChatOptions {
  /** The project's root directory. */
  readonly cwd: string;
  /** `<feature>/<NN>` or `<feature>/plan`. */
  readonly ticket: string;
  /** Override `PATH` when checking for provider programs (defaults to `process.env.PATH`). */
  readonly pathEnv?: string | undefined;
  /** Override session storage lookup (defaults to each provider's own `sessionStorage`). */
  readonly sessionStorageFor?: ((provider: string) => AgentProvider["sessionStorage"]) | undefined;
  /** Override roles directory when loading project config. */
  readonly rolesDir?: string | undefined;
}

const isJsonObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const nonEmptyString = (v: unknown): string | null =>
  typeof v === "string" && v !== "" ? v : null;

function parseRunRecord(raw: unknown): ChatRunRecord | undefined {
  if (!isJsonObject(raw)) return undefined;
  const isRun = raw.kind === "run" || (raw.kind === undefined && typeof raw.role === "string");
  if (!isRun) return undefined;
  if (typeof raw.ticket !== "string" || typeof raw.role !== "string") return undefined;
  const branch = nonEmptyString(raw.branch);
  return {
    ticket: raw.ticket,
    role: raw.role,
    provider: nonEmptyString(raw.provider),
    model: nonEmptyString(raw.model),
    startedAt: typeof raw.startedAt === "string" ? raw.startedAt : "",
    endedAt: typeof raw.endedAt === "string" ? raw.endedAt : "",
    outcome: typeof raw.outcome === "string" ? raw.outcome : "",
    agentSession: nonEmptyString(raw.agentSession),
    ...(branch !== null ? { branch } : {}),
  };
}

function readRunRecords(projectDir: string): ChatRunRecord[] {
  let text: string;
  try {
    text = readFileSync(join(projectDir, RECORDS_DIR, RECORDS_FILE), "utf8");
  } catch {
    return [];
  }
  const records: ChatRunRecord[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const parsed = parseRunRecord(JSON.parse(line));
      if (parsed) records.push(parsed);
    } catch {
      // A torn or foreign line says nothing about a run.
    }
  }
  return records;
}

function ticketExistsOnDisk(cwd: string, config: Config, id: string): boolean {
  const base = join(cwd, BASE_WORKTREE);
  const dirs = [cwd, ...(existsSync(base) ? [base] : [])];
  const planMatch = /^([^/\\]+)\/plan$/.exec(id);
  const planFeature = planMatch?.at(1);
  if (planFeature !== undefined) {
    if (planFeature === "." || planFeature === "..") return false;
    return dirs.some((dir) => existsSync(join(dir, ".scratch", planFeature, "spec.md")));
  }
  return dirs.some((dir) => listTickets(dir, config).some((ticket) => ticket.id === id));
}

function defaultSessionStorage(provider: string): AgentProvider["sessionStorage"] {
  if (provider === "claude-code") return claudeCode("sonnet").sessionStorage;
  if (provider === "antigravity") return antigravity("claude-sonnet-5-5-medium").sessionStorage;
  return undefined;
}

/** Whether an executable named `program` exists on `pathVariable`. */
export function findExecutableOnPath(
  program: string,
  pathVariable: string | undefined = process.env.PATH,
): string | undefined {
  for (const dir of (pathVariable ?? "").split(delimiter)) {
    if (!dir) continue;
    const file = join(dir, program);
    try {
      if (!statSync(file).isFile()) continue;
      accessSync(file, constants.X_OK);
      return realpathSync(file);
    } catch {
      // Not executable or absent in this PATH entry.
    }
  }
  return undefined;
}

function safeRealpath(dir: string): string {
  try {
    return realpathSync(dir);
  } catch {
    return dir;
  }
}

function roleModelsForProvider(config: Config, provider: string | null): string[] {
  if (provider === null) return [];
  const primary: string[] = [];
  const small: string[] = [];
  for (const roleAgents of Object.values(config.providerAgents)) {
    for (const settings of Object.values(roleAgents)) {
      if (settings.provider !== provider) continue;
      primary.push(settings.model);
      if (settings.smallModel !== undefined) small.push(settings.smallModel);
    }
  }
  return [...primary, ...small];
}

class LogReader {
  readonly #logDir: string;
  readonly #files: readonly string[];
  readonly #cache = new Map<string, string>();

  constructor(cwd: string) {
    this.#logDir = join(cwd, ".sandcastle", "logs");
    this.#files = existsSync(this.#logDir)
      ? readdirSync(this.#logDir)
          .filter((name) => name.endsWith(".log"))
          .sort()
      : [];
  }

  #read(name: string): string | undefined {
    const cached = this.#cache.get(name);
    if (cached !== undefined) return cached;
    try {
      const content = readFileSync(join(this.#logDir, name), "utf8");
      this.#cache.set(name, content);
      return content;
    } catch {
      return undefined;
    }
  }

  #candidates(exact: string | undefined, suffix: string): string[] {
    const out: string[] = [];
    if (exact !== undefined && this.#files.includes(exact)) out.push(exact);
    for (const file of this.#files) {
      if (file === exact) continue;
      const lower = file.toLowerCase();
      if (lower === suffix || lower.endsWith(`-${suffix}`)) out.push(file);
    }
    return out;
  }

  sizeFor(record: ChatRunRecord, nextStartMs: number): number | null {
    const startMs = Date.parse(record.startedAt);
    if (!Number.isFinite(startMs) || this.#files.length === 0) return null;
    const names = logFileNames(record.role, record.ticket, record.branch);
    for (const file of this.#candidates(names.exactRetro, names.retroSuffix)) {
      const size = sizeFromLog(this.#read(file), startMs, nextStartMs);
      if (size !== null) return size;
    }
    for (const file of this.#candidates(names.exactRun, names.runSuffix)) {
      const size = sizeFromLog(this.#read(file), startMs, nextStartMs);
      if (size !== null) return size;
    }
    return null;
  }
}

async function sessionFileExists(
  storageFor: (provider: string) => AgentProvider["sessionStorage"],
  hostRepoDir: string,
  provider: string | null,
  id: string | null,
): Promise<boolean> {
  if (provider === null || id === null) return false;
  const storage = storageFor(provider);
  if (!storage) return false;
  try {
    return await storage.existsOnHost(hostRepoDir, id);
  } catch {
    return false;
  }
}

/**
 * Lists the conversations of a ticket's finished runs, newest first, without modifying any file
 * or taking a claim. Throws when the ticket is unknown (no runs and no ticket or spec file).
 */
export async function listChat(options: ListChatOptions): Promise<ChatList> {
  const { cwd } = options;
  const id = normalizeId(options.ticket);
  const config = loadConfig(cwd, options.rolesDir);
  const allRuns = readRunRecords(cwd);
  const ticketRuns = allRuns.filter((r) => r.ticket === id);
  if (ticketRuns.length === 0 && !ticketExistsOnDisk(cwd, config, id)) {
    throw new Error(`No ticket ${id}. Use <feature>/<NN> or <feature>/plan, as in the records.`);
  }
  const selected = selectConversations(ticketRuns, id);
  const logs = new LogReader(cwd);
  const hostRepoDir = safeRealpath(cwd);
  const storageFor = options.sessionStorageFor ?? defaultSessionStorage;
  const programCache = new Map<string, boolean>();
  const isProgramOnPath = (provider: string | null): boolean => {
    const program = providerProgram(provider);
    if (program === undefined) return false;
    const cached = programCache.get(program);
    if (cached !== undefined) return cached;
    const found = findExecutableOnPath(program, options.pathEnv) !== undefined;
    programCache.set(program, found);
    return found;
  };

  const conversations: ChatConversation[] = [];
  for (const record of selected) {
    const sessionExists = await sessionFileExists(
      storageFor,
      hostRepoDir,
      record.provider,
      record.agentSession,
    );
    const reason = cannotOpenReason({
      id: record.agentSession,
      provider: record.provider,
      sessionExists,
      programOnPath: isProgramOnPath(record.provider),
    });
    const nextStartMs = nextRoleRunStartMs(ticketRuns, record);
    conversations.push({
      id: record.agentSession,
      role: record.role,
      provider: record.provider,
      model: record.model,
      startedAt: record.startedAt,
      endedAt: record.endedAt,
      outcome: record.outcome,
      size: logs.sizeFor(record, nextStartMs),
      canOpen: reason === null,
      reason,
      continuesEarlierChat: false,
      models: modelChoices(
        record.model,
        record.provider,
        roleModelsForProvider(config, record.provider),
      ),
    });
  }

  return {
    schemaVersion: CHAT_LIST_SCHEMA_VERSION,
    ticket: id,
    working: claimHolder(cwd) !== undefined,
    conversations,
  };
}
