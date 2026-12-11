import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { request } from "node:http";
import { createServer } from "node:net";
import { mkdtemp, mkdir, writeFile, readFile, rm, chmod } from "node:fs/promises";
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
const T = (m) => `2026-04-01T10:${m}:00Z`;
const asked = (project, ticket, n) => ({ schemaVersion: 4, kind: "ticket", session: "s1", project, ticket, ticketPath: "t.md", branch: `sandcastle/${ticket}`, endedAt: T("10"), outcome: "asked", pullRequest: null, question: { number: n, text: "What now?", role: "implementer" } });

async function makeProject(name, { isengard, records }) {
  const dir = join(projects, name);
  await mkdir(join(dir, ".isengard"), { recursive: true });
  await writeFile(join(dir, ".isengard", "runs.jsonl"), records.map((r) => JSON.stringify(r)).join("\n") + "\n");
  if (isengard) {
    await mkdir(join(dir, "node_modules", ".bin"), { recursive: true });
    const bin = join(dir, "node_modules", ".bin", "isengard");
    await writeFile(bin, `#!/usr/bin/env node
const fs = require("fs");
let input = "";
process.stdin.on("data", (d) => (input += d));
process.stdin.on("end", () => {
  fs.writeFileSync(${JSON.stringify(join(dir, "call.json"))}, JSON.stringify({ args: process.argv.slice(2), input, cwd: process.cwd() }));
  if (input.includes("FAIL")) { console.error("No open Question on that ticket."); process.exit(1); }
  console.log("Answered question 1 on " + process.argv[3] + ".");
  if (!process.argv.includes("--no-resume")) console.log("Resuming " + process.argv[3] + ".");
  setTimeout(() => {}, 0);
});
`);
    await chmod(bin, 0o755);
  }
}

