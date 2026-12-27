import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtemp, mkdir, writeFile, readFile, rm, chmod, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SERVER = fileURLToPath(new URL("../server.mjs", import.meta.url));
const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
let tmp, projects, port, child;

const spare = () => new Promise((resolve, reject) => {
  const s = createServer();
  s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
  s.on("error", reject);
});
const waitingFrom = async (project) => (await (await fetch(`http://127.0.0.1:${port}/tickets?project=${project}`)).json()).waitingForYou;

async function makeProject(name, list) {
  const dir = join(projects, name), pkg = join(dir, "node_modules", "@fredericogon", "isengard");
  await mkdir(join(pkg, "dist"), { recursive: true });
  await mkdir(join(dir, "node_modules", ".bin"), { recursive: true });
  await writeFile(join(pkg, "package.json"), JSON.stringify({ name: "@fredericogon/isengard", version: "0.27.0" }));
  const cli = join(pkg, "dist", "cli.js");
  await writeFile(cli, `#!/usr/bin/env node\nprocess.stdout.write(${JSON.stringify(JSON.stringify({ base: "main", features: [], ...list }))});\n`);
  await chmod(cli, 0o755);
  await symlink("../@fredericogon/isengard/dist/cli.js", join(dir, "node_modules", ".bin", "isengard"));
}

before(async () => {
  tmp = await mkdtemp(join(tmpdir(), "palantir-waiting-"));
  projects = join(tmp, "projects");
  await mkdir(projects);
  await makeProject("v9", { schemaVersion: 9, waitingForYou: [{ id: "shire/02", holdsUp: ["shire/03", "bree/01"] }, { id: "shire/01", holdsUp: [] }] });
  await makeProject("v8", { schemaVersion: 8 });
  await makeProject("odd", { schemaVersion: 9, waitingForYou: [null, { holdsUp: [] }, { id: "shire/01" }, { id: "shire/02", holdsUp: [3, "shire/03"] }] });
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
after(async () => { child?.removeAllListeners("exit"); child?.kill(); await rm(tmp, { recursive: true, force: true }); });

test("GET /tickets passes the waiting tickets on in Isengard's order", async () => {
  assert.deepEqual(await waitingFrom("v9"), [{ id: "shire/02", holdsUp: ["shire/03", "bree/01"] }, { id: "shire/01", holdsUp: [] }]);
});

test("an older list has nobody waiting, and a malformed entry is left out", async () => {
  assert.deepEqual(await waitingFrom("v8"), []);
  assert.deepEqual(await waitingFrom("odd"), [{ id: "shire/01", holdsUp: [] }, { id: "shire/02", holdsUp: ["shire/03"] }]);
});

// The ticket list, from the page's own source.
const slice = (from, to) => { const a = html.indexOf(from), b = html.indexOf(to, a); assert.ok(a >= 0 && b > a, from); return html.slice(a, b); };
const code = slice("const STATE_WORDS =", "const planButton =") + slice("// A feature with nothing left to do", "// ---- ideas, from GET /ideas");
const listHtml = (data, session = null) => new Function("p", "data", `
  const esc = (s) => String(s).replaceAll("<", "&lt;"), openQs = new Set(), ticketLists = new Map([[p.name, { data }]]), pullLists = new Map(), safeUrl = () => null;
  const openFileBtn = () => "", planButton = () => "", planRunHtml = () => "", ticketCard = () => "", listedTicketHtml = () => "";
  ${code}
  return ticketListHtml(p);`)({ name: "demo", session }, { source: "isengard", note: null, ...data });
const ticket = (id, state, status = "ready-for-agent") => ({ id, title: `Title of ${id}`, state, status, ready: false });
const features = [{ slug: "shire", plan: null, tickets: [ticket("shire/01", "awaiting-review"), ticket("shire/02", "not-for-agent", "ready-for-human"), ticket("shire/03", "blocked")] }];

test("the group comes before the features, says what each ticket holds up, and keeps the order", () => {
  const out = listHtml({ features, waitingForYou: [{ id: "shire/02", holdsUp: ["shire/03"] }, { id: "shire/01", holdsUp: [] }] });
  assert.match(out, /WAITING FOR YOU[\s\S]*data-show-ticket="shire\/02"[\s\S]*ready for human[\s\S]*holds up 1: shire\/03[\s\S]*data-show-ticket="shire\/01"[\s\S]*awaiting review[\s\S]*holds up none[\s\S]*<details class="feature"/);
  assert.match(out, /data-listed="shire\/02"/, "the card the group's link goes to");
});

test("there is no group when nothing waits, or when the list is older", () => {
  assert.doesNotMatch(listHtml({ features, waitingForYou: [] }), /WAITING FOR YOU/);
  assert.doesNotMatch(listHtml({ features }), /WAITING FOR YOU/);
});

test("a ticket an agent is working on now isn't waiting for you", () => {
  const waitingForYou = [{ id: "shire/01", holdsUp: [] }];
  assert.doesNotMatch(listHtml({ features, waitingForYou }, { state: "running", current: { ticket: "shire/01", role: "fixer" } }), /WAITING FOR YOU/);
  assert.match(listHtml({ features, waitingForYou }, { state: "ended", current: { ticket: "shire/01" } }), /WAITING FOR YOU/);
});

test("a title is shown as text", () => {
  const odd = [{ slug: "shire", plan: null, tickets: [{ ...ticket("shire/01", "awaiting-review"), title: "<img src=x>" }] }];
  assert.doesNotMatch(listHtml({ features: odd, waitingForYou: [{ id: "shire/01", holdsUp: [] }] }), /<img/);
});
