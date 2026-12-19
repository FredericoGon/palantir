import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtemp, mkdir, writeFile, readFile, rm, chmod, copyFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

const SERVER = fileURLToPath(new URL("../server.mjs", import.meta.url));
const INDEX = fileURLToPath(new URL("../index.html", import.meta.url));
const FIXTURES = fileURLToPath(new URL("./fixtures/merger/projects/demo-look-again/", import.meta.url));
let tmp, projects, port, child;

const spare = () => new Promise((resolve, reject) => {
  const s = createServer();
  s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
  s.on("error", reject);
});
const get = async (path) => { const res = await fetch(`http://127.0.0.1:${port}${path}`); return { status: res.status, body: await res.json() }; };
const calls = async () => (await readFile(join(tmp, "gh-calls.log"), "utf8").catch(() => "")).split("\n").filter(Boolean).map((l) => JSON.parse(l));

// A stub gh that logs its arguments and prints the real `gh pr list` output from the fixtures.
const STUB = `#!/usr/bin/env node
const fs = require("fs"), path = require("path");
fs.appendFileSync(path.join(__dirname, "..", "gh-calls.log"), JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }) + "\\n");
const project = path.basename(process.cwd());
if (project === "signedout") { console.error("To get started with GitHub CLI, please run:  gh auth login\\nAlternatively, populate the GH_TOKEN environment variable with a GitHub API authentication token."); process.exit(4); }
if (project === "noremote") { console.error("no git remotes found"); process.exit(1); }
process.stdout.write(fs.readFileSync(path.join(__dirname, "..", "gh-pr-list.json"), "utf8"));
`;

before(async () => {
  tmp = await mkdtemp(join(tmpdir(), "palantir-pulls-"));
  projects = join(tmp, "projects");
  await mkdir(projects);
  for (const n of ["alpha", "signedout", "noremote"]) await mkdir(join(projects, n));
  await mkdir(join(tmp, "bin"));
  await writeFile(join(tmp, "bin", "gh"), STUB);
  await chmod(join(tmp, "bin", "gh"), 0o755);
  await copyFile(join(FIXTURES, "gh-pr-list.json"), join(tmp, "gh-pr-list.json"));
  port = await spare();
  child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, PATH: `${join(tmp, "bin")}${delimiter}${process.env.PATH}`, PORT: String(port), PROJECTS_DIR: projects, PALANTIR_CONFIG: join(tmp, "none.json"), ISENGARD_HOME: join(tmp, "no-home") },
    stdio: ["ignore", "pipe", "inherit"],
  });
  await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (c) => reject(new Error(`server exited ${c}`)));
    child.stdout.on("data", (d) => { if (String(d).includes("Palantír:")) resolve(); });
  });
});
after(async () => { child?.removeAllListeners("exit"); child?.kill(); await rm(tmp, { recursive: true, force: true }); });

test("/pulls lists the open pull requests with gh run in the project's folder, then serves the cache", async () => {
  const a = await get("/pulls?project=alpha");
  assert.equal(a.status, 200);
  assert.equal(a.body.reason, null);
  assert.deepEqual(a.body.pulls.map((p) => [p.number, p.branch, p.draft, p.mergeable]), [
    [7, "sandcastle/gift/plan", false, "MERGEABLE"],
    [6, "sandcastle/cart/06-lower-threshold", false, "CONFLICTING"],
    [5, "sandcastle/cart/05-sku-list", false, "MERGEABLE"],
    [4, "sandcastle/cart/04-cart-page", true, "MERGEABLE"],
    [3, "sandcastle/cart/03-discount", false, "UNKNOWN"],
  ]);
  assert.equal(a.body.pulls[0].url, "https://github.com/example/demo/pull/7");
  assert.equal(a.body.pulls[0].head, "62ae311cab1de903e32ba9260a64c8a020a5a2e1");
  const first = await calls();
  assert.equal(first.length, 1);
  assert.deepEqual(first[0].args, ["pr", "list", "--state", "open", "--limit", "200", "--json", "number,url,headRefName,headRefOid,isDraft,mergeable"]);
  assert.match(first[0].cwd, /alpha$/);

  await writeFile(join(tmp, "gh-pr-list.json"), "[]");
  const b = await get("/pulls?project=alpha");
  assert.equal(b.body.pulls.length, 5);
  assert.equal(b.body.cached, true);
  assert.equal((await calls()).length, 1);
});

