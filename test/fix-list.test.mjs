import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtemp, mkdir, writeFile, readFile, rm, chmod, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SERVER = fileURLToPath(new URL("../server.mjs", import.meta.url));
const INDEX = fileURLToPath(new URL("../index.html", import.meta.url));
const FIXTURE = fileURLToPath(new URL("./fixtures/fixer/fix-list.json", import.meta.url));
let tmp, projects, port, child, saved;

const spare = () => new Promise((resolve, reject) => {
  const s = createServer();
  s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
  s.on("error", reject);
});
const get = async (path) => { const r = await fetch(`http://127.0.0.1:${port}${path}`); return { status: r.status, body: await r.json() }; };

// A stub isengard that answers `fix <ticket> --list --json` with the engine's saved output, and exits 1 with a message for feat/09.
async function makeProject(name, version) {
  const dir = join(projects, name);
  await mkdir(join(dir, ".isengard"), { recursive: true });
  if (!version) return;
  const pkg = join(dir, "node_modules", "@fredericogon", "isengard");
  await mkdir(join(pkg, "dist"), { recursive: true });
  await mkdir(join(dir, "node_modules", ".bin"), { recursive: true });
  await writeFile(join(pkg, "package.json"), JSON.stringify({ name: "@fredericogon/isengard", version }));
  const cli = join(pkg, "dist", "cli.js");
  await writeFile(cli, `#!/usr/bin/env node
const a = process.argv.slice(2);
require("fs").appendFileSync(${JSON.stringify(join(dir, "calls.jsonl"))}, JSON.stringify(a) + "\\n");
if (a[1] === "feat/09") { process.stderr.write("f/09 has no open pull request.\\n"); process.exit(1); }
if (a[1] === "feat/08") { process.stdout.write("not json"); process.exit(0); }
process.stdout.write(require("fs").readFileSync(${JSON.stringify(FIXTURE)}, "utf8"));
`);
  await chmod(cli, 0o755);
  await symlink("../@fredericogon/isengard/dist/cli.js", join(dir, "node_modules", ".bin", "isengard"));
}

