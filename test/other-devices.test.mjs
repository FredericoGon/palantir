import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { serverPort } from "./server-ready.mjs";

const server = fileURLToPath(new URL("../server.mjs", import.meta.url));
const fixture = (path) => new URL(`./fixtures/${path}`, import.meta.url);
const tickets = fixture("planner/projects/plan-trial/tickets.json");
const chats = fixture("chat/chat-list.json");
const fixes = fixture("fixer/fix-list.json");
const log = "claude-live-implementer.log";
const ticket = "feat/01", conversation = "conv-impl-1";
const markdown = "# Example ticket\n";
const remote = "stone.example:8443", alternate = "another.example";
// Output from Isengard's quota command with one saved reading in a scratch home.
const quota = {
  schemaVersion: 1,
  quotas: [{
    provider: "claude-code",
    limits: [{ label: "5-hour", remaining: 0.73, resetsAt: null, readAt: "2026-12-25T09:00:00.000Z" }],
  }],
  suggestion: { providers: ["claude-code"] },
};
let dir, project, configPath, commandsPath, terminal, child, port;

async function installStandIns(bin) {
  const isengard = join(project, "node_modules", ".bin", "isengard");
  await writeFile(join(project, "node_modules", "@fredericogon", "isengard", "package.json"), '{"version":"0.32.0"}');
  const standIn = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const input = args[0] === "answer" ? fs.readFileSync(0, "utf8") : null;
fs.appendFileSync(${JSON.stringify(commandsPath)}, JSON.stringify({ args, cwd: process.cwd(), input }) + "\\n");
const command = args.join(" ");
if (command === "tickets --json") process.stdout.write(fs.readFileSync(${JSON.stringify(fileURLToPath(tickets))}));
if (command === "chat feat/01 --list --json") process.stdout.write(fs.readFileSync(${JSON.stringify(fileURLToPath(chats))}));
if (command === "quota --json") console.log(JSON.stringify(${JSON.stringify(quota)}));
if (command === "fix feat/01 --list --json") process.stdout.write(fs.readFileSync(${JSON.stringify(fileURLToPath(fixes))}));
if (args[0] === "pr") console.log('[{"number":7,"headRefName":"sandcastle/feat/01"}]');
if (args[0] === "issue") console.log('[{"number":8,"title":"An idea"}]');
if (args[0] === "answer") console.log("Answered question 1.");
`;
  await writeFile(isengard, standIn, { mode: 0o755 });
  await symlink(isengard, join(bin, "gh"));
  await symlink(process.execPath, join(bin, "node"));
  // The terminal stand-in records its arguments without launching the command.
  terminal = [isengard, "terminal", "{command}"];
}

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "palantir-other-devices-"));
  dir = await realpath(dir);
  const projects = join(dir, "projects"), bin = join(dir, "bin");
  project = join(projects, "example");
  configPath = join(dir, "palantir.config.json");
  commandsPath = join(dir, "calls.jsonl");
  for (const folder of [".isengard", ".sandcastle/logs", ".scratch", "node_modules/.bin", "node_modules/@fredericogon/isengard"]) {
    await mkdir(join(project, folder), { recursive: true });
  }
  await mkdir(bin);
  await writeFile(commandsPath, "");
  await copyFile(fixture(`activity/logs/${log}`), join(project, ".sandcastle", "logs", log));
  await writeFile(join(project, ".scratch", "ticket.md"), markdown);
  const record = {
    schemaVersion: 4, kind: "ticket", session: "s1", project: "example",
    ticket, ticketPath: ".scratch/ticket.md", branch: `sandcastle/${ticket}`,
    endedAt: "2026-04-01T10:10:00Z", outcome: "asked", pullRequest: null,
    question: { number: 1, text: "What now?", role: "implementer" },
  };
  await writeFile(join(project, ".isengard", "runs.jsonl"), JSON.stringify(record) + "\n");
  await installStandIns(bin);
  child = spawn(process.execPath, [server], {
    env: { ...process.env, PATH: bin, PORT: "0", PROJECTS_DIR: projects, ISENGARD_HOME: join(dir, "home"),
      PALANTIR_CONFIG: configPath, PALANTIR_EARLY_EXIT_MS: "5000", PALANTIR_TERMINAL_WAIT_MS: "5000" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  port = await serverPort(child);
});

after(async () => {
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, "exit");
    child.kill();
    await exited;
  }
  if (dir) await rm(dir, { recursive: true, force: true });
});

const save = (allowedAddresses) => writeFile(configPath, JSON.stringify({ terminal, allowedAddresses }));
const calls = async () => (await readFile(commandsPath, "utf8")).trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
function send(path, headers = {}, body) {
  return new Promise((resolve, reject) => {
    const method = body === undefined ? "GET" : "POST";
    const req = request({
      host: "127.0.0.1", port, path, method, headers: { "content-type": "application/json", ...headers },
    }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { text += chunk; });
      res.on("error", reject);
      res.on("end", () => resolve({
        status: res.statusCode, type: res.headers["content-type"], text, json: () => JSON.parse(text),
      }));
    });
    req.on("error", reject);
    req.end(body === undefined ? undefined : JSON.stringify({ project: "example", ...body }));
  });
}

const reads = {
  "/?variant=C": (r) => assert.match(r.text, /<h1>PALANTIR<\/h1>/),
  "/state": (r, otherDevice) => {
    assert.equal(r.json().otherDevice, otherDevice);
    assert.equal(r.json().projects[0].name, "example");
  },
  [`/activity?project=example&file=${log}`]: (r) => assert.ok(r.json().entries.some((e) => e.text === "Agent started")),
  [`/chat-list?project=example&ticket=${ticket}`]: async (r) => assert.deepEqual(r.json(), JSON.parse(await readFile(chats, "utf8"))),
  "/tickets?project=example": (r) => assert.ok(r.json().features.some((f) => f.slug === "later" && f.plan === "ready")),
  "/quota?project=example": (r) => assert.deepEqual(r.json(), { project: "example", quota, reason: null }),
  "/pulls?project=example&refresh=1": (r) => assert.equal(r.json().pulls[0].number, 7),
  [`/fix-list?project=example&ticket=${ticket}`]: async (r) => assert.deepEqual(r.json(), JSON.parse(await readFile(fixes, "utf8"))),
  "/ideas?project=example&refresh=1": (r) => assert.equal(r.json().ideas[0].title, "An idea"),
  "/file?project=example&path=.scratch/ticket.md": (r) => assert.equal(r.text, markdown),
};
const actions = [
  [{ action: "run" }, ["run"]],
  [{ action: "run-ticket", ticket }, ["run", ticket]],
  [{ action: "plan", feature: "later" }, ["plan", "later"]],
  [{ action: "watch" }, ["watch"]],
  [{ action: "stop" }, ["stop"]],
  [{ action: "stop-now" }, ["stop", "--now"]],
  [{ action: "retry", ticket }, ["retry", ticket]],
  [{ action: "fix", ticket }, ["fix", ticket]],
  [{ action: "merge", ticket, head: "abcdef0", checked: true }, ["merge", ticket, "--head", "abcdef0", "--checked"]],
];
const answer = { ticket, text: "Use the first option", resume: false };
const chat = { ticket, conversation };
const buttons = [
  ...actions.map(([body]) => ["/action", body]), ["/answer", answer],
  ["/terminal", { file: log }], ["/chat", chat],
];
const requests = [...Object.keys(reads).map((path) => [path]), ...buttons];

async function checkReads(headers, otherDevice) {
  for (const [path, check] of Object.entries(reads)) {
    const r = await send(path, headers);
    assert.equal(r.status, 200, path);
    await check(r, otherDevice);
  }
}

async function checkDenied(headers, routes = requests, reason) {
  const before = await calls();
  for (const [path, body] of routes) {
    const r = await send(path, headers, body);
    assert.equal(r.status, 403, `${path} with ${JSON.stringify(headers)}`);
    if (path.startsWith("/?")) {
      assert.match(r.type, /^text\/plain/);
      assert.match(r.text, /allowedAddresses.*palantir\.config\.json/);
      assert.ok(r.text.length < 200);
      assert.ok(!r.text.includes(project));
      assert.ok(!r.text.includes("example"));
    } else {
      assert.match(r.type, /^application\/json/);
      const { error } = r.json();
      assert.equal(typeof error, "string", path);
      if (reason) assert.match(error, reason, path);
    }
  }
  assert.deepEqual(await calls(), before);
}

async function checkActions(headers) {
  for (const [body, args] of actions) {
    const before = (await calls()).length;
    const r = await send("/action", headers, body);
    assert.equal(r.status, 200, `${body.action}: ${r.text}`);
    const expected = { args, cwd: project, input: null };
    const observed = (await calls()).slice(before);
    assert.deepEqual(observed, body.action === "plan"
      ? [{ ...expected, args: ["tickets", "--json"] }, expected] : [expected]);
  }
  const before = (await calls()).length;
  assert.equal((await send("/answer", headers, answer)).status, 200);
  assert.deepEqual((await calls()).slice(before), [{
    args: ["answer", ticket, "--no-resume"], cwd: project, input: answer.text,
  }]);
}

async function checkLocalWindows(headers) {
  const before = (await calls()).length;
  assert.equal((await send("/terminal", headers, { file: log })).status, 200);
  assert.equal((await send("/chat", headers, chat)).status, 200);
  const observed = (await calls()).slice(before);
  assert.deepEqual(observed.map((c) => c.cwd), [project, project, project]);
  const [mode, program, lines, count, follow, file] = observed[0].args;
  assert.deepEqual([mode, program, lines, count, follow], ["terminal", "tail", "-n", "+1", "-F"]);
  assert.ok(file.endsWith(`/.sandcastle/logs/${log}`));
  assert.deepEqual(observed.slice(1).map((c) => c.args), [
    ["chat", ticket, "--list", "--json"],
    ["terminal", join(project, "node_modules", ".bin", "isengard"), "chat", ticket, "--conversation", conversation],
  ]);
}

test("omitted and empty lists permit local requests and reject every route at another address", async () => {
  // The optional file itself may also be absent.
  assert.equal((await send("/state")).status, 200);
  for (const list of [undefined, []]) {
    await save(list);
    await checkDenied({ host: remote });
    const local = { host: `localhost:${port}`, origin: `http://127.0.0.1:${port}` };
    await checkReads(local, false);
    await checkActions(local);
    await checkLocalWindows(local);
    for (const host of ["127.0.0.1", "[::1]"]) {
      assert.equal((await send("/state", { host: `${host}:${port}` })).json().otherDevice, false);
    }
    await checkDenied({ ...local, origin: "https://foreign.example" });
  }
});

