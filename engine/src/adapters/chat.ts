import {
  claudeCode,
  claudeHostSessionPath,
  encodeProjectPath,
  findClaudeSessionOnHost,
  transferClaudeSession,
  type AgentProvider,
} from "@ai-hero/sandcastle";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  type Dirent,
} from "node:fs";
import { homedir, constants as osConstants } from "node:os";
import { basename, dirname, join } from "node:path";
import { antigravity } from "../antigravity.ts";
import type { Terminal } from "../choice.ts";
import { loadConfig, type Config } from "../config.ts";
import { specPath } from "../core/ticket-paths.ts";
import {
  CHAT_LIST_SCHEMA_VERSION,
  cannotOpenReason,
  chatLaunchSpec,
  formatChatOpening,
  formatChatPicker,
  logFileNames,
  modelChoices,
  nextRoleRunStartMs,
  parseChatPick,
  providerProgram,
  resolveChatSelection,
  selectConversations,
  sizeFromLog,
  type ChatConversation,
  type ChatList,
  type ChatRunRecord,
} from "../core/chat.ts";
import { RECORDS_DIR, RECORDS_FILE } from "../records.ts";
import { listTickets, normalizeId } from "../tickets.ts";
import { BASE_WORKTREE } from "../watch.ts";
import { findExecutableOnPath } from "./executable.ts";
import { claimHolder } from "./project-claim.ts";

export interface ListChatOptions {
  /** The project's root directory. */
  readonly cwd: string;
  /** `<feature>/<NN>` or `<feature>/plan`. */
  readonly ticket: string;
  /** Override `PATH` when checking for provider programs (defaults to `process.env.PATH`). */
  readonly pathEnv?: string | undefined;
  /** Override the developer's home directory when locating Claude Code sessions and Antigravity copies. */
  readonly homeDir?: string | undefined;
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
    return dirs.some((dir) => existsSync(join(dir, specPath(config.ticketsDir, planFeature))));
  }
  return dirs.some((dir) => listTickets(dir, config).some((ticket) => ticket.id === id));
}

function claudeProjectsDir(homeDir: string): string {
  return join(homeDir, ".claude", "projects");
}

function isPlainFileName(id: string): boolean {
  return (
    id !== "" &&
    id !== "." &&
    id !== ".." &&
    !id.includes("/") &&
    !id.includes("\\") &&
    !id.includes("\0")
  );
}

function defaultSessionStorage(
  homeDir: string,
): (provider: string) => AgentProvider["sessionStorage"] {
  const hostProjectsDir = claudeProjectsDir(homeDir);
  return (provider) => {
    if (provider === "claude-code") {
      return claudeCode("sonnet", { sessionStorage: { hostProjectsDir } }).sessionStorage;
    }
    if (provider === "antigravity") return antigravity("claude-sonnet-5-5-medium").sessionStorage;
    return undefined;
  };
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

function developerHomeDir(options: {
  readonly homeDir?: string | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
}): string {
  return nonEmptyString(options.homeDir) ?? nonEmptyString(options.env?.HOME) ?? homedir();
}

function antigravityDeveloperConversationPath(
  homeDir: string,
  id: string | null,
): string | undefined {
  if (id === null || id === "" || id.includes("/") || id.includes("\\") || id.includes("..")) {
    return undefined;
  }
  return join(homeDir, ".gemini", "antigravity-cli", "conversations", `${id}.db`);
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  return typeof error.code === "string" ? error.code : undefined;
}

function copyAntigravityConversation(
  source: string,
  target: string,
  copyFile: (from: string, to: string) => void = copyFileSync,
): { readonly continued: boolean } {
  if (existsSync(target)) return { continued: true };
  const dir = dirname(target);
  mkdirSync(dir, { recursive: true });
  const temp = join(dir, `.${basename(target)}.tmp-${String(process.pid)}-${randomUUID()}`);
  try {
    copyFile(source, temp);
    try {
      linkSync(temp, target);
      return { continued: false };
    } catch (error) {
      if (errorCode(error) === "EEXIST") return { continued: true };
      throw error;
    }
  } finally {
    try {
      rmSync(temp, { force: true });
    } catch {
      // Best-effort cleanup of the temporary file.
    }
  }
}

function entryCwd(entry: Record<string, unknown>): string | undefined {
  if (typeof entry.cwd === "string" && entry.cwd !== "") return entry.cwd;
  if (
    entry.type === "session_meta" &&
    isJsonObject(entry.payload) &&
    typeof entry.payload.cwd === "string" &&
    entry.payload.cwd !== ""
  ) {
    return entry.payload.cwd;
  }
  return undefined;
}

function sourceCwdFromSession(jsonl: string, sourceDirName: string): string | undefined {
  let fallback: string | undefined;
  for (const line of jsonl.split("\n")) {
    if (line === "") continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isJsonObject(parsed)) continue;
    const cwd = entryCwd(parsed);
    if (cwd === undefined) continue;
    if (encodeProjectPath(cwd) === sourceDirName) return cwd;
    fallback ??= cwd;
  }
  return fallback;
}

