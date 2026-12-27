import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtemp, mkdir, cp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SERVER = fileURLToPath(new URL("../server.mjs", import.meta.url));
const INDEX = fileURLToPath(new URL("../index.html", import.meta.url));
const REAL_FIXTURE = fileURLToPath(new URL("./fixtures/role-hash/projects/hash-trial/", import.meta.url));

let tmp, projects, port, child;

const spare = () => new Promise((resolve, reject) => {
  const s = createServer();
  s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
  s.on("error", reject);
});

const get = async (path) => (await fetch(`http://127.0.0.1:${port}${path}`)).json();

async function writeLog(project, file, text) {
  const dir = join(projects, project, ".sandcastle", "logs");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, file), text);
}

async function writeJson(project, rel, data) {
  const full = join(projects, project, rel);
  await mkdir(join(full, ".."), { recursive: true });
  await writeFile(full, JSON.stringify(data));
}

async function writeText(project, rel, text) {
  const full = join(projects, project, rel);
  await mkdir(join(full, ".."), { recursive: true });
  await writeFile(full, text);
}

const isengardLog = (startedAt, tail = "") =>
  `\n--- Run started: ${startedAt} ---\nIteration 1/1\nAgent started\nRead(src/app.ts)\n${tail}`;

const standaloneLog = (agent, branch, tail = "") =>
  `--- Run started: 2026-01-01T10:00:00Z ---\n  Agent: ${agent}\n  Branch: ${branch}\nAgent started\nRead(file.txt)\n${tail}`;

