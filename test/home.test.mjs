import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { cp, mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SERVER = fileURLToPath(new URL("../server.mjs", import.meta.url));
const INDEX = fileURLToPath(new URL("../index.html", import.meta.url));
const FIXTURES = fileURLToPath(new URL("./fixtures/retros/", import.meta.url));

let tmp, projects, home, children = [];

const spare = () => new Promise((resolve, reject) => {
  const s = createServer();
  s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
  s.on("error", reject);
});

async function stateWith(env) {
  const port = await spare();
  const child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, PORT: String(port), PROJECTS_DIR: projects, PALANTIR_CONFIG: join(tmp, "none.json"), ...env },
    stdio: ["ignore", "pipe", "inherit"],
  });
  children.push(child);
  await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.stdout.on("data", (d) => { if (String(d).includes("Palantír:")) resolve(); });
  });
  return (await fetch(`http://127.0.0.1:${port}/state`)).json();
}

const snapshot = async (dir) => {
  const out = {};
  for (const f of await readdir(dir, { recursive: true })) {
    const p = join(dir, f);
    if ((await stat(p)).isFile()) out[f] = await readFile(p, "utf8");
  }
  return out;
};

before(async () => {
  tmp = await mkdtemp(join(tmpdir(), "palantir-home-test-"));
  projects = join(tmp, "projects");
  home = join(tmp, "home");
  await cp(join(FIXTURES, "projects"), projects, { recursive: true });
  await cp(join(FIXTURES, "isengard-home"), home, { recursive: true });
});

after(async () => {
  for (const c of children) c.kill();
  await rm(tmp, { recursive: true, force: true });
});

test("a project's open setup issues come from Isengard's home, matched by folder name", async () => {
  const s = await stateWith({ ISENGARD_HOME: home });
  const trial = s.projects.find((p) => p.name === "retro-trial");
  assert.equal(trial.setupIssues.length, 1);
  assert.equal(trial.setupIssues[0].summary, "pandoc is not installed in the implementer sandbox");
  assert.equal(trial.setupIssues[0].role, "implementer");
  assert.equal(trial.setupIssues[0].ticket, "trial/02");
  assert.match(trial.setupIssues[0].detail, /pandoc README\.md -o README\.html/);
  assert.deepEqual(s.projects.find((p) => p.name === "palantir").setupIssues, []);
});

test("the inbox count is the number of lessons waiting", async () => {
  assert.equal((await stateWith({ ISENGARD_HOME: home })).lessonInbox.count, 2);
});

test("a missing Isengard home shows no issues and no lessons", async () => {
  const s = await stateWith({ ISENGARD_HOME: join(tmp, "nowhere") });
  assert.equal(s.lessonInbox.count, 0);
  assert.ok(s.projects.every((p) => p.setupIssues.length === 0));
});

test("an empty Isengard home shows nothing", async () => {
  const empty = join(tmp, "empty-home");
  await mkdir(empty);
  const s = await stateWith({ ISENGARD_HOME: empty });
  assert.equal(s.lessonInbox.count, 0);
  assert.ok(s.projects.every((p) => p.setupIssues.length === 0));
});

test("Palantír never writes to Isengard's home", async () => {
  const before = await snapshot(home);
  await stateWith({ ISENGARD_HOME: home });
  assert.deepEqual(await snapshot(home), before);
});

test("a project with Isengard installed and no runs is listed; one with only .scratch/ is not", async () => {
  await mkdir(join(projects, "never-ran", "node_modules", ".bin"), { recursive: true });
  await writeFile(join(projects, "never-ran", "node_modules", ".bin", "isengard"), "");
  await mkdir(join(projects, "scratch-only", ".scratch", "feat"), { recursive: true });
  const s = await stateWith({ ISENGARD_HOME: home });
  const fresh = s.projects.find((p) => p.name === "never-ran");
  assert.ok(fresh);
  assert.equal(fresh.isengardInstalled, true);
  assert.deepEqual(fresh.runs, []);
  assert.equal(s.projects.find((p) => p.name === "scratch-only"), undefined);
  assert.ok(s.projects.length > 2);
});

test("the page says 'No runs yet' for a project without runs", async () => {
  const html = await readFile(INDEX, "utf8");
  const start = html.indexOf("const noRunsHtml =");
  assert.ok(start > 0);
  const end = html.indexOf("\n", start + html.slice(start).indexOf("=>"));
  const noRunsHtml = new Function(`${html.slice(start, end)}\nreturn noRunsHtml;`)();
  assert.match(noRunsHtml({ runs: [] }), /No runs yet/);
  assert.equal(noRunsHtml({ runs: [{}] }), "");
  assert.ok((html.match(/noRunsHtml\(p\)/g) ?? []).length >= 3);
});
