import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtemp, mkdir, writeFile, cp, rm, chmod, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SERVER = fileURLToPath(new URL("../server.mjs", import.meta.url));
const FIXTURES = fileURLToPath(new URL("./fixtures/tickets/projects/", import.meta.url));
const PLANNER = fileURLToPath(new URL("./fixtures/planner/projects/", import.meta.url));
let tmp, projects, port, child;

const spare = () => new Promise((resolve, reject) => {
  const s = createServer();
  s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
  s.on("error", reject);
});

// A project folder with a stub isengard that prints a copy of real `isengard tickets --json` output.
async function makeProject(name, { fixture, version, records = true, root = FIXTURES }) {
  const dir = join(projects, name);
  await mkdir(join(dir, ".isengard"), { recursive: true });
  if (records) await cp(join(root, fixture, ".isengard", "runs.jsonl"), join(dir, ".isengard", "runs.jsonl")).catch(() => {});
  if (version) {
    // Laid out as npm installs the real package: .bin/isengard links to the scoped package's dist/cli.js.
    const pkg = join(dir, "node_modules", "@fredericogon", "isengard");
    await mkdir(join(pkg, "dist"), { recursive: true });
    await mkdir(join(dir, "node_modules", ".bin"), { recursive: true });
    await writeFile(join(pkg, "package.json"), JSON.stringify({ name: "@fredericogon/isengard", version }));
    const cli = join(pkg, "dist", "cli.js");
    await writeFile(cli, `#!/usr/bin/env node
if (process.argv.slice(2).join(" ") !== "tickets --json") { console.error("unexpected args"); process.exit(2); }
process.stdout.write(require("fs").readFileSync(${JSON.stringify(join(root, fixture, "tickets.json"))}, "utf8"));
`);
    const bin = join(dir, "node_modules", ".bin", "isengard");
    await symlink("../@fredericogon/isengard/dist/cli.js", bin);
    await chmod(cli, 0o755);
  }
  return dir;
}

const get = async (path) => {
  const res = await fetch(`http://127.0.0.1:${port}${path}`);
  const text = await res.text();
  let body = text; try { body = JSON.parse(text); } catch {}
  return { status: res.status, type: res.headers.get("content-type"), body };
};
const tickets = (b) => b.features.flatMap((f) => f.tickets);