before(async () => {
  tmp = await mkdtemp(join(tmpdir(), "palantir-hover-"));
  projects = join(tmp, "projects");
  await mkdir(projects);

  const now = new Date();
  const iso = (offsetMs) => new Date(now.getTime() + offsetMs).toISOString();

  // 1. Project with Isengard + valid ticketKey: live run, run with record, missing ticket file, non-matching feature
  await writeJson("with-key", ".isengard/config.json", { ticketKey: "[A-Z]+-\\d+" });
  await writeText("with-key", ".scratch/eng-42-watch/issues/02-login.md", "# 02: Login flow\n\nBody text.\n");
  await writeText("with-key", ".scratch/no-key-feat/issues/04-plain.md", "# 1.5x faster scans\n\nBody text.\n");
  await writeText("with-key", ".scratch/eng-42-watch/issues/06-blank-h1.md", "#\nBody line is not a heading\n");
  const keyRecs = [
    {
      schemaVersion: 6, kind: "run", session: "s1", project: "with-key",
      ticket: "eng-42-watch/02", ticketPath: ".scratch/eng-42-watch/issues/02-login.md",
      branch: "sandcastle/eng-42-watch/02-login", role: "reviewer", roleHash: "abc123456789",
      provider: "claude-code", model: "sonnet", startedAt: iso(-120_000), endedAt: iso(-60_000),
      outcome: "no-commits", start: "new", tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 }, commits: [],
    },
    {
      schemaVersion: 6, kind: "run", session: "s1", project: "with-key",
      ticket: "eng-42-watch/05", ticketPath: ".scratch/eng-42-watch/issues/05-missing.md",
      branch: "sandcastle/eng-42-watch/05-missing", role: "implementer", roleHash: "abc123456789",
      provider: "claude-code", model: "opus", startedAt: iso(-240_000), endedAt: iso(-180_000),
      outcome: "committed", start: "new", tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 }, commits: [],
    },
    {
      schemaVersion: 6, kind: "run", session: "s1", project: "with-key",
      ticket: "no-key-feat/04", ticketPath: ".scratch/no-key-feat/issues/04-plain.md",
      branch: "sandcastle/no-key-feat/04-plain", role: "implementer", roleHash: "abc123456789",
      provider: "claude-code", model: "opus", startedAt: iso(-300_000), endedAt: iso(-250_000),
      outcome: "committed", start: "new", tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 }, commits: [],
    },
    {
      schemaVersion: 6, kind: "run", session: "s1", project: "with-key",
      ticket: "eng-42-watch/06", ticketPath: ".scratch/eng-42-watch/issues/06-blank-h1.md",
      branch: "sandcastle/eng-42-watch/06-blank-h1", role: "implementer", roleHash: "abc123456789",
      provider: "claude-code", model: "opus", startedAt: iso(-360_000), endedAt: iso(-310_000),
      outcome: "committed", start: "new", tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 }, commits: [],
    },
  ];
  await writeText("with-key", ".isengard/runs.jsonl", keyRecs.map((r) => JSON.stringify(r)).join("\n") + "\n");
  await writeJson("with-key", ".isengard/status.json", {
    schemaVersion: 2, session: "s-live", startedAt: iso(-30_000), isengardVersion: "0.17.0", pid: process.pid,
    state: "running", queue: [], skipped: [], finished: [], updatedAt: iso(0),
    current: {
      ticket: "eng-42-watch/03", path: ".scratch/eng-42-watch/issues/03-watch.md",
      title: "03: Watch keeps going", role: "implementer", startedAt: iso(-20_000),
      pipeline: [{ role: "implementer", state: "working" }],
    },
  });
  await writeLog("with-key", "sandcastle-eng-42-watch-03-watch-implementer-eng-42-watch-03.log", isengardLog(iso(-20_000), "Edit(src/watch.ts)\n"));
  await writeLog("with-key", "sandcastle-eng-42-watch-02-login-reviewer-eng-42-watch-02.log", isengardLog(iso(-120_000), "Run complete\n"));
  await writeLog("with-key", "sandcastle-eng-42-watch-05-missing-implementer-eng-42-watch-05.log", isengardLog(iso(-240_000), "Run complete\n"));
  await writeLog("with-key", "sandcastle-no-key-feat-04-plain-implementer-no-key-feat-04.log", isengardLog(iso(-300_000), "Run complete\n"));
  await writeLog("with-key", "sandcastle-eng-42-watch-06-blank-h1-implementer-eng-42-watch-06.log", isengardLog(iso(-360_000), "Run complete\n"));

  // 2. Project with Isengard but NO ticketKey setting
  await writeJson("no-setting", ".isengard/config.json", { baseBranch: "main" });
  await writeText("no-setting", ".scratch/eng-99-api/issues/01-first.md", "# 01: First endpoint\n");
  await writeText("no-setting", ".isengard/runs.jsonl", JSON.stringify({
    schemaVersion: 6, kind: "run", session: "s2", project: "no-setting",
    ticket: "eng-99-api/01", ticketPath: ".scratch/eng-99-api/issues/01-first.md",
    branch: "sandcastle/eng-99-api/01-first", role: "implementer", roleHash: "abc123456789",
    provider: "claude-code", model: "opus", startedAt: iso(-120_000), endedAt: iso(-60_000),
    outcome: "committed", start: "new", tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 }, commits: [],
  }) + "\n");
  await writeLog("no-setting", "sandcastle-eng-99-api-01-first-implementer-eng-99-api-01.log", isengardLog(iso(-120_000), "Run complete\n"));

  // 3. Project with invalid ticketKey regex (syntax error)
  await writeJson("bad-regex", ".isengard/config.json", { ticketKey: "[unclosed" });
  await writeText("bad-regex", ".scratch/eng-7-bad/issues/01-broken.md", "# 01: Still reads title\n");
  await writeText("bad-regex", ".isengard/runs.jsonl", JSON.stringify({
    schemaVersion: 6, kind: "run", session: "s3", project: "bad-regex",
    ticket: "eng-7-bad/01", ticketPath: ".scratch/eng-7-bad/issues/01-broken.md",
    branch: "sandcastle/eng-7-bad/01-broken", role: "implementer", roleHash: "abc123456789",
    provider: "claude-code", model: "opus", startedAt: iso(-120_000), endedAt: iso(-60_000),
    outcome: "committed", start: "new", tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 }, commits: [],
  }) + "\n");
  await writeLog("bad-regex", "sandcastle-eng-7-bad-01-broken-implementer-eng-7-bad-01.log", isengardLog(iso(-120_000), "Run complete\n"));

  // 4. Project with empty-matching ticketKey regex (matches empty text -> invalid per engine rules)
  await writeJson("empty-regex", ".isengard/config.json", { ticketKey: ".*" });
  await writeText("empty-regex", ".scratch/eng-8-empty/issues/01-empty.md", "# 01: Empty pattern ignored\n");
  await writeText("empty-regex", ".isengard/runs.jsonl", JSON.stringify({
    schemaVersion: 6, kind: "run", session: "s4", project: "empty-regex",
    ticket: "eng-8-empty/01", ticketPath: ".scratch/eng-8-empty/issues/01-empty.md",
    branch: "sandcastle/eng-8-empty/01-empty", role: "implementer", roleHash: "abc123456789",
    provider: "claude-code", model: "opus", startedAt: iso(-120_000), endedAt: iso(-60_000),
    outcome: "committed", start: "new", tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 }, commits: [],
  }) + "\n");
  await writeLog("empty-regex", "sandcastle-eng-8-empty-01-empty-implementer-eng-8-empty-01.log", isengardLog(iso(-120_000), "Run complete\n"));

  // 5. Project without Isengard (Sandcastle only)
  await writeLog("sandcastle-only", "worker-api.log", standaloneLog("worker-api", "sandcastle/api-fix"));

  // 6. Real Isengard records and Sandcastle logs copied from test/fixtures/role-hash, with its ticket file present
  await cp(REAL_FIXTURE, join(projects, "real-hash"), { recursive: true });
  await writeText("real-hash", ".scratch/n/issues/01-wc.md", "# 01: Count words in files\n\nBody.\n");

  port = await spare();
  child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, PORT: String(port), PROJECTS_DIR: projects, PALANTIR_CONFIG: join(tmp, "none.json"), ISENGARD_HOME: join(tmp, "no-home") },
    stdio: ["ignore", "pipe", "inherit"],
  });
  await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (c) => reject(new Error(`server exited ${c}`)));
    child.stdout.on("data", (d) => { if (String(d).includes("Palantír:")) resolve(); });
  });
});