test("refresh=1 bypasses the cache", async () => {
  const r = await get("/pulls?project=alpha&refresh=1");
  assert.deepEqual(r.body.pulls, []);
  assert.equal(r.body.cached, false);
  assert.equal((await calls()).length, 2);
});

test("a gh that is signed out, or a project with no GitHub remote, gives a short reason", async () => {
  const out = await get("/pulls?project=signedout");
  assert.deepEqual(out.body.pulls, []);
  assert.match(out.body.reason, /not signed in/);
  assert.match((await get("/pulls?project=noremote")).body.reason, /no GitHub remote/);
});

test("a gh that is not installed gives a short reason", async () => {
  const bare = spawn(process.execPath, [SERVER], { env: { ...process.env, PATH: "/nonexistent", PORT: String(await spare()), PROJECTS_DIR: projects, PALANTIR_CONFIG: join(tmp, "none.json"), ISENGARD_HOME: join(tmp, "no-home") }, stdio: ["ignore", "pipe", "inherit"] });
  try {
    const bport = await new Promise((resolve) => bare.stdout.on("data", (d) => { const m = String(d).match(/localhost:(\d+)/); if (m) resolve(m[1]); }));
    const r = await (await fetch(`http://127.0.0.1:${bport}/pulls?project=alpha`)).json();
    assert.match(r.reason, /gh is not installed/);
  } finally { bare.kill(); }
});

test("an unknown project is refused", async () => {
  assert.equal((await get("/pulls?project=nope")).status, 404);
  assert.equal((await get("/pulls?project=..")).status, 404);
});