const post = async (body) => {
  const res = await fetch(`http://127.0.0.1:${port}/answer`, { method: "POST", headers: { "content-type": "application/json", origin: `http://localhost:${port}` }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};
const call = async (name) => JSON.parse(await readFile(join(projects, name, "call.json"), "utf8"));
const noCall = (name) => readFile(join(projects, name, "call.json"), "utf8").then(() => false, () => true);

before(async () => {
  tmp = await mkdtemp(join(tmpdir(), "palantir-answer-"));
  projects = join(tmp, "projects");
  await mkdir(projects);
  await makeProject("with", { isengard: true, records: [asked("with", "feat/01", 1)] });
  await makeProject("without", { isengard: false, records: [asked("without", "feat/01", 1)] });
  await makeProject("closed", { isengard: true, records: [asked("closed", "feat/01", 1), { schemaVersion: 4, kind: "answer", project: "closed", ticket: "feat/01", question: 1, answeredAt: T("20"), resumed: false }] });
  const real = (await readFile(fileURLToPath(new URL("./fixtures/planner/projects/plan-trial/.isengard/runs.jsonl", import.meta.url)), "utf8")).trim().split("\n").map((l) => JSON.parse(l));
  await makeProject("planned", { isengard: true, records: real });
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

test("Answer and resume runs the project's own isengard with the text on standard input", async () => {
  const r = await post({ project: "with", ticket: "feat/01", text: "Use option 2; it's `fine` $(not run)", resume: true });
  assert.equal(r.status, 200);
  assert.match(r.body.output, /Answered question 1 on feat\/01\./);
  assert.match(r.body.output, /Resuming feat\/01\./);
  assert.equal(r.body.resumed, true);
  const c = await call("with");
  assert.deepEqual(c.args, ["answer", "feat/01"]);
  assert.equal(c.input, "Use option 2; it's `fine` $(not run)");
  assert.match(c.cwd, /projects\/with$/);
});

test("Answer only passes --no-resume", async () => {
  const r = await post({ project: "with", ticket: "feat/01", text: "ok", resume: false });
  assert.equal(r.status, 200);
  assert.equal(r.body.resumed, false);
  assert.deepEqual((await call("with")).args, ["answer", "feat/01", "--no-resume"]);
});

test("Isengard's error comes back as the error", async () => {
  const r = await post({ project: "with", ticket: "feat/01", text: "FAIL", resume: true });
  assert.equal(r.status, 500);
  assert.match(r.body.error, /No open Question/);
});

test("an unknown project, a ticket without an open Question and empty text are refused and run nothing", async () => {
  await rm(join(projects, "with", "call.json"), { force: true });
  assert.equal((await post({ project: "nope", ticket: "feat/01", text: "x" })).status, 404);
  assert.equal((await post({ project: "../with", ticket: "feat/01", text: "x" })).status, 404);
  assert.equal((await post({ project: "with", ticket: "feat/99", text: "x" })).status, 409);
  assert.equal((await post({ project: "closed", ticket: "feat/01", text: "x" })).status, 409);
  assert.equal((await post({ project: "with", ticket: "feat/01", text: "  \n" })).status, 400);
  assert.equal((await post({ project: "with", ticket: "feat/01" })).status, 400);
  assert.equal(await noCall("with"), true);
  assert.equal(await noCall("closed"), true);
});

test("a project without Isengard installed is explained, and /state says so", async () => {
  const r = await post({ project: "without", ticket: "feat/01", text: "x" });
  assert.equal(r.status, 409);
  assert.match(r.body.error, /no Isengard installed/);
  const s = await (await fetch(`http://127.0.0.1:${port}/state`)).json();
  assert.equal(s.projects.find((p) => p.name === "without").isengardInstalled, false);
  assert.equal(s.projects.find((p) => p.name === "with").isengardInstalled, true);
});

test("the server listens on localhost only", async () => {
  const lines = await new Promise((resolve) => {
    const p = spawn("ss", ["-ltnH"]);
    let o = ""; p.stdout.on("data", (d) => (o += d)); p.on("close", () => resolve(o)); p.on("error", () => resolve(""));
  });
  const mine = lines.split("\n").filter((l) => l.includes(`:${port} `));
  if (lines) assert.ok(mine.length && mine.every((l) => l.includes(`127.0.0.1:${port}`)), lines);
});

test("requests from other sites are refused and run nothing", async () => {
  await rm(join(projects, "with", "call.json"), { force: true });
  const body = JSON.stringify({ project: "with", ticket: "feat/01", text: "From elsewhere", resume: false });
  const send = async (headers) => {
    const res = await fetch(`http://127.0.0.1:${port}/answer`, { method: "POST", headers, body });
    return { status: res.status, body: await res.json() };
  };
  // a form-style body, which a browser sends from any site without asking first
  const plain = await send({ "content-type": "text/plain" });
  assert.equal(plain.status, 403);
  assert.match(plain.body.error, /JSON/);
  // JSON from another site's page
  const foreign = await send({ "content-type": "application/json", origin: "https://elsewhere.example" });
  assert.equal(foreign.status, 403);
  assert.match(foreign.body.error, /own page/);
  // another host name pointed at this machine (DNS rebinding); fetch won't set Host, so use node:http
  const rebound = await new Promise((resolve, reject) => {
    const r = request({ host: "127.0.0.1", port, path: "/answer", method: "POST", headers: { "content-type": "application/json", host: `rebound.example:${port}` } }, (res) => {
      let data = ""; res.on("data", (d) => (data += d)); res.on("end", () => resolve({ status: res.statusCode, body: JSON.parse(data) }));
    });
    r.on("error", reject); r.end(body);
  });
  assert.equal(rebound.status, 403);
  assert.match(rebound.body.error, /localhost/);
  assert.ok(await noCall("with"));
});

test("a spec's open Question, from real plan records, is answered by feature with `answer <feature>`", async () => {
  const state = await (await fetch(`http://127.0.0.1:${port}/state`)).json();
  const p = state.projects.find((x) => x.name === "planned");
  assert.deepEqual(p.questions.map((q) => q.ticket), ["languages/plan"]);
  assert.equal(p.tickets.find((t) => t.id === "languages/plan").question.number, 1);
  assert.equal(p.tickets.find((t) => t.id === "report/plan").question, null);
  const r = await post({ project: "planned", feature: "languages", text: "Cover Japanese and Thai", resume: false });
  assert.equal(r.status, 200);
  const c = await call("planned");
  assert.deepEqual(c.args, ["answer", "languages", "--no-resume"]);
  assert.equal(c.input, "Cover Japanese and Thai");
});

test("a feature with no open Question on its spec is refused and runs nothing", async () => {
  await rm(join(projects, "planned", "call.json"), { force: true });
  assert.equal((await post({ project: "planned", feature: "report", text: "x" })).status, 409);
  assert.equal((await post({ project: "planned", feature: "textstats", text: "x" })).status, 409);
  assert.equal((await post({ project: "planned", feature: "a/b", text: "x" })).status, 400);
  assert.equal((await post({ project: "planned", feature: "..", text: "x" })).status, 400);
  assert.equal(await noCall("planned"), true);
});