after(async () => {
  child?.removeAllListeners("exit");
  child?.kill();
  await rm(tmp, { recursive: true, force: true });
});

test("/state sets title and ticketKey for live runs, recorded runs, missing ticket files, no setting, invalid patterns and non-Isengard projects", async () => {
  const s = await get("/state");
  const proj = (name) => s.projects.find((p) => p.name === name);
  const runByFile = (name, file) => proj(name).runs.find((r) => r.file === file);

  // Live run: takes ticket and title from live status, strips leading number, matches ticketKey in capitals
  const live = runByFile("with-key", "sandcastle-eng-42-watch-03-watch-implementer-eng-42-watch-03.log");
  assert.equal(live.ticket, "eng-42-watch/03");
  assert.equal(live.title, "Watch keeps going");
  assert.equal(live.ticketKey, "ENG-42");
  assert.equal(live.role, "implementer");

  // Run with a record: reads first heading of ticket file, strips leading number
  const recorded = runByFile("with-key", "sandcastle-eng-42-watch-02-login-reviewer-eng-42-watch-02.log");
  assert.equal(recorded.ticket, "eng-42-watch/02");
  assert.equal(recorded.title, "Login flow");
  assert.equal(recorded.ticketKey, "ENG-42");

  // Run with a record whose ticket file is missing: title is null, ticketKey still matched
  const missing = runByFile("with-key", "sandcastle-eng-42-watch-05-missing-implementer-eng-42-watch-05.log");
  assert.equal(missing.ticket, "eng-42-watch/05");
  assert.equal(missing.title, null);
  assert.equal(missing.ticketKey, "ENG-42");

  // Non-matching feature + decimal number at start of title stays intact
  const noMatch = runByFile("with-key", "sandcastle-no-key-feat-04-plain-implementer-no-key-feat-04.log");
  assert.equal(noMatch.title, "1.5x faster scans");
  assert.equal(noMatch.ticketKey, null);

  // Empty heading line does not pull the following body line as the title
  const blankH1 = runByFile("with-key", "sandcastle-eng-42-watch-06-blank-h1-implementer-eng-42-watch-06.log");
  assert.equal(blankH1.title, null);
  assert.equal(blankH1.ticketKey, "ENG-42");

  // Project with no ticketKey setting
  const noSetting = runByFile("no-setting", "sandcastle-eng-99-api-01-first-implementer-eng-99-api-01.log");
  assert.equal(noSetting.title, "First endpoint");
  assert.equal(noSetting.ticketKey, null);

  // Project with invalid ticketKey regex (does not fail scan)
  const badRegex = runByFile("bad-regex", "sandcastle-eng-7-bad-01-broken-implementer-eng-7-bad-01.log");
  assert.equal(badRegex.title, "Still reads title");
  assert.equal(badRegex.ticketKey, null);

  // Project with empty-matching ticketKey regex (does not fail scan)
  const emptyRegex = runByFile("empty-regex", "sandcastle-eng-8-empty-01-empty-implementer-eng-8-empty-01.log");
  assert.equal(emptyRegex.title, "Empty pattern ignored");
  assert.equal(emptyRegex.ticketKey, null);

  // Project without Isengard
  const standalone = runByFile("sandcastle-only", "worker-api.log");
  assert.equal(standalone.title, null);
  assert.equal(standalone.ticketKey, null);

  // Real Isengard run records and Sandcastle logs
  const realImpl = runByFile("real-hash", "sandcastle-n-01-wc-implementer-n-01.log");
  assert.equal(realImpl.ticket, "n/01");
  assert.equal(realImpl.title, "Count words in files");
  assert.equal(realImpl.ticketKey, null);
  const realRev = runByFile("real-hash", "sandcastle-n-01-wc-reviewer-n-01.log");
  assert.equal(realRev.ticket, "n/01");
  assert.equal(realRev.title, "Count words in files");
});

