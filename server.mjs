// Palantír: read-only viewer for Sandcastle runs across a folder of projects.
// Run: node server.mjs   (then open http://localhost:4321, ?variant=A|B|C, &demo=1 for fake live runs)
// Zero dependencies. Never writes anywhere; only reads .sandcastle/logs and .sandcastle/worktrees.

import { createServer } from "node:http";
import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Optional local settings, gitignored: see palantir.config.example.json.
const CONFIG_PATH = process.env.PALANTIR_CONFIG ?? fileURLToPath(new URL("./palantir.config.json", import.meta.url));
async function loadConfig() { try { return JSON.parse(await readFile(CONFIG_PATH, "utf8")); } catch { return {}; } }
const expandHome = (p) => p.replace(/^~(?=$|[\\/])/, homedir());

const START_CONFIG = await loadConfig();
const ROOT = expandHome(process.env.PROJECTS_DIR ?? START_CONFIG.projectsDir ?? join(homedir(), "projects"));
const PORT = Number(process.env.PORT ?? 4321);
const LIVE_WINDOW_MS = 90_000; // no end marker + log touched within this → "running"
const MAX_RUNS_PER_PROJECT = 12;

const PHASES = [
  "Copying to worktree",
  "Setting up sandbox",
  "Expanding shell expressions",
  "Agent started",
  "Agent stopped",
  "Capturing session",
  "Collecting commits",
];

const roleOf = (agent) => (agent ?? "agent").toLowerCase().split(/[-:_/ ]/)[0] || "agent";

function parseRun(text) {
  // A log file may hold several appended runs; keep the last one.
  const sections = text.split(/^--- Run started: /m);
  const last = sections.at(-1);
  const lines = last.split("\n");
  const run = {
    startedAt: lines[0].replace(/ ---\s*$/, "").trim() || null,
    agent: null, sandbox: null, branch: null, maxIter: null,
    iteration: 0, phase: "starting", ended: null, error: null,
    toolCalls: 0, contextWindow: null, actions: [],
  };
  let agentTalking = false;
  for (const raw of lines.slice(1)) {
    const line = raw.trimEnd();
    if (!line) continue;
    let m;
    if ((m = line.match(/^\s+Agent: (.+)/))) { run.agent = m[1]; continue; }
    if ((m = line.match(/^\s+Sandbox: (.+)/))) { run.sandbox = m[1]; continue; }
    if ((m = line.match(/^\s+Branch: (.+)/))) { run.branch = m[1]; continue; }
    if ((m = line.match(/^\s+Max iterations: (\d+)/))) { run.maxIter = +m[1]; continue; }
    if ((m = line.match(/^Iteration (\d+)\/(\d+)/))) {
      run.iteration = +m[1]; run.maxIter = +m[2]; run.phase = "preparing";
      run.actions.push({ kind: "phase", text: line }); continue;
    }
    if ((m = line.match(/^Context window: (.+)/))) { run.contextWindow = m[1]; continue; }
    if (/^Run complete/.test(line)) { run.ended = "done"; run.phase = "done"; run.actions.push({ kind: "phase", text: line }); continue; }
    // Sandcastle's own failure markers count anywhere; a bare "error" line only outside agent chatter.
    if (/^(Agent invocation failed|Git sync failed|Run failed)/.test(line) || (!agentTalking && /^error\b/i.test(line))) {
      run.ended = "failed"; run.error = line; run.phase = "failed"; continue;
    }
    const phase = PHASES.find((p) => line.startsWith(p));
    if (phase) {
      if (phase === "Agent started") { agentTalking = true; run.phase = "working"; }
      else if (phase === "Agent stopped") { agentTalking = false; run.phase = "wrapping up"; }
      else if (!/done/.test(line)) run.phase = phase.toLowerCase();
      run.actions.push({ kind: "phase", text: line });
      continue;
    }
    if (!agentTalking) continue;
    if ((m = line.match(/^([A-Z][A-Za-z_]+)\((.*)/))) {
      run.toolCalls++;
      run.actions.push({ kind: "tool", tool: m[1], text: m[2].slice(0, 140) });
      continue;
    }
    if (/^\s/.test(line)) continue; // continuation of a multi-line tool arg
    if (/<promise>COMPLETE<\/promise>/.test(line)) { run.actions.push({ kind: "phase", text: "signalled COMPLETE" }); continue; }
    run.actions.push({ kind: "text", text: line.slice(0, 200) });
  }
  run.actions = run.actions.slice(-8);
  return run;
}

async function safeReaddir(p) { try { return await readdir(p); } catch { return []; } }

async function scan() {
  const projects = [];
  for (const name of (await safeReaddir(ROOT)).sort()) {
    const sc = join(ROOT, name, ".sandcastle");
    const logDir = join(sc, "logs");
    const logs = (await safeReaddir(logDir)).filter((f) => f.endsWith(".log"));
    if (!logs.length) continue;
    const worktrees = await safeReaddir(join(sc, "worktrees"));
    const runs = [];
    for (const file of logs) {
      const path = join(logDir, file);
      const [st, text] = await Promise.all([stat(path), readFile(path, "utf8")]);
      const run = parseRun(text);
      const age = Date.now() - st.mtimeMs;
      run.status = run.ended ?? (age < LIVE_WINDOW_MS ? "running" : "stalled");
      run.role = roleOf(run.agent);
      run.file = file;
      run.updatedAt = st.mtime.toISOString();
      run.worktreePresent = worktrees.some((w) => run.branch?.replaceAll("/", "-").endsWith(w) || run.branch?.endsWith(w));
      runs.push(run);
    }
    runs.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    projects.push({ name, worktrees, runs: runs.slice(0, MAX_RUNS_PER_PROJECT) });
  }
  const { places = {}, roles = {} } = await loadConfig();
  return { root: ROOT, scannedAt: new Date().toISOString(), config: { places, roles }, projects };
}

const html = new URL("./index.html", import.meta.url);
createServer(async (req, res) => {
  if (req.url.startsWith("/state")) {
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(await scan()));
    return;
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(await readFile(html));
}).listen(PORT, "127.0.0.1", () => console.log(`Palantír: http://localhost:${PORT}  (scanning ${ROOT})`));
