import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { request as httpRequest } from "node:http";
import { createServer } from "node:net";
import { mkdtemp, mkdir, copyFile, readFile, writeFile, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SERVER = fileURLToPath(new URL("../server.mjs", import.meta.url));
const INDEX = fileURLToPath(new URL("../index.html", import.meta.url));
const FIXTURES = fileURLToPath(new URL("./fixtures/activity/logs/", import.meta.url));

let tmp, projects, port, child;

const spare = () => new Promise((resolve, reject) => {
  const s = createServer();
  s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
  s.on("error", reject);
});

const rawGet = (path, headers = {}) => new Promise((resolve, reject) => {
  const req = httpRequest({ host: "127.0.0.1", port, path, method: "GET", headers }, (res) => {
    let body = "";
    res.setEncoding("utf8");
    res.on("data", (d) => { body += d; });
    res.on("end", () => {
      let json = null;
      try { json = JSON.parse(body); } catch {}
      resolve({ status: res.statusCode, body, json });
    });
  });
  req.on("error", reject);
  req.end();
});

before(async () => {
  tmp = await mkdtemp(join(tmpdir(), "palantir-activity-"));
  projects = join(tmp, "projects");
  const proj = join(projects, "alpha");
  const logDir = join(proj, ".sandcastle", "logs");
  await mkdir(logDir, { recursive: true });

  // Copy real scrubbed fixtures from both providers (Claude Code and Antigravity)
  for (const name of [
    "claude-heredoc-implementer.log",
    "claude-heredoc-implementer-retro.log",
    "claude-two-attempts-implementer.log",
    "claude-two-attempts-implementer-retro.log",
    "claude-live-implementer.log",
    "antigravity-implementer.log",
  ]) {
    await copyFile(join(FIXTURES, name), join(logDir, name));
  }

  // A failed run log with Sandcastle error marker
  await writeFile(
    join(logDir, "failed-run.log"),
    "\n--- Run started: 2026-12-10T10:00:00.000Z ---\nIteration 1/1\nSetting up sandbox\nSetting up sandbox done (0.1s)\nAgent started\nBash(npm test)\nAgent stopped\nAgent invocation failed: exited with code 1\n",
  );

  // An unusual log whose multi-line command never closes with ')' before the next tool call
  await writeFile(
    join(logDir, "unclosed-cmd.log"),
    "\n--- Run started: 2026-12-10T11:00:00.000Z ---\nIteration 1/1\nAgent started\nBash(echo line-one\necho line-two\nRead(src/app.ts)\nAll done.\nAgent stopped\nRun complete: agent finished after 1 iteration(s).\n",
  );

  // Single-line commands with quoted '<<' and truncated commands ending in '…)' must not swallow subsequent messages
  await writeFile(
    join(logDir, "quoted-arrows.log"),
    "\n--- Run started: 2026-12-10T11:30:00.000Z ---\nIteration 1/1\nAgent started\nBash(grep -n '<<' server.mjs 'test/activity.test.mjs')\nFound the scanner.\nBash(grep \"<<'EOF'\" server.mjs)\nChecked EOF references too.\nBash(cat > big.txt <<'EOF'\nline 1\nline 2…)\nFinished after truncation.\nAgent stopped\nRun complete: agent finished after 1 iteration(s).\n",
  );

  // A file over 2 MB (single attempt whose start is past the 2 MB tail)
  const chunk = "Bash(echo padding-line-for-size-check-0123456789abcdef)\n";
  const repeats = Math.ceil((2.2 * 1024 * 1024) / chunk.length);
  const huge = "\n--- Run started: 2026-12-10T12:00:00.000Z ---\nIteration 1/1\nAgent started\nFIRST_LINE_MARKER_SHOULD_BE_CUT\n"
    + chunk.repeat(repeats)
    + "Bash(echo final-tail-command)\nFinal message after the 2 MB cut.\nAgent stopped\nRun complete: agent finished after 1 iteration(s).\n";
  await writeFile(join(logDir, "huge.log"), huge);

  // Refusal targets: a non-log file, a nested file, and a symlink escaping .sandcastle/logs/
  await writeFile(join(logDir, "notes.txt"), "not a log\n");
  await mkdir(join(logDir, "sub"), { recursive: true });
  await writeFile(join(logDir, "sub", "nested.log"), "\n--- Run started: 2026-12-10T10:00:00.000Z ---\n");
  const secret = join(proj, "outside.log");
  await writeFile(secret, "secret outside logs folder\n");
  await symlink(secret, join(logDir, "escape.log"));
  await symlink(join(logDir, "claude-heredoc-implementer-retro.log"), join(logDir, "retro-alias.log"));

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

test("GET /activity returns live log, finished Claude log with retro & heredoc, Antigravity log without retro, multi-attempt log and failed log", async () => {
  // 1. Live log (no end marker, fresh mtime)
  const live = await rawGet("/activity?project=alpha&file=claude-live-implementer.log");
  assert.equal(live.status, 200);
  assert.equal(live.json.status, "running");
  assert.equal(live.json.earlierAttempts, 0);
  assert.equal(live.json.retro, null);
  assert.ok(live.json.entries.some((e) => e.kind === "phase" && e.text === "Agent started"));
  assert.ok(live.json.entries.some((e) => e.kind === "tool" && e.tool === "Bash" && e.text.includes("math.test.js")));

  // 2. Finished Claude Code log with retro and here-documents whose bodies look like messages
  const claude = await rawGet("/activity?project=alpha&file=claude-heredoc-implementer.log");
  assert.equal(claude.status, 200);
  assert.equal(claude.json.status, "done");
  assert.equal(claude.json.earlierAttempts, 0);
  assert.ok(claude.json.retro, "finished run with -retro.log includes retro");
  assert.ok(claude.json.retro.entries.some((e) => e.kind === "message" && e.text.includes("Looking back at the run")));

  // Every here-document body that looks like prose/markdown must stay inside its Bash tool entry, never as a message
  const messages = claude.json.entries.filter((e) => e.kind === "message");
  const tools = claude.json.entries.filter((e) => e.kind === "tool");
  assert.ok(
    tools.some((e) => e.tool === "Bash" && e.text.includes("## Isengard's home") && e.text.includes("Role lessons and setup issues are yours")),
    "README heredoc prose stays inside its Bash command",
  );
  assert.ok(
    tools.some((e) => e.tool === "Bash" && e.text.includes("02: Findings go where they belong") && e.text.includes("Key decisions:") && e.text.includes("Co-Authored-By:")),
    "commit message heredoc prose stays inside its Bash command",
  );
  assert.ok(
    !messages.some((e) => e.text.includes("## Isengard's home") || e.text.includes("Key decisions:") || e.text.includes("Co-Authored-By:")),
    "heredoc body must not leak into message entries",
  );
  // Real agent messages are still messages
  assert.ok(messages.some((e) => e.text.includes("Implementation is in place and typechecks.")));
  assert.ok(messages.some((e) => e.text.includes("Ticket 02 is committed.")));

  // 3. Finished Antigravity log without retro (heredoc body contains lines ending in ')')
  const ag = await rawGet("/activity?project=alpha&file=antigravity-implementer.log");
  assert.equal(ag.status, 200);
  assert.equal(ag.json.status, "done");
  assert.equal(ag.json.earlierAttempts, 0);
  assert.equal(ag.json.retro, null);
  const agTools = ag.json.entries.filter((e) => e.kind === "tool");
  const agMessages = ag.json.entries.filter((e) => e.kind === "message");
  assert.ok(
    agTools.some((e) => e.tool === "Bash" && e.text.includes("def char_count") && e.text.includes("return len(text)") && e.text.includes("sed -i")),
    "Antigravity heredoc with ')' lines belongs wholly to its Bash command",
  );
  assert.ok(
    !agMessages.some((e) => e.text.includes("sed -i") || e.text.includes("return len(text)")),
    "lines inside/after Antigravity heredoc do not leak as messages",
  );
  assert.ok(agMessages.some((e) => e.text.includes("I added `char_count` to `textstats/counts.py`")));

  // 4. Multi-attempt log (2 attempts -> earlierAttempts: 1, latest attempt only + retro)
  // Also verifies a multi-line quoted `git commit -qm "...todayIn(city)\n\nKey decisions:..."` stays inside its Bash command
  const multi = await rawGet("/activity?project=alpha&file=claude-two-attempts-implementer.log");
  assert.equal(multi.status, 200);
  assert.equal(multi.json.status, "done");
  assert.equal(multi.json.earlierAttempts, 1);
  assert.ok(multi.json.retro, "multi-attempt run includes its retro");
  const multiTools = multi.json.entries.filter((e) => e.kind === "tool");
  const multiMessages = multi.json.entries.filter((e) => e.kind === "message");
  assert.ok(
    multiTools.some((e) => e.tool === "Bash" && e.text.includes("Key decisions:") && e.text.includes("Co-Authored-By:")),
    "multi-line quoted commit message stays inside its Bash command even when its first line ends in ')'",
  );
  assert.ok(
    !multiMessages.some((e) => e.text.includes("Key decisions:") || e.text.includes("Co-Authored-By:")),
    "quoted commit message body does not leak into agent messages",
  );
  assert.ok(multiMessages.some((e) => e.text.includes("The Lisbon test now skips")), "latest attempt message is returned");
  const multiJoined = multi.json.entries.map((e) => e.text).join("\n");
  assert.ok(!multiJoined.includes("### Question 1"), "earlier attempt is excluded");

  // 5. Quoted '<<' in single-line commands and truncated heredocs ending in '…)' do not swallow following messages
  const arrows = await rawGet("/activity?project=alpha&file=quoted-arrows.log");
  assert.equal(arrows.status, 200);
  const arrowMessages = arrows.json.entries.filter((e) => e.kind === "message").map((e) => e.text);
  assert.deepEqual(arrowMessages, ["Found the scanner.", "Checked EOF references too.", "Finished after truncation."]);

  // 6. Failed run log
  const failed = await rawGet("/activity?project=alpha&file=failed-run.log");
  assert.equal(failed.status, 200);
  assert.equal(failed.json.status, "failed");
  assert.ok(failed.json.entries.some((e) => e.kind === "error" && e.text.includes("Agent invocation failed")));
});

test("no line of an attempt is lost for Claude, Antigravity, multi-attempt or unclosed commands", async () => {
  for (const file of [
    "claude-heredoc-implementer.log",
    "claude-two-attempts-implementer.log",
    "antigravity-implementer.log",
    "unclosed-cmd.log",
    "quoted-arrows.log",
  ]) {
    const raw = await readFile(join(projects, "alpha", ".sandcastle", "logs", file), "utf8");
    const lastAttemptLines = raw
      .split(/^--- Run started: /m)
      .at(-1)
      .split("\n")
      .slice(1)
      .map((l) => l.replace(/\r$/, ""))
      .filter((l) => l.trim() !== "");

    const res = await rawGet(`/activity?project=alpha&file=${encodeURIComponent(file)}`);
    assert.equal(res.status, 200, `${file} should succeed`);
    // Reconstruct every emitted entry back to log lines (wrapping tools as Name(firstLine, ...rest))
    const emitted = res.json.entries
      .flatMap((e) => {
        if (e.kind !== "tool") return e.text.split("\n");
        const parts = e.text.split("\n");
        return [`${e.tool}(${parts[0]}`, ...parts.slice(1)];
      })
      .filter((l) => l.trim() !== "");

    let cursor = 0;
    for (const line of lastAttemptLines) {
      // Allow stripping the closing ')' of a tool call when the raw line was closed by ')'
      const stripped = line.endsWith(")") ? line.slice(0, -1) : null;
      const found = emitted.findIndex((out, idx) => idx >= cursor && (out === line || (stripped !== null && out === stripped)));
      assert.notEqual(found, -1, `line lost in ${file}: ${JSON.stringify(line)}`);
      cursor = found + 1;
    }
  }
});

test("a file over 2 MB returns its end and the first entry says the start is missing", async () => {
  const res = await rawGet("/activity?project=alpha&file=huge.log");
  assert.equal(res.status, 200);
  assert.equal(res.json.status, "done");
  assert.ok(res.json.entries.length > 0);
  assert.equal(res.json.entries[0].kind, "phase");
  assert.match(res.json.entries[0].text, /start.*(?:omitted|missing)|2 MB/i);

  const joined = res.json.entries.map((e) => e.text).join("\n");
  assert.ok(!joined.includes("FIRST_LINE_MARKER_SHOULD_BE_CUT"), "start past 2 MB was cut off");
  assert.ok(
    res.json.entries.some((e) => e.kind === "tool" && e.tool === "Bash" && e.text === "echo final-tail-command"),
    "tool call at the end is parsed properly",
  );
  assert.ok(
    res.json.entries.some((e) => e.kind === "message" && e.text.includes("Final message after the 2 MB cut.")),
    "agent message at the end is parsed properly",
  );
});

test("GET /activity refuses paths, .., escaping symlinks, non-log files, retro names, unknown projects, foreign Host and foreign Origin", async () => {
  const cases = [
    ["path with slash", "/activity?project=alpha&file=sub/nested.log", {}, 400],
    ["absolute path", "/activity?project=alpha&file=/etc/passwd", {}, 400],
    ["dot-dot traversal", "/activity?project=alpha&file=../outside.log", {}, 400],
    ["bare dot-dot", "/activity?project=alpha&file=..", {}, 400],
    ["dot-dot inside name", "/activity?project=alpha&file=a..b.log", {}, 400],
    ["symlink leaving logs", "/activity?project=alpha&file=escape.log", {}, 400],
    ["non-log file", "/activity?project=alpha&file=notes.txt", {}, 400],
    ["retro log by own name", "/activity?project=alpha&file=claude-heredoc-implementer-retro.log", {}, 400],
    ["symlink to retro log", "/activity?project=alpha&file=retro-alias.log", {}, 400],
    ["unknown project", "/activity?project=nope&file=claude-live-implementer.log", {}, 404],
    ["foreign Host", "/activity?project=alpha&file=claude-live-implementer.log", { host: `evil.example:${port}` }, 403],
    ["foreign Origin", "/activity?project=alpha&file=claude-live-implementer.log", { origin: "http://evil.example" }, 403],
    ["https Origin", "/activity?project=alpha&file=claude-live-implementer.log", { origin: `https://localhost:${port}` }, 403],
  ];

  for (const [label, path, headers, expected] of cases) {
    const res = await rawGet(path, headers);
    assert.equal(res.status, expected, `${label}: expected ${expected}, got ${res.status} (${res.body})`);
  }

  // Same-origin localhost request is allowed
  const ok = await rawGet("/activity?project=alpha&file=claude-live-implementer.log", {
    host: `localhost:${port}`,
    origin: `http://localhost:${port}`,
  });
  assert.equal(ok.status, 200);
});

async function loadPanelHelpers() {
  const html = await readFile(INDEX, "utf8");
  const escSrc = html.match(/const esc = .*\n/)[0];
  const shortBranchSrc = html.match(/const shortBranch = .*\n/)[0];
  const runWordSrc = html.match(/const runWord = .*\n/)[0];
  const fmtDurSrc = html.match(/const fmtDur = .*\n/)[0];
  const statusWordsSrc = html.match(/const STATUS_WORDS = .*\n/)[0];
  const chipSrc = html.match(/const chip = .*\n/)[0];
  const isLiveSrc = html.match(/const isLive = .*\n/)[0];
  const dimsSrc = html.match(/const COLS = .*\n/)[0];
  const runKeySrc = html.match(/const runKey = .*\n/)[0];
  const hoverHelpersSrc = html.match(/const SPRITE_MARGIN = [\s\S]*?\nconst hoverLabelHtml = [\s\S]*?\n};\n/)[0];
  const panelSrc = html.match(/\/\/ ======================= activity panel =======================[\s\S]*?\/\/ ======================= hover label/)[0]
    .replace(/\/\/ ======================= hover label$/, "");
  return { html, escSrc, shortBranchSrc, runWordSrc, fmtDurSrc, statusWordsSrc, chipSrc, isLiveSrc, dimsSrc, runKeySrc, hoverHelpersSrc, panelSrc };
}

test("HTML in every kind of activity entry, retro entry, and header shows as escaped text", async () => {
  const s = await loadPanelHelpers();
  const fakeDoc = { getElementById: () => null, querySelectorAll: () => [] };
  const env = new Function(
    "document", "addEventListener", "character", "spriteSheet", "fetch", "demoActivity",
    `${s.escSrc}\n${s.shortBranchSrc}\n${s.runWordSrc}\n${s.fmtDurSrc}\n${s.statusWordsSrc}\n${s.chipSrc}\n${s.isLiveSrc}\n${s.dimsSrc}\n${s.runKeySrc}\n${s.hoverHelpersSrc}
    let current = null, places = {}, variant = "C";
    function mapLiveAgents() { return []; }
    function spriteElFor() { return null; }
    ${s.panelSrc}
    return { activityEntryHtml, activityBodyHtml, activityHeaderHtml };`,
  )(
    fakeDoc, () => {}, () => ({ key: "sam", name: "Samwise", role: "implementer" }), () => "data:image/png;base64,x", () => Promise.resolve(), () => null,
  );

  const payload = `<img src=x onerror=alert(1)> & <script>evil()</script>`;
  for (const entry of [
    { kind: "message", text: payload },
    { kind: "tool", tool: "<b>Bash</b>", text: `${payload}\nsecond line <svg onload=1>` },
    { kind: "phase", text: payload },
    { kind: "error", text: payload },
  ]) {
    const out = env.activityEntryHtml(entry);
    assert.doesNotMatch(out, /<img|<script|<svg|<b>Bash<\/b>/, `entry kind=${entry.kind} must escape HTML`);
    assert.match(out, /&lt;img src=x onerror=alert\(1\)&gt;/);
    assert.match(out, /&lt;script&gt;evil\(\)&lt;\/script&gt;/);
  }

  const body = env.activityBodyHtml({
    earlierAttempts: 2,
    entries: [{ kind: "message", text: payload }],
    retro: { entries: [{ kind: "message", text: `<iframe src="javascript:1"></iframe>` }] },
  });
  assert.doesNotMatch(body, /<img|<script|<iframe/);
  assert.match(body, /2 earlier attempts/);
  assert.match(body, /Retro/);
  assert.match(body, /&lt;iframe/);

  const head = env.activityHeaderHtml({
    role: "implementer", status: "running", phase: "working",
    ticket: "feat/01", title: `<script>t()</script>`,
    startedAt: new Date(Date.now() - 60e3).toISOString(),
    actions: [{ kind: "text", text: `<b>step</b>` }],
  }, "running");
  assert.doesNotMatch(head, /<script>|<b>step<\/b>/);
  assert.match(head, /&lt;script&gt;t\(\)&lt;\/script&gt;/);
  assert.match(head, /&lt;b&gt;step&lt;\/b&gt;/);
});

test("activity panel lives outside #app, opens from keyboard on card and timeline, scrolls to newest, survives refresh, and returns focus on close", async () => {
  const s = await loadPanelHelpers();
  // #activity-panel must be outside <main id="app"> and separate from #pane
  assert.match(s.html, /<main id="app"><\/main>[\s\S]*?<div id="pane"[\s\S]*?<aside id="activity-panel"/);
  // spr() renders a real <button> for run sprites (used on cards and timeline) and a <span> for the legend
  const sprSrc = s.html.match(/const spr = [\s\S]*?\n};\n/)[0];
  const sprFn = new Function(
    "character", "spriteSheet", "esc", "runKey", "hoverLabelLines",
    `${sprSrc} return spr;`,
  )(
    () => ({ key: "sam", name: "Samwise", role: "implementer" }),
    () => "data:image/png;base64,x",
    (v) => String(v ?? ""),
    (p, r) => `${p}|${r.file}`,
    () => ["feat/01 · Card run", "implementer · working"],
  );
  const runBtnHtml = sprFn({ file: "run1.log", role: "implementer", status: "running" }, "lg", "alpha");
  assert.match(runBtnHtml, /^<button type="button"[^>]*data-run-project="alpha"[^>]*data-run-key="alpha\|run1\.log"[^>]*aria-label="Open activity for Samwise \(implementer\): feat\/01 · Card run"><\/button>$/);
  const legendHtml = sprFn({ role: "implementer", status: "running" });
  assert.match(legendHtml, /^<span /);

  const listeners = {};
  const focused = [];
  let activeEl = null;
  const makeEl = (id) => {
    const el = {
      id, hidden: true, innerHTML: "", textContent: "", scrollTop: 0, scrollHeight: 420,
      focus() { activeEl = el; focused.push(id); },
      querySelector(sel) { return sel === "#act-close" ? closeBtn : null; },
    };
    return el;
  };
  const panelEl = makeEl("activity-panel");
  const headEl = makeEl("act-head");
  const bodyEl = makeEl("act-body");
  const closeBtn = makeEl("act-close");
  const paneEl = makeEl("pane");

  let cardBtn = {
    tagName: "BUTTON", isConnected: true,
    dataset: { runProject: "alpha", runKey: "alpha|run1.log" },
    closest(sel) { return sel === "[data-run-key]" ? this : null; },
    focus() { activeEl = this; focused.push("card-btn-v1"); },
  };
  let tlBtn = {
    tagName: "BUTTON", isConnected: true,
    dataset: { runProject: "alpha", runKey: "alpha|run2.log" },
    closest(sel) { return sel === "[data-run-key]" ? this : null; },
    focus() { activeEl = this; focused.push("tl-btn-v1"); },
  };
  let activeSprites = [cardBtn, tlBtn];

  const doc = {
    get activeElement() { return activeEl; },
    getElementById: (id) => ({ "activity-panel": panelEl, "act-head": headEl, "act-body": bodyEl, "act-close": closeBtn, pane: paneEl }[id] ?? null),
    querySelectorAll: (sel) => (sel === "[data-run-key]" ? activeSprites : []),
  };

  const run1 = { file: "run1.log", role: "implementer", status: "running", phase: "working", ticket: "feat/01", title: "Card run", startedAt: new Date(Date.now() - 120e3).toISOString(), actions: [] };
  const run2 = { file: "run2.log", role: "reviewer", status: "done", outcome: "no-commits", ticket: "feat/02", title: "Timeline run", startedAt: new Date(Date.now() - 300e3).toISOString(), durationMs: 60e3, actions: [] };
  const fakeFetch = async (url) => ({
    ok: true,
    async json() {
      return {
        status: url.includes("run1.log") ? "running" : "done",
        earlierAttempts: 1,
        entries: [
          { kind: "phase", text: "Agent started" },
          { kind: "tool", tool: "Bash", text: "echo hi\necho bye" },
          { kind: "message", text: "Line one\nLine two" },
        ],
        retro: url.includes("run2.log") ? { entries: [{ kind: "message", text: "Retro summary" }], earlierAttempts: 0, status: "done" } : null,
      };
    },
  });

  const mapCanvas = {
    dataset: { p: "alpha" }, width: 160, height: 96,
    matches: (sel) => sel === "canvas.map",
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 320, height: 192 }),
    focus() { focused.push("map"); },
  };

  const env = new Function(
    "document", "addEventListener", "character", "spriteSheet", "fetch", "demoActivity",
    `${s.escSrc}\n${s.shortBranchSrc}\n${s.runWordSrc}\n${s.fmtDurSrc}\n${s.statusWordsSrc}\n${s.chipSrc}\n${s.isLiveSrc}\n${s.dimsSrc}\n${s.runKeySrc}\n${s.hoverHelpersSrc}
    let current = { projects: [{ name: "alpha", runs: [] }] }, places = { alpha: { id: "shire" } }, variant = "A";
    function setRuns(runs, v) { current = { projects: [{ name: "alpha", runs }] }; variant = v; }
    function mapLiveAgents(cv) { return current.projects[0].runs.filter(isLive).map((r) => ({ r, project: "alpha", key: runKey("alpha", r), w: { x: 40, y: 40 } })); }
    function spriteElFor(project, key) { return document.querySelectorAll("[data-run-key]").find((el) => el.dataset.runProject === project && el.dataset.runKey === key) ?? null; }
    ${s.panelSrc}
    return { setRuns, openActivity, closeActivityPanel };`,
  )(
    doc,
    (ev, fn) => { (listeners[ev] ??= []).push(fn); },
    (role) => ({ key: role === "reviewer" ? "legolas" : "sam", name: role === "reviewer" ? "Legolas" : "Samwise", role }),
    () => "data:image/png;base64,x",
    fakeFetch,
    () => null,
  );

  env.setRuns([run1, run2], "A");

  // 1. Open from keyboard (Enter/Space on <button> fires click) on a card
  for (const fn of listeners.click ?? []) await fn({ target: cardBtn, preventDefault() {} });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(panelEl.hidden, false, "panel opens");
  assert.equal(bodyEl.scrollTop, bodyEl.scrollHeight, "panel opens scrolled to newest entry");
  assert.match(headEl.innerHTML, /Card run/);
  assert.match(bodyEl.innerHTML, /1 earlier attempt/);
  assert.match(bodyEl.innerHTML, /<details[^>]*act-tool/);
  assert.equal(focused.at(-1), "act-close", "focus moves into the panel");

  // Simulate a page refresh replacing cardBtn with a new button node while panel stays open
  cardBtn.isConnected = false;
  const cardBtnV2 = {
    tagName: "BUTTON", isConnected: true,
    dataset: { runProject: "alpha", runKey: "alpha|run1.log" },
    closest(sel) { return sel === "[data-run-key]" ? this : null; },
    focus() { focused.push("card-btn-v2"); },
  };
  activeSprites = [cardBtnV2, tlBtn];

  // Close with Escape: panel hides and focus returns to the card button (replacement node!)
  for (const fn of listeners.keydown ?? []) fn({ key: "Escape" });
  assert.equal(panelEl.hidden, true, "Escape closes the panel");
  assert.equal(focused.at(-1), "card-btn-v2", "focus returns to card button even after refresh");

  // 2. Open from keyboard on the timeline (Variant B) and close via close button
  env.setRuns([run1, run2], "B");
  for (const fn of listeners.click ?? []) await fn({ target: tlBtn, preventDefault() {} });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(panelEl.hidden, false);
  assert.match(bodyEl.innerHTML, /Retro/);
  assert.match(bodyEl.innerHTML, /Retro summary/);

  // Close via close button click
  for (const fn of listeners.click ?? []) fn({ target: { closest: (sel) => (sel === "#act-close" ? closeBtn : null) }, preventDefault() {} });
  assert.equal(panelEl.hidden, true, "close button closes the panel");
  assert.equal(focused.at(-1), "tl-btn-v1", "focus returns to timeline button");

  // 3. Open via map click (Variant C) on walker center (canvas 44,40 -> screen 88,80 on 2x canvas)
  env.setRuns([run1, run2], "C");
  for (const fn of listeners.click ?? []) await fn({ target: mapCanvas, clientX: 88, clientY: 80, preventDefault() {} });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(panelEl.hidden, false, "map click opens the panel");
  assert.match(headEl.innerHTML, /Card run/);
  env.closeActivityPanel();

  // 4. Open via map tap (touchend)
  let prevented = false;
  for (const fn of listeners.touchstart ?? []) fn({ target: mapCanvas, touches: [{ clientX: 88, clientY: 80 }] });
  for (const fn of listeners.touchend ?? []) await fn({ target: mapCanvas, changedTouches: [{ clientX: 88, clientY: 80 }], preventDefault() { prevented = true; } });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(prevented, true, "map tap on agent prevents duplicate click");
  assert.equal(panelEl.hidden, false, "map tap opens the panel");
});

