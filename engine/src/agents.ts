import {
  claudeCode,
  copilot,
  cursor,
  opencode,
  pi,
  type AgentProvider,
  type Sandbox,
  type SandboxProvider,
} from "@ai-hero/sandcastle";
import { accessSync, constants, existsSync, realpathSync } from "node:fs";
import { delimiter, join } from "node:path";
import { claudeCodeRefusal } from "./adapters/claude-sign-in.ts";
import { buildCodexAgent } from "./adapters/codex-agent.ts";
import { withCodexSignIn } from "./adapters/codex-hold.ts";
import { codexProgram } from "./adapters/executable.ts";
import { packageCacheMount, type PackageCacheCopy } from "./adapters/ready-sandbox.ts";
import { antigravity } from "./antigravity.ts";
import type { SandboxName } from "./config.ts";
import { glossaryMount, glossarySandboxPath, type GlossaryMount } from "./core/glossary.ts";
import { antigravityTokenFile, prepareCodexHome } from "./home.ts";
import { addTokens, sumUsage, type RunRecord, type Tokens } from "./records.ts";
import type { AgentSettings, ProviderName } from "./roles.ts";

const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

const COMMIT_LINE = "Co-Authored-By: Claude <noreply@anthropic.com>";
const ATTRIBUTION_SETTINGS = JSON.stringify({ attribution: { commit: COMMIT_LINE } });

/** Whether a project's `.claude/settings.json` text states its own preference for the commit line. */
export function hasAttributionPreference(text: string | undefined): boolean {
  if (text === undefined) return false;
  try {
    const parsed = JSON.parse(text);
    if (parsed === null || typeof parsed !== "object") return false;
    const { attribution, includeCoAuthoredBy } = parsed as Record<string, unknown>;
    if (attribution === false) return true;
    if (attribution !== null && typeof attribution === "object" && typeof (attribution as Record<string, unknown>).commit === "string") return true;
    return typeof includeCoAuthoredBy === "boolean";
  } catch {
    return false;
  }
}

/**
 * Builds the Sandcastle agent for a role from its merged settings. `projectHasAttribution` says the
 * project's own Claude settings already decide the commit line, so Isengard's default is left out.
 */
export function buildAgent(_role: string, settings: AgentSettings, projectHasAttribution = false): AgentProvider {
  const { provider, model, effort } = settings;
  switch (provider) {
    case "claude-code": {
      const agent = claudeCode(model, { effort: effort as never });
      const flags: string[] = [];
      if (!projectHasAttribution) flags.push(`--settings ${shellQuote(ATTRIBUTION_SETTINGS)}`);
      if (settings.tools) flags.push(`--allowedTools ${shellQuote(settings.tools.join(","))}`);
      if (settings.mcpServers) {
        flags.push(`--mcp-config ${shellQuote(JSON.stringify({ mcpServers: settings.mcpServers }))}`);
      }
      if (flags.length === 0) return agent;
      return {
        ...agent,
        buildPrintCommand: (options) => {
          const printed = agent.buildPrintCommand(options);
          return { ...printed, command: `${printed.command} ${flags.join(" ")}` };
        },
      };
    }
    case "codex":
      return buildCodexAgent(model, effort);
    case "copilot":
      return copilot(model, { effort: effort as never });
    case "cursor":
      return cursor(model);
    case "opencode":
      return opencode(model, effort === undefined ? undefined : { variant: effort });
    case "pi":
      return pi(model, { thinking: effort as never });
    case "antigravity": {
      const command = findAgy();
      return antigravity(model, command === undefined ? undefined : { command });
    }
  }
}

/** The real path of `agy` on the host's `PATH`, or undefined when there is none. */
export function findAgy(pathVariable: string | undefined = process.env.PATH): string | undefined {
  for (const dir of (pathVariable ?? "").split(delimiter)) {
    if (!dir) continue;
    const file = join(dir, "agy");
    try {
      accessSync(file, constants.X_OK);
      return realpathSync(file);
    } catch {}
  }
  return undefined;
}

