import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { SandboxName } from "../config.ts";
import { hasClaudeSignIn, missingTokenMessage } from "../core/docker-ready.ts";

/** The text of the project's `.sandcastle/.env`, or undefined when there is none to read. */
export function readSandcastleEnv(cwd: string): string | undefined {
  try {
    return readFileSync(join(cwd, ".sandcastle", ".env"), "utf8");
  } catch {
    return undefined;
  }
}

/**
 * Why Claude Code has no sign-in in the project's sandbox, or undefined when it has one. It is never tried. Two
 * sandboxes always pass here: `no-sandbox`, where the agent runs with the developer's own environment and sign-in, and
 * `docker`, whose own checks look for the token after the engine and the image (see `checkDocker`).
 */
export function claudeCodeRefusal(cwd: string, sandbox: SandboxName): string | undefined {
  if (sandbox === "no-sandbox" || sandbox === "docker") return undefined;
  return hasClaudeSignIn(readSandcastleEnv(cwd), process.env)
    ? undefined
    : missingTokenMessage(sandbox);
}
