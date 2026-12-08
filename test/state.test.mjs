import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtemp, mkdir, writeFile, utimes, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SERVER = fileURLToPath(new URL("../server.mjs", import.meta.url));

let tmp, projects, port, child;

const spare = () => new Promise((resolve, reject) => {
  const s = createServer();
  s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
  s.on("error", reject);
});

async function writeLog(project, file, text, ageMs = 0) {
  const dir = join(projects, project, ".sandcastle", "logs");
  await mkdir(dir, { recursive: true });
  const path = join(dir, file);
  await writeFile(path, text);
  const when = new Date(Date.now() - ageMs);
  await utimes(path, when, when);
}

const log = (agent, tail = "") =>
  `--- Run started: 2026-01-01T10:00:00Z ---\n  Agent: ${agent}\n  Branch: sandcastle/${agent}\nAgent started\nRead(file.txt)\n${tail}`;

async function state() {
  const res = await fetch(`http://127.0.0.1:${port}/state`);
  return res.json();
}

before(async () => {
  tmp = await mkdtemp(join(tmpdir(), "palantir-test-"));
  projects = join(tmp, "projects");
  await mkdir(projects);

  await writeLog("alpha", "implementer-feat-01.log", log("implementer-feat-01", "Run complete\n"));
  await writeLog("alpha", "reviewer-feat-01.log", log("reviewer-feat-01", "Run failed: boom\n"));
  await writeLog("alpha", "implementer-feat-02.log", log("implementer-feat-02"), 0);
  await writeLog("alpha", "implementer-feat-03.log", log("implementer-feat-03"), 10 * 60_000);
  await mkdir(join(projects, "empty", ".sandcastle", "logs"), { recursive: true });
  await mkdir(join(projects, "no-sandcastle"), { recursive: true });

  const config = join(tmp, "palantir.config.json");
  await writeFile(config, JSON.stringify({ places: { alpha: "shire" }, roles: { implementer: "sam" } }));

  port = await spare();
  child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, PORT: String(port), PROJECTS_DIR: projects, PALANTIR_CONFIG: config },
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

const run = (s, file) => s.projects.find((p) => p.name === "alpha").runs.find((r) => r.file === file);

test("a run ending with Run complete is done", async () => {
  assert.equal(run(await state(), "implementer-feat-01.log").status, "done");
});

test("a run with a failure marker is failed", async () => {
  const r = run(await state(), "reviewer-feat-01.log");
  assert.equal(r.status, "failed");
  assert.match(r.error, /^Run failed/);
});

test("a run with no end marker and a fresh log is running", async () => {
  assert.equal(run(await state(), "implementer-feat-02.log").status, "running");
});

test("a run with no end marker and an old log is stalled", async () => {
  assert.equal(run(await state(), "implementer-feat-03.log").status, "stalled");
});

test("a run's role comes from its name", async () => {
  const s = await state();
  assert.equal(run(s, "implementer-feat-01.log").role, "implementer");
  assert.equal(run(s, "reviewer-feat-01.log").role, "reviewer");
});

test("a project's place and role names come from the config", async () => {
  const s = await state();
  assert.equal(s.config.places.alpha, "shire");
  assert.equal(s.config.roles.implementer, "sam");
});

test("projects with no Sandcastle logs are left out", async () => {
  const names = (await state()).projects.map((p) => p.name);
  assert.deepEqual(names, ["alpha"]);
});
