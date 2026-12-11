import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtemp, mkdir, writeFile, cp, rm, chmod, symlink, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SERVER = fileURLToPath(new URL("../server.mjs", import.meta.url));
const ROOT = fileURLToPath(new URL("./fixtures/merger/projects/", import.meta.url));
const INDEX = fileURLToPath(new URL("../index.html", import.meta.url));
let tmp, projects, port, child;

const spare = () => new Promise((resolve, reject) => {
  const s = createServer();
  s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
  s.on("error", reject);
});

// A project with the fixture's records and logs, and a stub isengard that prints the fixture's real `tickets --json`.
async function makeProject(name, fixture, ticketsFrom) {
  const dir = join(projects, name);
  await cp(join(ROOT, fixture), dir, { recursive: true });
  const pkg = join(dir, "node_modules", "@fredericogon", "isengard");
  await mkdir(join(pkg, "dist"), { recursive: true });
  await mkdir(join(dir, "node_modules", ".bin"), { recursive: true });
  await writeFile(join(pkg, "package.json"), JSON.stringify({ name: "@fredericogon/isengard", version: "0.10.0" }));
  const cli = join(pkg, "dist", "cli.js");
  await writeFile(cli, `#!/usr/bin/env node\nprocess.stdout.write(require("fs").readFileSync(${JSON.stringify(join(ROOT, ticketsFrom, "tickets.json"))}, "utf8"));\n`);
  await symlink("../@fredericogon/isengard/dist/cli.js", join(dir, "node_modules", ".bin", "isengard"));
  await chmod(cli, 0o755);
}

const get = async (path) => (await fetch(`http://127.0.0.1:${port}${path}`)).json();
const byId = (list) => Object.fromEntries(list.map((t) => [t.id, t]));

before(async () => {
  tmp = await mkdtemp(join(tmpdir(), "palantir-merge-"));
  projects = join(tmp, "projects");
  await mkdir(projects);
  await makeProject("demo", "demo", "demo-look-again");
  await makeProject("again", "demo-look-again", "demo-look-again");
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

test("/state shows the merger's runs under their ticket, and the new outcomes", async () => {
  const s = await get("/state");
  const t = byId(s.projects.find((p) => p.name === "demo").tickets);
  assert.deepEqual(Object.keys(t).sort(), ["cart/01", "cart/02", "cart/03", "cart/04", "cart/05", "cart/06", "gift/plan"]);
  assert.equal(t["cart/01"].outcome, "merged");
  assert.equal(t["cart/01"].startedBy, "merge");
  assert.equal(t["cart/01"].runs.length, 0, "a merge with no agent has no run");
  assert.deepEqual(t["cart/02"].runs.map((r) => r.role), ["merger"]);
  assert.equal(t["cart/02"].runs[0].model, "opus");
  assert.equal(t["cart/05"].outcome, "merged", "the last outcome wins");
  assert.equal(t["gift/plan"].plan, true);
  assert.equal(t["gift/plan"].runs[0].role, "merger");
  assert.equal(t["cart/06"].runs.at(-1).start, "resumed");
});

test("a look-again and a not-merged outcome reach the page with their reason", async () => {
  const s = await get("/state");
  const t = byId(s.projects.find((p) => p.name === "again").tickets);
  assert.equal(t["cart/03"].outcome, "look-again");
  assert.equal(t["cart/03"].startedBy, "merge");
  assert.equal(t["cart/06"].outcome, "asked");
  const full = (await readFile(join(projects, "demo", ".isengard", "runs.jsonl"), "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const nm = full.find((r) => r.outcome === "not-merged");
  assert.ok(nm.reason);
});

test("/tickets carries the merger's runs, and look again stays awaiting review", async () => {
  const r = await get("/tickets?project=again");
  const all = byId(r.features.flatMap((f) => f.tickets));
  assert.equal(all["cart/03"].state, "awaiting-review");
  assert.equal(all["cart/03"].branch, "sandcastle/cart/03-discount");
  assert.equal(all["cart/03"].record.outcome, "look-again");
  assert.equal(all["cart/03"].record.runs[0].role, "merger");
  assert.equal(r.features.find((f) => f.slug === "cart").planBranch, "sandcastle/cart/plan");
});

test("/tickets shows a plan's merger run under the plan", async () => {
  const r = await get("/tickets?project=demo");
  const gift = r.features.find((f) => f.slug === "gift");
  assert.equal(gift.planRun.outcome, "merged");
  assert.equal(gift.planRun.runs[0].role, "merger");
});

test("a ticket known only from its records has its branch", async () => {
  await cp(join(ROOT, "demo", ".isengard"), join(projects, "history", ".isengard"), { recursive: true });
  const r = await get("/tickets?project=history");
  const all = byId(r.features.flatMap((f) => f.tickets));
  assert.equal(all["cart/03"].state, null);
  assert.equal(all["cart/03"].branch, "sandcastle/cart/03-discount");
});

test("the page says the outcomes in words", async () => {
  const html = await readFile(INDEX, "utf8");
  const src = html.match(/const OUTCOME_WORDS = [\s\S]*?\nconst outcomeWord = .*\n/)[0];
  const word = new Function(`${src}return outcomeWord;`)();
  assert.equal(word({ outcome: "merged", startedBy: "merge" }), "merged");
  assert.equal(word({ outcome: "look-again", startedBy: "merge" }), "look again");
  assert.equal(word({ outcome: "not-merged", reason: "Checks are running.", startedBy: "merge" }), "not merged: Checks are running.");
  assert.equal(word({ outcome: "asked", startedBy: "merge" }), "asked (merge)");
  assert.equal(word({ outcome: "done", startedBy: "run" }), "done");
  assert.match(html, /outcomeWord\(t\)/);
});