before(async () => {
  tmp = await mkdtemp(join(tmpdir(), "palantir-tickets-"));
  projects = join(tmp, "projects");
  await mkdir(projects);
  const notes = await makeProject("notes", { fixture: "notes-trial", version: "0.6.0" });
  await mkdir(join(notes, ".scratch", "notes", "issues"), { recursive: true });
  await writeFile(join(notes, ".scratch", "notes", "spec.md"), "# Spec\n\n<script>alert(1)</script>\n");
  await writeFile(join(notes, ".scratch", "notes", "issues", "01.md"), "# 01\n");
  await writeFile(join(notes, ".scratch", "notes", "issues", "01.txt"), "no");
  await writeFile(join(notes, "secret.md"), "secret");
  await writeFile(join(tmp, "outside.md"), "outside");
  await symlink(join(tmp, "outside.md"), join(notes, ".scratch", "link.md"));
  await makeProject("self", { fixture: "palantir", version: "1.2.0", records: false });
  await makeProject("planner", { fixture: "plan-trial", version: "0.8.0", root: PLANNER });
  await makeProject("planner-old", { fixture: "plan-trial", version: "0.5.0", root: PLANNER });
  await makeProject("old", { fixture: "notes-trial", version: "0.5.0" });
  await makeProject("bare", { fixture: "notes-trial" });
  const v8 = join(projects, "v8");
  const v8Pkg = join(v8, "node_modules", "@fredericogon", "isengard");
  await mkdir(join(v8Pkg, "dist"), { recursive: true });
  await mkdir(join(v8, "node_modules", ".bin"), { recursive: true });
  await mkdir(join(v8, ".isengard"), { recursive: true });
  await writeFile(join(v8Pkg, "package.json"), JSON.stringify({ name: "@fredericogon/isengard", version: "0.21.0" }));
  const v8Json = {
    schemaVersion: 8, base: "feature/csv", source: "local", providers: ["claude-code"],
    featureBranch: { feature: "csv", into: "main", behind: 2, readyToFinish: true },
    features: [{
      slug: "csv", specPath: ".scratch/csv/spec.md", specStatus: "planned", plan: "planned", planPaused: null, planBranch: "sandcastle/csv/plan",
      tickets: [{ id: "csv/01", path: ".scratch/csv/issues/01-first.md", title: "01: First", branch: "sandcastle/csv/01-first", status: "done", blockedBy: [], ready: false, state: "done", reason: "done", provider: null, paused: null, pullRequest: null, commitsAhead: null, lastFix: null }],
    }],
  };
  const v8Cli = join(v8Pkg, "dist", "cli.js");
  await writeFile(v8Cli, `#!/usr/bin/env node\nprocess.stdout.write(${JSON.stringify(JSON.stringify(v8Json))});\n`);
  await chmod(v8Cli, 0o755);
  await symlink("../@fredericogon/isengard/dist/cli.js", join(v8, "node_modules", ".bin", "isengard"));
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

test("/tickets returns every ticket by feature, merged with records by id", async () => {
  const r = await get("/tickets?project=notes");
  assert.equal(r.status, 200);
  assert.equal(r.body.source, "isengard");
  assert.equal(r.body.isengardVersion, "0.6.0");
  assert.deepEqual(r.body.features.map((f) => f.slug), ["notes"]);
  assert.equal(r.body.features[0].specPath, ".scratch/notes/spec.md");
  const by = Object.fromEntries(tickets(r.body).map((t) => [t.id, t]));
  assert.deepEqual(Object.keys(by).sort(), ["notes/01", "notes/02", "notes/03", "notes/04"]);
  assert.equal(by["notes/01"].state, "awaiting-review");
  assert.equal(by["notes/02"].state, "waiting-for-answer");
  assert.ok(by["notes/02"].record.question, "the open Question comes from records");
  assert.equal(by["notes/03"].state, "answered");
  assert.equal(by["notes/03"].ready, true);
  assert.ok(by["notes/03"].record.answered);
  assert.equal(by["notes/04"].state, "skipped");
  assert.ok(by["notes/04"].reason);
  assert.ok(by["notes/01"].record.runs.length >= 1);
});

test("/tickets lists tickets that never ran, with no record", async () => {
  const r = await get("/tickets?project=self");
  assert.equal(r.status, 200);
  const all = tickets(r.body);
  assert.ok(all.some((t) => t.state === "ready" && t.record === null));
  assert.ok(all.some((t) => t.state === "blocked" && t.blockedBy.length));
  assert.ok(all.some((t) => t.state === "not-for-agent"));
  assert.ok(r.body.features.length > 1);
});

test("a project older than 0.6.0 shows its tickets from records, with a note naming the version", async () => {
  for (const name of ["old", "bare"]) {
    const r = await get(`/tickets?project=${name}`);
    assert.equal(r.status, 200);
    assert.equal(r.body.source, "records");
    assert.match(r.body.note, /0\.6\.0/);
    assert.deepEqual(tickets(r.body).map((t) => t.id).sort(), ["notes/01", "notes/02", "notes/03", "notes/04"]);
    assert.ok(tickets(r.body).every((t) => t.state === null && t.record));
  }
  assert.match((await get("/tickets?project=old")).body.note, /0\.5\.0/);
});

test("/tickets refuses an unknown project", async () => {
  assert.equal((await get("/tickets?project=nope")).status, 404);
  assert.equal((await get("/tickets?project=..")).status, 404);
});

test("/file serves Markdown under .scratch/", async () => {
  const r = await get("/file?project=notes&path=.scratch/notes/spec.md");
  assert.equal(r.status, 200);
  assert.match(r.type, /markdown/);
  assert.match(r.body, /<script>/, "served as written; the page escapes it");
  assert.equal((await get("/file?project=notes&path=.scratch/notes/issues/01.md")).status, 200);
});

test("/file refuses anything else", async () => {
  const refused = [
    ".scratch/../secret.md", "../secret.md", "/etc/passwd.md", join(projects, "notes", "secret.md"), "secret.md",
    ".scratch/notes/issues/01.txt", ".scratch/notes", ".scratch/link.md", ".scratch/%2e%2e/secret.md", "",
  ];
  for (const path of refused) {
    const r = await get(`/file?project=notes&path=${encodeURIComponent(path)}`);
    assert.ok(r.status >= 400 && r.status < 500, `${path} gave ${r.status}`);
    assert.doesNotMatch(String(r.body.error ? "" : r.body), /secret|outside/);
  }
  assert.equal((await get("/file?project=nope&path=.scratch/a.md")).status, 404);
  assert.equal((await get("/file?project=notes&path=.scratch/missing.md")).status, 404);
});

test("/tickets returns version 2 features with their plan state", async () => {
  const r = await get("/tickets?project=planner");
  assert.equal(r.status, 200);
  assert.equal(r.body.source, "isengard");
  assert.equal(r.body.listVersion, 2);
  const by = Object.fromEntries(r.body.features.map((f) => [f.slug, f]));
  assert.deepEqual(Object.keys(by).sort(), ["languages", "later", "report", "textstats"]);
  assert.deepEqual(Object.fromEntries(Object.values(by).map((f) => [f.slug, f.plan])), {
    languages: "waiting-for-answer", later: "ready", report: "awaiting-review", textstats: "planned",
  });
  assert.equal(by.later.specStatus, "ready-for-planner");
  assert.equal(by.textstats.specStatus, "planned");
  assert.deepEqual(by.textstats.tickets.map((t) => t.id), ["textstats/01", "textstats/02", "textstats/03"]);
  assert.equal(by.later.planRun, null);
});

test("/tickets shows a feature's plan run on the feature, not among its tickets", async () => {
  const r = await get("/tickets?project=planner");
  const by = Object.fromEntries(r.body.features.map((f) => [f.slug, f]));
  assert.equal(by.textstats.planRun.id, "textstats/plan");
  assert.equal(by.textstats.planRun.outcome, "done");
  assert.deepEqual(by.textstats.planRun.runs.map((x) => x.role), ["planner", "reviewer"]);
  assert.ok(by.textstats.planRun.pullRequest);
  assert.ok(by.languages.planRun.question, "the open Question on the spec");
  assert.ok(!tickets(r.body).some((t) => t.id.endsWith("/plan")));
});

test("version 1 features carry no plan state", async () => {
  const r = await get("/tickets?project=notes");
  assert.equal(r.body.listVersion, 1);
  assert.ok(r.body.features.every((f) => f.plan === null && f.specStatus === null && f.planRun === null));
});

test("plan runs from records show on their feature when Isengard is too old to list", async () => {
  const r = await get("/tickets?project=planner-old");
  assert.equal(r.body.source, "records");
  const f = r.body.features.find((x) => x.slug === "textstats");
  assert.equal(f.planRun.id, "textstats/plan");
  assert.equal(f.plan, null);
  assert.ok(!tickets(r.body).some((t) => t.id.endsWith("/plan")));
});

test("/tickets handles schema version 8 with a featureBranch object", async () => {
  const r = await get("/tickets?project=v8");
  assert.equal(r.status, 200);
  assert.equal(r.body.source, "isengard");
  assert.equal(r.body.listVersion, 8);
  assert.equal(r.body.base, "feature/csv");
  assert.deepEqual(r.body.features.map((f) => f.slug), ["csv"]);
  assert.equal(tickets(r.body)[0].state, "done");
});