test("a redraw keeps keyboard focus on the same agent's sprite button", async () => {
  const html = await readFile(INDEX, "utf8");
  const drawSrc = html.match(/function draw\(\) \{[\s\S]*?\n\}\n/)[0];
  const spriteElForSrc = html.match(/function spriteElFor\([\s\S]*?\n\}\n/)[0];
  const body = { closest: () => null };
  let active = body, sprites = [];
  const renderSprites = (files) => {
    for (const old of sprites) { old.isConnected = false; if (active === old) active = body; }
    sprites = files.map((file) => ({
      isConnected: true, dataset: { runProject: "alpha", runKey: `alpha|${file}` },
      closest(sel) { return sel === "[data-run-key]" ? this : null; },
      focus(opts) { active = this; this.focusOptions = opts; },
    }));
  };
  const other = { classList: { toggle() {} } };
  const app = { set innerHTML(files) { renderSprites(files); } };
  const env = new Function(
    "document", "VARIANTS",
    `let variant = "A", demo = false, layoutKey = "", redrawing = false, current, places, PROJECT_TO_PLACE, ROLE_TO_CHARACTER;
    const BUILTIN_ROLES = {}, assignPlaces = () => ({}), isLive = () => false, openQuestionCount = () => 0, syncHover = () => {}, clearHover = () => {};
    const state = { projects: [{ name: "alpha", runs: [] }], scannedAt: 0 };
    ${spriteElForSrc}
    ${drawSrc}
    return { draw };`,
  )(
    {
      get activeElement() { return active; },
      getElementById: (id) => (id === "app" ? app : other),
      querySelectorAll: () => sprites,
    },
    { A: { name: "Council", render: () => files } },
  );
  let files = ["run1.log", "run2.log"];
  env.draw();
  assert.equal(active, body, "a redraw never takes focus by itself");

  const before = sprites[1];
  before.focus();
  files = ["run3.log", "run1.log", "run2.log"];
  env.draw();
  assert.equal(before.isConnected, false, "the redraw replaced the button");
  assert.equal(active, sprites[2], "focus is on the same agent's new button");
  assert.deepEqual(active.focusOptions, { preventScroll: true }, "the page does not jump");

  files = ["run1.log"];
  env.draw();
  assert.equal(active, body, "focus is let go when the agent has left the page");
});