test("a listed address can read and act, while windows still require local access", async () => {
  const local = { host: `localhost:${port}` };
  await save(["Stone.Example:8443", alternate, local.host]);
  await checkReads({ host: remote }, true);
  await checkReads({ host: remote, origin: `http://${remote}` }, true);
  const headers = { host: "STONE.example:8443", origin: `https://${remote}` };
  await checkReads(headers, true);
  await checkActions(headers);
  assert.equal((await send("/state", local)).json().otherDevice, false);
  await checkDenied({ ...local, origin: `https://${local.host}` });
  await checkDenied({ ...local, origin: `https://${remote}` });
  await checkDenied(headers, buttons.slice(-2), /own computer/);
  await checkLocalWindows(local);
});

test("every route rejects unlisted Hosts, foreign or mismatched Origins, and proxy header substitutions", async () => {
  await save([remote, alternate, "stone.example:9443"]);
  await checkDenied({ host: "unlisted.example", forwarded: `host=${remote}`,
    "x-forwarded-host": remote, "x-forwarded-user": "example", "tailscale-user-login": "example" });
  for (const origin of ["https://unlisted.example", `https://${alternate}`, "https://stone.example:9443",
    "null", `https://user@${remote}`, `https://${remote}/`, `https://${remote}?`, `https://${remote}#`,
    `https://${remote}, https://${remote}`, [`https://${remote}`, `https://${remote}`], `ftp://${remote}`]) {
    await checkDenied({ host: remote, origin });
  }
  await checkDenied({ host: "stone.example:8444", origin: `https://${remote}` });
  await checkDenied({ host: `localhost:${port === 4321 ? 4322 : 4321}` });
  await checkDenied({ host: remote, "content-type": "text/plain" }, buttons, /application\/json/);
});

