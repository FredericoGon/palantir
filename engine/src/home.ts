import { existsSync, mkdirSync, writeFileSync } from "node:fs";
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