/**
 * Why an Antigravity run cannot start, or undefined when it can: `agy` must be on the host and Isengard's sign-in
 * must exist. The message names the command that fixes it.
 */
export function antigravityRefusal(): string | undefined {
  if (!findAgy()) {
    return "Antigravity needs `agy`, which was not found on your PATH. Install the Antigravity CLI (https://antigravity.google), then run `isengard login antigravity`.";
  }
  if (!existsSync(antigravityTokenFile())) {
    return `Antigravity has no sign-in for Isengard (${antigravityTokenFile()} is missing). Run \`isengard login antigravity\`.`;
  }
  return undefined;
}

/**
 * Why a Codex run cannot start, or undefined when it can: `codex` must be on the host and Isengard's sign-in must exist.
 * The message names the command that fixes it. Nothing is run and nothing is read: `codex` changes its home even for
 * `--version`, before the folder has been cleaned.
 */
export function codexRefusal(pathVariable: string | undefined = process.env.PATH): string | undefined {
  const result = codexProgram(pathVariable);
  return "refusal" in result ? result.refusal : undefined;
}

/**
 * Why a provider has no sign-in to run with in a project, or undefined when it has one or Isengard knows of none it
 * needs. `cwd` is the project's root directory and `sandbox` the one its agents run in.
 */
export function signInRefusal(provider: ProviderName, project: { cwd: string; sandbox: SandboxName }): string | undefined {
  if (provider === "antigravity") return antigravityRefusal();
  if (provider === "codex") return codexRefusal();
  if (provider === "claude-code") return claudeCodeRefusal(project.cwd, project.sandbox);
  return undefined;
}

/** Why a provider cannot run now (a missing program or sign-in, with what fixes it), or undefined when it can. */
export type ProviderRefusal = (provider: ProviderName) => string | undefined;

export interface RefusalOptions {
  /** The project's root directory. */
  cwd: string;
  /** A stand-in sandbox, passed in by a test or a script. */
  sandbox?: SandboxProvider | undefined;
  /** Replaces the real check, for tests. */
  providerRefusal?: ProviderRefusal | undefined;
}

/**
 * The check of a provider's sign-in for a command. A stand-in sandbox counts as `no-sandbox`: it runs with an
 * environment of its own, so the project's `.sandcastle/.env` says nothing about it.
 */
export function refusalCheck(options: RefusalOptions, config: { sandbox: SandboxName }): ProviderRefusal {
  const sandbox = options.sandbox === undefined ? config.sandbox : "no-sandbox";
  return options.providerRefusal ?? ((provider) => signInRefusal(provider, { cwd: options.cwd, sandbox }));
}

/** Where `agy` looks for its token, inside the sandbox. */
const SANDBOX_TOKEN_FILE = "~/.gemini/antigravity-cli/antigravity-oauth-token";

/** The command, run when an Antigravity sandbox is ready, that links the shared token file to where `agy` looks for it. */
export function tokenLinkCommand(): string {
  return `mkdir -p ~/.gemini/antigravity-cli && ln -sf ${shellQuote(antigravityTokenFile())} ${SANDBOX_TOKEN_FILE}`;
}

/**
 * Whether a sandbox gets the Antigravity sign-in link. Only a sandbox Isengard builds does: a stand-in one passed in by
 * a test or a script (`noSandbox()`) runs the link on the host, where it would replace the sign-in in the real home,
 * or in the home of the agent that ran the script.
 */
function linksSignIn(provider: ProviderName, builtByIsengard: boolean): boolean {
  return provider === "antigravity" && builtByIsengard;
}

/**
 * The commands to run, in this order, when a sandbox is ready: the sign-in link first (see `linksSignIn`), then the
 * project's `setup` commands. `createReadySandbox` runs them.
 */
export function readyCommands(provider: ProviderName, setup: readonly string[], builtByIsengard: boolean): string[] {
  return [...(linksSignIn(provider, builtByIsengard) ? [tokenLinkCommand()] : []), ...setup];
}