async function loadHoverHelpers() {
  const html = await readFile(INDEX, "utf8");
  const escSrc = html.match(/const esc = .*\n/)[0];
  const shortBranchSrc = html.match(/const shortBranch = .*\n/)[0];
  const runWordSrc = html.match(/const runWord = .*\n/)[0];
  const isLiveSrc = html.match(/const isLive = .*\n/)[0];
  const dimsSrc = html.match(/const COLS = .*\n/)[0];
  const hoverSrc = html.match(/const SPRITE_MARGIN = [\s\S]*?\nconst hoverLabelHtml = [\s\S]*?\n};\n/)[0];
  const fn = new Function(
    `${escSrc}\n${shortBranchSrc}\n${runWordSrc}\n${isLiveSrc}\n${dimsSrc}\n${hoverSrc}\nreturn { hoverLabelLines, hoverLabelHtml, agentAtPoint };`,
  );
  return { html, ...fn() };
}

test("hoverLabelLines formats key, no key, no title, no ticket, live run and finished run", async () => {
  const { hoverLabelLines } = await loadHoverHelpers();

  // Key + title + live run with tool call
  assert.deepEqual(
    hoverLabelLines({
      ticket: "eng-42-watch/03", ticketKey: "ENG-42", title: "Watch keeps going",
      role: "implementer", status: "running", phase: "working",
      actions: [{ kind: "phase", text: "Agent started" }, { kind: "tool", tool: "Bash", text: "npm test" }],
    }),
    ["ENG-42 · Watch keeps going", "implementer · Bash: npm test"],
  );

  // No key + title + live run with text step
  assert.deepEqual(
    hoverLabelLines({
      ticket: "agent-activity/01", ticketKey: null, title: "Hovering over an agent",
      role: "reviewer", status: "running", phase: "working",
      actions: [{ kind: "text", text: "Checking server.mjs" }],
    }),
    ["agent-activity/01 · Hovering over an agent", "reviewer · Checking server.mjs"],
  );

  // No title (ticket id alone) + live run with no actions (falls back to phase)
  assert.deepEqual(
    hoverLabelLines({
      ticket: "eng-42-watch/05", ticketKey: "ENG-42", title: null,
      role: "implementer", status: "running", phase: "preparing", actions: [],
    }),
    ["eng-42-watch/05", "implementer · preparing"],
  );

  // No ticket (Sandcastle without Isengard): agent name and short branch
  assert.deepEqual(
    hoverLabelLines({
      ticket: null, ticketKey: null, title: null,
      agent: "worker-api", branch: "sandcastle/api-fix",
      role: "worker", status: "running", phase: "working",
      actions: [{ kind: "tool", tool: "Read", text: "index.js" }],
    }),
    ["worker-api · api-fix", "worker · Read: index.js"],
  );

  // Finished run with record outcome
  assert.deepEqual(
    hoverLabelLines({
      ticket: "agent-activity/01", ticketKey: null, title: "Hovering over an agent",
      role: "reviewer", status: "done", outcome: "no-commits",
      actions: [{ kind: "tool", tool: "Read", text: "server.mjs" }],
    }),
    ["agent-activity/01 · Hovering over an agent", "reviewer · no changes"],
  );

  // Finished run without record (falls back to status)
  assert.deepEqual(
    hoverLabelLines({
      ticket: null, ticketKey: null, title: null,
      agent: "worker-api", branch: "sandcastle/api-fix",
      role: "worker", status: "done", actions: [],
    }),
    ["worker-api · api-fix", "worker · done"],
  );
});

