import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtemp, mkdir, writeFile, readFile, rm, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

const SERVER = fileURLToPath(new URL("../server.mjs", import.meta.url));
let tmp, projects, port, child;

const spare = () => new Promise((resolve, reject) => {
  const s = createServer();
  s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
  s.on("error", reject);
});
const get = async (path) => { const res = await fetch(`http://127.0.0.1:${port}${path}`); return { status: res.status, body: await res.json() }; };
const calls = async () => (await readFile(join(tmp, "gh-calls.log"), "utf8").catch(() => "")).split("\n").filter(Boolean).map((l) => JSON.parse(l));
const setIdeas = (ideas) => writeFile(join(tmp, "gh-ideas.json"), JSON.stringify(ideas));

// A stub gh: logs its arguments and folder, then answers per project folder name.
// The signed-out message is what the real gh 2.x prints.
const STUB = `#!/usr/bin/env node
const fs = require("fs"), path = require("path");
fs.appendFileSync(path.join(__dirname, "..", "gh-calls.log"), JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }) + "\\n");
const project = path.basename(process.cwd());
if (project === "signedout") { console.error("To get started with GitHub CLI, please run:  gh auth login\\nAlternatively, populate the GH_TOKEN environment variable with a GitHub API authentication token."); process.exit(4); }
if (project === "noremote") { console.error("no git remotes found"); process.exit(1); }
process.stdout.write(fs.readFileSync(path.join(__dirname, "..", "gh-ideas.json"), "utf8"));
`;

before(async () => {
  tmp = await mkdtemp(join(tmpdir(), "palantir-ideas-"));
  projects = join(tmp, "projects");
  await mkdir(projects);
  for (const n of ["alpha", "signedout", "noremote"]) await mkdir(join(projects, n));
  await mkdir(join(tmp, "bin"));
  await writeFile(join(tmp, "bin", "gh"), STUB);
  await chmod(join(tmp, "bin", "gh"), 0o755);
  await setIdeas([{ number: 15, title: "Palantír actions", body: "Run things from **Palantír**", createdAt: "2026-04-01T10:00:00Z", url: "https://github.com/example/alpha/issues/15", labels: [] }]);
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

test("/state never calls gh", async () => {
  await get("/state");
  assert.deepEqual(await calls(), []);
});

test("/ideas lists open ideas by running gh in the project's folder, then serves the cache", async () => {
  const a = await get("/ideas?project=alpha");
  assert.equal(a.status, 200);
  assert.equal(a.body.reason, null);
  assert.deepEqual(a.body.ideas.map((i) => [i.number, i.title, i.body, i.url]), [[15, "Palantír actions", "Run things from **Palantír**", "https://github.com/example/alpha/issues/15"]]);
  const first = await calls();
  assert.equal(first.length, 1);
  assert.deepEqual(first[0].args, ["issue", "list", "--label", "idea", "--state", "open", "--json", "number,title,body,createdAt,url"]);
  assert.match(first[0].cwd, /alpha$/);

  await setIdeas([]);
  const b = await get("/ideas?project=alpha");
  assert.equal(b.body.ideas.length, 1);
  assert.equal(b.body.cached, true);
  assert.equal((await calls()).length, 1);
});

test("refresh=1 bypasses the cache", async () => {
  const r = await get("/ideas?project=alpha&refresh=1");
  assert.deepEqual(r.body.ideas, []);
  assert.equal(r.body.cached, false);
  assert.equal((await calls()).length, 2);
});

test("a gh that is signed out, or a project with no GitHub remote, gives a short reason", async () => {
  const out = await get("/ideas?project=signedout");
  assert.equal(out.status, 200);
  assert.deepEqual(out.body.ideas, []);
  assert.match(out.body.reason, /not signed in/);
  const none = await get("/ideas?project=noremote");
  assert.match(none.body.reason, /no GitHub remote/);
});

test("a gh that is not installed gives a short reason", async () => {
  const bare = spawn(process.execPath, [SERVER], { env: { ...process.env, PATH: "/nonexistent", PORT: String(await spare()), PROJECTS_DIR: projects, PALANTIR_CONFIG: join(tmp, "none.json"), ISENGARD_HOME: join(tmp, "no-home") }, stdio: ["ignore", "pipe", "inherit"] });
  try {
    const bport = await new Promise((resolve) => bare.stdout.on("data", (d) => { const m = String(d).match(/localhost:(\d+)/); if (m) resolve(m[1]); }));
    const r = await (await fetch(`http://127.0.0.1:${bport}/ideas?project=alpha`)).json();
    assert.match(r.reason, /gh is not installed/);
  } finally { bare.kill(); }
});

test("an unknown project is refused", async () => {
  assert.equal((await get("/ideas?project=nope")).status, 404);
  assert.equal((await get("/ideas?project=..")).status, 404);
});
