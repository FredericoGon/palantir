import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { request as httpRequest } from "node:http";
import { serverPort } from "./server-ready.mjs";
import { mkdtemp, mkdir, readFile, writeFile, realpath, symlink, chmod, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SERVER = fileURLToPath(new URL("../server.mjs", import.meta.url));
const INDEX = fileURLToPath(new URL("../index.html", import.meta.url));

let tmp, projects, configPath, port, child, outFile, termScript, failScript, quietFailScript, fastExitScript;
const strayPids = new Set();

const startServer = async (envExtra = {}) => {
  const proc = spawn(process.execPath, [SERVER], {
    env: {
      ...process.env,
      PORT: "0",
      PROJECTS_DIR: projects,
      PALANTIR_CONFIG: configPath,
      ISENGARD_HOME: join(tmp, "no-home"),
      PALANTIR_TERMINAL_WAIT_MS: "250",
      ...envExtra,
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const p = await serverPort(proc);
  return { port: p, proc };
};

const rawReq = (p, method, path, body = null, headers = {}) => new Promise((resolve, reject) => {
  const req = httpRequest({ host: "127.0.0.1", port: p, path, method, headers }, (res) => {
    let text = "";
    res.setEncoding("utf8");
    res.on("data", (d) => { text += d; });
    res.on("end", () => {
      let json = null;
      try { json = JSON.parse(text); } catch {}
      resolve({ status: res.statusCode, body: text, json });
    });
  });
  req.on("error", reject);
  if (body !== null) req.write(body);
  req.end();
});

const postTerminal = (body, headers = {}, p = port) => rawReq(
  p,
  "POST",
  "/terminal",
  typeof body === "string" ? body : JSON.stringify(body),
  { "content-type": "application/json", origin: `http://localhost:${p}`, ...headers },
);

const getState = (p = port) => rawReq(p, "GET", "/state");

const setConfig = (obj) => writeFile(configPath, JSON.stringify(obj));

const readCalls = async () => {
  try {
    return (await readFile(outFile, "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l));
  } catch {
    return [];
  }
};

const waitFor = async (fn, timeoutMs = 3000) => {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 30));
  }
  return null;
};

before(async () => {
  tmp = await mkdtemp(join(tmpdir(), "palantir-terminal-"));
  projects = join(tmp, "projects");
  configPath = join(tmp, "palantir.config.json");
  outFile = join(tmp, "terminal-calls.jsonl");

  // Regular project with refusal targets matching /activity tests
  const alpha = join(projects, "alpha");
  const alphaLogs = join(alpha, ".sandcastle", "logs");
  await mkdir(alphaLogs, { recursive: true });
  await writeFile(join(alphaLogs, "run.log"), "\n--- Run started: 2026-12-10T10:00:00.000Z ---\nAgent started\n");
  await writeFile(join(alphaLogs, "run-retro.log"), "\n--- Run started: 2026-12-10T10:05:00.000Z ---\nAgent started\n");
  await writeFile(join(alphaLogs, "notes.txt"), "not a log\n");
  await mkdir(join(alphaLogs, "sub"), { recursive: true });
  await writeFile(join(alphaLogs, "sub", "nested.log"), "\n--- Run started: 2026-12-10T10:00:00.000Z ---\n");
  await mkdir(join(alphaLogs, "dir.log"), { recursive: true });
  const outside = join(alpha, "outside.log");
  await writeFile(outside, "outside logs folder\n");
  await symlink(outside, join(alphaLogs, "escape.log"));
  await symlink(join(alphaLogs, "run-retro.log"), join(alphaLogs, "retro-alias.log"));

  // Project and log file with spaces and single & double quotes
  const trickyProj = join(projects, "my 'tricky' project");
  const trickyLogs = join(trickyProj, ".sandcastle", "logs");
  await mkdir(trickyLogs, { recursive: true });
  await writeFile(join(trickyLogs, `agent "1" 'a' run.log`), "\n--- Run started: 2026-12-10T10:00:00.000Z ---\nAgent started\n");

  // Stand-in terminal script: records its argv & cwd, lingers briefly so server sees it stay up
  termScript = join(tmp, "fake-terminal-secret-bin.mjs");
  await writeFile(termScript, `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(outFile)}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), pid: process.pid }) + "\\n");
setTimeout(() => process.exit(0), 600);
`);
  await chmod(termScript, 0o755);

  // Stand-in terminal that exits 0 at once (like a client-server terminal launcher)
  fastExitScript = join(tmp, "fast-exit-terminal.mjs");
  await writeFile(fastExitScript, `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(outFile)}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), fast: true }) + "\\n");
process.exit(0);
`);
  await chmod(fastExitScript, 0o755);

  // Stand-in terminal that fails at once with stderr
  failScript = join(tmp, "fail-secret-terminal.mjs");
  await writeFile(failScript, `#!/usr/bin/env node
process.stderr.write("cannot open display :99\\n");
process.exit(1);
`);
  await chmod(failScript, 0o755);

  // Stand-in terminal that fails at once without output
  quietFailScript = join(tmp, "quiet-fail-terminal.mjs");
  await writeFile(quietFailScript, `#!/usr/bin/env node
process.exit(2);
`);
  await chmod(quietFailScript, 0o755);

  await setConfig({ terminal: [termScript, "--secret-flag", "{command}"] });
  ({ port, proc: child } = await startServer());
});

after(async () => {
  for (const pid of strayPids) {
    try { process.kill(pid, "SIGTERM"); } catch {}
  }
  child?.removeAllListeners("exit");
  child?.kill();
  await rm(tmp, { recursive: true, force: true });
});

test("POST /terminal starts the configured script directly in the project's folder, keeps entries before and after {command}, and passes a path with spaces and quotes as one unchanged argument", async () => {
  await setConfig({ terminal: [termScript, "--secret-before", "{command}", "--secret-after"] });
  const beforeCount = (await readCalls()).length;

  const trickyName = "my 'tricky' project";
  const trickyFile = `agent "1" 'a' run.log`;
  const expectedPath = await realpath(join(projects, trickyName, ".sandcastle", "logs", trickyFile));
  const expectedCwd = await realpath(join(projects, trickyName));

  const res = await postTerminal({ project: trickyName, file: trickyFile });
  assert.equal(res.status, 200, res.body);
  assert.equal(res.json.ok, true);
  assert.doesNotMatch(res.body, /fake-terminal-secret-bin|--secret-before|--secret-after/);

  const call = await waitFor(async () => {
    const all = await readCalls();
    return all.length > beforeCount ? all.at(-1) : null;
  });
  assert.ok(call, "stand-in terminal recorded its arguments");
  assert.deepEqual(call.argv, ["--secret-before", "tail", "-n", "+1", "-F", expectedPath, "--secret-after"]);
  assert.equal(call.argv[5], expectedPath, "path with spaces and quotes arrives as one argument, unchanged");
  assert.equal(await realpath(call.cwd), expectedCwd, "terminal starts in the project's folder");

  // A fast-exiting launcher (exit 0) also succeeds immediately
  await setConfig({ terminal: [fastExitScript, "{command}"] });
  const fastBefore = (await readCalls()).length;
  const fastRes = await postTerminal({ project: "alpha", file: "run.log" });
  assert.equal(fastRes.status, 200, fastRes.body);
  assert.equal(fastRes.json.ok, true);
  const fastCall = await waitFor(async () => {
    const all = await readCalls();
    return all.length > fastBefore ? all.at(-1) : null;
  });
  assert.ok(fastCall);
  const alphaLog = await realpath(join(projects, "alpha", ".sandcastle", "logs", "run.log"));
  assert.deepEqual(fastCall.argv, ["tail", "-n", "+1", "-F", alphaLog]);
  assert.equal(await realpath(fastCall.cwd), await realpath(join(projects, "alpha")));
});

test("no setting, bad settings, old {log} form, missing program, and immediate failure give the answers the spec describes, and never leak the configured command", async () => {
  // 1. No setting
  await setConfig({});
  let st = await getState();
  assert.equal(st.status, 200);
  assert.deepEqual(st.json.config.terminal, { configured: false, error: null });
  let res = await postTerminal({ project: "alpha", file: "run.log" });
  assert.equal(res.status, 409, res.body);
  assert.match(res.json.error, /no terminal/i);

  // 2. Setting that isn't a list of texts (string, object, empty list, non-string entry, blank program)
  for (const bad of [
    "secret-term-string {command}",
    123,
    { cmd: "secret-term-obj {command}" },
    [],
    ["secret-term-num", 42, "{command}"],
    ["   ", "{command}"],
  ]) {
    await setConfig({ terminal: bad });
    st = await getState();
    assert.equal(st.json.config.terminal.configured, false);
    assert.ok(typeof st.json.config.terminal.error === "string" && st.json.config.terminal.error.length > 0);
    assert.doesNotMatch(st.body, /secret-term-/, `/state must never contain configured command (${JSON.stringify(bad)})`);
    res = await postTerminal({ project: "alpha", file: "run.log" });
    assert.equal(res.status, 409, res.body);
    assert.equal(res.json.error, st.json.config.terminal.error);
    assert.doesNotMatch(res.body, /secret-term-/, `POST /terminal must never contain configured command (${JSON.stringify(bad)})`);
  }

  // 3. {command} missing, given twice, inside a longer text, or in program position (nothing is started)
  const beforeInvalid = (await readCalls()).length;
  for (const badPlaceholder of [
    [termScript, "--secret-missing", "-x"],
    ["{command}"],
    ["{command}", "--secret-prog"],
    [`${termScript}-{command}`, "{command}"],
    [termScript, "--secret-twice", "{command}", "{command}"],
    [termScript, "--secret-embed={command}"],
    [termScript, " {command}"],
    [termScript, "{command} extra"],
    [termScript, "{command}{command}"],
    [termScript, "{command}", "--secret-extra={command}"],
  ]) {
    await setConfig({ terminal: badPlaceholder });
    st = await getState();
    assert.equal(st.json.config.terminal.configured, false, JSON.stringify(badPlaceholder));
    assert.match(st.json.config.terminal.error, /\{command\}/, JSON.stringify(badPlaceholder));
    assert.doesNotMatch(st.body, /fake-terminal-secret-bin|--secret-/);
    res = await postTerminal({ project: "alpha", file: "run.log" });
    assert.equal(res.status, 409, `${JSON.stringify(badPlaceholder)}: ${res.body}`);
    assert.equal(res.json.error, st.json.config.terminal.error);
    assert.doesNotMatch(res.body, /fake-terminal-secret-bin|--secret-/);
  }

  // 4. Old {log} form tells the developer what to change, in /state and POST /terminal (nothing is started)
  for (const oldForm of [
    [termScript, "-x", "tail", "-n", "+1", "-F", "{log}"],
    [termScript, "--secret-old={log}"],
    [termScript, "{command}", "{log}"],
  ]) {
    await setConfig({ terminal: oldForm });
    st = await getState();
    assert.equal(st.json.config.terminal.configured, false, JSON.stringify(oldForm));
    assert.match(st.json.config.terminal.error, /tail/i);
    assert.match(st.json.config.terminal.error, /\{log\}/);
    assert.match(st.json.config.terminal.error, /"\{command\}"/);
    assert.doesNotMatch(st.body, /fake-terminal-secret-bin|--secret-old/);
    res = await postTerminal({ project: "alpha", file: "run.log" });
    assert.equal(res.status, 409, `${JSON.stringify(oldForm)}: ${res.body}`);
    assert.equal(res.json.error, st.json.config.terminal.error);
    assert.doesNotMatch(res.body, /fake-terminal-secret-bin|--secret-old/);
  }

  await new Promise((r) => setTimeout(r, 120));
  assert.equal((await readCalls()).length, beforeInvalid, "invalid or old {log} configs must never start the terminal");

  // 5. Valid config: /state says only that it is set, never the command
  const missingBin = join(tmp, "missing-secret-terminal-program");
  await setConfig({ terminal: [missingBin, "--secret-opt", "{command}"] });
  st = await getState();
  assert.deepEqual(st.json.config.terminal, { configured: true, error: null });
  assert.doesNotMatch(st.body, /missing-secret-terminal-program|--secret-opt/);

  // Missing program gives clear error without leaking the configured command
  res = await postTerminal({ project: "alpha", file: "run.log" });
  assert.equal(res.status, 500, res.body);
  assert.match(res.json.error, /not found|ENOENT/i);
  assert.doesNotMatch(res.body, /missing-secret-terminal-program|--secret-opt/);

  // 6. Program that fails at once with stderr shows why, without leaking configured command
  await setConfig({ terminal: [failScript, "--secret-fail-arg", "{command}"] });
  res = await postTerminal({ project: "alpha", file: "run.log" });
  assert.equal(res.status, 500, res.body);
  assert.match(res.json.error, /cannot open display :99/);
  assert.doesNotMatch(res.body, /fail-secret-terminal|--secret-fail-arg/);

  // 6b. Program that echoes its full path, basename, and flags before/after {command} to stderr still never leaks them
  const echoFailScript = join(tmp, "echo-fail-secret-bin.mjs");
  await writeFile(echoFailScript, `#!/usr/bin/env node
import { basename } from "node:path";
process.stderr.write(process.argv[1] + " (" + basename(process.argv[1]) + "): unknown option " + process.argv[2] + " and " + process.argv.at(-1) + "\\n");
process.exit(1);
`);
  await chmod(echoFailScript, 0o755);
  await setConfig({ terminal: [echoFailScript, "--secret-echo-flag", "{command}", "--secret-after-flag"] });
  res = await postTerminal({ project: "alpha", file: "run.log" });
  assert.equal(res.status, 500, res.body);
  assert.match(res.json.error, /unknown option/);
  assert.doesNotMatch(res.body, /echo-fail-secret-bin|--secret-echo-flag|--secret-after-flag/);

  // 7. Program that fails at once with no output still reports its exit code
  await setConfig({ terminal: [quietFailScript, "--secret-quiet-arg", "{command}"] });
  res = await postTerminal({ project: "alpha", file: "run.log" });
  assert.equal(res.status, 500, res.body);
  assert.match(res.json.error, /2/);
  assert.doesNotMatch(res.body, /quiet-fail-terminal|--secret-quiet-arg/);
});

test("the started program keeps running after the server stops", async () => {
  const pidFile = join(tmp, "survivor.pid");
  const beatFile = join(tmp, "survivor.beat");
  const survivorScript = join(tmp, "survivor-terminal.mjs");
  await writeFile(survivorScript, `#!/usr/bin/env node
import { writeFileSync, appendFileSync } from "node:fs";
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
const tick = setInterval(() => {
  try {
    process.stdout.write("still alive\\n");
    appendFileSync(${JSON.stringify(beatFile)}, "beat\\n");
  } catch {}
}, 80);
setTimeout(() => { clearInterval(tick); process.exit(0); }, 10_000);
`);
  await chmod(survivorScript, 0o755);

  await setConfig({ terminal: [survivorScript, "{command}"] });
  const srv = await startServer({ PALANTIR_TERMINAL_WAIT_MS: "150" });

  let survivorPid = null;
  try {
    const res = await postTerminal({ project: "alpha", file: "run.log" }, {}, srv.port);
    assert.equal(res.status, 200, res.body);
    assert.equal(res.json.ok, true);

    const pidText = await waitFor(async () => {
      try { return (await readFile(pidFile, "utf8")).trim(); } catch { return null; }
    });
    assert.ok(pidText, "survivor wrote its pid");
    survivorPid = Number(pidText);
    strayPids.add(survivorPid);

    // Stop the server completely and wait for it to exit
    const exited = new Promise((resolve) => srv.proc.once("exit", resolve));
    srv.proc.kill("SIGTERM");
    await exited;

    // Clear the beat file after server death and verify the detached process keeps running and writing
    await writeFile(beatFile, "");
    const keptRunning = await waitFor(async () => {
      try {
        process.kill(survivorPid, 0);
        const content = await readFile(beatFile, "utf8");
        return content.includes("beat");
      } catch {
        return false;
      }
    }, 1500);
    assert.equal(keptRunning, true, "detached terminal process stays alive and keeps running after server stops");
  } finally {
    srv.proc.removeAllListeners("exit");
    srv.proc.kill("SIGKILL");
    if (survivorPid) {
      try { process.kill(survivorPid, "SIGTERM"); } catch {}
      strayPids.delete(survivorPid);
    }
  }
});

test("every file and project that /activity refuses is refused by POST /terminal too, and so are requests from other sites; nothing is started", async () => {
  await setConfig({ terminal: [termScript, "{command}"] });
  const beforeCount = (await readCalls()).length;

  const cases = [
    ["path with slash", { project: "alpha", file: "sub/nested.log" }, {}, 400],
    ["absolute path", { project: "alpha", file: "/etc/passwd" }, {}, 400],
    ["dot-dot traversal", { project: "alpha", file: "../outside.log" }, {}, 400],
    ["bare dot-dot", { project: "alpha", file: ".." }, {}, 400],
    ["dot-dot inside name", { project: "alpha", file: "a..b.log" }, {}, 400],
    ["symlink leaving logs", { project: "alpha", file: "escape.log" }, {}, 400],
    ["non-log file", { project: "alpha", file: "notes.txt" }, {}, 400],
    ["retro log by own name", { project: "alpha", file: "run-retro.log" }, {}, 400],
    ["symlink to retro log", { project: "alpha", file: "retro-alias.log" }, {}, 400],
    ["directory named .log", { project: "alpha", file: "dir.log" }, {}, 400],
    ["missing file", { project: "alpha", file: "does-not-exist.log" }, {}, 404],
    ["empty file", { project: "alpha", file: "" }, {}, 400],
    ["unknown project", { project: "nope", file: "run.log" }, {}, 404],
    ["dot-dot project", { project: "..", file: "run.log" }, {}, 404],
    ["invalid JSON body", "{not-json", {}, 400],
    ["non-JSON content-type", { project: "alpha", file: "run.log" }, { "content-type": "text/plain" }, 403],
    ["foreign Origin", { project: "alpha", file: "run.log" }, { origin: "http://evil.example" }, 403],
    ["https Origin", { project: "alpha", file: "run.log" }, { origin: `https://localhost:${port}` }, 403],
    ["foreign Host (DNS rebinding)", { project: "alpha", file: "run.log" }, { host: `evil.example:${port}` }, 403],
  ];

  for (const [label, body, headers, expected] of cases) {
    const res = await postTerminal(body, headers);
    assert.equal(res.status, expected, `${label}: expected ${expected}, got ${res.status} (${res.body})`);
  }

  // Wait briefly to confirm nothing was started asynchronously
  await new Promise((r) => setTimeout(r, 120));
  assert.equal((await readCalls()).length, beforeCount, "no refusal may start the terminal");
});

async function loadPanelEnv({ current, fetchImpl, execCommandResult = true, clipboardWrite = null }) {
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

  const listeners = {};
  const makeEl = (id) => ({
    id, hidden: true, innerHTML: "", textContent: "", scrollTop: 0, scrollHeight: 400, clientHeight: 200,
    style: {},
    focus() {},
    select() { this.selected = true; },
    remove() {},
    querySelector(sel) {
      if (sel === "#act-term-fallback" && this.innerHTML.includes("act-term-fallback")) return fallbackInput;
      return null;
    },
    querySelectorAll() { return []; },
  });
  const panelEl = makeEl("activity-panel");
  const headEl = makeEl("act-head");
  const termEl = makeEl("act-term");
  const noticeEl = makeEl("act-notice");
  const bodyEl = makeEl("act-body");
  const footEl = makeEl("act-foot");
  const jumpBtn = makeEl("act-jump");
  const nextBtn = makeEl("act-next");
  const fallbackInput = makeEl("act-term-fallback");
  const byId = {
    "activity-panel": panelEl, "act-head": headEl, "act-term": termEl, "act-notice": noticeEl,
    "act-body": bodyEl, "act-foot": footEl, "act-jump": jumpBtn, "act-next": nextBtn,
  };

  let lastCopiedTa = null;
  const doc = {
    activeElement: null,
    body: { append(el) { lastCopiedTa = el; } },
    createElement(tag) {
      return {
        tag, value: "", style: {},
        select() { this.selected = true; doc.activeElement = this; },
        remove() { if (doc.activeElement === this) doc.activeElement = null; },
      };
    },
    execCommand(cmd) { return cmd === "copy" ? execCommandResult : false; },
    getElementById: (id) => byId[id] ?? null,
    querySelectorAll: () => [],
  };
  // As in a browser: rewriting #act-term replaces its button and drops focus, and a disabled button can't take it.
  let termHtml = "", termBtn = null;
  Object.defineProperty(termEl, "innerHTML", {
    get: () => termHtml,
    set(v) {
      termHtml = v;
      if (termBtn && doc.activeElement === termBtn) doc.activeElement = null;
      const tag = v.match(/<button[^>]*id="act-term-btn"[^>]*>/)?.[0];
      const disabled = / disabled/.test(tag ?? "");
      termBtn = tag ? { id: "act-term-btn", focus() { if (!disabled && termBtn === this) doc.activeElement = this; } } : null;
    },
  });
  const findInTerm = termEl.querySelector;
  termEl.querySelector = (sel) => (sel === "#act-term-btn" ? termBtn : findInTerm.call(termEl, sel));
  const nav = {
    clipboard: clipboardWrite ? { writeText: clipboardWrite } : undefined,
  };

  const env = new Function(
    "document", "navigator", "addEventListener", "character", "spriteSheet", "fetch", "demoActivity",
    `${escSrc}\n${shortBranchSrc}\n${runWordSrc}\n${fmtDurSrc}\n${statusWordsSrc}\n${chipSrc}\n${isLiveSrc}\n${dimsSrc}\n${runKeySrc}\n${hoverHelpersSrc}
    let current = ${JSON.stringify(current)}, places = { alpha: { id: "shire" } }, variant = "A";
    function setCurrent(c) { current = c; }
    function mapLiveAgents() { return []; }
    function spriteElFor() { return null; }
    ${panelSrc}
    return { setCurrent, openActivity, closeActivityPanel, syncActivityPanel, shellQuote, tailCommandFor, runLogPath };`,
  )(
    doc,
    nav,
    (ev, fn) => { (listeners[ev] ??= []).push(fn); },
    (role) => ({ key: "sam", name: "Samwise", role }),
    () => "data:image/png;base64,x",
    fetchImpl,
    () => ({ status: "done", earlierAttempts: 0, entries: [{ kind: "message", text: "Demo." }], retro: null }),
  );

  const clickTermBtn = async () => {
    const fakeBtn = { id: "act-term-btn", closest: (sel) => (sel === "#act-term-btn" ? fakeBtn : null) };
    for (const fn of listeners.click ?? []) await fn({ target: fakeBtn, preventDefault() {} });
    await new Promise((r) => setTimeout(r, 15));
  };

  return { env, html, doc, termEl, fallbackInput, clickTermBtn, getLastTa: () => lastCopiedTa };
}

test("another device shows activity without the run-log terminal controls", async (t) => {
  const run = { file: "run.log", role: "implementer", status: "done", ticket: "feat/01" };
  for (const [label, terminal] of Object.entries({
    configured: { configured: true, error: null },
    unconfigured: { configured: false, error: null },
    invalid: { configured: false, error: "Invalid terminal setting" },
  })) {
    await t.test(label, async () => {
      const requests = [];
      const c = await loadPanelEnv({
        current: { otherDevice: true, root: "/home/dev/projects", config: { terminal }, projects: [{ name: "alpha", runs: [run] }] },
        fetchImpl: async (url) => {
          requests.push(url);
          return { ok: true, json: async () => ({ status: "done", entries: [{ kind: "message", text: "Run activity" }] }) };
        },
      });
      try {
        await c.env.openActivity("alpha", run);
        assert.match(c.doc.getElementById("act-body").innerHTML, /Run activity/);
        assert.equal(c.termEl.hidden, true);
        assert.equal(c.termEl.innerHTML, "");
        await c.clickTermBtn();
        assert.deepEqual(requests, ["/activity?project=alpha&file=run.log"]);
        assert.equal(c.getLastTa(), null);
      } finally {
        c.env.closeActivityPanel();
      }
    });
  }
});

test("copied command is quoted correctly for a path with a space and a single quote", async () => {
  const { env } = await loadPanelEnv({ current: null, fetchImpl: async () => ({ ok: true, json: async () => ({}) }) });
  const path = env.runLogPath("/home/dev/my projects", "app 'one'", "it's a run.log");
  assert.equal(path, "/home/dev/my projects/app 'one'/.sandcastle/logs/it's a run.log");
  const cmd = env.tailCommandFor(path);
  assert.equal(cmd, "tail -n +1 -F '/home/dev/my projects/app '\\''one'\\''/.sandcastle/logs/it'\\''s a run.log'");

  // Verify a real POSIX shell parses the quoted argument back to the exact original path
  const quotedArg = env.shellQuote(path);
  const decoded = await new Promise((resolve, reject) => {
    execFile("/bin/sh", ["-c", `printf '%s' ${quotedArg}`], (err, stdout) => {
      if (err) reject(err);
      else resolve(stdout);
    });
  });
  assert.equal(decoded, path);
});

test("activity panel shows Open in terminal, Copy command with fallback, config error, launch error, and demo notice", async () => {
  const run = { file: "it's a run.log", role: "implementer", status: "done", outcome: "committed", ticket: "feat/01", title: "Test", startedAt: "2026-12-20T10:00:00.000Z", actions: [] };
  const activityOk = async () => ({ ok: true, json: async () => ({ status: "done", earlierAttempts: 0, entries: [], retro: null }) });

  // 1. Configured terminal: shows Open in terminal, posts { project, file } only, shows launch error escaped
  const posted = [];
  const c1 = await loadPanelEnv({
    current: { root: "/home/dev/projects", config: { terminal: { configured: true, error: null } }, projects: [{ name: "my app", runs: [run] }] },
    fetchImpl: async (url, opts) => {
      if (url === "/terminal") {
        posted.push({ url, opts });
        return { ok: false, status: 500, json: async () => ({ error: "<b>display</b> missing" }) };
      }
      return activityOk();
    },
  });
  await c1.env.openActivity("my app", run);
  assert.match(c1.termEl.innerHTML, /Open in terminal/);
  await c1.clickTermBtn();
  assert.equal(posted.length, 1);
  assert.deepEqual(JSON.parse(posted[0].opts.body), { project: "my app", file: "it's a run.log" });
  assert.match(c1.termEl.innerHTML, /&lt;b&gt;display&lt;\/b&gt; missing/);
  assert.doesNotMatch(c1.termEl.innerHTML, /<b>display<\/b>/);
  c1.env.closeActivityPanel();

  // 2. No terminal configured + clipboard works: shows Copy command and copies quoted tail command
  const c2 = await loadPanelEnv({
    current: { root: "/home/dev/projects", config: { terminal: { configured: false, error: null } }, projects: [{ name: "my app", runs: [run] }] },
    fetchImpl: activityOk,
    execCommandResult: true,
  });
  await c2.env.openActivity("my app", run);
  assert.match(c2.termEl.innerHTML, /Copy command/);
  await c2.clickTermBtn();
  assert.equal(c2.getLastTa()?.value, "tail -n +1 -F '/home/dev/projects/my app/.sandcastle/logs/it'\\''s a run.log'");
  assert.match(c2.termEl.innerHTML, /Copied/);
  c2.env.closeActivityPanel();

  // 3. No terminal configured + clipboard refused: shows selected fallback input with exact command
  const c3 = await loadPanelEnv({
    current: { root: "/home/dev/projects", config: { terminal: { configured: false, error: null } }, projects: [{ name: "my app", runs: [run] }] },
    fetchImpl: activityOk,
    execCommandResult: false,
    clipboardWrite: () => Promise.reject(new Error("denied")),
  });
  await c3.env.openActivity("my app", run);
  await c3.clickTermBtn();
  assert.match(c3.termEl.innerHTML, /copyfallback/);
  assert.ok(
    c3.termEl.innerHTML.includes(`value="tail -n +1 -F '/home/dev/projects/my app/.sandcastle/logs/it'\\''s a run.log'"`),
    `expected quoted command in fallback input, got: ${c3.termEl.innerHTML}`,
  );
  assert.equal(c3.fallbackInput.selected, true, "fallback input is selected for manual copy");
  c3.env.closeActivityPanel();

  // 4. Configuration error (including old {log} form): shows the error instead of the button
  const c4 = await loadPanelEnv({
    current: { root: "/home/dev/projects", config: { terminal: { configured: false, error: 'Replace the tail part and {log} with "{command}" <script>' } }, projects: [{ name: "my app", runs: [run] }] },
    fetchImpl: activityOk,
  });
  await c4.env.openActivity("my app", run);
  assert.doesNotMatch(c4.termEl.innerHTML, /id="act-term-btn"/, "no button when terminal config is invalid");
  assert.match(c4.termEl.innerHTML, /Replace the tail part and \{log\} with &quot;\{command\}&quot; &lt;script&gt;/);
  assert.doesNotMatch(c4.termEl.innerHTML, /<script>/);
  c4.env.closeActivityPanel();

  // 5. Demo run: button only says the demo has no log to open, calls nothing
  let demoFetches = 0;
  const c5 = await loadPanelEnv({
    current: { root: "/home/dev/projects", config: { terminal: { configured: true, error: null } }, projects: [{ name: "demo-shire (fake)", demoPlace: "shire", runs: [run] }] },
    fetchImpl: async () => { demoFetches++; return activityOk(); },
  });
  await c5.env.openActivity("demo-shire (fake)", run);
  assert.match(c5.termEl.innerHTML, /id="act-term-btn"/);
  await c5.clickTermBtn();
  assert.equal(demoFetches, 0, "demo button never fetches /terminal");
  assert.match(c5.termEl.innerHTML, /demo.*no log/i);
  c5.env.closeActivityPanel();
});

test("pressing the terminal button from the keyboard keeps focus on it", async () => {
  const run = { file: "run.log", role: "implementer", status: "done", outcome: "committed", ticket: "feat/01", title: "Test", startedAt: "2026-12-20T10:00:00.000Z", actions: [] };
  const setup = async (configured) => {
    const c = await loadPanelEnv({
      current: { root: "/home/dev/projects", config: { terminal: { configured, error: null } }, projects: [{ name: "my app", runs: [run] }] },
      fetchImpl: async (url) => {
        if (url !== "/terminal") return { ok: true, json: async () => ({ status: "done", earlierAttempts: 0, entries: [], retro: null }) };
        assert.match(c.termEl.innerHTML, /Opening…/);
        assert.equal(c.doc.activeElement?.id, "act-term-btn", "focus stays while the terminal opens");
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      },
    });
    await c.env.openActivity("my app", run);
    c.termEl.querySelector("#act-term-btn").focus();
    await c.clickTermBtn();
    return c;
  };

  const opened = await setup(true);
  assert.match(opened.termEl.innerHTML, /Opened in terminal\./);
  assert.equal(opened.doc.activeElement?.id, "act-term-btn", "focus stays after the terminal opened");
  opened.env.closeActivityPanel();

  const copied = await setup(false);
  assert.match(copied.termEl.innerHTML, /Copied/);
  assert.equal(copied.doc.activeElement?.id, "act-term-btn", "focus returns after copying");
  copied.env.closeActivityPanel();
});