function rewriteClaudeSessionCwd(jsonl: string, sourceDirName: string, targetCwd: string): string {
  const fromCwd = sourceCwdFromSession(jsonl, sourceDirName);
  if (fromCwd === undefined || fromCwd === targetCwd) return jsonl;
  return transferClaudeSession(jsonl, fromCwd, targetCwd);
}

function statMtimeNs(filePath: string): bigint | undefined {
  try {
    const stat = statSync(filePath, { bigint: true });
    return stat.isFile() ? stat.mtimeNs : undefined;
  } catch {
    return undefined;
  }
}

function findOtherClaudeSession(
  id: string,
  projectsDir: string,
  mainDirName: string,
): { readonly path: string; readonly mtimeNs: bigint } | undefined {
  let entries: Dirent[];
  try {
    entries = readdirSync(projectsDir, { withFileTypes: true });
  } catch {
    return undefined;
  }
  const fileName = `${id}.jsonl`;
  let newest: { readonly path: string; readonly mtimeNs: bigint } | undefined;
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === mainDirName) continue;
    const candidate = join(projectsDir, entry.name, fileName);
    const mtimeNs = statMtimeNs(candidate);
    if (mtimeNs !== undefined && (newest === undefined || mtimeNs > newest.mtimeNs)) {
      newest = { path: candidate, mtimeNs };
    }
  }
  return newest;
}

function writeClaudeSessionCopy(source: string, target: string, targetCwd: string): void {
  const raw = readFileSync(source, "utf8");
  const content = rewriteClaudeSessionCwd(raw, basename(dirname(source)), targetCwd);
  const dir = dirname(target);
  mkdirSync(dir, { recursive: true });
  const temp = join(dir, `.${basename(target)}.tmp-${String(process.pid)}-${randomUUID()}`);
  let renamed = false;
  try {
    writeFileSync(temp, content, "utf8");
    renameSync(temp, target);
    renamed = true;
  } finally {
    if (!renamed) {
      try {
        rmSync(temp, { force: true });
      } catch {
        // Best-effort cleanup of the temporary file.
      }
    }
  }
}