test("demo runs have made-up activity with multi-line commands, messages, phases, errors and retros", async () => {
  const html = await readFile(INDEX, "utf8");
  const rangeSrc = html.match(/const range = .*\n/)[0];
  const fmtResetSrc = html.match(/const fmtResetTime = [\s\S]*?\n};\n/)[0];
  const demoBlock = html.slice(
    html.indexOf("// ======================= demo data"),
    html.indexOf("// ======================= wiring"),
  );
  const fn = new Function(
    "PLACE_ORDER",
    `${rangeSrc}\n${fmtResetSrc}\n${demoBlock}\nreturn { projects: demoProjects(), demoActivity };`,
  );
  const { projects: demo, demoActivity } = fn(["shire", "rivendell"]);
  const runs = demo.flatMap((p) => p.runs);
  const live = runs.find((r) => r.status === "running");
  const done = runs.find((r) => r.status === "done");
  const failed = runs.find((r) => r.status === "failed");

  const liveAct = demoActivity(live);
  assert.equal(liveAct.status, "running");
  assert.ok(liveAct.entries.some((e) => e.kind === "message"));
  assert.ok(liveAct.entries.some((e) => e.kind === "tool" && e.text.includes("\n")), "demo has an expandable multi-line command");
  assert.ok(liveAct.entries.some((e) => e.kind === "phase"));
  assert.equal(liveAct.retro, null);

  const doneAct = demoActivity(done);
  assert.equal(doneAct.status, "done");
  assert.ok(doneAct.retro && doneAct.retro.entries.length > 0, "finished demo run has retro activity");

  const failedAct = demoActivity(failed);
  assert.equal(failedAct.status, "failed");
  assert.ok(failedAct.entries.some((e) => e.kind === "error"), "failed demo run has an error entry");
});
