import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtemp, mkdir, cp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SERVER = fileURLToPath(new URL("../server.mjs", import.meta.url));
const FIXTURES = fileURLToPath(new URL("./fixtures/watch/projects", import.meta.url));

let tmp, projects, port, child;

const spare = () => new Promise((resolve, reject) => {
  const s = createServer();
  s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
  s.on("error", reject);
});
const state = async () => (await fetch(`http://127.0.0.1:${port}/state`)).json();
const project = async (name) => (await state()).projects.find((p) => p.name === name);

// The real status files hold the pid of a watch that is long gone; a live copy gets this process's pid.
async function aliveCopy(from, name, mutate = (w) => w) {
  await cp(join(FIXTURES, from), join(projects, name), { recursive: true });
  const path = join(projects, name, ".isengard", "status.json");
  const status = JSON.parse(await readFile(path, "utf8"));
  status.watch = mutate({ ...status.watch, pid: process.pid });
  await writeFile(path, JSON.stringify(status));
}

before(async () => {
  tmp = await mkdtemp(join(tmpdir(), "palantir-watch-"));
  projects = join(tmp, "projects");
  await mkdir(projects);
  for (const name of ["watching", "blind", "stopped"]) await cp(join(FIXTURES, name), join(projects, name), { recursive: true });
  await aliveCopy("watching", "live-watching");
  await aliveCopy("blind", "live-blind");
  await aliveCopy("watching", "live-open", (w) => ({ ...w, startedToday: 1, skipped: [] }));
  // A watch that has run no session yet writes a placeholder session with an empty id beside its watch section.
  await aliveCopy("watching", "live-fresh");
  const fresh = join(projects, "live-fresh", ".isengard", "status.json");
  await writeFile(fresh, JSON.stringify({ ...JSON.parse(await readFile(fresh, "utf8")), session: "", queue: [], finished: [], skipped: [], current: null }));
  port = await spare();
  child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, PORT: String(port), PROJECTS_DIR: projects, PALANTIR_CONFIG: join(tmp, "none.json"), ISENGARD_HOME: join(tmp, "no-home") },
    stdio: ["ignore", "pipe", "inherit"],
  });
  for (let i = 0; i < 50; i++) { try { await state(); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
});
after(async () => { child?.kill(); await rm(tmp, { recursive: true, force: true }); });

test("a watch whose process is alive is returned with its checks, count, cap and skips", async () => {
  const w = (await project("live-watching")).watch;
  assert.equal(w.alive, true);
  assert.equal(w.lastCheckAt, "2026-12-10T00:29:38.032Z");
  assert.equal(w.nextCheckAt, "2026-12-10T00:30:38.365Z");
  assert.equal(w.intervalMinutes, 1);
  assert.equal(w.startedToday, 2);
  assert.equal(w.maxTicketsPerDay, 2);
  assert.equal(w.capReached, true);
  assert.equal(w.fetchFailure, null);
  assert.deepEqual(w.skipped.map((s) => s.ticket), ["math/01", "math/02", "math/03"]);
  assert.equal(w.skipped[2].reason, "daily cap of 2 reached");
  assert.match(w.skipped[1].reason, /needs a human after failed/);
});

test("a cap not yet reached is not reported as reached", async () => {
  const w = (await project("live-open")).watch;
  assert.equal(w.capReached, false);
  assert.equal(w.startedToday, 1);
});

test("a failed fetch is returned with its reason and since when", async () => {
  const w = (await project("live-blind")).watch;
  assert.equal(w.alive, true);
  assert.equal(w.fetchFailure.since, "2026-12-10T00:30:38.414Z");
  assert.match(w.fetchFailure.reason, /does not appear to be a git repository/);
  assert.deepEqual(w.skipped, []);
});

test("a watch whose process is gone is not alive", async () => {
  assert.equal((await project("watching")).watch.alive, false);
  assert.equal((await project("blind")).watch.alive, false);
});

test("a watch that ended leaves no watch section", async () => {
  assert.equal((await project("stopped")).watch, null);
});

test("version 5 records read as tickets with runs, as before", async () => {
  const p = await project("watching");
  assert.deepEqual(p.tickets.map((t) => [t.id, t.outcome, t.attempts, t.runs.length]).sort(), [["math/01", "done", 1, 1], ["math/02", "failed", 1, 1]]);
  assert.equal(p.tickets.find((t) => t.id === "math/01").pullRequest, "https://example.test/watch-trial/pull/1");
});

test("a retry record does not make a ticket of its own or change one", async () => {
  const dir = join(projects, "retried", ".isengard");
  await cp(join(FIXTURES, "stopped"), join(projects, "retried"), { recursive: true });
  const path = join(dir, "runs.jsonl");
  await writeFile(path, (await readFile(path, "utf8")) + JSON.stringify({ schemaVersion: 5, kind: "retry", project: "watch-trial", ticket: "math/02", at: "2026-12-10T01:00:00.000Z" }) + "\n");
  const p = await project("retried");
  assert.deepEqual(p.tickets.map((t) => [t.id, t.attempts, t.runs.length]).sort(), [["math/01", 1, 1], ["math/02", 1, 1]]);
});

test("a watch that has run no session yet shows no session, only the watch", async () => {
  const p = await project("live-fresh");
  assert.equal(p.session, null);
  assert.equal(p.watch.alive, true);
});
