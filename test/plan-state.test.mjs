import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtemp, mkdir, cp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SERVER = fileURLToPath(new URL("../server.mjs", import.meta.url));
const FIXTURE = fileURLToPath(new URL("./fixtures/planner/projects/plan-trial/", import.meta.url));
let tmp, port, child;

const spare = () => new Promise((resolve, reject) => {
  const s = createServer();
  s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
  s.on("error", reject);
});

before(async () => {
  tmp = await mkdtemp(join(tmpdir(), "palantir-plan-state-"));
  const projects = join(tmp, "projects");
  await mkdir(join(projects, "plan-trial"), { recursive: true });
  await cp(join(FIXTURE, ".isengard"), join(projects, "plan-trial", ".isengard"), { recursive: true });
  await cp(join(FIXTURE, ".sandcastle"), join(projects, "plan-trial", ".sandcastle"), { recursive: true });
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

const project = async () => (await (await fetch(`http://127.0.0.1:${port}/state`)).json()).projects.find((p) => p.name === "plan-trial");

test("/state shows plan runs as plan tickets of their feature, with the planner and reviewer runs", async () => {
  const p = await project();
  const plans = p.tickets.filter((t) => t.plan);
  assert.deepEqual(plans.map((t) => t.id).sort(), ["languages/plan", "report/plan", "textstats/plan"]);
  const t = plans.find((x) => x.id === "textstats/plan");
  assert.equal(t.outcome, "done");
  assert.ok(t.pullRequest);
  assert.deepEqual(t.runs.map((r) => r.role), ["planner", "reviewer"]);
  assert.ok(t.runs[0].roleHash);
  assert.ok(p.tickets.filter((x) => !x.plan).every((x) => !x.id.endsWith("/plan")));
});

test("/state marks the runs read from plan logs as plan runs", async () => {
  const p = await project();
  const planner = p.runs.find((r) => r.file === "sandcastle-textstats-plan-planner-textstats-plan.log");
  assert.equal(planner.role, "planner");
  assert.equal(planner.plan, true);
  assert.equal(planner.ticket, "textstats/plan");
});

test("a plan's open Question is a Question on its feature", async () => {
  const p = await project();
  assert.deepEqual(p.questions.map((q) => q.ticket), ["languages/plan"]);
  assert.equal(p.tickets.find((t) => t.id === "languages/plan").question.ticket, "languages/plan");
});