test("default ports and exact authorities apply immediately as the setting changes", async () => {
  await save(["STone.example", "explicit.example:443"]);
  for (const [host, origin] of [
    ["stone.example", undefined], ["stone.example", "http://stone.example"],
    ["stone.example", "https://STONE.example:443"], ["stone.example:443", "https://stone.example"],
    ["stone.example:80", "http://stone.example"], ["explicit.example:443", "https://explicit.example"],
  ]) {
    const r = await send("/state", origin ? { host, origin } : { host });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json().otherDevice, true);
  }
  for (const [host, origin] of [["stone.example:443", "http://stone.example"],
    ["stone.example:80", "https://stone.example"], ["explicit.example", undefined],
    [remote, undefined], ["other.stone.example", undefined], ["stone.example.", undefined]]) {
    await checkDenied(origin ? { host, origin } : { host }, [["/state"]]);
  }
  await save([remote]);
  assert.equal((await send("/state", { host: remote })).status, 200);
  assert.equal((await send("/state", { host: "stone.example" })).status, 403);
  await save(undefined);
  assert.equal((await send("/state", { host: remote })).status, 403);
});

function pagePolling(html, fetch) {
  const warning = { hidden: true, textContent: "" }, app = {}, timers = [];
  const document = { getElementById: (id) => ({
    "allowed-addresses-warning": warning, app, orb: { classList: { toggle() {} } },
  })[id] ?? {} };
  const poll = new Function("document", "fetch", "setTimeout", `
    let state, variant = "A", demo = false, layoutKey, PROJECT_TO_PLACE, ROLE_TO_CHARACTER, places, current;
    const VARIANTS = { A: { name: "Council" } }, BUILTIN_ROLES = {}, assignPlaces = () => ({}),
      openQuestionCount = () => 0, esc = (x) => x, clearHover = () => {}, syncPaneQueue = () => {}, isLive = () => false,
      refreshTicketLists = () => {}, refreshPullLists = () => {};
    ${html.match(/function draw\(\) \{[\s\S]*?\n\}\n/)[0]}
    ${html.match(/async function poll\(\) [\s\S]*?(?=\nsetUrl\(\); poll\(\);)/)[0]}
    return poll;
  `)(document, fetch, (next) => timers.push(next));
  return { warning, app, document, poll, timers };
}

