import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Gives a test's git project a made-up Claude Code token, as a signed-in project has, without making it dirty. */
export function declareClaudeToken(project: string): void {
  mkdirSync(join(project, ".sandcastle"), { recursive: true });
  writeFileSync(join(project, ".sandcastle/.env"), "CLAUDE_CODE_OAUTH_TOKEN=made-up-token\n");
  mkdirSync(join(project, ".git/info"), { recursive: true });
  appendFileSync(join(project, ".git/info/exclude"), ".sandcastle/.env\n");
}