async function sessionFileExists(
  storageFor: (provider: string) => AgentProvider["sessionStorage"],
  hostRepoDir: string,
  provider: string | null,
  id: string | null,
  projectsDir: string,
): Promise<boolean> {
  if (provider === null || id === null) return false;
  if (provider === "claude-code" && !isPlainFileName(id)) return false;
  const storage = storageFor(provider);
  if (!storage) return false;
  try {
    if (await storage.existsOnHost(hostRepoDir, id)) return true;
    if (provider !== "claude-code") return false;
    const hostPath = storage.hostSessionFilePath(hostRepoDir, id);
    const root = hostPath !== undefined ? dirname(dirname(hostPath)) : projectsDir;
    const found = await findClaudeSessionOnHost(id, root);
    return found.path !== undefined;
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
  const devHome = developerHomeDir(options);
  const claudeProjects = claudeProjectsDir(devHome);
  const storageFor = options.sessionStorageFor ?? defaultSessionStorage(devHome);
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
      claudeProjects,
    );
    const reason = cannotOpenReason({
      id: record.agentSession,
      provider: record.provider,
      sessionExists,
      programOnPath: isProgramOnPath(record.provider),
    });
    const nextStartMs = nextRoleRunStartMs(ticketRuns, record);
    const devCopyPath =
      record.provider === "antigravity"
        ? antigravityDeveloperConversationPath(devHome, record.agentSession)
        : undefined;
    const continuesEarlierChat = devCopyPath !== undefined && existsSync(devCopyPath);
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
      continuesEarlierChat,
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

export interface OpenChatOptions extends ListChatOptions {
  /** Open that role's latest conversation. */
  readonly role?: string | undefined;
  /** Open an exact conversation belonging to this ticket. */
  readonly conversation?: string | undefined;
  /** Override the conversation's model. */
  readonly model?: string | undefined;
  /** Terminal for printing details and asking when no selector is given; undefined means no TTY. */
  readonly terminal: Terminal | undefined;
  /** Override child process environment (defaults to `process.env`). */
  readonly env?: NodeJS.ProcessEnv | undefined;
  /** Override file copy for Antigravity conversations (defaults to `copyFileSync`). */
  readonly copyFile?: ((source: string, destination: string) => void) | undefined;
}

async function readPickLoop(terminal: Terminal, list: ChatList): Promise<ChatConversation> {
  const range = list.conversations.length === 1 ? "1" : `1-${String(list.conversations.length)}`;
  for (;;) {
    const answer = parseChatPick(
      await terminal.ask(`Pick a conversation (${range}): `),
      list.conversations,
    );
    if (answer.kind === "pick") return answer.conversation;
    terminal.print(answer.message);
  }
}

async function askConversation(
  terminal: Terminal,
  list: ChatList,
): Promise<ChatConversation | undefined> {
  if (list.conversations.length === 0) {
    throw new Error(`No finished runs for ${list.ticket}.`);
  }
  terminal.print(formatChatPicker(list));
  if (!list.conversations.some((c) => c.canOpen)) {
    throw new Error(`No conversation for ${list.ticket} can be opened.`);
  }
  let onSigint: (() => void) | undefined;
  const interrupted = new Promise<undefined>((resolve) => {
    onSigint = () => {
      terminal.close?.();
      resolve(undefined);
    };
    process.on("SIGINT", onSigint);
  });
  const pick = readPickLoop(terminal, list);
  // Suppress an unhandled rejection if `terminal.close()` aborts `ask()` after SIGINT.
  pick.catch(() => undefined);
  try {
    return await Promise.race([pick, interrupted]);
  } finally {
    if (onSigint) process.off("SIGINT", onSigint);
    terminal.close?.();
  }
}

function exitCodeFromChild(status: number | null, signal: NodeJS.Signals | null): number {
  if (status !== null) return status;
  if (signal !== null) {
    const signalCode = new Map(Object.entries(osConstants.signals)).get(signal);
    if (signalCode !== undefined) return 128 + signalCode;
  }
  return 1;
}

function runInteractive(
  program: string,
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    // Keep the parent alive when the developer presses Ctrl-C inside the provider's program.
    const ignoreSigint = (): void => undefined;
    process.on("SIGINT", ignoreSigint);
    const cleanup = (): void => {
      process.off("SIGINT", ignoreSigint);
    };
    const child = spawn(program, args, { cwd, stdio: "inherit", env });
    child.once("error", (error) => {
      cleanup();
      reject(new Error(`Could not start ${program}: ${error.message}`, { cause: error }));
    });
    child.once("exit", (status, signal) => {
      cleanup();
      resolve(exitCodeFromChild(status, signal));
    });
  });
}