test("the page keeps refreshing after /state is refused", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const reason = "<b>Address refused</b>";
  const responses = [
    { ok: true, body: { projects: [], root: "first" } },
    { ok: false, body: { error: reason } },
    { ok: true, body: { projects: [], root: "second" } },
    { ok: true, body: { projects: [], root: "third" } },
  ];
  const { warning, app, document, poll, timers } = pagePolling(html, async (path) => {
    assert.equal(path, "/state");
    const { ok, body } = responses.shift();
    return { ok, json: async () => body };
  });
  await poll();
  assert.match(app.innerHTML, /under first/);
  await timers.shift()();
  assert.match(app.innerHTML, /under first/);
  assert.equal(warning.hidden, false);
  assert.equal(warning.textContent, reason);
  assert.equal(warning.innerHTML, undefined);
  await timers.shift()();
  assert.match(app.innerHTML, /under second/);
  assert.equal(warning.hidden, true);
  assert.equal(warning.textContent, "");
  document.activeElement = { matches: (selector) => selector === ".answerbox textarea" };
  await timers.shift()();
  assert.match(app.innerHTML, /under second/);
  assert.deepEqual(timers, [poll]);
});

test("an invalid setting disables the whole list and the local page shows and clears the error with no projects", async () => {
  const invalid = [null, 1, "", ".", "bad..example", "-bad.example", "bad-.example",
    "https://stone.example", "stone.example/", "*.example", "user@stone.example",
    "stone.example?", "stone.example#", "stone.example\\path", " stone.example", "stone .example",
    "stone.example:", "stone.example:http", "stone.example:-1", "stone.example:0",
    "stone.example:65536", "stone.example:80:80"];
  for (const list of [...invalid.map((entry) => [remote, entry]), remote, null, {}]) {
    await save(list);
    assert.equal((await send("/state", { host: remote })).status, 403, JSON.stringify(list));
    const r = await send("/state");
    assert.equal(r.status, 200);
    assert.equal(r.json().otherDevice, false);
    assert.match(r.json().config.allowedAddressesError, /allowedAddresses.*palantir\.config\.json/);
  }
  await save([remote, "*.example"]);
  await checkDenied({ host: remote });
  await checkReads({}, false);
  await checkActions({});
  await checkLocalWindows({});
  await writeFile(configPath, '{"allowedAddresses":');
  assert.equal((await send("/state", { host: remote })).status, 403);
  assert.match((await send("/state")).json().config.allowedAddressesError, /valid JSON object/);
  await rename(project, join(dir, "saved-project"));
  const page = await send("/");
  assert.match(page.text, /id="allowed-addresses-warning"[^>]+hidden/);
  let headers = { host: remote };
  const { warning, app, poll, timers } = pagePolling(page.text, async (path) => {
    const response = await send(path, headers);
    return { ok: response.status === 200, json: response.json };
  });
  await poll();
  assert.equal(warning.hidden, false);
  assert.match(warning.textContent, /allowedAddresses/);
  assert.equal(app.innerHTML, undefined);
  headers = {};
  const state = (await send("/state")).json();
  assert.deepEqual(state.projects, []);
  await timers.shift()();
  assert.equal(warning.hidden, false);
  assert.equal(warning.textContent, state.config.allowedAddressesError);
  assert.match(app.innerHTML, /The stone shows nothing/);
  await save([remote]);
  const corrected = (await send("/state")).json();
  assert.equal(corrected.config.allowedAddressesError, null);
  await timers.shift()();
  assert.equal(warning.hidden, true);
  assert.equal(warning.textContent, "");
  assert.equal((await send("/state", { host: remote })).status, 200);
});
