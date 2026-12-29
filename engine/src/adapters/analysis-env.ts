import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import type { Config } from "../config.ts";
import { git, gitOk } from "../git.ts";

const ENV_FILE = ".isengard/analysis.env";

function encloses(path: string, file: string): boolean {
  const fromPath = relative(path, file);
  return fromPath !== ".." && !fromPath.startsWith(`..${sep}`) && !isAbsolute(fromPath);
}

function refuseCopiedFile(cwd: string, copyPaths: readonly string[], file: string): void {
  if (copyPaths.length === 0) return;
  const realFile = existsSync(file) ? realpathSync(file) : undefined;
  if (
    copyPaths.some((entry) => {
      const source = join(cwd, entry);
      return (
        encloses(source, file) ||
        (realFile !== undefined && existsSync(source) && encloses(realpathSync(source), realFile))
      );
    })
  ) {
    throw new Error(`"copyToWorktree" must not copy ${ENV_FILE} or a directory containing it.`);
  }
}

/** The credential file's path once it is known to be safe from agents; undefined when there is none. */
function safeEnvFile(cwd: string, copyPaths: readonly string[]): string | undefined {
  if (git(cwd, "ls-files", "--", ENV_FILE) !== "") {
    throw new Error(
      `${ENV_FILE} is tracked by Git. Remove it from the index and add /${ENV_FILE} to .gitignore.`,
    );
  }
  const file = join(cwd, ENV_FILE);
  refuseCopiedFile(cwd, copyPaths, file);
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info) return undefined;
  if (!gitOk(cwd, "check-ignore", "--quiet", "--", ENV_FILE)) {
    throw new Error(`${ENV_FILE} must be ignored by Git. Add /${ENV_FILE} to .gitignore.`);
  }
  if (!info.isFile()) throw new Error(`${ENV_FILE} must be a regular file.`);
  return file;
}

function fileValues(text: string, names: ReadonlySet<string>): Map<string, string> {
  const values = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const split = line.indexOf("=");
    if (split === -1) continue;
    const name = line.slice(0, split);
    if (names.has(name)) values.set(name, line.slice(split + 1));
  }
  return values;
}

/** Refuses a credential file that agents would get through Git or `copyToWorktree`. Needs no credential to be set. */
export function refuseExposedAnalysisEnv(
  cwd: string,
  { analysis, copyToWorktree }: Pick<Config, "analysis" | "copyToWorktree">,
): void {
  if (analysis !== undefined) safeEnvFile(cwd, copyToWorktree);
}

/** Resolves credentials for the Analysis sandbox from the command's project folder. */
export function resolveAnalysisEnv(
  cwd: string,
  { analysis, copyToWorktree }: Pick<Config, "analysis" | "copyToWorktree">,
): Record<string, string> {
  if (analysis === undefined) return {};
  const names = new Set(analysis.env);
  const file = safeEnvFile(cwd, copyToWorktree);
  const fromFile = fileValues(file === undefined ? "" : readFileSync(file, "utf8"), names);
  const host = new Map(Object.entries(process.env));
  const entries = new Map<string, string>();
  for (const name of names) {
    const inHost = host.get(name);
    const value = inHost === undefined || inHost === "" ? fromFile.get(name) : inHost;
    if (!value) {
      throw new Error(
        `Missing Analysis credential ${name}. Set it in the environment or in ${ENV_FILE}.`,
      );
    }
    if (value.includes("\0")) {
      throw new Error(`Analysis credential ${name} in ${ENV_FILE} contains a null byte.`);
    }
    entries.set(name, value);
  }
  return Object.fromEntries(entries);
}