test("HTML in a title or a step shows as escaped text in hoverLabelHtml", async () => {
  const { hoverLabelHtml } = await loadHoverHelpers();
  const out = hoverLabelHtml({
    ticket: "feat/01", ticketKey: null,
    title: `<img src=x onerror=alert(1)> & "quote"`,
    role: "implementer", status: "running", phase: "working",
    actions: [{ kind: "text", text: `<script>boom()</script>` }],
  });
  assert.match(out, /&lt;img src=x onerror=alert\(1\)&gt; &amp; &quot;quote&quot;/);
  assert.match(out, /&lt;script&gt;boom\(\)&lt;\/script&gt;/);
  assert.doesNotMatch(out, /<img/);
  assert.doesNotMatch(out, /<script>/);
});

test("agentAtPoint handles scaled canvas, margin, overlapping agents and empty ground", async () => {
  const { agentAtPoint } = await loadHoverHelpers();
  // Logical canvas 160x96 scaled 3x to 480x288 at viewport offset (50, 100)
  const rect = { left: 50, top: 100, width: 480, height: 288 };
  const toScreen = (cx, cy) => [rect.left + cx * 3, rect.top + cy * 3];

  const a = { key: "a", w: { x: 40, y: 40 } }; // sprite center at canvas (44, 40)
  const b = { key: "b", w: { x: 46, y: 40 } }; // sprite center at canvas (50, 40) — overlaps a!

  // Point right on a's left side (canvas 40, 40): closer to a (d=4) than b (d=10)
  assert.equal(agentAtPoint([a, b], ...toScreen(40, 40), rect), a);

  // Point closer to b (canvas 49, 40): closer to b (d=1) than a (d=5)
  assert.equal(agentAtPoint([a, b], ...toScreen(49, 40), rect), b);

  // Point just outside sprite edge (8px) but inside small margin (e.g. 10px from center of a -> canvas 34, 40)
  assert.equal(agentAtPoint([a], ...toScreen(34, 40), rect), a);

  // Pointer over empty ground far from agents (canvas 120, 80)
  assert.equal(agentAtPoint([a, b], ...toScreen(120, 80), rect), null);

  // Pointer outside the canvas
  assert.equal(agentAtPoint([a, b], 10, 10, rect), null);
});