/**
 * Wraps a sandbox so that each agent run in it, retros included, first gets its sign-in ready again.
 * The sign-in is prepared only for sandboxes Isengard builds.
 *
 * - Antigravity: the sign-in is linked again. Anything that ran before in the same sandbox (an earlier role, a script
 *   or test an agent ran, `agy` saving a renewed token) may have replaced the link with a file of its own, which cuts
 *   every later agent off from the shared sign-in.
 * - Codex: the sign-in folder is cleaned on the host (`prepareCodexHome`). An agent can write to it, and a file left
 *   there, such as settings that name a command, must not reach the next agent or the developer's computer.
 */
export function withSignInReady(sandbox: Sandbox, provider: ProviderName, builtByIsengard: boolean): Sandbox {
  if (provider === "codex") {
    return {
      ...sandbox,
      run: (options) => withCodexSignIn(() => {
        if (builtByIsengard) prepareCodexHome();
        return sandbox.run(options);
      }),
    };
  }
  if (!linksSignIn(provider, builtByIsengard)) return sandbox;
  return {
    ...sandbox,
    run: async (options) => {
      const linked = await sandbox.exec(tokenLinkCommand());
      if (linked.exitCode !== 0) {
        throw new Error(`Could not link the Antigravity sign-in in the sandbox: ${linked.stderr.trim() || `exit code ${String(linked.exitCode)}`}`);
      }
      return sandbox.run(options);
    },
  };
}

/** A host path given to a sandbox at the same path; only Codex's sign-in folder is writable. */
export interface SandboxMount {
  readonly hostPath: string;
  readonly sandboxPath: string;
  readonly readonly: boolean;
}

export interface SandboxOptions {
  readonly env?: Record<string, string>;
  readonly mounts?: readonly SandboxMount[];
}

export interface SandboxFactories {
  readonly bwrap?: (options?: SandboxOptions) => SandboxProvider;
  readonly docker?: (options?: SandboxOptions) => SandboxProvider;
  readonly podman?: (options?: SandboxOptions) => SandboxProvider;
  readonly seatbelt?: (options?: SandboxOptions) => SandboxProvider;
  readonly "no-sandbox"?: (options?: SandboxOptions) => SandboxProvider;
}

async function buildHostSandbox(factories?: SandboxFactories, options?: SandboxOptions): Promise<SandboxProvider> {
  const create = factories?.["no-sandbox"] ?? (await import("@ai-hero/sandcastle/sandboxes/no-sandbox")).noSandbox;
  return options === undefined ? create() : create(options);
}

/** Host commands inherit process.env. Blank the Analysis inputs in ordinary host sandbox commands. */
export function withoutAnalysisEnv(names: readonly string[]): Record<string, string> {
  return Object.fromEntries([...names, "ISENGARD_BRANCH", "ISENGARD_BASE", "ISENGARD_COMMIT"].map((name) => [name, ""]));
}

/**
 * `bwrap` starts with an empty environment. Without a shell named there, Claude Code takes the first zsh it finds,
 * and zsh fails a command whose unquoted wildcard matches no file.
 */
const CLAUDE_CODE_BWRAP_ENV = { CLAUDE_CODE_SHELL: "/bin/bash" };

/** The credentials a Codex sandbox never sees: the other providers', and the API keys Codex would bill or log out over. */
const CODEX_BLANKED_ENV = { CLAUDE_CODE_OAUTH_TOKEN: "", ANTHROPIC_API_KEY: "", CODEX_API_KEY: "", OPENAI_API_KEY: "" };

/**
 * A Codex sandbox gets Isengard's sign-in folder, cleaned first, writable as a whole, so that a renewal saved by
 * replacing `auth.json` is kept. Sandcastle's `bwrap` mounts a folder only at its own path, which `CODEX_HOME` names.
 * `codex` and Node need no mount: the sandbox already offers the developer's `PATH`, read-only.
 */
function codexBwrapOptions(glossary: readonly GlossaryMount[]): SandboxOptions {
  const folder = realpathSync(prepareCodexHome());
  return {
    env: { ...CODEX_BLANKED_ENV, CODEX_HOME: folder },
    mounts: [{ hostPath: folder, sandboxPath: folder, readonly: false }, ...glossary],
  };
}