function listOptionsFromOpen(options: OpenChatOptions, id: string): ListChatOptions {
  const effectivePath = options.pathEnv ?? options.env?.PATH;
  return {
    cwd: options.cwd,
    ticket: id,
    homeDir: developerHomeDir(options),
    ...(effectivePath !== undefined ? { pathEnv: effectivePath } : {}),
    ...(options.sessionStorageFor !== undefined
      ? { sessionStorageFor: options.sessionStorageFor }
      : {}),
    ...(options.rolesDir !== undefined ? { rolesDir: options.rolesDir } : {}),
  };
}

function childEnvFor(options: OpenChatOptions): NodeJS.ProcessEnv {
  const baseEnv = options.env ?? process.env;
  return {
    ...baseEnv,
    ...(options.homeDir !== undefined ? { HOME: options.homeDir } : {}),
    ...(options.pathEnv !== undefined ? { PATH: options.pathEnv } : {}),
  };
}

function prepareClaudeConversation(chosen: ChatConversation, options: OpenChatOptions): void {
  if (chosen.provider !== "claude-code" || chosen.id === null) return;
  if (!isPlainFileName(chosen.id)) {
    throw new Error(`Invalid Claude Code conversation id: ${chosen.id}`);
  }
  const hostRepoDir = safeRealpath(options.cwd);
  const devHome = developerHomeDir(options);
  const storageFor = options.sessionStorageFor ?? defaultSessionStorage(devHome);
  const target =
    storageFor("claude-code")?.hostSessionFilePath(hostRepoDir, chosen.id) ??
    claudeHostSessionPath(hostRepoDir, chosen.id, claudeProjectsDir(devHome));
  const mainDir = dirname(target);
  const source = findOtherClaudeSession(chosen.id, dirname(mainDir), basename(mainDir));
  if (source === undefined) return;
  const targetMtimeNs = statMtimeNs(target);
  if (targetMtimeNs !== undefined && source.mtimeNs <= targetMtimeNs) return;
  writeClaudeSessionCopy(source.path, target, hostRepoDir);
}

function prepareAntigravityConversation(
  chosen: ChatConversation,
  options: OpenChatOptions,
): ChatConversation {
  if (chosen.provider !== "antigravity" || chosen.id === null) return chosen;
  const devHome = developerHomeDir(options);
  const storageFor = options.sessionStorageFor ?? defaultSessionStorage(devHome);
  const source = storageFor("antigravity")?.hostSessionFilePath(
    safeRealpath(options.cwd),
    chosen.id,
  );
  const target = antigravityDeveloperConversationPath(devHome, chosen.id);
  if (source === undefined || target === undefined) {
    throw new Error(`Invalid Antigravity conversation id: ${chosen.id}`);
  }
  const { continued } = copyAntigravityConversation(source, target, options.copyFile);
  return continued === chosen.continuesEarlierChat
    ? chosen
    : { ...chosen, continuesEarlierChat: continued };
}

/**
 * Opens a read-only follow-up chat for one of a ticket's finished runs, handing the terminal over
 * to the provider's program in the project's main folder, and returns its exit code.
 */
export async function openChat(options: OpenChatOptions): Promise<number> {
  const id = normalizeId(options.ticket);
  if (options.terminal === undefined) {
    throw new Error(
      `Opening a follow-up chat needs a terminal. Run \`isengard chat ${id} --list\` to inspect available conversations.`,
    );
  }
  if (options.role !== undefined && options.conversation !== undefined) {
    throw new Error("Pass at most one of --role or --conversation.");
  }
  const list = await listChat(listOptionsFromOpen(options, id));
  const chosen =
    options.role !== undefined || options.conversation !== undefined
      ? resolveChatSelection(list, { role: options.role, conversation: options.conversation })
      : await askConversation(options.terminal, list);
  if (chosen === undefined) return 128 + osConstants.signals.SIGINT;
  prepareClaudeConversation(chosen, options);
  const prepared = prepareAntigravityConversation(chosen, options);
  const spec = chatLaunchSpec(prepared, options.model);
  options.terminal.print(formatChatOpening(prepared, spec.model));
  return await runInteractive(spec.program, spec.args, options.cwd, childEnvFor(options));
}
