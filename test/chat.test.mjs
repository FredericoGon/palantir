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
const FIXTURE = fileURLToPath(new URL("./fixtures/chat/chat-list.json", import.meta.url));

let tmp, projects, configPath, port, child, termOutFile, termScript, failScript, saved;

const rawReq = (method, path, body = null, headers = {}, p = port) => new Promise((resolve, reject) => {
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

const getChatList = (query, headers = {}) => rawReq("GET", `/chat-list${query}`, null, headers);
const postChat = (body, headers = {}) => rawReq(
  "POST",
  "/chat",
  typeof body === "string" ? body : JSON.stringify(body),
  { "content-type": "application/json", origin: `http://localhost:${port}`, ...headers },
);
const setConfig = (obj) => writeFile(configPath, JSON.stringify(obj));

const readTermCalls = async () => {
  try {
    return (await readFile(termOutFile, "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l));
  } catch {
    return [];
  }
};

const readIsengardCalls = async (projectName) => {
  try {
    return (await readFile(join(projects, projectName, "isengard-calls.jsonl"), "utf8"))
      .split("\n").filter(Boolean).map((l) => JSON.parse(l));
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

async function makeProject(name, version) {
  const dir = join(projects, name);
  await mkdir(join(dir, ".isengard"), { recursive: true });
  await mkdir(join(dir, ".sandcastle", "logs"), { recursive: true });
  if (!version) return dir;
  const pkg = join(dir, "node_modules", "@fredericogon", "isengard");
  await mkdir(join(pkg, "dist"), { recursive: true });
  await mkdir(join(dir, "node_modules", ".bin"), { recursive: true });
  await writeFile(join(pkg, "package.json"), JSON.stringify({ name: "@fredericogon/isengard", version }));
  const cli = join(pkg, "dist", "cli.js");
  await writeFile(cli, `#!/usr/bin/env node
import { appendFileSync, readFileSync } from "node:fs";
const a = process.argv.slice(2);
appendFileSync(${JSON.stringify(join(dir, "isengard-calls.jsonl"))}, JSON.stringify({ argv: a, cwd: process.cwd() }) + "\\n");
if (a[0] === "chat" && a.includes("--list") && a.includes("--json")) {
  const ticket = a[1];
  if (ticket === "feat/99") {
    process.stderr.write("No ticket feat/99. Use <feature>/<NN> or <feature>/plan, as in the records.\\n");
    process.exit(1);
  }
  if (ticket === "feat/08") {
    process.stdout.write("not json");
    process.exit(0);
  }
  const base = JSON.parse(readFileSync(${JSON.stringify(FIXTURE)}, "utf8"));
  base.ticket = ticket;
  if (ticket === "feat/plan") {
    base.conversations = [{
      id: "conv-plan-1",
      role: "planner",
      provider: "antigravity",
      model: "claude-sonnet-5-5-medium",
      startedAt: "2026-12-20T09:00:00.000Z",
      endedAt: "2026-12-20T09:05:00.000Z",
      outcome: "committed",
      size: 82000,
      canOpen: true,
      reason: null,
      continuesEarlierChat: true,
      models: ["claude-sonnet-5-5-medium", "claude-opus-5-5"],
    }];
  } else if (ticket === "feat/02") {
    base.conversations = [{
      id: "conv-gone-1",
      role: "implementer",
      provider: "claude-code",
      model: "claude-opus-4-6",
      startedAt: "2026-12-20T08:00:00.000Z",
      endedAt: "2026-12-20T08:05:00.000Z",
      outcome: "committed",
      size: null,
      canOpen: false,
      reason: "the conversation file was not found on this computer",
      continuesEarlierChat: false,
      models: ["claude-opus-4-6", "sonnet", "haiku"],
    }];
  }
  process.stdout.write(JSON.stringify(base));
  process.exit(0);
}
process.stderr.write("unexpected command: " + a.join(" ") + "\\n");
process.exit(2);
`);
  await chmod(cli, 0o755);
  await symlink("../@fredericogon/isengard/dist/cli.js", join(dir, "node_modules", ".bin", "isengard"));
  return dir;
}

before(async () => {
  tmp = await mkdtemp(join(tmpdir(), "palantir-chat-"));
  projects = join(tmp, "projects");
  configPath = join(tmp, "palantir.config.json");
  termOutFile = join(tmp, "terminal-calls.jsonl");
  await mkdir(projects);

  const v23 = await makeProject("v23", "0.23.0");
  await makeProject("v22", "0.22.0");
  await makeProject("bare", null);
  await makeProject("my 'tricky' project", "0.23.0");

  // Seed v23 with logs and run records: one with agentSession, one without agentSession, one without any record.
  const recs = [
    {
      schemaVersion: 10, kind: "run", session: "s1", project: "v23", ticket: "feat/01",
      ticketPath: ".scratch/feat/issues/01-demo.md", role: "implementer", roleHash: "5812b4d53758",
      provider: "claude-code", model: "claude-opus-4-6",
      startedAt: "2026-12-20T10:00:00.000Z", endedAt: "2026-12-20T10:05:00.000Z",
      outcome: "committed", start: "new", agentSession: "conv-impl-1",
      tokens: { input: 1000, output: 2000, cacheRead: 100000, cacheWrite: 5000 },
      branch: "sandcastle/feat/01-demo", commits: ["abc1234"],
      retro: { outcome: "done", tokens: { input: 100, output: 200, cacheRead: 10000, cacheWrite: 500 }, commits: [], findings: [] },
    },
    {
      schemaVersion: 10, kind: "run", session: "s1", project: "v23", ticket: "feat/01",
      ticketPath: ".scratch/feat/issues/01-demo.md", role: "reviewer", roleHash: "e35b317bf4ac",
      provider: "claude-code", model: "claude-sonnet-4-6",
      startedAt: "2026-12-20T10:06:00.000Z", endedAt: "2026-12-20T10:08:00.000Z",
      outcome: "no-commits", start: "new",
      tokens: { input: 500, output: 800, cacheRead: 20000, cacheWrite: 1000 },
      branch: "sandcastle/feat/01-demo", commits: [],
      retro: { outcome: "done", tokens: { input: 50, output: 100, cacheRead: 5000, cacheWrite: 200 }, commits: [], findings: [] },
    },
    {
      schemaVersion: 10, kind: "run", session: "s2", project: "v23", ticket: "feat/03",
      ticketPath: ".scratch/feat/issues/03-codex.md", role: "implementer", roleHash: "5812b4d53758",
      provider: "codex", model: "gpt-6.2-sol",
      startedAt: "2026-12-20T10:10:00.000Z", endedAt: "2026-12-20T10:15:00.000Z",
      outcome: "committed", start: "new", agentSession: "sess-codex-1",
      tokens: { input: 1000, output: 2000, cacheRead: 10000, cacheWrite: 0 },
      branch: "sandcastle/feat/03-codex", commits: ["def5678"],
      retro: { outcome: "done", tokens: { input: 100, output: 200, cacheRead: 1000, cacheWrite: 0 }, commits: [], findings: [] },
    },
  ];
  await writeFile(join(v23, ".isengard", "runs.jsonl"), recs.map((r) => JSON.stringify(r)).join("\n") + "\n");
  await writeFile(
    join(v23, ".sandcastle", "logs", "sandcastle-feat-01-demo-implementer-feat-01.log"),
    "--- Run started: 2026-12-20T10:00:05.000Z ---\nAgent started\nRun complete\n",
  );
  await writeFile(
    join(v23, ".sandcastle", "logs", "sandcastle-feat-01-demo-reviewer-feat-01.log"),
    "--- Run started: 2026-12-20T10:06:05.000Z ---\nAgent started\nRun complete\n",
  );
  await writeFile(
    join(v23, ".sandcastle", "logs", "sandcastle-feat-03-codex-implementer-feat-03.log"),
    "--- Run started: 2026-12-20T10:10:05.000Z ---\nAgent started\nRun complete\n",
  );
  await writeFile(
    join(v23, ".sandcastle", "logs", "manual-run.log"),
    "--- Run started: 2026-12-20T11:00:00.000Z ---\n  Agent: worker\nAgent started\nRun complete\n",
  );

  // Stand-in terminal script
  termScript = join(tmp, "fake-terminal-secret-bin.mjs");
  await writeFile(termScript, `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(termOutFile)}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), pid: process.pid }) + "\\n");
process.exit(0);
`);
  await chmod(termScript, 0o755);

  failScript = join(tmp, "fail-secret-terminal.mjs");
  await writeFile(failScript, `#!/usr/bin/env node
process.stderr.write("cannot open display :99\\n");
process.exit(1);
`);
  await chmod(failScript, 0o755);

  await setConfig({ terminal: [termScript, "--before", "{command}", "--after"] });
  saved = JSON.parse(await readFile(FIXTURE, "utf8"));

  child = spawn(process.execPath, [SERVER], {
    env: {
      ...process.env,
      PORT: "0",
      PROJECTS_DIR: projects,
      PALANTIR_CONFIG: configPath,
      ISENGARD_HOME: join(tmp, "no-home"),
      PALANTIR_TERMINAL_WAIT_MS: "250",
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  port = await serverPort(child);
});

after(async () => {
  child?.removeAllListeners("exit");
  child?.kill();
  await rm(tmp, { recursive: true, force: true });
});

test("/state gives each run a conversation and provider field from its record, or null", async () => {
  const res = await rawReq("GET", "/state");
  assert.equal(res.status, 200);
  const p = res.json.projects.find((x) => x.name === "v23");
  assert.ok(p);

  const impl = p.runs.find((r) => r.file === "sandcastle-feat-01-demo-implementer-feat-01.log");
  const rev = p.runs.find((r) => r.file === "sandcastle-feat-01-demo-reviewer-feat-01.log");
  const codex = p.runs.find((r) => r.file === "sandcastle-feat-03-codex-implementer-feat-03.log");
  const manual = p.runs.find((r) => r.file === "manual-run.log");
  assert.equal(impl.conversation, "conv-impl-1");
  assert.equal(impl.provider, "claude-code");
  assert.equal(rev.conversation, null);
  assert.equal(rev.provider, "claude-code");
  assert.equal(codex.conversation, "sess-codex-1");
  assert.equal(codex.provider, "codex");
  assert.equal(manual.conversation, null);
  assert.equal(manual.provider, null);

  const ticket = p.tickets.find((t) => t.id === "feat/01");
  assert.deepEqual(
    ticket.runs.map((r) => [r.role, r.provider, r.conversation]),
    [["implementer", "claude-code", "conv-impl-1"], ["reviewer", "claude-code", null]],
  );
  const codexTicket = p.tickets.find((t) => t.id === "feat/03");
  assert.deepEqual(
    codexTicket.runs.map((r) => [r.role, r.provider, r.conversation]),
    [["implementer", "codex", "sess-codex-1"]],
  );
});

test("GET /chat-list returns isengard chat <ticket> --list --json for tickets and plans", async () => {
  const r1 = await getChatList("?project=v23&ticket=feat/01");
  assert.equal(r1.status, 200, r1.body);
  assert.deepEqual(r1.json, saved);

  const r2 = await getChatList("?project=v23&ticket=feat/plan");
  assert.equal(r2.status, 200, r2.body);
  assert.equal(r2.json.ticket, "feat/plan");
  assert.equal(r2.json.conversations[0].id, "conv-plan-1");

  const calls = await readIsengardCalls("v23");
  assert.deepEqual(calls.slice(-2).map((c) => c.argv), [
    ["chat", "feat/01", "--list", "--json"],
    ["chat", "feat/plan", "--list", "--json"],
  ]);
});

test("GET /chat-list refuses unknown projects, bad tickets, old or missing Isengard, foreign Host/Origin, and command errors", async () => {
  const beforeV23 = (await readIsengardCalls("v23")).length;
  const beforeV22 = (await readIsengardCalls("v22")).length;

  assert.equal((await getChatList("?project=nope&ticket=feat/01")).status, 404);
  assert.equal((await getChatList("?project=../v23&ticket=feat/01")).status, 404);
  for (const badTicket of ["", "feat", "feat/x", "--list/01", "feat/01;ls", "../a/01"]) {
    const r = await getChatList(`?project=v23&ticket=${encodeURIComponent(badTicket)}`);
    assert.equal(r.status, 400, `ticket ${badTicket}: ${r.body}`);
  }
  assert.equal((await getChatList("?project=v23")).status, 400);
  assert.equal((await getChatList("")).status, 400);

  const old = await getChatList("?project=v22&ticket=feat/01");
  assert.equal(old.status, 409);
  assert.equal(old.json.needs, "0.23.0");
  assert.equal((await getChatList("?project=bare&ticket=feat/01")).status, 409);

  // Same Host/Origin refusals as GET /activity
  assert.equal((await getChatList("?project=v23&ticket=feat/01", { origin: "http://evil.example" })).status, 403);
  assert.equal((await getChatList("?project=v23&ticket=feat/01", { origin: `https://localhost:${port}` })).status, 403);
  assert.equal((await getChatList("?project=v23&ticket=feat/01", { host: `evil.example:${port}` })).status, 403);

  assert.equal((await readIsengardCalls("v23")).length, beforeV23, "none of the refusals ran v23's isengard");
  assert.equal((await readIsengardCalls("v22")).length, beforeV22, "old isengard was never run");

  // Command errors and invalid JSON come back as 409
  const unknownTicket = await getChatList("?project=v23&ticket=feat/99");
  assert.equal(unknownTicket.status, 409);
  assert.match(unknownTicket.json.error, /No ticket feat\/99/);
  const oddJson = await getChatList("?project=v23&ticket=feat/08");
  assert.equal(oddJson.status, 409);
  assert.match(oddJson.json.error, /could not read/);
});

test("POST /chat re-checks the list, opens the project's isengard chat with separate args in the project's folder, and supports plan and optional model", async () => {
  await setConfig({ terminal: [termScript, "--before", "{command}", "--after"] });
  const trickyName = "my 'tricky' project";
  const expectedCwd = await realpath(join(projects, trickyName));
  const expectedBin = join(projects, trickyName, "node_modules", ".bin", "isengard");

  const beforeTerm = (await readTermCalls()).length;
  const beforeIsengard = (await readIsengardCalls(trickyName)).length;

  // With model
  const r1 = await postChat({ project: trickyName, ticket: "feat/01", conversation: "conv-impl-1", model: "sonnet" });
  assert.equal(r1.status, 200, r1.body);
  assert.equal(r1.json.ok, true);
  assert.doesNotMatch(r1.body, /fake-terminal-secret-bin|--before|--after/);

  const isengardCalls1 = await readIsengardCalls(trickyName);
  assert.equal(isengardCalls1.length, beforeIsengard + 1, "POST /chat asks isengard for the list again");
  assert.deepEqual(isengardCalls1.at(-1).argv, ["chat", "feat/01", "--list", "--json"]);

  const call1 = await waitFor(async () => {
    const all = await readTermCalls();
    return all.length > beforeTerm ? all.at(-1) : null;
  });
  assert.ok(call1, "stand-in terminal was started");
  assert.deepEqual(call1.argv, [
    "--before",
    expectedBin,
    "chat",
    "feat/01",
    "--conversation",
    "conv-impl-1",
    "--model",
    "sonnet",
    "--after",
  ]);
  assert.equal(await realpath(call1.cwd), expectedCwd, "terminal starts in the project's folder");

  // Without model (on a plan ticket)
  const beforeTerm2 = (await readTermCalls()).length;
  const r2 = await postChat({ project: "v23", ticket: "feat/plan", conversation: "conv-plan-1" });
  assert.equal(r2.status, 200, r2.body);
  const call2 = await waitFor(async () => {
    const all = await readTermCalls();
    return all.length > beforeTerm2 ? all.at(-1) : null;
  });
  assert.ok(call2);
  assert.deepEqual(call2.argv, [
    "--before",
    join(projects, "v23", "node_modules", ".bin", "isengard"),
    "chat",
    "feat/plan",
    "--conversation",
    "conv-plan-1",
    "--after",
  ]);
  assert.equal(await realpath(call2.cwd), await realpath(join(projects, "v23")));
});

test("POST /chat refuses unlisted conversation or model, unopenable conversation, unknown project/ticket, old Isengard, and other sites, starting nothing", async () => {
  await setConfig({ terminal: [termScript, "{command}"] });
  const beforeTerm = (await readTermCalls()).length;

  const cases = [
    ["conversation not in list", { project: "v23", ticket: "feat/01", conversation: "conv-other" }, {}, 409],
    ["conversation with canOpen false", { project: "v23", ticket: "feat/02", conversation: "conv-gone-1" }, {}, 409],
    ["model not in list", { project: "v23", ticket: "feat/01", conversation: "conv-impl-1", model: "evil-model" }, {}, 409],
    ["unknown project", { project: "nope", ticket: "feat/01", conversation: "conv-impl-1" }, {}, 404],
    ["dot-dot project", { project: "..", ticket: "feat/01", conversation: "conv-impl-1" }, {}, 404],
    ["unknown ticket", { project: "v23", ticket: "feat/99", conversation: "conv-impl-1" }, {}, 409],
    ["bad ticket format", { project: "v23", ticket: "bad-ticket", conversation: "conv-impl-1" }, {}, 400],
    ["missing conversation", { project: "v23", ticket: "feat/01" }, {}, 400],
    ["empty conversation", { project: "v23", ticket: "feat/01", conversation: "" }, {}, 400],
    ["empty model string", { project: "v23", ticket: "feat/01", conversation: "conv-impl-1", model: "" }, {}, 400],
    ["non-string model", { project: "v23", ticket: "feat/01", conversation: "conv-impl-1", model: 42 }, {}, 400],
    ["old Isengard", { project: "v22", ticket: "feat/01", conversation: "conv-impl-1" }, {}, 409],
    ["no Isengard", { project: "bare", ticket: "feat/01", conversation: "conv-impl-1" }, {}, 409],
    ["invalid JSON", "{not-json", {}, 400],
    ["non-JSON content-type", { project: "v23", ticket: "feat/01", conversation: "conv-impl-1" }, { "content-type": "text/plain" }, 403],
    ["foreign Origin", { project: "v23", ticket: "feat/01", conversation: "conv-impl-1" }, { origin: "http://evil.example" }, 403],
    ["https Origin", { project: "v23", ticket: "feat/01", conversation: "conv-impl-1" }, { origin: `https://localhost:${port}` }, 403],
    ["foreign Host", { project: "v23", ticket: "feat/01", conversation: "conv-impl-1" }, { host: `evil.example:${port}` }, 403],
  ];

  for (const [label, body, headers, expected] of cases) {
    const res = await postChat(body, headers);
    assert.equal(res.status, expected, `${label}: expected ${expected}, got ${res.status} (${res.body})`);
  }

  await new Promise((r) => setTimeout(r, 120));
  assert.equal((await readTermCalls()).length, beforeTerm, "no refusal may start the terminal");
});

test("POST /chat reports missing terminal, invalid {log} terminal, and terminal launch errors without leaking the command", async () => {
  await setConfig({});
  let res = await postChat({ project: "v23", ticket: "feat/01", conversation: "conv-impl-1" });
  assert.equal(res.status, 409);
  assert.match(res.json.error, /no terminal/i);

  await setConfig({ terminal: [termScript, "-x", "tail", "{log}"] });
  res = await postChat({ project: "v23", ticket: "feat/01", conversation: "conv-impl-1" });
  assert.equal(res.status, 409);
  assert.match(res.json.error, /\{command\}/);
  assert.doesNotMatch(res.body, /fake-terminal-secret-bin/);

  await setConfig({ terminal: [failScript, "--secret-flag", "{command}"] });
  res = await postChat({ project: "v23", ticket: "feat/01", conversation: "conv-impl-1" });
  assert.equal(res.status, 500);
  assert.match(res.json.error, /cannot open display :99/);
  assert.doesNotMatch(res.body, /fail-secret-terminal|--secret-flag/);
});

// ---------- Page-side tests: helpers sliced out of index.html ----------
async function loadChatPanelEnv({ current, fetchImpl, execCommandResult = true, clipboardWrite = null }) {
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
    querySelector() { return null; },
    querySelectorAll() { return []; },
  });
  const panelEl = makeEl("activity-panel");
  const headEl = makeEl("act-head");
  const termEl = makeEl("act-term");
  const chatEl = makeEl("act-chat");
  const noticeEl = makeEl("act-notice");
  const bodyEl = makeEl("act-body");
  const footEl = makeEl("act-foot");
  const jumpBtn = makeEl("act-jump");
  const nextBtn = makeEl("act-next");
  const byId = {
    "activity-panel": panelEl, "act-head": headEl, "act-term": termEl, "act-chat": chatEl,
    "act-notice": noticeEl, "act-body": bodyEl, "act-foot": footEl, "act-jump": jumpBtn, "act-next": nextBtn,
  };

  let lastCopiedTa = null;
  const dialogs = [];
  const doc = {
    activeElement: null,
    body: {
      append(el) {
        if (el.tag === "dialog") dialogs.push(el);
        else lastCopiedTa = el;
      },
    },
    createElement(tag) {
      if (tag === "dialog") {
        const dlgListeners = {};
        let htmlVal = "";
        let modelValue = "";
        const errEl = { innerHTML: "", hidden: true };
        const fallbackBox = { innerHTML: "", hidden: true, querySelector: () => fallbackInp };
        const fallbackInp = { selected: false, focused: false, focus() { this.focused = true; }, select() { this.selected = true; } };
        const goBtn = {
          disabled: false, textContent: "", focused: false,
          focus() { this.focused = true; },
          closest: (s) => (s === "[data-chat-go]" ? goBtn : null),
          getAttribute: () => null,
        };
        const dlg = {
          tag: "dialog",
          className: "",
          open: false,
          closed: false,
          removed: false,
          get innerHTML() { return htmlVal; },
          set innerHTML(v) {
            htmlVal = v;
            const selMatch = v.match(/<option[^>]*value="([^"]*)"[^>]*selected/) ?? v.match(/<option[^>]*value="([^"]*)"/);
            modelValue = selMatch ? selMatch[1] : "";
            const btnMatch = v.match(/<button[^>]*data-chat-go[^>]*>([\s\S]*?)<\/button>/);
            goBtn.disabled = /<button[^>]*data-chat-go[^>]*disabled/.test(v);
            goBtn.textContent = btnMatch ? btnMatch[1] : "";
          },
          append(el) { lastCopiedTa = el; },
          addEventListener(k, fn) { (dlgListeners[k] ??= []).push(fn); },
          showModal() { this.open = true; },
          close() {
            this.open = false;
            this.closed = true;
            for (const fn of dlgListeners.close ?? []) fn();
          },
          remove() { this.removed = true; },
          querySelector(sel) {
            if (sel === "#chat-model") return htmlVal.includes('id="chat-model"') ? { get value() { return modelValue; }, set value(v) { modelValue = v; } } : null;
            if (sel === "[data-chat-go]") return goBtn;
            if (sel === "[data-chat-err]") return errEl;
            if (sel === "[data-chat-fallback]") return fallbackBox;
            if (sel === "#chat-copy-fallback") return fallbackInp;
            return null;
          },
          _setModel(v) {
            modelValue = v;
            for (const fn of dlgListeners.change ?? []) fn({ target: { id: "chat-model", value: v } });
          },
          async _clickGo() {
            for (const fn of dlgListeners.click ?? []) await fn({ target: goBtn, preventDefault() {} });
            await new Promise((r) => setTimeout(r, 15));
          },
          _goBtn: goBtn,
          _errEl: errEl,
          _fallbackBox: fallbackBox,
          _fallbackInp: fallbackInp,
        };
        return dlg;
      }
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
  const nav = { clipboard: clipboardWrite ? { writeText: clipboardWrite } : undefined };

  const env = new Function(
    "document", "navigator", "addEventListener", "character", "spriteSheet", "fetch", "demoActivity",
    `${escSrc}\n${shortBranchSrc}\n${runWordSrc}\n${fmtDurSrc}\n${statusWordsSrc}\n${chipSrc}\n${isLiveSrc}\n${dimsSrc}\n${runKeySrc}\n${hoverHelpersSrc}
    let current = ${JSON.stringify(current)}, places = { v23: { id: "shire" } }, variant = "A";
    function setCurrent(c) { current = c; }
    function mapLiveAgents() { return []; }
    function spriteElFor() { return null; }
    ${panelSrc}
    return {
      setCurrent, openActivity, closeActivityPanel, syncActivityPanel,
      chatButtonState, chatConfirmHtml, chatCommandFor, projectDirPath, shellQuote,
      pollNow: () => pollActivity(actReq),
    };`,
  )(
    doc,
    nav,
    (ev, fn) => { (listeners[ev] ??= []).push(fn); },
    (role) => ({ key: "sam", name: "Samwise", role }),
    () => "data:image/png;base64,x",
    fetchImpl,
    () => ({ status: "done", earlierAttempts: 0, entries: [{ kind: "message", text: "Demo." }], retro: null }),
  );

  const clickChatBtn = async () => {
    const fakeBtn = { id: "act-chat-btn", disabled: /id="act-chat-btn"[^>]*disabled/.test(chatEl.innerHTML), closest: (sel) => (sel === "#act-chat-btn" ? fakeBtn : null) };
    for (const fn of listeners.click ?? []) await fn({ target: fakeBtn, preventDefault() {} });
    await new Promise((r) => setTimeout(r, 15));
  };

  return { env, html, chatEl, dialogs, clickChatBtn, getLastTa: () => lastCopiedTa };
}

test("another device offers a follow-up chat command for every terminal setting", async (t) => {
  const project = "app 'one'";
  const run = { file: "run.log", record: true, ticket: "feat/01", role: "implementer", status: "done", conversation: "conv-impl-1" };
  const command = `cd '/home/dev/my projects/app '\\''one'\\''' && ./node_modules/.bin/isengard chat 'feat/01' --conversation 'conv-impl-1' --model 'sonnet'`;
  for (const [label, terminal] of Object.entries({
    configured: { configured: true, error: null },
    unconfigured: { configured: false, error: null },
    invalid: { configured: false, error: "Invalid terminal setting" },
  })) {
    await t.test(label, async () => {
      const requests = [];
      const refuseCopy = label === "invalid";
      const c = await loadChatPanelEnv({
        current: {
          otherDevice: true, root: "/home/dev/my projects", config: { terminal },
          projects: [{ name: project, isengardInstalled: true, isengardVersion: "0.23.0", runs: [run] }],
        },
        fetchImpl: async (url, opts) => {
          requests.push([opts?.method ?? "GET", url]);
          return { ok: true, json: async () => url.startsWith("/chat-list") ? saved : { status: "done", entries: [] } };
        },
        execCommandResult: !refuseCopy,
        clipboardWrite: () => Promise.reject(new Error("denied")),
      });
      try {
        await c.env.openActivity(project, run);
        assert.match(c.chatEl.innerHTML, /Chat about this run/);
        assert.doesNotMatch(c.chatEl.innerHTML, /id="act-chat-btn"[^>]*disabled/);
        await c.clickChatBtn();
        assert.equal(c.dialogs.length, 1);
        const [dlg] = c.dialogs;
        assert.equal(dlg._goBtn.textContent, "Copy command");
        assert.equal(dlg._goBtn.disabled, false);
        assert.match(dlg.innerHTML, /Run this command on the computer running Palantír, including when connected over SSH\./);
        assert.doesNotMatch(dlg.innerHTML, /Invalid terminal setting/);
        dlg._setModel("sonnet");
        await dlg._clickGo();
        assert.deepEqual(requests, [
          ["GET", "/activity?project=app%20'one'&file=run.log"],
          ["GET", "/chat-list?project=app%20'one'&ticket=feat%2F01"],
        ]);
        assert.equal(c.getLastTa()?.value, command);
        if (refuseCopy) {
          assert.equal(dlg._fallbackBox.hidden, false);
          assert.ok(dlg._fallbackBox.innerHTML.includes(`readonly value="${command.replace("&&", "&amp;&amp;")}"`));
          assert.equal(dlg._fallbackInp.selected, true);
        } else {
          assert.equal(dlg._goBtn.textContent, "Copied");
        }
      } finally {
        c.env.closeActivityPanel();
      }
    });
  }
});

test("another device still requires a finished run from a provider with follow-up chat", async () => {
  const run = { file: "run.log", record: true, ticket: "feat/01", role: "implementer", status: "done", conversation: "conv-impl-1" };
  const project = { name: "v23", isengardInstalled: true, isengardVersion: "0.23.0" };
  for (const [blockedRun, reason] of [
    [{ ...run, status: "running" }, /The run is still going\./],
    [{ ...run, provider: "codex" }, /Follow-up chat isn't available for Codex runs yet/],
  ]) {
    const requests = [];
    const c = await loadChatPanelEnv({
      current: { otherDevice: true, projects: [{ ...project, runs: [blockedRun] }] },
      fetchImpl: async (url) => {
        requests.push(url);
        return { ok: true, json: async () => ({ status: blockedRun.status, entries: [] }) };
      },
    });
    try {
      await c.env.openActivity(project.name, blockedRun);
      assert.match(c.chatEl.innerHTML, /id="act-chat-btn"[^>]*disabled/);
      assert.match(c.chatEl.innerHTML, reason);
      await c.clickChatBtn();
      assert.equal(c.dialogs.length, 0);
      assert.deepEqual(requests, ["/activity?project=v23&file=run.log"]);
    } finally {
      c.env.closeActivityPanel();
    }
  }
});

test("chatButtonState returns the right state and reason for every case", async () => {
  const { env } = await loadChatPanelEnv({ current: null, fetchImpl: async () => ({ ok: true, json: async () => ({}) }) });
  const baseRun = { file: "run.log", record: true, ticket: "feat/01", role: "implementer", status: "done", outcome: "committed", conversation: "conv-impl-1" };
  const pOk = { name: "v23", isengardInstalled: true, isengardVersion: "0.23.0" };
  const convOk = saved.conversations[1];
  const listOk = saved;

  // 1. Run still going
  const liveRun = env.chatButtonState({ run: { ...baseRun, record: undefined, status: "running" }, lastData: { status: "running", retro: null } }, pOk);
  assert.equal(liveRun.disabled, true);
  assert.match(liveRun.reason, /run.*going/i);

  // 2. Retro still going
  const liveRetro = env.chatButtonState({ run: { ...baseRun, record: undefined, status: "done" }, lastData: { status: "done", retro: { status: "running" } } }, pOk);
  assert.equal(liveRetro.disabled, true);
  assert.match(liveRetro.reason, /retro.*going/i);

  // 3. Quiet live session still active
  const activeSess = env.chatButtonState({ run: { ...baseRun, record: undefined, status: "done" }, lastData: { status: "done", sessionActive: true, retro: null } }, pOk);
  assert.equal(activeSess.disabled, true);
  assert.match(activeSess.reason, /still going/i);

  // 4. Finished run without a record
  const noRecord = env.chatButtonState({ run: { file: "manual.log", status: "done", conversation: null }, lastData: { status: "done", retro: null } }, pOk);
  assert.equal(noRecord.disabled, true);
  assert.match(noRecord.reason, /no run record/i);

  // 5. Project with no Isengard installed
  const noIsengardReason = "No Isengard installed (node_modules/.bin/isengard). Run npm install in the project's folder.";
  const noIsengard = env.chatButtonState({ run: baseRun, lastData: { status: "done", retro: null } }, { name: "bare", isengardInstalled: false, isengardVersion: null });
  assert.equal(noIsengard.visible, true);
  assert.equal(noIsengard.disabled, true);
  assert.equal(noIsengard.reason, noIsengardReason);
  assert.doesNotMatch(noIsengard.reason, /\/home\/|bare/);

  // 6. Project with older Isengard (0.22.0 < 0.23.0)
  const oldIsengard = env.chatButtonState({ run: baseRun, lastData: { status: "done", retro: null } }, { name: "v22", isengardInstalled: true, isengardVersion: "0.22.0" });
  assert.equal(oldIsengard.disabled, true);
  assert.match(oldIsengard.reason, /0\.23\.0/);
  assert.match(oldIsengard.reason, /0\.22\.0/);

  // 7. Run with record but conversation is null
  const noConvId = env.chatButtonState({ run: { ...baseRun, conversation: null }, lastData: { status: "done", retro: null } }, pOk);
  assert.equal(noConvId.disabled, true);
  assert.match(noConvId.reason, /no conversation id/i);

  // 8. Conversation cannot be opened (from chat-list)
  const cantOpen = env.chatButtonState({
    run: { ...baseRun, conversation: "conv-gone-1" },
    lastData: { status: "done", retro: null },
    chatList: { ...listOk, conversations: [{ ...convOk, id: "conv-gone-1", canOpen: false, reason: "the conversation file was not found on this computer" }] },
  }, pOk);
  assert.equal(cantOpen.disabled, true);
  assert.equal(cantOpen.reason, "the conversation file was not found on this computer");

  // 9. Conversation can be opened
  const openable = env.chatButtonState({
    run: baseRun,
    lastData: { status: "done", retro: null },
    chatList: listOk,
  }, pOk);
  assert.equal(openable.disabled, false);
  assert.equal(openable.reason, null);
  assert.equal(openable.conversation.id, "conv-impl-1");

  // 10. Demo run
  const demoSt = env.chatButtonState({ demo: true, run: baseRun }, { name: "demo", demoPlace: "shire" });
  assert.equal(demoSt.disabled, false);
  assert.equal(demoSt.demo, true);

  // 11. Codex run (with or without a conversation id, and even if only chatList carries provider: "codex")
  const codexReason = "Follow-up chat isn't available for Codex runs yet";
  const codexWithConv = env.chatButtonState({
    run: { ...baseRun, provider: "codex", conversation: "sess-codex-1" },
    lastData: { status: "done", retro: null },
  }, pOk);
  assert.equal(codexWithConv.visible, true);
  assert.equal(codexWithConv.disabled, true);
  assert.equal(codexWithConv.reason, codexReason);
  assert.equal(codexWithConv.conversation, null);

  const codexNoConv = env.chatButtonState({
    run: { ...baseRun, provider: "codex", conversation: null },
    lastData: { status: "done", retro: null },
  }, pOk);
  assert.equal(codexNoConv.disabled, true);
  assert.equal(codexNoConv.reason, codexReason);

  const codexFromList = env.chatButtonState({
    run: { ...baseRun, provider: null, conversation: "sess-codex-1" },
    lastData: { status: "done", retro: null },
    chatList: { ...listOk, conversations: [{ ...convOk, id: "sess-codex-1", provider: "codex", canOpen: false, reason: "follow-up chats are not supported for codex" }] },
  }, pOk);
  assert.equal(codexFromList.disabled, true);
  assert.equal(codexFromList.reason, codexReason);

  // 12. Claude Code and Antigravity retain their existing chat states
  const claudeOpen = env.chatButtonState({
    run: { ...baseRun, provider: "claude-code" },
    lastData: { status: "done", retro: null },
    chatList: listOk,
  }, pOk);
  assert.equal(claudeOpen.disabled, false);
  assert.equal(claudeOpen.reason, null);
  assert.equal(claudeOpen.conversation.id, "conv-impl-1");

  const agyConv = { ...convOk, id: "conv-agy-1", provider: "antigravity", model: "claude-sonnet-5-5-medium", canOpen: true, reason: null };
  const agyOpen = env.chatButtonState({
    run: { ...baseRun, provider: "antigravity", conversation: "conv-agy-1" },
    lastData: { status: "done", retro: null },
    chatList: { ...listOk, conversations: [agyConv] },
  }, pOk);
  assert.equal(agyOpen.disabled, false);
  assert.equal(agyOpen.reason, null);
  assert.equal(agyOpen.conversation.id, "conv-agy-1");

  const agyGone = env.chatButtonState({
    run: { ...baseRun, provider: "antigravity", conversation: "conv-agy-1" },
    lastData: { status: "done", retro: null },
    chatList: { ...listOk, conversations: [{ ...agyConv, canOpen: false, reason: "the conversation file was not found on this computer" }] },
  }, pOk);
  assert.equal(agyGone.disabled, true);
  assert.equal(agyGone.reason, "the conversation file was not found on this computer");
});

test("confirmation text is right for both providers, unknown size, continued chat, and project being worked in", async () => {
  const { env } = await loadChatPanelEnv({ current: null, fetchImpl: async () => ({ ok: true, json: async () => ({}) }) });
  const termOn = { configured: true, error: null };
  const termOff = { configured: false, error: null };

  // Claude Code, known size, not continued, not working
  const claudeKnown = env.chatConfirmHtml({
    project: "v23", ticket: "feat/01",
    conversation: { id: "c1", role: "implementer", provider: "claude-code", model: "claude-opus-4-6", size: 144000, continuesEarlierChat: false, models: ["claude-opus-4-6", "sonnet", "haiku"] },
    working: false, termCfg: termOn,
  });
  assert.match(claudeKnown, /about 144,000 tokens are sent with your first message/i);
  assert.match(claudeKnown, /approximate/i);
  assert.doesNotMatch(claudeKnown, /earlier.*chat/i);
  assert.doesNotMatch(claudeKnown, /quota/i);
  assert.match(claudeKnown, /<option value="claude-opus-4-6" selected>/);
  assert.match(claudeKnown, /Open in terminal/);

  // Antigravity, known size, continued chat, working
  const agyContinued = env.chatConfirmHtml({
    project: "v23", ticket: "feat/01",
    conversation: { id: "c2", role: "reviewer", provider: "antigravity", model: "claude-sonnet-5-5-medium", size: 144000, continuesEarlierChat: true, models: ["claude-sonnet-5-5-medium", "claude-opus-5-5"] },
    working: true, termCfg: termOff,
  });
  assert.match(agyContinued, /about 144,000 tokens are sent when the chat opens/i);
  assert.match(agyContinued, /continues an earlier/i);
  assert.match(agyContinued, /working in this project.*quota/i);
  assert.match(agyContinued, /<option value="claude-sonnet-5-5-medium" selected>/);
  assert.match(agyContinued, /Copy command/);

  // Unknown size for both providers
  const claudeUnknown = env.chatConfirmHtml({
    project: "v23", ticket: "feat/01",
    conversation: { id: "c3", role: "implementer", provider: "claude-code", model: "sonnet", size: null, continuesEarlierChat: false, models: ["sonnet"] },
    working: false, termCfg: termOn,
  });
  assert.match(claudeUnknown, /size unknown/i);
  assert.match(claudeUnknown, /with your first message/i);

  const agyUnknown = env.chatConfirmHtml({
    project: "v23", ticket: "feat/01",
    conversation: { id: "c4", role: "implementer", provider: "antigravity", model: "claude-sonnet-5-5-medium", size: null, continuesEarlierChat: false, models: ["claude-sonnet-5-5-medium"] },
    working: false, termCfg: termOn,
  });
  assert.match(agyUnknown, /size unknown/i);
  assert.match(agyUnknown, /when the chat opens/i);
});

test("copied chat command is quoted correctly for a path with a space and a single quote", async () => {
  const { env } = await loadChatPanelEnv({ current: null, fetchImpl: async () => ({ ok: true, json: async () => ({}) }) });
  const projPath = env.projectDirPath("/home/dev/my projects", "app 'one'");
  assert.equal(projPath, "/home/dev/my projects/app 'one'");
  const cmd = env.chatCommandFor(projPath, "feat/01", "conv 'id'", "model 'x'");
  assert.equal(
    cmd,
    `cd '/home/dev/my projects/app '\\''one'\\''' && ./node_modules/.bin/isengard chat 'feat/01' --conversation 'conv '\\''id'\\''' --model 'model '\\''x'\\'''`,
  );

  // Verify a real POSIX shell decodes every quoted piece back to the exact originals
  const quotedProj = env.shellQuote(projPath);
  const decoded = await new Promise((resolve, reject) => {
    execFile("/bin/sh", ["-c", `printf '%s' ${quotedProj}`], (err, stdout) => {
      if (err) reject(err);
      else resolve(stdout);
    });
  });
  assert.equal(decoded, projPath);
});

test("text from /chat-list is shown as text, never as HTML", async () => {
  const evil = '<img src=x onerror=alert(1)><script>evil()</script>';
  const run = { file: "run.log", record: true, ticket: "feat/01", role: "implementer", status: "done", outcome: "committed", conversation: "conv-1" };

  // 1. Unopenable reason escaped in #act-chat
  const c1 = await loadChatPanelEnv({
    current: { root: "/home/dev/projects", config: { terminal: { configured: true, error: null } }, projects: [{ name: "v23", isengardInstalled: true, isengardVersion: "0.23.0", runs: [run] }] },
    fetchImpl: async (url) => {
      if (url.startsWith("/chat-list")) {
        return {
          ok: true,
          json: async () => ({
            schemaVersion: 1, ticket: "feat/01", working: false,
            conversations: [{ id: "conv-1", role: evil, provider: evil, model: evil, size: 1000, canOpen: false, reason: evil, continuesEarlierChat: false, models: [evil] }],
          }),
        };
      }
      return { ok: true, json: async () => ({ status: "done", earlierAttempts: 0, entries: [], retro: null }) };
    },
  });
  await c1.env.openActivity("v23", run);
  await new Promise((r) => setTimeout(r, 20));
  assert.doesNotMatch(c1.chatEl.innerHTML, /<img|<script/);
  assert.match(c1.chatEl.innerHTML, /&lt;img src=x onerror=alert\(1\)&gt;/);
  c1.env.closeActivityPanel();

  // 2. Confirmation dialog escapes models, role, provider, ticket
  const html = c1.env.chatConfirmHtml({
    project: "v23",
    ticket: evil,
    conversation: { id: "conv-1", role: evil, provider: evil, model: evil, size: 1000, continuesEarlierChat: false, models: [evil] },
    working: false,
    termCfg: { configured: true, error: null },
  });
  assert.doesNotMatch(html, /<img|<script/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
});

test("activity panel fetches /chat-list on finished run, opens confirmation, posts to /chat or copies command, and handles demo", async () => {
  const run = { file: "run.log", record: true, ticket: "feat/01", role: "implementer", status: "done", outcome: "committed", conversation: "conv-impl-1" };

  // 1. Terminal configured: fetches /chat-list, opens confirmation, posts { project, ticket, conversation, model }
  const posted = [];
  const c1 = await loadChatPanelEnv({
    current: { root: "/home/dev/projects", config: { terminal: { configured: true, error: null } }, projects: [{ name: "v23", isengardInstalled: true, isengardVersion: "0.23.0", runs: [run] }] },
    fetchImpl: async (url, opts) => {
      if (url.startsWith("/chat-list")) return { ok: true, json: async () => saved };
      if (url === "/chat") {
        posted.push(JSON.parse(opts.body));
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      }
      return { ok: true, json: async () => ({ status: "done", earlierAttempts: 0, entries: [], retro: null }) };
    },
  });
  await c1.env.openActivity("v23", run);
  await new Promise((r) => setTimeout(r, 20));
  assert.match(c1.chatEl.innerHTML, /Chat about this run/);
  assert.doesNotMatch(c1.chatEl.innerHTML, /id="act-chat-btn"[^>]*disabled/);
  await c1.clickChatBtn();
  assert.equal(c1.dialogs.length, 1);
  c1.dialogs[0]._setModel("sonnet");
  await c1.dialogs[0]._clickGo();
  assert.deepEqual(posted, [{ project: "v23", ticket: "feat/01", conversation: "conv-impl-1", model: "sonnet" }]);
  assert.equal(c1.dialogs[0].closed, true);
  assert.match(c1.chatEl.innerHTML, /Opened in terminal\./);
  assert.doesNotMatch(c1.chatEl.innerHTML, /Checking conversation/);
  c1.env.closeActivityPanel();

  // 2. No terminal configured: confirmation copies shell-quoted command
  const c2 = await loadChatPanelEnv({
    current: { root: "/home/dev/my projects", config: { terminal: { configured: false, error: null } }, projects: [{ name: "app 'one'", isengardInstalled: true, isengardVersion: "0.23.0", runs: [run] }] },
    fetchImpl: async (url) => {
      if (url.startsWith("/chat-list")) return { ok: true, json: async () => saved };
      return { ok: true, json: async () => ({ status: "done", earlierAttempts: 0, entries: [], retro: null }) };
    },
    execCommandResult: true,
  });
  await c2.env.openActivity("app 'one'", run);
  await new Promise((r) => setTimeout(r, 20));
  await c2.clickChatBtn();
  assert.equal(c2.dialogs.length, 1);
  assert.match(c2.dialogs[0].innerHTML, /Copy command/);
  await c2.dialogs[0]._clickGo();
  assert.equal(
    c2.getLastTa()?.value,
    `cd '/home/dev/my projects/app '\\''one'\\''' && ./node_modules/.bin/isengard chat 'feat/01' --conversation 'conv-impl-1' --model 'claude-opus-4-6'`,
  );
  assert.equal(c2.dialogs[0]._goBtn.focused, true);
  c2.env.closeActivityPanel();

  // 3. Demo run: button only says demo has no conversation to open, fetches nothing
  let demoFetches = 0;
  const c3 = await loadChatPanelEnv({
    current: { root: "/home/dev/projects", config: { terminal: { configured: true, error: null } }, projects: [{ name: "demo-shire (fake)", demoPlace: "shire", runs: [run] }] },
    fetchImpl: async () => { demoFetches++; return { ok: true, json: async () => ({}) }; },
  });
  await c3.env.openActivity("demo-shire (fake)", run);
  await c3.clickChatBtn();
  assert.equal(demoFetches, 0);
  assert.equal(c3.dialogs.length, 0);
  assert.match(c3.chatEl.innerHTML, /demo.*no conversation/i);
  c3.env.closeActivityPanel();

  // 4. Clipboard refused in copy mode: shows selected fallback input with quoted command
  const c4 = await loadChatPanelEnv({
    current: { root: "/home/dev/my projects", config: { terminal: { configured: false, error: null } }, projects: [{ name: "app 'one'", isengardInstalled: true, isengardVersion: "0.23.0", runs: [run] }] },
    fetchImpl: async (url) => {
      if (url.startsWith("/chat-list")) return { ok: true, json: async () => saved };
      return { ok: true, json: async () => ({ status: "done", earlierAttempts: 0, entries: [], retro: null }) };
    },
    execCommandResult: false,
    clipboardWrite: () => Promise.reject(new Error("denied")),
  });
  await c4.env.openActivity("app 'one'", run);
  await new Promise((r) => setTimeout(r, 20));
  await c4.clickChatBtn();
  await c4.dialogs[0]._clickGo();
  assert.equal(c4.dialogs[0]._fallbackBox.hidden, false);
  assert.ok(
    c4.dialogs[0]._fallbackBox.innerHTML.includes(`value="cd '/home/dev/my projects/app '\\''one'\\''' &amp;&amp; ./node_modules/.bin/isengard chat 'feat/01' --conversation 'conv-impl-1' --model 'claude-opus-4-6'"`),
    `unexpected fallback html: ${c4.dialogs[0]._fallbackBox.innerHTML}`,
  );
  assert.equal(c4.dialogs[0]._fallbackInp.selected, true);
  c4.env.closeActivityPanel();

  // 5. POST /chat failure shows escaped error inside the confirmation dialog and keeps it open
  const c5 = await loadChatPanelEnv({
    current: { root: "/home/dev/projects", config: { terminal: { configured: true, error: null } }, projects: [{ name: "v23", isengardInstalled: true, isengardVersion: "0.23.0", runs: [run] }] },
    fetchImpl: async (url) => {
      if (url.startsWith("/chat-list")) return { ok: true, json: async () => saved };
      if (url === "/chat") return { ok: false, status: 500, json: async () => ({ error: "<b>display</b> failed" }) };
      return { ok: true, json: async () => ({ status: "done", earlierAttempts: 0, entries: [], retro: null }) };
    },
  });
  await c5.env.openActivity("v23", run);
  await new Promise((r) => setTimeout(r, 20));
  await c5.clickChatBtn();
  await c5.dialogs[0]._clickGo();
  assert.equal(c5.dialogs[0].closed, false);
  assert.equal(c5.dialogs[0]._goBtn.disabled, false);
  assert.equal(c5.dialogs[0]._errEl.hidden, false);
  assert.match(c5.dialogs[0]._errEl.innerHTML, /&lt;b&gt;display&lt;\/b&gt; failed/);
  assert.doesNotMatch(c5.dialogs[0]._errEl.innerHTML, /<b>display<\/b>/);
  c5.env.closeActivityPanel();

  // 6. Live run finishes while the panel stays open: fetches /chat-list once finished and enables the button
  const liveRun = { file: "run.log", ticket: "feat/01", role: "implementer", status: "running", conversation: null };
  let actDone = false;
  let listFetches = 0;
  const c6 = await loadChatPanelEnv({
    current: { root: "/home/dev/projects", config: { terminal: { configured: true, error: null } }, projects: [{ name: "v23", isengardInstalled: true, isengardVersion: "0.23.0", runs: [liveRun] }] },
    fetchImpl: async (url) => {
      if (url.startsWith("/chat-list")) { listFetches++; return { ok: true, json: async () => saved }; }
      return { ok: true, json: async () => ({ status: actDone ? "done" : "running", earlierAttempts: 0, entries: [], retro: null }) };
    },
  });
  await c6.env.openActivity("v23", liveRun);
  assert.equal(listFetches, 0, "does not fetch /chat-list while run is running");
  assert.match(c6.chatEl.innerHTML, /id="act-chat-btn"[^>]*disabled/);
  assert.match(c6.chatEl.innerHTML, /run is still going/i);

  actDone = true;
  c6.env.setCurrent({
    root: "/home/dev/projects",
    config: { terminal: { configured: true, error: null } },
    projects: [{ name: "v23", isengardInstalled: true, isengardVersion: "0.23.0", runs: [{ ...run }] }],
  });
  c6.env.syncActivityPanel();
  await c6.env.pollNow();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(listFetches, 1, "fetches /chat-list once the run finishes");
  assert.doesNotMatch(c6.chatEl.innerHTML, /id="act-chat-btn"[^>]*disabled/, "button enables once /chat-list returns openable conversation");
  c6.env.closeActivityPanel();

  // 7. Codex run: button stays disabled with the Codex explanation, fetches no /chat-list, and cannot open a chat
  const codexRun = {
    file: "codex.log", record: true, ticket: "feat/03", role: "implementer",
    provider: "codex", status: "done", outcome: "committed", conversation: "sess-codex-1",
  };
  let codexChatListFetches = 0;
  let codexChatPosts = 0;
  const c7 = await loadChatPanelEnv({
    current: { root: "/home/dev/projects", config: { terminal: { configured: true, error: null } }, projects: [{ name: "v23", isengardInstalled: true, isengardVersion: "0.23.0", runs: [codexRun] }] },
    fetchImpl: async (url) => {
      if (url.startsWith("/chat-list")) { codexChatListFetches++; return { ok: true, json: async () => saved }; }
      if (url === "/chat") { codexChatPosts++; return { ok: true, status: 200, json: async () => ({ ok: true }) }; }
      return { ok: true, json: async () => ({ status: "done", earlierAttempts: 0, entries: [], retro: null }) };
    },
  });
  await c7.env.openActivity("v23", codexRun);
  await new Promise((r) => setTimeout(r, 20));
  assert.match(c7.chatEl.innerHTML, /id="act-chat-btn"[^>]*disabled/);
  assert.ok(
    c7.chatEl.innerHTML.includes("Follow-up chat isn't available for Codex runs yet"),
    `expected Codex chat explanation in: ${c7.chatEl.innerHTML}`,
  );
  assert.equal(codexChatListFetches, 0, "does not fetch /chat-list for a Codex run");
  await c7.clickChatBtn();
  assert.equal(c7.dialogs.length, 0, "clicking disabled Codex button opens no confirmation dialog");
  assert.equal(codexChatPosts, 0, "clicking disabled Codex button posts nothing to /chat");
  c7.env.closeActivityPanel();

  // 8. Antigravity run retains its existing openable chat flow
  const agyRun = {
    file: "agy.log", record: true, ticket: "feat/plan", role: "planner",
    provider: "antigravity", status: "done", outcome: "committed", conversation: "conv-plan-1",
  };
  const agyList = {
    schemaVersion: 1, ticket: "feat/plan", working: false,
    conversations: [{
      id: "conv-plan-1", role: "planner", provider: "antigravity", model: "claude-sonnet-5-5-medium",
      startedAt: "2026-12-20T09:00:00.000Z", endedAt: "2026-12-20T09:05:00.000Z",
      outcome: "committed", size: 82000, canOpen: true, reason: null, continuesEarlierChat: true,
      models: ["claude-sonnet-5-5-medium", "claude-opus-5-5"],
    }],
  };
  const c8 = await loadChatPanelEnv({
    current: { root: "/home/dev/projects", config: { terminal: { configured: true, error: null } }, projects: [{ name: "v23", isengardInstalled: true, isengardVersion: "0.23.0", runs: [agyRun] }] },
    fetchImpl: async (url) => {
      if (url.startsWith("/chat-list")) return { ok: true, json: async () => agyList };
      return { ok: true, json: async () => ({ status: "done", earlierAttempts: 0, entries: [], retro: null }) };
    },
  });
  await c8.env.openActivity("v23", agyRun);
  await new Promise((r) => setTimeout(r, 20));
  assert.doesNotMatch(c8.chatEl.innerHTML, /id="act-chat-btn"[^>]*disabled/);
  await c8.clickChatBtn();
  assert.equal(c8.dialogs.length, 1);
  assert.match(c8.dialogs[0].innerHTML, /when the chat opens/i);
  c8.env.closeActivityPanel();
});