function agentBwrapOptions(provider: ProviderName, glossary: readonly GlossaryMount[]): SandboxOptions | undefined {
  if (provider === "claude-code") return { env: CLAUDE_CODE_BWRAP_ENV, mounts: glossary };
  if (provider === "codex") return codexBwrapOptions(glossary);
  if (provider !== "antigravity") return glossary.length > 0 ? { mounts: glossary } : undefined;
  return {
    env: { CLAUDE_CODE_OAUTH_TOKEN: "", ANTHROPIC_API_KEY: "" },
    mounts: [...glossaryMount(antigravityTokenFile()), ...glossaryMount(findAgy()), ...glossary],
  };
}

/** Gradle's wrapper and Gradle itself can keep downloads only under the home that bwrap preserves. */
function bwrapOptions(options?: SandboxOptions): SandboxOptions {
  return { ...options, env: { GRADLE_USER_HOME: "/home/agent/.gradle", ...options?.env } };
}

const DOCKER_PACKAGE_CACHE_PATH = "/home/agent/.isengard-package-cache";

function withPackageCacheMount(
  create: (options?: SandboxOptions) => SandboxProvider,
  options: SandboxOptions | undefined,
  cache: PackageCacheCopy | undefined,
  target?: string,
): SandboxProvider {
  const cold = () => create(options);
  if (cache === undefined || !existsSync(cache.directory)) return cold();
  try {
    const directory = realpathSync(cache.directory);
    const sandboxPath = target ?? directory;
    const provider = create({
      ...options,
      mounts: [
        ...(options?.mounts ?? []),
        { hostPath: directory, sandboxPath, readonly: true },
      ],
    });
    return Object.assign(provider, { [packageCacheMount]: { ...cache, directory, sandboxPath, cold } });
  } catch (error) {
    if (existsSync(cache.directory)) throw error;
    return cold();
  }
}

function resolveMountPath(path: string | undefined): string | undefined {
  return path === undefined ? undefined : realpathSync(path);
}

async function loadSandboxFactory(
  name: Exclude<SandboxName, "no-sandbox">,
  factories?: SandboxFactories,
): Promise<(options?: SandboxOptions) => SandboxProvider> {
  const custom = factories?.[name];
  if (custom !== undefined) return custom;
  switch (name) {
    case "bwrap":
      return (await import("@ai-hero/sandcastle/sandboxes/bwrap")).bwrap;
    case "docker":
      return (await import("@ai-hero/sandcastle/sandboxes/docker")).docker;
    case "podman":
      return (await import("@ai-hero/sandcastle/sandboxes/podman")).podman;
    case "seatbelt":
      return (await import("@ai-hero/sandcastle/sandboxes/seatbelt")).seatbelt;
  }
}

/**
 * Builds the sandbox provider the project chose from those Sandcastle offers. An Antigravity ticket's `bwrap`
 * sandbox gets the token file and `agy` itself read-only (the host's home is not on the sandbox's `PATH`), and has
 * the other provider's credentials blanked; any other provider's sandbox gets neither. A Codex ticket's `bwrap`
 * sandbox gets Isengard's Codex sign-in folder, cleaned and writable, with every other credential blanked; no other
 * provider's sandbox gets that folder. A Claude Code ticket's `bwrap`
 * sandbox gets bash as its shell. When `glossary` is set, every sandbox except `no-sandbox` mounts that resolved host
 * file read-only: at its host path for `bwrap` and `seatbelt`, and at `/home/agent/shared-glossary.md` for `docker`
 * and `podman`.
 * Every `bwrap` sandbox gets `GRADLE_USER_HOME` so Gradle downloads persist between commands.
 * `bwrap` and Docker mount the active package cache fill read-only when one is supplied.
 */
