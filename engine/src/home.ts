import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, rmSync, writeFileSync, type Stats } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Finding } from "./retro.ts";

/** Isengard's home: the developer's private lessons and setup issues. Never inside a project, never committed. */
export function isengardHome(): string {
  return process.env.ISENGARD_HOME || join(homedir(), ".isengard");
}

export type HomeKind = "role-lesson" | "project-lesson" | "setup-issue" | "glossary-suggestion";

export interface FindingSource {
  role: string;
  project: string;
  ticket: string;
  session: string;
  /** When the run started, as an ISO time. */
  startedAt: string;
}

const slugOf = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50)
    .replace(/-+$/, "") || "finding";

/** Where a finding of this kind is kept under Isengard's home. */
export const folderFor = (kind: HomeKind) => (kind === "setup-issue" ? "setup-issues" : join("lessons", "inbox"));

/** Writes one finding as its own markdown file, `<date>-<role>-<slug>.md`, and returns the file's path. */
export function writeFinding(kind: HomeKind, finding: Finding, source: FindingSource): string {
  const dir = join(isengardHome(), folderFor(kind));
  mkdirSync(dir, { recursive: true });
  const base = `${source.startedAt.slice(0, 10)}-${slugOf(source.role)}-${slugOf(finding.summary)}`;
  let file = join(dir, `${base}.md`);
  for (let n = 2; existsSync(file); n++) file = join(dir, `${base}-${n}.md`);
  const front = [
    "---",
    `kind: ${kind}`,
    `role: ${JSON.stringify(source.role)}`,
    `project: ${JSON.stringify(source.project)}`,
    `ticket: ${JSON.stringify(source.ticket)}`,
    `session: ${JSON.stringify(source.session)}`,
    `started: ${JSON.stringify(source.startedAt)}`,
    "---",
  ];
  const body = [`# ${finding.summary.replace(/\s+/g, " ")}`, "", finding.detail.trim()];
  if (finding.command) body.push("", "Command:", "", "```", finding.command, "```");
  writeFileSync(file, `${[...front, "", ...body].join("\n")}\n`);
  return file;
}

/** The sign-in made for Isengard alone: the `HOME` of every `agy` that Isengard runs on the host. */
export const antigravityHome = () => join(isengardHome(), "antigravity");

/** Where `agy` keeps its token when `HOME` is the sign-in folder. Isengard only checks that it exists and shares its path. */
export const antigravityTokenFile = () => join(antigravityHome(), ".gemini", "antigravity-cli", "antigravity-oauth-token");

/** The environment for running `agy` on the host against Isengard's sign-in: its own `HOME`, and no system password store. */
export function antigravityEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base, HOME: antigravityHome(), DBUS_SESSION_BUS_ADDRESS: "disabled:" };
  delete env.XDG_RUNTIME_DIR;
  return env;
}

/** The sign-in made for Isengard alone: `CODEX_HOME` for every `codex` command Isengard runs. */
export const codexHome = (): string => join(isengardHome(), "codex");

/** Where captured Codex sessions are kept on the host: `<Isengard's home>/sessions/codex`. */
export const codexSessionsDir = (): string => join(isengardHome(), "sessions", "codex");

/** Where Codex keeps its ChatGPT sign-in under `CODEX_HOME`. Treated as private: never printed or copied. */
export const codexAuthFile = (): string => join(codexHome(), "auth.json");

/** Controlled settings Isengard writes into `<Isengard's home>/codex/config.toml` before every use. */
export const codexConfigFile = (): string => join(codexHome(), "config.toml");

export const CODEX_CONFIG_TOML = [
  'cli_auth_credentials_store = "file"',
  'forced_login_method = "chatgpt"',
  'project_doc_fallback_filenames = ["CLAUDE.md"]',
  "",
].join("\n");

/** The environment for running `codex` on the host against Isengard's sign-in: isolated `CODEX_HOME` and no API keys. */
export function codexEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base, CODEX_HOME: codexHome() };
  delete env.OPENAI_API_KEY;
  delete env.CODEX_API_KEY;
  return env;
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  return typeof error.code === "string" ? error.code : undefined;
}

function lstatOrUndefined(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return undefined;
    throw error;
  }
}

/** Opens a folder and every folder under it to their owner. Links are never followed. */
function openFolders(path: string): void {
  if (!lstatOrUndefined(path)?.isDirectory()) return;
  chmodSync(path, 0o700);
  for (const entry of readdirSync(path)) openFolders(join(path, entry));
}

/** Deletes `path` and all it holds, even folders an agent left read-only, which would otherwise stop the deletion. */
export function removeCompletely(path: string): void {
  openFolders(path);
  rmSync(path, { recursive: true, force: true });
}

/**
 * Prepares Isengard's isolated Codex home before every use: ensures mode 0700, refuses an existing `auth.json` that is
 * not an ordinary file, removes every other entry and rewrites Isengard's controlled `config.toml`. Works on first use
 * when `auth.json` does not exist yet.
 */
export function prepareCodexHome(folder: string = codexHome()): string {
  const existing = lstatOrUndefined(folder);
  if (existing !== undefined && !existing.isDirectory()) {
    throw new Error(`Codex sign-in path ${folder} is not a directory.`);
  }
  if (existing === undefined) mkdirSync(folder, { recursive: true, mode: 0o700 });
  chmodSync(folder, 0o700);
  const authPath = join(folder, "auth.json");
  const authStat = lstatOrUndefined(authPath);
  if (authStat !== undefined && !authStat.isFile()) {
    throw new Error(
      `Codex sign-in file ${authPath} is not an ordinary file. Remove it with \`isengard login codex --remove\` and sign in again.`,
    );
  }
  for (const entry of readdirSync(folder)) {
    if (entry === "auth.json") continue;
    removeCompletely(join(folder, entry));
  }
  writeFileSync(join(folder, "config.toml"), CODEX_CONFIG_TOML, { mode: 0o600 });
  return folder;
}