// The page's chip, taken from index.html and run against the real fixtures.
async function pullHtmlWith(pulls, reason) {
  const html = await readFile(INDEX, "utf8");
  const src = html.match(/const mergeBtn = .*\n/)[0] + html.match(/const fixBtn = .*\n/)[0] + html.match(/const pullHtml = [\s\S]*?\n};\n/)[0];
  const isAlive = (p) => p.alive === true;
  const actionBtn = (p, action, label, { ticket, data = {} }) => `<button data-act="${action}" data-ticket="${ticket}" data-head="${data.head ?? ""}" data-draft="${data.draft ?? ""}">${label}</button>`;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const safeUrl = (u) => (/^https:\/\//.test(u ?? "") ? u : null);
  const pullLists = new Map([["demo", { data: { pulls, reason } }]]);
  return new Function("pullLists", "esc", "safeUrl", "isAlive", "actionBtn", `${src}return pullHtml;`)(pullLists, esc, safeUrl, isAlive, actionBtn);
}
test("each pull request state shows its chip; look again replaces it; no open pull request says so", async () => {
  const pulls = JSON.parse(await readFile(join(FIXTURES, "gh-pr-list.json"), "utf8")).map((p) => ({ number: p.number, url: p.url, branch: p.headRefName, head: p.headRefOid, draft: p.isDraft, mergeable: p.mergeable }));
  const tickets = JSON.parse(await readFile(join(FIXTURES, "tickets.json"), "utf8"));
  const cart = tickets.features.find((f) => f.slug === "cart"), gift = tickets.features.find((f) => f.slug === "gift");
  const branchOf = (id) => cart.tickets.find((t) => t.id === id).branch;
  const html = await pullHtmlWith(pulls, null);
  const p = { name: "demo" };
  const clean = html(p, branchOf("cart/05"), null);
  assert.match(clean, /href="https:\/\/github.com\/example\/demo\/pull\/5"[^>]*>#5/);
  assert.match(clean, /merges cleanly/);
  assert.match(html(p, gift.planBranch.replace("cart", "gift"), null), /merges cleanly/);
  assert.match(html(p, branchOf("cart/06"), null), /conflicts/);
  assert.match(html(p, branchOf("cart/04"), null), /draft: a check is left/);
  assert.match(html(p, branchOf("cart/03"), null), /checking/);
  const again = html(p, branchOf("cart/03"), { outcome: "look-again" });
  assert.match(again, /look again/);
  assert.doesNotMatch(again, /checking/);
  assert.match(html(p, cart.planBranch, null), /no open pull request/);
  assert.doesNotMatch(html(p, cart.planBranch, null, "cart/plan"), /Merge/, "no open pull request, no Merge");
});
test("Merge sits next to an open pull request, with its head and draft, and only while nothing is alive", async () => {
  const raw = JSON.parse(await readFile(join(FIXTURES, "gh-pr-list.json"), "utf8"));
  const pulls = raw.map((p) => ({ number: p.number, url: p.url, branch: p.headRefName, head: p.headRefOid, draft: p.isDraft, mergeable: p.mergeable }));
  const html = await pullHtmlWith(pulls, null);
  const open = pulls.find((x) => !x.draft), draft = pulls.find((x) => x.draft);
  const out = html({ name: "demo" }, open.branch, null, "cart/05");
  assert.match(out, new RegExp(`data-act="merge" data-ticket="cart/05" data-head="${open.head}" data-draft=""`));
  assert.match(html({ name: "demo" }, draft.branch, null, "cart/04"), new RegExp(`data-ticket="cart/04" data-head="${draft.head}" data-draft="1"`));
  assert.doesNotMatch(html({ name: "demo", alive: true }, open.branch, null, "cart/05"), /data-act="merge"/);
  assert.match(html({ name: "demo" }, "no/such-branch", null, "cart/05"), /no open pull request/);
  assert.doesNotMatch(html({ name: "demo" }, "no/such-branch", null, "cart/05"), /data-act="merge"/);
});
test("Merge stays next to 'state unknown', unless something is alive", async () => {
  const html = await pullHtmlWith([], "gh is not signed in (run `gh auth login`)");
  assert.match(html({ name: "demo" }, "b", { pullRequest: "https://github.com/example/demo/pull/3" }, "cart/03"), /data-act="merge" data-ticket="cart\/03"/);
  assert.doesNotMatch(html({ name: "demo", alive: true }, "b", null, "cart/03"), /data-act="merge"/);
});
test("without a usable gh, the card keeps the records' link with 'state unknown'", async () => {
  const html = await pullHtmlWith([], "gh is not signed in (run `gh auth login`)");
  const out = html({ name: "demo" }, "sandcastle/cart/03-discount", { pullRequest: "https://github.com/example/demo/pull/3" });
  assert.match(out, /href="https:\/\/github.com\/example\/demo\/pull\/3"/);
  assert.match(out, /state unknown/);
  assert.match(out, /gh is not signed in/, "says why the state is unknown");
});
test("a plan's pull request row is laid out like a ticket's", async () => {
  const html = await readFile(INDEX, "utf8");
  assert.match(html, /\.feature > \.pull \{ display: flex;/);
});
test("the page asks for /pulls only while a project has something awaiting review, at most once a minute", async () => {
  const html = await readFile(INDEX, "utf8");
  const src = html.match(/const pullLists = [\s\S]*?\n}\n/)[0];
  const sent = [];
  const make = (data) => new Function("ticketLists", "fetch", "document", "draw", "Date", "isAlive", `${src}return refreshPullLists;`)(
    new Map([["demo", { data }]]), (u) => { sent.push(u); return Promise.resolve({ ok: true, json: async () => ({ pulls: [] }) }); }, { activeElement: null }, () => {}, Date, (p) => p.alive === true);
  const idle = { features: [{ slug: "cart", plan: "planned", tickets: [{ state: "done" }] }] };
  make(idle)([{ name: "demo" }]);
  assert.deepEqual(sent, []);
  const busy = { features: [{ slug: "cart", plan: "planned", tickets: [{ state: "awaiting-review" }] }] };
  const refresh = make(busy);
  refresh([{ name: "demo" }]); refresh([{ name: "demo" }]);
  assert.deepEqual(sent, ["/pulls?project=demo"]);
  await new Promise((r) => setTimeout(r, 10));
  refresh([{ name: "demo" }]);
  assert.equal(sent.length, 1);
});
test("when a session ends, /pulls is asked for again with refresh=1", async () => {
  const html = await readFile(INDEX, "utf8");
  const src = html.match(/const pullLists = [\s\S]*?\n}\n/)[0];
  const sent = [];
  const refresh = new Function("ticketLists", "fetch", "document", "draw", "Date", "isAlive", `${src}return refreshPullLists;`)(
    new Map([["demo", { data: { features: [] } }]]), (u) => { sent.push(u); return Promise.resolve({ ok: true, json: async () => ({ pulls: [] }) }); }, { activeElement: null }, () => {}, Date, (p) => p.alive === true);
  refresh([{ name: "demo", alive: true }]);
  refresh([{ name: "demo", alive: true }]);
  assert.deepEqual(sent, []);
  refresh([{ name: "demo", alive: false }]);
  assert.deepEqual(sent, ["/pulls?project=demo&refresh=1"]);
});
