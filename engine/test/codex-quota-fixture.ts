import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { codexHome } from "../src/home.ts";

const fixtures = join(import.meta.dirname, "fixtures", "codex");
export const trialReply = readFileSync(join(fixtures, "rate-limits.json"), "utf8");
export const trialReadAt = new Date("2026-12-24T15:15:00Z");
export const trialLimits = [
  { label: "5-hour", remaining: 0.83, resetsAt: "2026-12-24T18:50:32.000Z" },
  { label: "7-day", remaining: 0.97, resetsAt: "2026-12-31T13:50:32.000Z" },
];

export function fakeCodexAppServer(response: string, mode = "reply"): string {
  const root = dirname(codexHome());
  const trace = join(root, "quota-trace");
  writeFileSync(
    join(root, "test-bin", "codex"),
    `#!/usr/bin/env node
const fs = require("node:fs");
const { createInterface } = require("node:readline");
const trace = ${JSON.stringify(trace)};
const home = ${JSON.stringify(codexHome())};
if (process.argv.slice(2).join(" ") !== "app-server" ||
    process.env.CODEX_HOME !== home || process.cwd() !== home ||
    "OPENAI_API_KEY" in process.env || "CODEX_API_KEY" in process.env ||
    fs.existsSync("discard-me")) process.exit(2);
const respond = (message) => console.log(JSON.stringify(message));
let phase = 0;
let acknowledged = false;
const mode = ${JSON.stringify(mode)};
createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  fs.appendFileSync(trace, request.method + "\\n");
  if (phase === 0 && request.method === "initialize" && request.params?.clientInfo?.name) {
    if (mode === "initialize-error") respond({ id: request.id, error: { code: -32603 } });
    else setTimeout(() => {
      acknowledged = true;
      respond({ id: request.id, result: {} });
    }, 20);
  } else if (phase === 1 && acknowledged && request.method === "initialized" && request.id === undefined) {
    respond({ method: "account/rateLimits/updated", params: {} });
  } else if (phase === 2 && request.method === "account/rateLimits/read") {
    if (mode === "exit") process.exit(1);
    if (mode === "closed-output") fs.closeSync(1);
    if (mode === "unusable") respond({ id: request.id, result: {} });
    if (mode === "reply") {
      respond({ result: {}, id: request.id + 100 });
      respond({ ...JSON.parse(${JSON.stringify(response)}), id: request.id });
    }
    if (mode === "delayed") setTimeout(() => {
      respond({ ...JSON.parse(${JSON.stringify(response)}), id: request.id });
    }, 750);
  } else process.exit(3);
  phase++;
});
`,
  );
  return trace;
}
