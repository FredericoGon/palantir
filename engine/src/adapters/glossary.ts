import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { glossaryProblemMessage } from "../core/glossary.ts";

/** Why the shared glossary cannot be read before an agent starts: a watch tells it apart from a failed check and tries again later. */
export class GlossaryNotReadyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GlossaryNotReadyError";
  }
}

export type GlossaryResolution =
  { readonly ok: true; readonly path: string } | { readonly ok: false; readonly problem: string };

function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  return typeof error.code === "string" ? error.code : undefined;
}

function tryRealpath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/**
 * Resolves `configured` relative to the project folder `cwd` (never expanding `~`), checks that it leads to a
 * readable regular file, and returns the canonical full path with links resolved or the user-facing problem message.
 */
export function resolveGlossary(cwd: string, configured: string): GlossaryResolution {
  const fullPath = resolve(cwd, configured);
  let stats;
  try {
    stats = statSync(fullPath);
  } catch (error: unknown) {
    const code = errorCode(error);
    const kind = code === "ENOENT" ? "missing" : "unreadable";
    return {
      ok: false,
      problem: glossaryProblemMessage(configured, fullPath, kind, code),
    };
  }
  const real = tryRealpath(fullPath);
  if (!stats.isFile()) {
    const kind = stats.isDirectory() ? "directory" : "not-a-file";
    return { ok: false, problem: glossaryProblemMessage(configured, real, kind) };
  }
  try {
    accessSync(real, constants.R_OK);
  } catch (error: unknown) {
    return {
      ok: false,
      problem: glossaryProblemMessage(configured, real, "unreadable", errorCode(error)),
    };
  }
  return { ok: true, path: real };
}

/** The reason the shared glossary cannot be read, or `undefined` when it is usable or not configured. */
export function glossaryProblem(cwd: string, configured: string | undefined): string | undefined {
  if (configured === undefined) return undefined;
  const resolved = resolveGlossary(cwd, configured);
  return resolved.ok ? undefined : resolved.problem;
}

/**
 * Throws `GlossaryNotReadyError` when a glossary is configured and cannot be read as a regular file, before any branch
 * is cut, agent started or record written. Skips when `starting` is false or no glossary is configured. Returns the
 * resolved real path when ready, or `undefined`.
 */
export function checkGlossary(
  cwd: string,
  configured: string | undefined,
  starting = true,
): string | undefined {
  if (!starting || configured === undefined) return undefined;
  const resolved = resolveGlossary(cwd, configured);
  if (!resolved.ok) throw new GlossaryNotReadyError(resolved.problem);
  return resolved.path;
}
