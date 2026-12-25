import {
  codex,
  type AgentProvider,
  type CodexOptions,
  type IterationUsage,
} from "@ai-hero/sandcastle";
import { existsSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  isValidCodexSessionId,
  parseCodexSessionUsage,
  subtractCodexUsage,
  type CodexTokenUsage,
} from "../core/codex.ts";
import { codexHome, codexSessionsDir } from "../home.ts";
import { recordCodexSessionQuota } from "./codex-quota.ts";

type AgentSessionStorage = NonNullable<AgentProvider["sessionStorage"]>;

/** Resolves symlinks along existing path prefixes so `sandboxSessionsDir` matches `codexBwrapOptions`. */
function resolveExistingPath(target: string): string {
  try {
    return realpathSync(target);
  } catch {
    const parent = dirname(target);
    if (parent === target) return target;
    return join(resolveExistingPath(parent), basename(target));
  }
}

function isCodexRolloutFile(filename: string, sessionId: string): boolean {
  return filename.startsWith("rollout-") && filename.endsWith(`-${sessionId}.jsonl`);
}

function findHostSessionSync(root: string, sessionId: string): string | undefined {
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return undefined;
  }
  for (const entry of entries) {
    const child = join(root, entry.name);
    if (entry.isFile() && isCodexRolloutFile(entry.name, sessionId)) return child;
    if (entry.isDirectory()) {
      const found = findHostSessionSync(child, sessionId);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

function readHostSessionUsageSync(hostDir: string, sessionId: string): CodexTokenUsage | undefined {
  if (!isValidCodexSessionId(sessionId)) return undefined;
  const path = findHostSessionSync(hostDir, sessionId);
  if (path === undefined) return undefined;
  try {
    return parseCodexSessionUsage(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

function latestUsage(
  a: CodexTokenUsage | undefined,
  b: CodexTokenUsage | undefined,
): CodexTokenUsage | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  const total = (u: CodexTokenUsage): number =>
    u.inputTokens + u.cacheReadInputTokens + u.outputTokens;
  return total(b) > total(a) ? b : a;
}

async function removeHostSession(storage: AgentSessionStorage, sessionId: string): Promise<void> {
  try {
    const found = await storage.findByIdOnHost(sessionId);
    if (found.path !== undefined) rmSync(found.path, { force: true });
  } catch {
    // Best-effort cleanup so a failed copy never fails a finished run.
  }
}

interface UsageTracker {
  prepareResumeFromDisk(sessionId: string, prior: CodexTokenUsage | undefined): void;
  onBuildCommand(resumeSession: string | undefined): void;
  onThreadStarted(threadId: string): void;
  adjustUsage(cumulative: IterationUsage): IterationUsage;
}

function createUsageTracker(hostDir: string): UsageTracker {
  const lastCumulative = new Map<string, CodexTokenUsage>();
  let mode: "unknown" | "fresh" | "resumed" = "unknown";
  let currentThread: string | undefined;
  let baseline: CodexTokenUsage | undefined;
  let loadedResumeId: string | undefined;

  return {
    prepareResumeFromDisk(sessionId, prior) {
      loadedResumeId = sessionId;
      currentThread = sessionId;
      mode = "resumed";
      baseline = latestUsage(prior, lastCumulative.get(sessionId));
    },
    onBuildCommand(resumeSession) {
      if (resumeSession === undefined || resumeSession === "") {
        mode = "fresh";
        currentThread = undefined;
        baseline = undefined;
        loadedResumeId = undefined;
        return;
      }
      mode = "resumed";
      currentThread = resumeSession;
      if (loadedResumeId === resumeSession) {
        loadedResumeId = undefined;
        return;
      }
      loadedResumeId = undefined;
      baseline = latestUsage(
        readHostSessionUsageSync(hostDir, resumeSession),
        lastCumulative.get(resumeSession),
      );
    },
    onThreadStarted(threadId) {
      currentThread = threadId;
      if (mode !== "unknown") return;
      baseline = latestUsage(
        readHostSessionUsageSync(hostDir, threadId),
        lastCumulative.get(threadId),
      );
    },
    adjustUsage(cumulative) {
      if (currentThread !== undefined) lastCumulative.set(currentThread, cumulative);
      return baseline === undefined ? cumulative : subtractCodexUsage(cumulative, baseline);
    },
  };
}

function wrapSessionStorage(
  inner: AgentSessionStorage,
  hostDir: string,
  tracker: UsageTracker,
): AgentSessionStorage {
  return {
    hostSessionFilePath(cwd, sessionId) {
      if (!isValidCodexSessionId(sessionId)) return undefined;
      const path = inner.hostSessionFilePath(cwd, sessionId);
      return path !== undefined && existsSync(path) ? path : undefined;
    },
    existsOnHost(cwd, sessionId) {
      if (!isValidCodexSessionId(sessionId)) return Promise.resolve(false);
      return inner.existsOnHost(cwd, sessionId);
    },
    findByIdOnHost(sessionId) {
      if (!isValidCodexSessionId(sessionId)) {
        return Promise.resolve({ path: undefined, searchedRoot: hostDir });
      }
      return inner.findByIdOnHost(sessionId);
    },
    readHostSession(cwd, sessionId) {
      if (!isValidCodexSessionId(sessionId)) return Promise.resolve(undefined);
      return inner.readHostSession(cwd, sessionId);
    },
    async captureToHost(args) {
      if (!isValidCodexSessionId(args.sessionId)) return;
      try {
        await inner.captureToHost(args);
      } catch {
        // A finished run stays finished: without the file the session is reported as not resumable.
        // An earlier turn's file goes too, or a resume would silently continue without this turn.
        await removeHostSession(inner, args.sessionId);
        return;
      }
      const content = await inner
        .readHostSession(args.hostCwd, args.sessionId)
        .catch(() => undefined);
      if (content !== undefined) recordCodexSessionQuota(content);
    },
    async resumeIntoSandbox(args) {
      if (!isValidCodexSessionId(args.sessionId)) {
        throw new Error(`invalid codex session id: ${args.sessionId}`);
      }
      const content = await inner
        .readHostSession(args.hostCwd, args.sessionId)
        .catch(() => undefined);
      const prior = content === undefined ? undefined : parseCodexSessionUsage(content);
      await inner.resumeIntoSandbox(args);
      tracker.prepareResumeFromDisk(args.sessionId, prior);
    },
  };
}

/**
 * Sandcastle's Codex provider wired to Isengard's isolated session store (`<Isengard's home>/sessions/codex`)
 * and sandbox folder (`<CODEX_HOME>/sessions`). Never touches the developer's own `~/.codex`.
 * A failed session capture never fails a finished run, and a resumed turn reports only its own tokens.
 */
export function buildCodexAgent(model: string, effort?: string): AgentProvider {
  const hostDir = codexSessionsDir();
  const sandboxDir = join(resolveExistingPath(codexHome()), "sessions");
  const options: CodexOptions = {
    ...(effort !== undefined ? { effort: effort as NonNullable<CodexOptions["effort"]> } : {}),
    sessionStorage: { hostSessionsDir: hostDir, sandboxSessionsDir: sandboxDir },
  };
  const inner = codex(model, options);
  const tracker = createUsageTracker(hostDir);
  const sessionStorage = wrapSessionStorage(inner.sessionStorage, hostDir, tracker);

  return {
    ...inner,
    sessionStorage,
    buildPrintCommand(commandOptions) {
      tracker.onBuildCommand(commandOptions.resumeSession);
      return inner.buildPrintCommand(commandOptions);
    },
    parseStreamLine(line) {
      return inner.parseStreamLine(line).map((event) => {
        if (event.type === "session_id" && event.sessionId) {
          tracker.onThreadStarted(event.sessionId);
          return event;
        }
        if (event.type === "usage") {
          return { ...event, usage: tracker.adjustUsage(event.usage) };
        }
        return event;
      });
    },
  };
}