export async function buildSandbox(
  name: SandboxName,
  provider: ProviderName = "claude-code",
  glossary?: string,
  factories?: SandboxFactories,
  cache?: PackageCacheCopy,
  analysisNames?: readonly string[],
): Promise<SandboxProvider> {
  if (name === "no-sandbox") {
    return buildHostSandbox(factories, analysisNames === undefined ? undefined : { env: withoutAnalysisEnv(analysisNames) });
  }
  const hostPath = resolveMountPath(glossary);
  const extra = glossaryMount(hostPath, glossarySandboxPath(name, hostPath));
  const create = await loadSandboxFactory(name, factories);
  if (name === "bwrap") return withPackageCacheMount(create, bwrapOptions(agentBwrapOptions(provider, extra)), cache);
  const options = extra.length > 0 ? { mounts: extra } : undefined;
  if (name === "docker") return withPackageCacheMount(create, options, cache, DOCKER_PACKAGE_CACHE_PATH);
  return create(options);
}

/**
 * Builds the sandbox for commands that run with no agent, such as a merge's check.
 */
export async function buildSandboxWithoutAgent(
  name: SandboxName,
  factories?: SandboxFactories,
  cache?: PackageCacheCopy,
  env?: Record<string, string>,
): Promise<SandboxProvider> {
  const options = env === undefined ? undefined : { env };
  if (name === "no-sandbox") return buildHostSandbox(factories, options);
  const create = await loadSandboxFactory(name, factories);
  if (name === "bwrap") return withPackageCacheMount(create, bwrapOptions(options), cache);
  if (name === "docker" && cache !== undefined) return withPackageCacheMount(create, options, cache, DOCKER_PACKAGE_CACHE_PATH);
  return options === undefined ? create() : create(options);
}

const CLAUDE_CODE = "claude-code";
const MODEL_EVENTS = new Set(["init", "result", "thread.started", "session.start"]);

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const objectValue = (value: unknown) => isObject(value) ? value : undefined;

function streamObject(line: string): Record<string, unknown> | undefined {
  if (!line.startsWith("{")) return;
  try {
    const raw: unknown = JSON.parse(line);
    return objectValue(raw);
  } catch {
    return undefined;
  }
}

const tokenCount = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : null;

function claudeUsage(raw: unknown): Tokens | undefined {
  const usage = objectValue(raw);
  if (!usage) return;
  const tokens = {
    input: tokenCount(usage.input_tokens),
    output: tokenCount(usage.output_tokens),
    cacheRead: tokenCount(usage.cache_read_input_tokens),
    cacheWrite: tokenCount(usage.cache_creation_input_tokens),
  };
  return Object.values(tokens).some((value) => value !== null) ? tokens : undefined;
}

function claudeRunUsage() {
  const messages = new Map<string, Tokens>();
  let anonymous: Tokens | undefined;
  let result: Tokens | undefined;
  return {
    read(line: Record<string, unknown>) {
      if (line.type === "result") result = claudeUsage(line.usage) ?? result;
      if (line.type !== "assistant") return;
      const message = objectValue(line.message);
      const usage = claudeUsage(message?.usage);
      if (!usage) return;
      // Claude can repeat one message's usage with each content block of the message.
      if (typeof message?.id === "string") messages.set(message.id, usage);
      else anonymous = addTokens(anonymous, usage);
    },
    tokens() {
      if (result) return result;
      let total = anonymous;
      for (const usage of messages.values()) total = addTokens(total, usage);
      return total;
    },
  };
}

function openCodeStepUsage(line: Record<string, unknown>): Tokens | undefined {
  if (line.type !== "step_finish") return;
  const usage = objectValue(objectValue(line.part)?.tokens);
  if (!usage) return;
  const cache = objectValue(usage.cache);
  // OpenCode already separates reasoning from output and cache from input.
  const output = tokenCount(usage.output);
  const reasoning = tokenCount(usage.reasoning);
  const tokens = {
    input: tokenCount(usage.input),
    output: output === null && reasoning === null ? null : (output ?? 0) + (reasoning ?? 0),
    cacheRead: tokenCount(cache?.read),
    cacheWrite: tokenCount(cache?.write),
  };
  return Object.values(tokens).some((value) => value !== null) ? tokens : undefined;
}