before(async () => {
  tmp = await mkdtemp(join(tmpdir(), "palantir-fix-list-"));
  projects = join(tmp, "projects");
  await mkdir(projects);
  await makeProject("v17", "0.17.0");
  await makeProject("v16", "0.16.0");
  await makeProject("bare");
  port = await spare();
  child = spawn(process.execPath, [SERVER], { env: { ...process.env, PORT: String(port), PROJECTS_DIR: projects, PALANTIR_CONFIG: join(tmp, "none.json"), ISENGARD_HOME: join(tmp, "no-home") }, stdio: "ignore" });
  for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/state`); break; } catch { await new Promise((r) => setTimeout(r, 50)); } }
  saved = JSON.parse(await readFile(FIXTURE, "utf8"));
});
after(async () => { child?.kill(); await rm(tmp, { recursive: true, force: true }); });

const calls = async (name) => (await readFile(join(projects, name, "calls.jsonl"), "utf8").catch(() => "")).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));

test("GET /fix-list returns the --list --json object for a known project and a valid ticket", async () => {
  const r = await get("/fix-list?project=v17&ticket=feat/01");
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, saved);
  assert.deepEqual(await calls("v17"), [["fix", "feat/01", "--list", "--json"]]);
});

test("GET /fix-list refuses unknown projects, bad ticket ids and old or missing Isengard, without running anything", async () => {
  assert.equal((await get("/fix-list?project=nope&ticket=feat/01")).status, 404);
  assert.equal((await get("/fix-list?project=../v17&ticket=feat/01")).status, 404);
  for (const t of ["", "feat", "feat/x", "--note/01", "feat/01;ls", "../a/01"]) assert.equal((await get(`/fix-list?project=v17&ticket=${encodeURIComponent(t)}`)).status, 400, t);
  assert.equal((await get("/fix-list?project=v17")).status, 400);
  assert.equal((await get("/fix-list?project=v16&ticket=feat/01")).status, 409);
  assert.equal((await get("/fix-list?project=bare&ticket=feat/01")).status, 409);
  assert.equal((await calls("v17")).length, 1);
  assert.equal((await calls("v16")).length, 0);
});

test("GET /fix-list returns the command's message when it fails, or when its answer is not JSON", async () => {
  const failed = await get("/fix-list?project=v17&ticket=feat/09");
  assert.equal(failed.status, 409);
  assert.equal(failed.body.error, "f/09 has no open pull request.");
  const odd = await get("/fix-list?project=v17&ticket=feat/08");
  assert.equal(odd.status, 409);
  assert.match(odd.body.error, /could not read/);
});

// The dialog's own code, with the page around it stubbed.
async function dialog(fetchStub, demo = false) {
  const html = await readFile(INDEX, "utf8");
  const src = html.slice(html.indexOf("const FIX_SKIP_WORDS = "), html.indexOf("// The open pull request on the ticket's branch or,")) + html.match(/function askFix\([\s\S]*?\n}\n/)[0];
  const on = {}, status = {}, note = { value: "" }, start = { disabled: true }, box = { className: "muted", innerHTML: "" };
  const dlg = {
    addEventListener: (k, f) => { on[k] = f; },
    querySelector: (q) => (q === "#fix-note" ? note : q === "[data-start-fix]" ? start : q === "[data-fix-list]" ? box : status),
    showModal() {}, close() {}, remove() {},
  };
  const document = { createElement: () => dlg, body: { append() {} } };
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const askFix = new Function("document", "fetch", "esc", "actionReplies", "pendingActions", "ticketLists", "draw", "startingText", "DEMO_FIX_LIST", `${src}\nreturn askFix;`)(
    document, fetchStub, esc, new Map(), new Set(), new Map(), () => {}, (a, t) => `Starting ${a} ${t}`, saved);
  askFix({ name: "demo", ...(demo ? { demoPlace: true } : {}) }, "feat/01", null);
  await new Promise((r) => setTimeout(r, 10));
  return { dlg, note, start, box, on };
}
const answer = (ok, body) => async () => ({ ok, json: async () => body });

test("the dialog lists the comments to send, the skipped ones with their reasons, and the check", async () => {
  const d = await dialog(answer(true, saved));
  const html = d.box.innerHTML;
  assert.match(html, /To be sent \(6\)/);
  assert.match(html, /sample\/greet\.js:6/);
  assert.match(html, /sample\/greet\.js:14 \(outdated\)/);
  assert.match(html, /<span class="muted">line comment · sample\/greet\.js · dev-one<\/span>/);
  assert.match(html, /review · dev-one/);
  assert.match(html, /Skipped \(2\)/);
  assert.match(html, /thread resolved/);
  assert.match(html, /Isengard's own comment/);
  assert.match(html, /No failing check output will be sent/);
  assert.equal(d.start.disabled, false);
});

test("the dialog says whether the failing check goes, and gives every skip reason in words", async () => {
  const skipped = ["other-author", "isengard", "resolved", "handled"].map((reason) => ({ ...saved.skipped[0], reason }));
  const d = await dialog(answer(true, { ...saved, checkFailing: true, skipped }));
  assert.match(d.box.innerHTML, /The failing check output will be sent/);
  for (const w of ["written by someone else", "Isengard&#39;s own comment|Isengard's own comment", "thread resolved", "already handled by an earlier fix"]) assert.match(d.box.innerHTML, new RegExp(w));
});

test("the check and the reason the start is off stay outside the scrolling comments", async () => {
  const d = await dialog(answer(true, { ...saved, refusal: "nothing-to-fix" }));
  const html = d.box.innerHTML, end = html.indexOf("</div><p data-fix-check>");
  assert.match(html, /^<div data-fix-scroll style="[^"]*overflow:auto"><div data-fix-comments>/);
  assert.ok(end > html.indexOf("data-fix-skipped"));
  const inside = html.slice(0, end + "</div>".length);
  assert.equal(inside.match(/<div/g).length, inside.match(/<\/div>/g).length, "the scrolling part closes before the check");
  assert.match(html.slice(end), /type a note to start/);
});

test("Isengard's own comments are listed without their text; other skipped comments keep theirs", async () => {
  const of = (reason, body) => ({ ...saved.skipped[0], reason, body });
  const d = await dialog(answer(true, { ...saved, skipped: [of("isengard", "## Fix summary, long"), of("handled", "rename this"), of("other-author", "nice work")] }));
  assert.match(d.box.innerHTML, /Isengard's own comment/);
  assert.doesNotMatch(d.box.innerHTML, /Fix summary, long/);
  assert.match(d.box.innerHTML, /rename this/);
  assert.match(d.box.innerHTML, /nice work/);
});

test("comment text is escaped and shown as plain text", async () => {
  const evil = '<img src=x onerror=alert(1)> **bold** [a](javascript:alert(1)) <script>x</script>';
  const d = await dialog(answer(true, { ...saved, comments: [{ ...saved.comments[0], body: evil, author: "<b>me</b>", path: "a<b>.js" }], skipped: [{ ...saved.skipped[0], body: evil }] }));
  assert.doesNotMatch(d.box.innerHTML, /<img|<script|<b>me/);
  assert.match(d.box.innerHTML, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(d.box.innerHTML, /\*\*bold\*\*/);
  assert.match(d.box.innerHTML, /white-space:pre-wrap/);
});

test("the start button is off while there is nothing to fix and the note is empty, and on once a note is typed", async () => {
  const d = await dialog(answer(true, { ...saved, comments: [], refusal: "nothing-to-fix" }));
  assert.match(d.box.innerHTML, /No comments will be sent/);
  assert.equal(d.start.disabled, true);
  d.note.value = "  ";
  d.on.input();
  assert.equal(d.start.disabled, true);
  d.note.value = "rename the helper";
  d.on.input();
  assert.equal(d.start.disabled, false);
  d.note.value = "";
  d.on.input();
  assert.equal(d.start.disabled, true);
});

test("another refusal, or an error from /fix-list, replaces the list and leaves no start button", async () => {
  const refused = await dialog(answer(true, { ...saved, refusal: "Its local branch has commits origin lacks <push them>." }));
  assert.match(refused.dlg.innerHTML, /commits origin lacks &lt;push them&gt;/);
  assert.doesNotMatch(refused.dlg.innerHTML, /data-start-fix|To be sent/);
  const errored = await dialog(answer(false, { error: "f/09 has no open pull request." }));
  assert.match(errored.dlg.innerHTML, /f\/09 has no open pull request/);
  assert.doesNotMatch(errored.dlg.innerHTML, /data-start-fix/);
  const down = await dialog(() => Promise.reject(new Error("network down")));
  assert.match(down.dlg.innerHTML, /network down/);
  assert.doesNotMatch(down.dlg.innerHTML, /data-start-fix/);
});

test("the dialog asks /fix-list for the project and ticket, and the start click is ignored while the button is off", async () => {
  const urls = [];
  const d = await dialog(async (url) => { urls.push(url); return { ok: true, json: async () => ({ ...saved, comments: [], refusal: "nothing-to-fix" }) }; });
  assert.deepEqual(urls, ["/fix-list?project=demo&ticket=feat%2F01"]);
  await d.on.click({ target: { closest: () => ({}) } });
  assert.deepEqual(urls, ["/fix-list?project=demo&ticket=feat%2F01"]);
});

test("editing the note while a start is pending neither turns the button back on nor sends a second start", async () => {
  const sent = [];
  let answerStart;
  const d = await dialog(async (url) => {
    if (url.startsWith("/fix-list")) return { ok: true, json: async () => saved };
    sent.push(url);
    return new Promise((r) => { answerStart = () => r({ ok: true, json: async () => ({ output: "Started." }) }); });
  });
  const click = () => d.on.click({ target: { closest: () => d.start } });
  const first = click();
  d.note.value = "one more thing";
  d.on.input();
  assert.equal(d.start.disabled, true);
  await click();
  assert.deepEqual(sent, ["/action"]);
  answerStart();
  await first;
});