test("hover label lives outside #app and survives page refreshes on a map and on a card, and hides when its agent leaves", async () => {
  const html = await readFile(INDEX, "utf8");
  // Confirm #hover-label is outside <main id="app">
  assert.match(html, /<main id="app"><\/main>\s*<div id="hover-label"/);

  // Slice the hover controller and evaluate it with a minimal fake DOM
  const escSrc = html.match(/const esc = .*\n/)[0];
  const shortBranchSrc = html.match(/const shortBranch = .*\n/)[0];
  const runWordSrc = html.match(/const runWord = .*\n/)[0];
  const isLiveSrc = html.match(/const isLive = .*\n/)[0];
  const dimsSrc = html.match(/const COLS = .*\n/)[0];
  const runKeySrc = html.match(/const runKey = .*\n/)[0];
  const controllerSrc = html.match(/\/\/ ======================= hover label =======================[\s\S]*?\/\/ ======================= demo data/)[0]
    .replace(/\/\/ ======================= demo data$/, "");

  const listeners = {};
  const labelEl = { hidden: true, innerHTML: "", offsetWidth: 200, offsetHeight: 40, style: {} };
  const mapCanvas = {
    dataset: { p: "alpha" }, width: 160, height: 96, style: {},
    matches: (s) => s === "canvas.map",
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 320, bottom: 192, width: 320, height: 192 }),
  };
  let cardSprites = [];
  const makeSprite = (project, key) => ({
    dataset: { runProject: project, runKey: key },
    closest: (s) => (s === "[data-run-key]" ? null : null),
    getBoundingClientRect: () => ({ left: 20, top: 60, right: 68, bottom: 108, width: 48, height: 48 }),
  });
  const doc = {
    addEventListener: (ev, fn) => { (listeners[`doc:${ev}`] ??= []).push(fn); },
    getElementById: (id) => (id === "hover-label" ? labelEl : null),
    querySelectorAll: (sel) => {
      if (sel === "canvas.map") return state.variant === "C" ? [mapCanvas] : [];
      if (sel === "[data-run-key]") return cardSprites;
      return [];
    },
  };
  const win = { innerWidth: 1024, innerHeight: 768 };
  const state = { current: null, places: { alpha: { id: "shire" } }, variant: "C" };
  const walker = { x: 40, y: 40, tx: 5, ty: 5 };

  const env = new Function(
    "document", "window", "addEventListener", "walkerFor", "getState",
    `${escSrc}\n${shortBranchSrc}\n${runWordSrc}\n${isLiveSrc}\n${dimsSrc}\n${runKeySrc}
    let current = null, places = {}, variant = "C";
    function setEnv(s, v) { current = s; places = getState().places; variant = v; }
    ${controllerSrc}
    return { setEnv, syncHover, clearHover, hoveredMapKey };`,
  )(
    doc, win,
    (ev, fn) => { (listeners[ev] ??= []).push(fn); },
    () => walker,
    () => state,
  );

  // --- Map scenario (Variant C) ---
  const liveRun1 = {
    file: "implementer-feat-01.log", ticket: "eng-1-demo/01", ticketKey: "ENG-1", title: "Build label",
    role: "implementer", status: "running", phase: "working",
    actions: [{ kind: "tool", tool: "Read", text: "server.mjs" }],
  };
  env.setEnv({ projects: [{ name: "alpha", runs: [liveRun1] }] }, "C");
  // Move pointer onto walker (center at canvas 44,40 -> screen 88,80 on 2x canvas)
  for (const fn of listeners.mousemove) fn({ target: mapCanvas, clientX: 88, clientY: 80 });
  assert.equal(labelEl.hidden, false);
  assert.match(labelEl.innerHTML, /ENG-1 · Build label/);
  assert.match(labelEl.innerHTML, /implementer · Read: server\.mjs/);
  assert.equal(mapCanvas.style.cursor, "pointer");
  assert.equal(env.hoveredMapKey(), "alpha|implementer-feat-01.log", "walker is frozen while hovered");

  // Refresh the page with a new latest step: label survives and updates without hiding
  const liveRun2 = { ...liveRun1, actions: [{ kind: "tool", tool: "Edit", text: "index.html" }] };
  env.setEnv({ projects: [{ name: "alpha", runs: [liveRun2] }] }, "C");
  env.syncHover();
  assert.equal(labelEl.hidden, false);
  assert.match(labelEl.innerHTML, /implementer · Edit: index\.html/);

  // Moving pointer onto empty ground hides label and unfreezes walker so it walks on
  for (const fn of listeners.mousemove) fn({ target: mapCanvas, clientX: 280, clientY: 180 });
  assert.equal(labelEl.hidden, true);
  assert.equal(env.hoveredMapKey(), null);
  assert.equal(mapCanvas.style.cursor, "");

  // Hover again, then agent finishes on next refresh: label goes away and walker unfreezes
  for (const fn of listeners.mousemove) fn({ target: mapCanvas, clientX: 88, clientY: 80 });
  assert.equal(labelEl.hidden, false);
  const doneRun = { ...liveRun2, status: "done", outcome: "committed" };
  env.setEnv({ projects: [{ name: "alpha", runs: [doneRun] }] }, "C");
  env.syncHover();
  assert.equal(labelEl.hidden, true);
  assert.equal(env.hoveredMapKey(), null);
  assert.equal(mapCanvas.style.cursor, "");

  // --- Card scenario (Variant A) ---
  state.variant = "A";
  const sp1 = makeSprite("alpha", "alpha|implementer-feat-01.log");
  sp1.closest = (s) => (s === "[data-run-key]" ? sp1 : null);
  cardSprites = [sp1];
  env.setEnv({ projects: [{ name: "alpha", runs: [liveRun1] }] }, "A");
  for (const fn of listeners.mouseover) fn({ target: sp1 });
  assert.equal(labelEl.hidden, false);
  assert.match(labelEl.innerHTML, /ENG-1 · Build label/);

  // Refresh rebuilds cards with brand new sprite DOM element and updated step
  const sp2 = makeSprite("alpha", "alpha|implementer-feat-01.log");
  sp2.closest = (s) => (s === "[data-run-key]" ? sp2 : null);
  cardSprites = [sp2];
  env.setEnv({ projects: [{ name: "alpha", runs: [liveRun2] }] }, "A");
  env.syncHover();
  assert.equal(labelEl.hidden, false, "label survives card refresh");
  assert.match(labelEl.innerHTML, /implementer · Edit: index\.html/);

  // An async mouseout from the old sprite to its replacement for the same run keeps the label up
  for (const fn of listeners.mouseout) fn({ target: sp1, relatedTarget: sp2 });
  assert.equal(labelEl.hidden, false, "label stays up when moving to replacement sprite of same run");

  // Moving the pointer over non-sprite content clears a sprite hover even if mouseout was missed
  const plainEl = { matches: () => false, closest: () => null };
  for (const fn of listeners.mousemove) fn({ target: plainEl, clientX: 400, clientY: 300 });
  assert.equal(labelEl.hidden, true, "mousemove off sprite clears hover if mouseout was missed");

  // Hover again, then run disappears from project on next refresh: label hides
  for (const fn of listeners.mouseover) fn({ target: sp2 });
  assert.equal(labelEl.hidden, false);
  cardSprites = [];
  env.setEnv({ projects: [{ name: "alpha", runs: [] }] }, "A");
  env.syncHover();
  assert.equal(labelEl.hidden, true);

  // Leaving the document viewport hides an active label
  cardSprites = [sp2];
  env.setEnv({ projects: [{ name: "alpha", runs: [liveRun2] }] }, "A");
  for (const fn of listeners.mouseover) fn({ target: sp2 });
  assert.equal(labelEl.hidden, false);
  for (const fn of listeners["doc:mouseleave"]) fn();
  assert.equal(labelEl.hidden, true);
});