function cursorResultUsage(line: Record<string, unknown>): Tokens | undefined {
  if (line.type !== "result") return;
  return cursorUsage(line) ?? cursorUsage(objectValue(line.usage));
}

function cursorUsage(usage: Record<string, unknown> | undefined): Tokens | undefined {
  if (!usage) return;
  const tokens = {
    input: tokenCount(usage.inputTokens ?? usage.input_tokens),
    output: tokenCount(usage.outputTokens ?? usage.output_tokens),
    cacheRead: tokenCount(usage.cacheReadTokens ?? usage.cachedInputTokens ?? usage.cached_input_tokens),
    cacheWrite: tokenCount(usage.cacheWriteTokens ?? usage.cache_creation_input_tokens),
  };
  return Object.values(tokens).some((value) => value !== null) ? tokens : undefined;
}

function modelEvent(line: Record<string, unknown>): string | undefined {
  const event = line.type === "system" ? line.subtype : line.type ?? line.event;
  return typeof event === "string" && MODEL_EVENTS.has(event) ? event : undefined;
}

function reportedModel(line: Record<string, unknown>): string | undefined {
  const event = modelEvent(line);
  if (!event) return;
  const details = objectValue(event === "session.start" ? line.data : line[event]);
  const model = line.model ?? details?.model ?? details?.selectedModel;
  if (typeof model === "string" && model.trim()) return model;
  const names = Object.keys(objectValue(line.modelUsage) ?? {});
  return names.length === 1 ? names.at(0) : undefined;
}

/** A fresh collector for one Run, also readable when Sandcastle throws before returning iterations. */
export function withRunTotals(agent: AgentProvider) {
  const claude = agent.name === CLAUDE_CODE ? claudeRunUsage() : undefined;
  const perMessage = agent.name === "pi";
  let streamed: Tokens | undefined;
  let model: string | undefined;
  const wrapped: AgentProvider = {
    ...agent,
    parseStreamLine(line) {
      const raw = streamObject(line);
      if (raw) {
        model = reportedModel(raw) ?? model;
        claude?.read(raw);
        const step = agent.name === "opencode" ? openCodeStepUsage(raw) : undefined;
        if (step) streamed = addTokens(streamed, step);
        if (agent.name === "cursor") streamed = cursorResultUsage(raw) ?? streamed;
      }
      const events = agent.parseStreamLine(line);
      for (const event of events) {
        if (event.type !== "usage") continue;
        const usage = sumUsage([event]);
        streamed = perMessage ? addTokens(streamed, usage) : usage;
      }
      return events;
    },
  };
  return {
    agent: wrapped,
    tokens: (iterations?: Parameters<typeof sumUsage>[0]) => {
      // Sandcastle's Claude session usage can come from an earlier turn on resume.
      if (claude) return claude.tokens() ?? streamed;
      // Sandcastle returns only the last assistant call for Pi.
      if (perMessage && streamed) return streamed;
      return iterations?.some((iteration) => iteration.usage !== undefined) ? sumUsage(iterations) : streamed;
    },
    model: () => model,
  };
}

export function runModelFields(settings: AgentSettings, reported?: string): Pick<RunRecord, "model" | "effort" | "resolvedModel"> {
  const { model, effort, provider } = settings;
  return {
    model,
    ...(effort && provider !== "antigravity" && provider !== "cursor" ? { effort } : {}),
    ...(reported && reported !== model ? { resolvedModel: reported } : {}),
  };
}

/** Remembers the last session id the agent's stream reported, so a run that threw can still be resumed. */
export function withSessionId(agent: AgentProvider): { agent: AgentProvider; sessionId: () => string | undefined } {
  let id: string | undefined;
  const wrapped: AgentProvider = {
    ...agent,
    parseStreamLine: (line) => {
      const events = agent.parseStreamLine(line);
      for (const event of events) if (event.type === "session_id" && event.sessionId) id = event.sessionId;
      return events;
    },
  };
  return { agent: wrapped, sessionId: () => id };
}