test("the label stays clear of the page's scrollbar when the agent is at the right edge", async () => {
  const html = await readFile(INDEX, "utf8");
  const src = html.match(/function placeHoverLabel[\s\S]*?\n}\n/)[0];
  const place = new Function("window", "document", `${src} return placeHoverLabel;`)(
    { innerWidth: 1024, innerHeight: 768 }, { documentElement: { clientWidth: 1009 } },
  );
  const el = { style: {}, offsetWidth: 200, offsetHeight: 40 };
  place(el, { left: 990, right: 1006, top: 300, bottom: 316 });
  assert.equal(parseInt(el.style.left) + el.offsetWidth, 1009 - 8);
});

test("demo runs have made-up titles, and at least one has a ticketKey", async () => {
  const html = await readFile(INDEX, "utf8");
  const rangeSrc = html.match(/const range = .*\n/)[0];
  const fmtResetSrc = html.match(/const fmtResetTime = [\s\S]*?\n};\n/)[0];
  const demoBlock = html.slice(
    html.indexOf("// ======================= demo data"),
    html.indexOf("// ======================= wiring"),
  );
  const fn = new Function(
    "PLACE_ORDER",
    `${rangeSrc}\n${fmtResetSrc}\n${demoBlock}\nreturn demoProjects();`,
  );
  const demo = fn(["shire", "rivendell"]);
  const runs = demo.flatMap((p) => p.runs);
  assert.ok(runs.length > 0);
  assert.ok(runs.every((r) => typeof r.title === "string" && r.title.length > 0), "every demo run has a title");
  assert.ok(runs.some((r) => typeof r.ticketKey === "string" && r.ticketKey.length > 0), "at least one demo run has a ticketKey");
});
