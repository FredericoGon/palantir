import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { serverPort } from "./server-ready.mjs";
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, chmod, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const PLANNER_TICKETS = fileURLToPath(new URL("./fixtures/planner/projects/plan-trial/tickets.json", import.meta.url));
const SERVER = fileURLToPath(new URL("../server.mjs", import.meta.url));
const INDEX = fileURLToPath(new URL("../index.html", import.meta.url));
let tmp, projects, port, child;

// A project with a stub isengard laid out as npm installs the package. The stub records its arguments and
// then behaves as its first argument or the ticket says: `refuse` exits 1 with a message, `run` lingers.
// With `pnpm`, the command is a shell script, as pnpm writes it, and the project has a package.json with its own version.
async function makeProject(name, { version, config, pnpm = false } = {}) {
  const dir = join(projects, name);
  await mkdir(join(dir, ".isengard"), { recursive: true });
  await writeFile(join(dir, ".isengard", "runs.jsonl"), JSON.stringify({ schemaVersion: 5, kind: "ticket", session: "s1", project: name, ticket: "feat/01", ticketPath: "t.md", branch: "b", endedAt: "2026-04-01T10:00:00Z", outcome: "done", pullRequest: null }) + "\n");
  if (config) await writeFile(join(dir, ".isengard", "config.json"), JSON.stringify(config));
  if (!version) return dir;
  const pkg = join(dir, "node_modules", "@fredericogon", "isengard");
  await mkdir(join(pkg, "dist"), { recursive: true });
  await mkdir(join(dir, "node_modules", ".bin"), { recursive: true });
  await writeFile(join(pkg, "package.json"), JSON.stringify({ name: "@fredericogon/isengard", version }));
  const cli = join(pkg, "dist", "cli.js");
  await writeFile(cli, `#!/usr/bin/env node
const args = process.argv.slice(2);
require("fs").appendFileSync(${JSON.stringify(join(dir, "calls.jsonl"))}, JSON.stringify({ args, cwd: process.cwd() }) + "\\n");
if (args[0] === "tickets") { process.stdout.write(require("fs").readFileSync(${JSON.stringify(PLANNER_TICKETS)}, "utf8")); process.exit(0); }
if (args.includes("feat/13")) { console.error("feat/13 is blocked by feat/12."); process.exit(1); }
if (args[0] === "merge" && args.includes("feat/14")) { setTimeout(() => { console.error("The check slow-check on the pull request failed."); process.exit(1); }, 1200); return; }
if (args[0] === "merge" && args.includes("feat/15")) { setTimeout(() => { console.log("Merged https://github.com/example/demo/pull/15."); process.exit(0); }, 1200); return; }
if (args[0] === "merge" && args.includes("feat/16")) { console.log("Merging feat/16; the merger is bringing it up to date."); setTimeout(() => {}, 4000); return; }
if (args[0] === "fix") {
  const fs = require("fs"), i = args.indexOf("--note-file");
  if (i > 0) { const f = args[i + 1]; fs.appendFileSync(${JSON.stringify(join(dir, "notes.jsonl"))}, JSON.stringify({ file: f, mode: fs.statSync(f).mode & 0o777, dirMode: fs.statSync(require("path").dirname(f)).mode & 0o777, content: fs.readFileSync(f, "utf8") }) + "\\n"); }
  if (args.includes("feat/14")) { console.error("Nothing to fix."); process.exit(1); }
  if (args.includes("feat/16")) { console.log("Fixing."); setTimeout(() => {}, 4000); return; }
  console.log("Fixed."); process.exit(0);
}
if (args[0] === "stop") { console.log("Signalled the session."); process.exit(0); }
console.log("Started " + args.join(" "));
if (args[0] === "run" || args[0] === "watch") setTimeout(() => { require("fs").writeFileSync(${JSON.stringify(join(dir, "outlived"))}, "yes"); }, 1500);
`);
  const bin = join(dir, "node_modules", ".bin", "isengard");
  if (pnpm) {
    await writeFile(join(dir, "package.json"), JSON.stringify({ name, version: "0.0.0" }));
    await writeFile(bin, `#!/bin/sh\nbasedir=$(dirname "$0")\nexec node "$basedir/../@fredericogon/isengard/dist/cli.js" "$@"\n`, { mode: 0o755 });
  } else await symlink("../@fredericogon/isengard/dist/cli.js", bin);
  await chmod(cli, 0o755);
  return dir;
}

const post = async (body, headers = {}) => {
  const res = await fetch(`http://127.0.0.1:${port}/action`, { method: "POST", headers: { "content-type": "application/json", origin: `http://localhost:${port}`, ...headers }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};
const calls = async (name) => (await readFile(join(projects, name, "calls.jsonl"), "utf8").catch(() => "")).split("\n").filter(Boolean).map((l) => JSON.parse(l));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

before(async () => {
  tmp = await mkdtemp(join(tmpdir(), "palantir-action-"));
  projects = join(tmp, "projects");
  await mkdir(projects);
  await makeProject("new", { version: "0.6.0", config: { maxTickets: 3, watch: { intervalMinutes: 15 } } });
  const localLimits = await makeProject("local-limits", { config: { maxTickets: 3, watch: { intervalMinutes: 15 } } });
  await writeFile(join(localLimits, ".isengard", "config.local.json"), JSON.stringify({ maxTickets: 1 }));
  await makeProject("older", { version: "0.5.0" });
  await makeProject("planning", { version: "0.8.0" });
  await makeProject("seven", { version: "0.7.0" });
  await makeProject("merging", { version: "0.10.0" });
  await makeProject("refusing", { version: "0.10.0" });
  await makeProject("fixing", { version: "0.17.0" });
  await makeProject("sixteen", { version: "0.16.0" });
  await makeProject("slow", { version: "0.10.0" });
  await makeProject("nine", { version: "0.9.0" });
  await makeProject("oldest", { version: "0.2.0" });
  await makeProject("pnpm", { version: "0.8.0", pnpm: true });
  await makeProject("bare");
  child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, PORT: "0", PROJECTS_DIR: projects, PALANTIR_CONFIG: join(tmp, "none.json"), ISENGARD_HOME: join(tmp, "no-home"), PALANTIR_EARLY_EXIT_MS: "600", PALANTIR_MERGE_WAIT_MS: "2500" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  port = await serverPort(child);
});
after(async () => { child?.removeAllListeners("exit"); child?.kill(); await rm(tmp, { recursive: true, force: true }); });

test("each action runs the right command in the project", async () => {
  const cases = [
    [{ action: "stop" }, ["stop"]],
    [{ action: "stop-now" }, ["stop", "--now"]],
    [{ action: "retry", ticket: "feat/03" }, ["retry", "feat/03"]],
    [{ action: "run" }, ["run"]],
    [{ action: "run-ticket", ticket: "feat/02" }, ["run", "feat/02"]],
    [{ action: "watch" }, ["watch"]],
  ];
  for (const [body, args] of cases) {
    const before = (await calls("new")).length;
    const r = await post({ project: "new", ...body });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const all = await calls("new");
    assert.equal(all.length, before + 1);
    assert.deepEqual(all.at(-1).args, args);
    assert.ok(all.at(-1).cwd.endsWith("/projects/new"));
  }
});

test("a project installed with pnpm is known by Isengard's version, not its own", async () => {
  const state = await (await fetch(`http://127.0.0.1:${port}/state`)).json();
  assert.equal(state.projects.find((p) => p.name === "pnpm").isengardVersion, "0.8.0");
  const r = await post({ project: "pnpm", action: "stop" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual((await calls("pnpm")).at(-1).args, ["stop"]);
  const tooNew = await post({ project: "pnpm", action: "merge", ticket: "feat/14" });
  assert.equal(tooNew.status, 409);
  assert.match(tooNew.body.error, /has 0\.8\.0/);
});

test("attached actions reply with Isengard's output", async () => {
  const r = await post({ project: "new", action: "stop" });
  assert.equal(r.body.output, "Signalled the session.");
});

test("detached actions log under .isengard/console and outlive the wait", async () => {
  const r = await post({ project: "new", action: "watch" });
  assert.equal(r.body.started, true);
  assert.match(r.body.log, /^\.isengard\/console\/\d{8}T\d{6}Z-watch\.log$/);
  const files = (await readdir(join(projects, "new", ".isengard", "console"))).filter((f) => f.endsWith("-watch.log"));
  assert.ok(files.length >= 1);
  await sleep(1300);
  assert.match(await readFile(join(projects, "new", r.body.log), "utf8"), /^Started watch/);
  assert.equal(await readFile(join(projects, "new", "outlived"), "utf8"), "yes");
});

test("Isengard's refusal comes back when it exits at once", async () => {
  const r = await post({ project: "new", action: "run-ticket", ticket: "feat/13" });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, "feat/13 is blocked by feat/12.");
  const t = await post({ project: "new", action: "retry", ticket: "feat/13" });
  assert.equal(t.status, 409);
  assert.equal(t.body.error, "feat/13 is blocked by feat/12.");
});

test("actions too new for the installed version are refused with the version needed", async () => {
  const before = (await calls("older")).length;
  const r = await post({ project: "older", action: "stop" });
  assert.equal(r.status, 409);
  assert.equal(r.body.needs, "0.6.0");
  assert.match(r.body.error, /needs Isengard 0\.6\.0/);
  assert.equal((await post({ project: "older", action: "run-ticket", ticket: "feat/01" })).status, 409);
  assert.equal((await post({ project: "oldest", action: "retry", ticket: "feat/01" })).body.needs, "0.5.0");
  assert.equal((await post({ project: "oldest", action: "watch" })).body.needs, "0.5.0");
  assert.equal((await calls("older")).length, before);
  assert.equal((await post({ project: "oldest", action: "run" })).status, 200, "run needs any version");
});

test("a project without Isengard is refused", async () => {
  const r = await post({ project: "bare", action: "run" });
  assert.equal(r.status, 409);
  assert.equal(r.body.noIsengard, true);
});

test("only Palantír's own page may ask", async () => {
  const before = (await calls("new")).length;
  assert.equal((await post({ project: "new", action: "stop" }, { origin: "http://evil.example" })).status, 403);
  assert.equal((await post({ project: "new", action: "stop" }, { "content-type": "text/plain" })).status, 403);
  assert.equal((await calls("new")).length, before);
});

test("bad requests are refused", async () => {
  assert.equal((await post({ project: "new", action: "rm" })).status, 400);
  assert.equal((await post({ project: "new", action: "retry" })).status, 400);
  assert.equal((await post({ project: "new", action: "retry", ticket: "--now" })).status, 400);
  assert.equal((await post({ project: "nope", action: "stop" })).status, 404);
  assert.equal((await post({ project: "../x", action: "stop" })).status, 404);
});

test("/state carries the version and the limits for the confirmations", async () => {
  const state = await (await fetch(`http://127.0.0.1:${port}/state`)).json();
  const p = state.projects.find((x) => x.name === "new");
  assert.equal(p.isengardVersion, "0.6.0");
  assert.deepEqual(p.limits, { maxTickets: 3, intervalMinutes: 15, maxTicketsPerDay: 10 });
  assert.deepEqual(state.projects.find((x) => x.name === "local-limits").limits, { maxTickets: 1, intervalMinutes: 15, maxTicketsPerDay: 10 });
  assert.deepEqual(state.projects.find((x) => x.name === "bare").limits, { maxTickets: null, intervalMinutes: 5, maxTicketsPerDay: 10 });
});

const plans = async (name) => (await calls(name)).filter((c) => c.args[0] === "plan");

test("plan runs `plan <feature>` detached, for a feature ready to plan", async () => {
  const r = await post({ project: "planning", action: "plan", feature: "later" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.body.log, /^\.isengard\/console\/\d{8}T\d{6}Z-plan\.log$/);
  const all = await plans("planning");
  assert.deepEqual(all.map((c) => c.args), [["plan", "later"]]);
  assert.ok(all[0].cwd.endsWith("/projects/planning"));
  assert.match(await readFile(join(projects, "planning", r.body.log), "utf8"), /^Started plan later/);
});

test("plan refuses a feature that is not ready to plan, with the reason", async () => {
  for (const [feature, state] of [["textstats", "planned"], ["languages", "waiting-for-answer"], ["report", "awaiting-review"]]) {
    const r = await post({ project: "planning", action: "plan", feature });
    assert.equal(r.status, 409);
    assert.match(r.body.error, new RegExp(`${feature} is not ready to plan \\(${state}\\)`));
  }
  const none = await post({ project: "planning", action: "plan", feature: "nothing" });
  assert.equal(none.status, 409);
  assert.match(none.body.error, /no feature nothing/);
  assert.equal((await plans("planning")).length, 1, "only the first plan ran");
});

test("plan needs Isengard 0.8.0", async () => {
  const r = await post({ project: "seven", action: "plan", feature: "later" });
  assert.equal(r.status, 409);
  assert.equal(r.body.needs, "0.8.0");
  assert.match(r.body.error, /needs Isengard 0\.8\.0/);
  assert.equal((await calls("seven")).length, 0);
});

test("plan needs a feature name", async () => {
  assert.equal((await post({ project: "planning", action: "plan" })).status, 400);
  assert.equal((await post({ project: "planning", action: "plan", feature: "--now" })).status, 400);
  assert.equal((await post({ project: "planning", action: "plan", feature: "a/b" })).status, 400);
});

const merges = async (name) => (await calls(name)).filter((c) => c.args[0] === "merge");
const SHA = "0123456789abcdef0123456789abcdef01234567";

test("merge runs `merge <ticket>` detached, with the head and the check when they apply", async () => {
  const cases = [
    [{ ticket: "feat/02" }, ["merge", "feat/02"]],
    [{ ticket: "feat/plan" }, ["merge", "feat/plan"]],
    [{ ticket: "feat/02", head: SHA }, ["merge", "feat/02", "--head", SHA]],
    [{ ticket: "feat/02", head: SHA, checked: true }, ["merge", "feat/02", "--head", SHA, "--checked"]],
    [{ ticket: "feat/plan", checked: true }, ["merge", "feat/plan", "--checked"]],
    [{ ticket: "feat/02", checked: false }, ["merge", "feat/02"]],
  ];
  for (const [body, args] of cases) {
    const before = (await merges("merging")).length;
    const r = await post({ project: "merging", action: "merge", ...body });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.match(r.body.log, /^\.isengard\/console\/\d{8}T\d{6}Z-merge\.log$/);
    const all = await merges("merging");
    assert.equal(all.length, before + 1);
    assert.deepEqual(all.at(-1).args, args);
    assert.ok(all.at(-1).cwd.endsWith("/projects/merging"));
  }
});

test("merge refuses a bad ticket id, head or check", async () => {
  const before = (await calls("merging")).length;
  for (const body of [{}, { ticket: "--now" }, { ticket: "feat" }, { ticket: "feat/abc" }, { ticket: "a/b/plan" }, { ticket: "feat/plan/x" },
    { ticket: "feat/02", head: "--checked" }, { ticket: "feat/02", head: 5 }, { ticket: "feat/02", checked: "yes" }]) {
    assert.equal((await post({ project: "merging", action: "merge", ...body })).status, 400, JSON.stringify(body));
  }
  assert.equal((await calls("merging")).length, before);
});

test("plan ids are only for merge", async () => {
  assert.equal((await post({ project: "merging", action: "run-ticket", ticket: "feat/plan" })).status, 400);
  assert.equal((await post({ project: "merging", action: "retry", ticket: "feat/plan" })).status, 400);
});

test("merge needs Isengard 0.10.0, and says so", async () => {
  const r = await post({ project: "nine", action: "merge", ticket: "feat/02" });
  assert.equal(r.status, 409);
  assert.equal(r.body.needs, "0.10.0");
  assert.match(r.body.error, /needs Isengard 0\.10\.0 or newer; nine has 0\.9\.0/);
  assert.equal((await calls("nine")).length, 0);
});

test("Isengard's refusal of a merge comes back", async () => {
  const r = await post({ project: "refusing", action: "merge", ticket: "feat/13" });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, "feat/13 is blocked by feat/12.");
});

test("a merge refused after a few seconds still comes back, and one with no agent says it merged", async () => {
  const refused = await post({ project: "slow", action: "merge", ticket: "feat/14" });
  assert.equal(refused.status, 409, "slower than the 600 ms other actions wait, quicker than a merge's wait");
  assert.equal(refused.body.error, "The check slow-check on the pull request failed.");
  const merged = await post({ project: "slow", action: "merge", ticket: "feat/15" });
  assert.equal(merged.status, 200);
  assert.equal(merged.body.started, false);
  assert.equal(merged.body.output, "Merged https://github.com/example/demo/pull/15.");
});

test("a merge that runs the merger goes on in the background after the wait", async () => {
  const r = await post({ project: "slow", action: "merge", ticket: "feat/16" });
  assert.equal(r.status, 200);
  assert.equal(r.body.started, true);
  assert.match(r.body.log, /-merge\.log$/);
});

// ---- the provider choice (schema 3 tickets list) ----
const listWith = (extra) => JSON.stringify({ schemaVersion: 3, base: "main", source: "local", features: [], ...extra });
async function makeChoiceProject(name, list, quota, version = "0.11.0") {
  const dir = await makeProject(name, { version });
  const cli = join(dir, "node_modules", "@fredericogon", "isengard", "dist", "cli.js");
  const body = await readFile(cli, "utf8");
  const stub = `if (args[0] === "tickets") { process.stdout.write(${JSON.stringify(list)}); process.exit(0); }
if (args[0] === "quota") { ${quota ? `process.stdout.write(${JSON.stringify(quota)}); process.exit(0);` : `console.error("Usage: isengard ..."); process.exit(2);`} }
`;
  await writeFile(cli, body.replace(`if (args[0] === "tickets")`, stub + `if (false)`));
  return dir;
}

test("plan with a listed provider, or alternate, passes --provider detached", async () => {
  const features = JSON.parse(await readFile(PLANNER_TICKETS, "utf8")).features;
  await makeChoiceProject("plan-two", listWith({ providers: ["claude-code", "antigravity"], features }), null, "0.24.0");
  for (const [provider, args] of [
    ["antigravity", ["plan", "later", "--provider", "antigravity"]],
    ["alternate", ["plan", "later", "--provider", "alternate"]],
  ]) {
    const r = await post({ project: "plan-two", action: "plan", feature: "later", provider });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.match(r.body.log, /^\.isengard\/console\/\d{8}T\d{6}Z-plan\.log$/);
    const call = (await plans("plan-two")).at(-1);
    assert.deepEqual(call.args, args);
    assert.ok(call.cwd.endsWith("/projects/plan-two"));
    assert.match(await readFile(join(projects, "plan-two", r.body.log), "utf8"), new RegExp(`^Started ${args.join(" ")}$`, "m"));
  }
});

test("plan with an unlisted provider, one provider, or bad provider is refused and runs nothing", async () => {
  const features = JSON.parse(await readFile(PLANNER_TICKETS, "utf8")).features;
  await makeChoiceProject("plan-two-b", listWith({ providers: ["claude-code", "antigravity"], features }), null, "0.24.0");
  await makeChoiceProject("plan-one", listWith({ providers: ["claude-code"], features }), null, "0.24.0");

  const unlisted = await post({ project: "plan-two-b", action: "plan", feature: "later", provider: "gpt" });
  assert.equal(unlisted.status, 400);
  assert.match(unlisted.body.error, /provider must be one of claude-code, antigravity or alternate/);
  const badType = await post({ project: "plan-two-b", action: "plan", feature: "later", provider: 3 });
  assert.equal(badType.status, 400);
  assert.match(badType.body.error, /provider is only for run, run-ticket and plan, as a name/);
  const notReady = await post({ project: "plan-two-b", action: "plan", feature: "textstats", provider: "gpt" });
  assert.equal(notReady.status, 409, "readiness is checked before the provider");
  assert.match(notReady.body.error, /textstats is not ready to plan \(planned\)/);
  assert.equal((await plans("plan-two-b")).length, 0);

  const single = await post({ project: "plan-one", action: "plan", feature: "later", provider: "claude-code" });
  assert.equal(single.status, 400);
  assert.match(single.body.error, /offers no choice of provider/);
  assert.equal((await plans("plan-one")).length, 0);
});

test("plan with a provider needs Isengard 0.24.0, while plan without one still works on older versions", async () => {
  const features = JSON.parse(await readFile(PLANNER_TICKETS, "utf8")).features;
  await makeChoiceProject("plan-old-prov", listWith({ providers: ["claude-code", "antigravity"], features }), null, "0.23.1");

  const refused = await post({ project: "plan-old-prov", action: "plan", feature: "later", provider: "antigravity" });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.needs, "0.24.0");
  assert.equal(refused.body.isengardVersion, "0.23.1");
  assert.match(refused.body.error, /needs Isengard 0\.24\.0 or newer; plan-old-prov has 0\.23\.1/);
  assert.equal((await calls("plan-old-prov")).length, 0);

  const plain = await post({ project: "plan-old-prov", action: "plan", feature: "later" });
  assert.equal(plain.status, 200, JSON.stringify(plain.body));
  assert.deepEqual((await plans("plan-old-prov")).map((c) => c.args), [["plan", "later"]]);
});

test("PLAN_PROVIDER_NEEDS matches in server.mjs and index.html", async () => {
  const server = await readFile(SERVER, "utf8");
  const html = await readFile(INDEX, "utf8");
  const serverMatch = server.match(/const PLAN_NEEDS = "[^"]+";\nconst PLAN_PROVIDER_NEEDS = "([^"]+)";/);
  const htmlMatch = html.match(/const ACTION_NEEDS = \{[^\n]+\};\nconst PLAN_PROVIDER_NEEDS = "([^"]+)";/);
  assert.ok(serverMatch, "PLAN_PROVIDER_NEEDS sits beside PLAN_NEEDS in server.mjs");
  assert.ok(htmlMatch, "PLAN_PROVIDER_NEEDS sits beside ACTION_NEEDS in index.html");
  assert.equal(serverMatch[1], "0.24.0");
  assert.equal(htmlMatch[1], serverMatch[1]);
});

test("a listed provider, or alternate, is passed on as --provider", async () => {
  await makeChoiceProject("two", listWith({ providers: ["claude-code", "antigravity"] }));
  for (const [body, args] of [
    [{ action: "run", provider: "antigravity" }, ["run", "--provider", "antigravity"]],
    [{ action: "run", provider: "alternate" }, ["run", "--provider", "alternate"]],
    [{ action: "run-ticket", ticket: "feat/02", provider: "claude-code" }, ["run", "feat/02", "--provider", "claude-code"]],
  ]) {
    const r = await post({ project: "two", ...body });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual((await calls("two")).at(-1).args, args);
  }
});

test("a provider not in the project's list is refused", async () => {
  await makeChoiceProject("two-b", listWith({ providers: ["claude-code", "antigravity"] }));
  const r = await post({ project: "two-b", action: "run", provider: "gpt" });
  assert.equal(r.status, 400);
  assert.ok(!(await calls("two-b")).some((c) => c.args[0] === "run"));
  assert.equal((await post({ project: "two-b", action: "watch", provider: "claude-code" })).status, 400);
  assert.equal((await post({ project: "two-b", action: "run", provider: 3 })).status, 400);
});

test("with one provider, or a list older than schema 3, a provider is refused and none is passed", async () => {
  await makeChoiceProject("one", listWith({ providers: ["claude-code"] }));
  await makeChoiceProject("old-list", JSON.stringify({ schemaVersion: 2, features: [] }));
  for (const name of ["one", "old-list"]) {
    assert.equal((await post({ project: name, action: "run", provider: "claude-code" })).status, 400);
    assert.equal((await post({ project: name, action: "run" })).status, 200);
    assert.deepEqual((await calls(name)).filter((c) => c.args[0] === "run").map((c) => c.args), [["run"]]);
  }
});

test("/tickets carries the providers and each ticket's provider", async () => {
  const list = listWith({ providers: ["claude-code", "antigravity"], features: [{ slug: "feat", tickets: [{ id: "feat/01", ready: true, state: "ready", provider: "antigravity" }, { id: "feat/02", ready: true, state: "answered", provider: "claude-code" }] }] });
  await makeChoiceProject("listed", list);
  const body = await (await fetch(`http://127.0.0.1:${port}/tickets?project=listed`)).json();
  assert.deepEqual(body.providers, ["claude-code", "antigravity"]);
  assert.equal(body.listVersion, 3);
  assert.deepEqual(body.features[0].tickets.map((t) => t.provider), ["antigravity", "claude-code"]);
});

test("/quota returns isengard quota --json, or a reason", async () => {
  const quota = JSON.stringify({ schemaVersion: 1, quotas: [{ provider: "claude-code", limits: [] , unknown: "none yet" }] });
  await makeChoiceProject("quota-ok", listWith({ providers: ["claude-code", "antigravity"] }), quota);
  await makeChoiceProject("quota-old", listWith({ providers: [] }), null);
  const get = async (name) => (await fetch(`http://127.0.0.1:${port}/quota?project=${name}`)).json();
  const ok = await get("quota-ok");
  assert.equal(ok.reason, null);
  assert.equal(ok.quota.quotas[0].provider, "claude-code");
  assert.equal(ok.quota.suggestion, undefined);
  const old = await get("quota-old");
  assert.equal(old.quota, null);
  assert.match(old.reason, /too old/);
  assert.match((await get("bare")).reason, /no Isengard/);
  assert.equal((await fetch(`http://127.0.0.1:${port}/quota?project=nope`)).status, 404);
});

test("/quota forwards suggestion and saved Codex figures, and /action starts Codex when listed", async () => {
  const withSuggestion = JSON.stringify({
    schemaVersion: 1,
    quotas: [
      { provider: "claude-code", limits: [{ label: "5-hour", remaining: 0.72, resetsAt: "2026-12-25T14:00:00.000Z", readAt: "2026-12-25T09:00:00.000Z" }] },
      { provider: "antigravity", limits: [], unknown: "not signed in: run `isengard login antigravity`" },
      {
        provider: "codex",
        limits: [
          { label: "5-hour", remaining: 0.83, resetsAt: "2026-12-25T14:17:12.000Z", readAt: "2026-12-25T09:10:00.000Z" },
          { label: "7-day", remaining: 0.97, resetsAt: "2027-01-01T09:17:12.000Z", readAt: "2026-12-25T09:10:00.000Z" },
        ],
      },
    ],
    suggestion: {
      providers: ["claude-code"],
      reason: "Suggesting reserve: antigravity: not signed in; Codex is in use by project-a (ticket f/01).",
    },
  });
  await makeChoiceProject("codex-choice", listWith({ providers: ["claude-code", "antigravity", "codex"] }), withSuggestion);
  const res = await (await fetch(`http://127.0.0.1:${port}/quota?project=codex-choice`)).json();
  assert.equal(res.reason, null);
  assert.deepEqual(res.quota.suggestion, {
    providers: ["claude-code"],
    reason: "Suggesting reserve: antigravity: not signed in; Codex is in use by project-a (ticket f/01).",
  });
  assert.equal(res.quota.quotas[2].provider, "codex");
  assert.equal(res.quota.quotas[2].limits[0].readAt, "2026-12-25T09:10:00.000Z");

  for (const [body, args] of [
    [{ action: "run", provider: "codex" }, ["run", "--provider", "codex"]],
    [{ action: "run-ticket", ticket: "feat/02", provider: "codex" }, ["run", "feat/02", "--provider", "codex"]],
    [{ action: "run", provider: "alternate" }, ["run", "--provider", "alternate"]],
  ]) {
    const r = await post({ project: "codex-choice", ...body });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual((await calls("codex-choice")).at(-1).args, args);
  }
});

const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
  );
const unesc = (s) =>
  String(s ?? "").replace(
    /&(?:amp|lt|gt|quot);/g,
    (e) => ({ "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"' })[e],
  );

function providerDialog() {
  const on = {};
  let show;
  const shown = new Promise((resolve) => {
    show = resolve;
  });
  let checkedValue = null;
  let forSpans = [];
  let estimateEls = [];
  const parseDialog = (markup) => {
    const checked = markup.match(/<input type="radio" name="provider" value="([^"]+)" checked>/);
    checkedValue = checked ? checked[1] : null;
    forSpans = [
      ...markup.matchAll(/<span data-for="([^"]+)" data-suggested="([^"]+)">([^<]*)<\/span>/g),
    ].map((m) => ({
      ticket: unesc(m[1]),
      dataset: { suggested: unesc(m[2]) },
      textContent: unesc(m[3]),
    }));
    estimateEls = [
      ...markup.matchAll(
        /<div class="muted estimate-line" data-estimate-for="([^"]+)" data-suggested="([^"]+)"(?: title="([^"]*)")?>([^<]*)<\/div>/g,
      ),
    ].map((m) => ({
      ticket: unesc(m[1]),
      dataset: { estimateFor: unesc(m[1]), suggested: unesc(m[2]) },
      title: m[3] !== undefined ? unesc(m[3]) : "",
      textContent: unesc(m[4]),
      removeAttribute(attr) {
        if (attr === "title") this.title = "";
      },
    }));
  };
  let markup = "";
  const dlg = {
    className: "",
    returnValue: "",
    get innerHTML() {
      return markup;
    },
    set innerHTML(v) {
      markup = v;
      parseDialog(v);
    },
    addEventListener: (k, f) => {
      on[k] = f;
    },
    querySelector: (q) =>
      q === "input[name=provider]:checked" && checkedValue !== null
        ? { value: checkedValue }
        : null,
    querySelectorAll: (q) =>
      q === "[data-for]" ? forSpans : q === "[data-estimate-for]" ? estimateEls : [],
    showModal: show,
    remove() {},
  };
  const document = { createElement: () => dlg, body: { append() {} } };
  return {
    dlg,
    document,
    shown,
    get spans() {
      return forSpans;
    },
    get estimates() {
      return estimateEls;
    },
    choose(val) {
      checkedValue = val;
      on.change?.();
    },
    finish(returnValue) {
      dlg.returnValue = returnValue;
      on.close();
    },
  };
}

// The Run dialog's own code, with the page around it stubbed.
async function openRunDialog({ action, ticket = null, feature = null, list, quotaBody, DateType = Date, limits }) {
  const html = await readFile(INDEX, "utf8");
  const timeSrc = html.match(/const fmtResetTime = [\s\S]*?\n};\n/)[0];
  const estimateSrc = html.match(/const fmtEstimateDuration = [\s\S]*?\nconst hasAnyProviderEstimate = [\s\S]*?\n};\n/)?.[0] ?? "";
  const limitsSrc = html.match(/const limitsOf = .*\n/)[0];
  const src = html.match(
    /const providersOfList = [\s\S]*?\nasync function askProvider\([\s\S]*?\n}\n/,
  )[0];
  const dialog = providerDialog();
  const urls = [];
  const fetchStub = async (url) => {
    urls.push(url);
    if (quotaBody instanceof Error) throw quotaBody;
    return { json: async () => quotaBody };
  };
  const askProvider = new Function("document", "fetch", "esc", "Date", `${timeSrc}\n${estimateSrc}\n${limitsSrc}\n${src}\nreturn askProvider;`)(
    dialog.document,
    fetchStub,
    esc,
    DateType,
  );
  const promise = askProvider({ name: "demo", limits }, action, ticket, list, list.providers, feature);
  await Promise.race([dialog.shown, promise]);
  return {
    ...dialog,
    urls,
    finish(value) {
      dialog.finish(value);
      return promise;
    },
  };
}

test("Run dialog uses shared suggestion order and reason, shows display names and saved Codex figures, and passes provider IDs", async () => {
  const providers = ["claude-code", "antigravity", "codex"];
  const list = {
    listVersion: 8,
    providers,
    features: [{
      slug: "feat",
      tickets: [
        { id: "feat/01", ready: true, state: "ready", provider: "antigravity" },
        { id: "feat/02", ready: true, state: "ready", provider: "codex" },
        { id: "feat/03", ready: true, state: "ready", provider: "antigravity" },
        { id: "feat/04", ready: true, state: "answered", provider: "claude-code" },
        { id: "feat/05", ready: true, state: "paused", provider: "codex" },
      ],
    }],
  };
  const quotaBody = {
    project: "demo",
    reason: null,
    quota: {
      schemaVersion: 1,
      quotas: [
        { provider: "claude-code", limits: [{ label: "5-hour", remaining: 0.65, resetsAt: "2026-12-25T15:00:00.000Z", readAt: "2026-12-25T09:00:00.000Z" }] },
        { provider: "antigravity", limits: [], unknown: "not signed in" },
        {
          provider: "codex",
          limits: [
            { label: "5-hour", remaining: null, resetsAt: "2026-12-25T08:00:00.000Z", readAt: "2026-12-25T07:30:00.000Z", note: "reset since this figure was seen" },
            { label: "7-day", remaining: 0.97, resetsAt: "2027-01-01T08:00:00.000Z", readAt: "2026-12-25T07:30:00.000Z" },
          ],
        },
      ],
      suggestion: {
        providers: ["claude-code"],
        reason: "Suggesting reserve: antigravity: not signed in; Codex is in use by <project-a>.",
      },
    },
  };

  // Single named ticket uses suggestion.providers[0], displays reason above choices, and offers all listed providers.
  const single = await openRunDialog({ action: "run-ticket", ticket: "feat/02", list, quotaBody });
  assert.deepEqual(single.urls, ["/quota?project=demo"]);
  assert.match(single.dlg.innerHTML, /<b>Claude Code<\/b>/);
  assert.match(single.dlg.innerHTML, /<b>Antigravity<\/b>/);
  assert.match(single.dlg.innerHTML, /<b>Codex \(ChatGPT\)<\/b>/);
  assert.match(single.dlg.innerHTML, /5-hour: unknown \(reset since this figure was seen\), resets [^<]+, read [^<]+/);
  assert.match(single.dlg.innerHTML, /7-day: 97% left, resets [^<]+, read [^<]+/);
  assert.match(single.dlg.innerHTML, /<b>Antigravity<\/b> · unknown: see the reason below</, "the reason is not repeated in the quota line");
  const reasonIdx = single.dlg.innerHTML.indexOf("data-suggestion-reason");
  const firstChoiceIdx = single.dlg.innerHTML.indexOf('<input type="radio" name="provider"');
  assert.ok(reasonIdx > 0 && reasonIdx < firstChoiceIdx, "reason appears above the choices");
  assert.match(single.dlg.innerHTML, /Suggesting reserve: antigravity: not signed in; Codex is in use by &lt;project-a&gt;\./);
  assert.match(single.dlg.innerHTML, /value="claude-code" checked> Claude Code \(suggested\)/);
  assert.match(single.dlg.innerHTML, /value="antigravity"> Antigravity<\/label>/);
  assert.match(single.dlg.innerHTML, /value="codex"> Codex \(ChatGPT\)<\/label>/);
  assert.deepEqual(single.spans.map((s) => [s.ticket, s.textContent]), [["feat/02", "Claude Code"]]);
  single.choose("codex");
  assert.deepEqual(single.spans.map((s) => [s.ticket, s.textContent]), [["feat/02", "Codex (ChatGPT)"]]);
  assert.equal(await single.finish("run"), "codex");

  // Batch run uses suggestion cycle for ready tickets and keeps answered/paused tickets on their recorded providers.
  const batchQuota = {
    ...quotaBody,
    quota: {
      ...quotaBody.quota,
      suggestion: { providers: ["codex", "antigravity"] },
    },
  };
  const batch = await openRunDialog({ action: "run", list, quotaBody: batchQuota });
  assert.doesNotMatch(batch.dlg.innerHTML, /data-suggestion-reason/);
  assert.match(batch.dlg.innerHTML, /<b>Antigravity<\/b> · unknown: not signed in</);
  assert.deepEqual(batch.spans.map((s) => [s.ticket, s.textContent]), [
    ["feat/01", "Codex (ChatGPT)"],
    ["feat/02", "Antigravity"],
    ["feat/03", "Codex (ChatGPT)"],
  ]);
  assert.match(batch.dlg.innerHTML, /Resuming after a Question[\s\S]*feat\/04 · Claude Code/);
  assert.match(batch.dlg.innerHTML, /Continuing paused tickets[\s\S]*feat\/05 · Codex \(ChatGPT\)/);
  assert.match(batch.dlg.innerHTML, /value="alternate" checked> alternate \(the suggested split\)/);
  assert.match(batch.dlg.innerHTML, /value="claude-code"> every ticket on Claude Code/);
  assert.match(batch.dlg.innerHTML, /value="antigravity"> every ticket on Antigravity/);
  assert.match(batch.dlg.innerHTML, /value="codex"> every ticket on Codex \(ChatGPT\)/);
  batch.choose("codex");
  assert.deepEqual(batch.spans.map((s) => s.textContent), ["Codex (ChatGPT)", "Codex (ChatGPT)", "Codex (ChatGPT)"]);
  batch.choose("alternate");
  assert.deepEqual(batch.spans.map((s) => s.textContent), ["Codex (ChatGPT)", "Antigravity", "Codex (ChatGPT)"]);
  assert.equal(await batch.finish("run"), "alternate");
});

test("Run dialog shows per-provider estimates, updates them on choice without requests, and keeps resuming/paused estimates fixed", async () => {
  const providers = ["claude-code", "antigravity", "codex"];
  const estClaude = {
    provider: "claude-code",
    model: "opus",
    method: "curve",
    sampleSize: 18,
    durationMin: { low: 14.1, median: 18.0, high: 22.2 },
    outputTokens: { low: 39_100, median: 47_500, high: 56_200 },
    totalTokens: { low: 3_200_000, median: 4_700_000, high: 6_200_000 },
    failureRate: 0,
    reworkRate: 0.38,
    reviewerCorrectionSize: 11.5,
  };
  const estAnti = {
    provider: "antigravity",
    model: "claude-sonnet-5-5-medium",
    method: "curve",
    sampleSize: 12,
    durationMin: { low: 10.4, median: 13.0, high: 16.2 },
    outputTokens: { low: 21_000, median: 26_000, high: 31_000 },
    totalTokens: { low: 1_900_000, median: 2_500_000, high: 3_400_000 },
    failureRate: 0.08,
    reworkRate: 0.25,
    reviewerCorrectionSize: 0,
  };
  const estCodex = {
    provider: "codex",
    model: "gpt-6.2-sol",
    method: "model",
    sampleSize: 6,
    durationMin: { low: 8, median: 10, high: 12 },
    outputTokens: { low: 15_000, median: 17_000, high: 19_000 },
    totalTokens: { low: 2_100_000, median: 2_400_000, high: 2_800_000 },
    failureRate: 0,
    reworkRate: 0.17,
  };
  const list = {
    listVersion: 10,
    providers,
    features: [{
      slug: "feat",
      plan: "ready",
      tickets: [
        {
          id: "feat/01",
          ready: true,
          state: "ready",
          provider: "claude-code",
          estimate: estClaude,
          estimatesByProvider: { "claude-code": estClaude, antigravity: estAnti, codex: estCodex },
        },
        {
          id: "feat/02",
          ready: true,
          state: "ready",
          provider: "antigravity",
          estimate: estAnti,
          estimatesByProvider: { "claude-code": estClaude, antigravity: null, codex: estCodex },
        },
        {
          id: "feat/03",
          ready: true,
          state: "ready",
          provider: "claude-code",
          estimate: null,
          estimatesByProvider: { "claude-code": null, antigravity: null, codex: null },
        },
        {
          id: "feat/04",
          ready: true,
          state: "answered",
          provider: "claude-code",
          estimate: estClaude,
          estimatesByProvider: { "claude-code": estClaude, antigravity: estAnti, codex: estCodex },
        },
        {
          id: "feat/05",
          ready: true,
          state: "paused",
          provider: "codex",
          estimate: null,
          estimatesByProvider: { "claude-code": estClaude, antigravity: null, codex: null },
        },
      ],
    }],
  };
  const quotaBody = {
    project: "demo",
    reason: null,
    quota: {
      schemaVersion: 1,
      quotas: providers.map((provider) => ({ provider, limits: [] })),
      suggestion: { providers: ["claude-code", "antigravity"] },
    },
  };
  const claudeText = "14–22 min · 39–56k out · 3.2–6.2M total · ~38% rework · typically 12 lines when changed";
  const codexText = "8–12 min · 15–19k out · 2.1–2.8M total · ~17% rework";

  // Single ticket: shows suggested provider's estimate + tooltip, updates on choice, makes no extra request
  const single = await openRunDialog({ action: "run-ticket", ticket: "feat/01", list, quotaBody });
  assert.deepEqual(single.urls, ["/quota?project=demo"]);
  assert.deepEqual(single.estimates.map((e) => [e.ticket, e.textContent, e.title]), [[
    "feat/01",
    claudeText,
    "based on 18 runs on claude-code / opus",
  ]]);
  single.choose("antigravity");
  assert.deepEqual(single.estimates.map((e) => [e.ticket, e.textContent, e.title]), [[
    "feat/01",
    "10–16 min · 21–31k out · 1.9–3.4M total · ~25% rework · typically 0 lines when changed · ~8% fail",
    "based on 12 runs on antigravity / claude-sonnet-5-5-medium",
  ]]);
  single.choose("codex");
  assert.deepEqual(single.estimates.map((e) => [e.ticket, e.textContent, e.title]), [[
    "feat/01",
    codexText,
    "based on 6 runs on codex / gpt-6.2-sol",
  ]]);
  single.choose("claude-code");
  assert.deepEqual(single.estimates.map((e) => [e.ticket, e.textContent, e.title]), [[
    "feat/01",
    claudeText,
    "based on 18 runs on claude-code / opus",
  ]]);
  assert.deepEqual(single.urls, ["/quota?project=demo"], "switching provider makes no request");
  await single.finish("cancel");

  // Batch run: "alternate" shows each row's suggested estimate; "every ticket on …" updates all; no line when none has an estimate
  const batch = await openRunDialog({ action: "run", list, quotaBody });
  assert.deepEqual(batch.estimates.map((e) => [e.ticket, e.textContent, e.title]), [
    [
      "feat/01",
      claudeText,
      "based on 18 runs on claude-code / opus",
    ],
    [
      "feat/02",
      "no estimate for Antigravity yet",
      "",
    ],
  ]);
  // feat/03 has null for every provider -> no estimate line
  assert.match(batch.dlg.innerHTML, /<li>feat\/03 · <span data-for="feat\/03"[^>]*>Claude Code<\/span><\/li>/);
  // Resuming and paused tickets show their fixed provider's estimate (or "no estimate" if another provider has one)
  assert.match(
    batch.dlg.innerHTML,
    /Resuming after a Question[\s\S]*<li>feat\/04 · Claude Code<div class="muted estimate-line" title="based on 18 runs on claude-code \/ opus">14–22 min · 39–56k out · 3\.2–6\.2M total · ~38% rework · typically 12 lines when changed<\/div><\/li>/,
  );
  assert.match(
    batch.dlg.innerHTML,
    /Continuing paused tickets[\s\S]*<li>feat\/05 · Codex \(ChatGPT\)<div class="muted estimate-line">no estimate for Codex \(ChatGPT\) yet<\/div><\/li>/,
  );

  // Both choosing tickets use their Codex estimates.
  batch.choose("codex");
  assert.deepEqual(batch.estimates.map((e) => [e.ticket, e.textContent, e.title]), [
    ["feat/01", codexText, "based on 6 runs on codex / gpt-6.2-sol"],
    ["feat/02", codexText, "based on 6 runs on codex / gpt-6.2-sol"],
  ]);

  // Switch back to alternate: each choosing row returns to its suggested provider's estimate
  batch.choose("alternate");
  assert.deepEqual(batch.estimates.map((e) => [e.ticket, e.textContent, e.title]), [
    [
      "feat/01",
      claudeText,
      "based on 18 runs on claude-code / opus",
    ],
    ["feat/02", "no estimate for Antigravity yet", ""],
  ]);
  assert.deepEqual(batch.urls, ["/quota?project=demo"]);
  await batch.finish("cancel");

  // Plan dialog shows no estimate
  const planDlg = await openRunDialog({ action: "plan", feature: "feat", list, quotaBody });
  assert.doesNotMatch(planDlg.dlg.innerHTML, /estimate-line|no estimate for/);
  assert.equal(planDlg.estimates.length, 0);
  await planDlg.finish("cancel");

  // Without estimatesByProvider (older Isengard / missing field), dialog shows no estimate line even if `estimate` exists
  const legacyList = {
    listVersion: 10,
    providers,
    features: [{
      slug: "feat",
      tickets: [{ id: "feat/01", ready: true, state: "ready", provider: "claude-code", estimate: estClaude }],
    }],
  };
  const legacyDlg = await openRunDialog({ action: "run-ticket", ticket: "feat/01", list: legacyList, quotaBody });
  assert.doesNotMatch(legacyDlg.dlg.innerHTML, /estimate-line|no estimate for/);
  assert.equal(legacyDlg.estimates.length, 0);
  await legacyDlg.finish("cancel");
});

test("Single-provider Run confirmation includes plain-text estimates alongside fixer advisory", async () => {
  const estClaude = {
    provider: "claude-code",
    model: "opus",
    method: "curve",
    sampleSize: 18,
    durationMin: { low: 14.1, median: 18.0, high: 22.2 },
    outputTokens: { low: 39_100, median: 47_500, high: 56_200 },
    totalTokens: { low: 3_200_000, median: 4_700_000, high: 6_200_000 },
    failureRate: 0,
    reworkRate: 0.38,
    reviewerCorrectionSize: 1,
  };
  const tickets = [
    {
      id: "feat/04",
      ready: true,
      state: "ready",
      provider: "claude-code",
      estimate: estClaude,
      estimatesByProvider: { "claude-code": estClaude },
    },
    {
      id: "feat/05",
      ready: true,
      state: "ready",
      provider: "claude-code",
      estimate: null,
      estimatesByProvider: { "claude-code": null },
    },
  ];
  const single = await clickAction({
    action: "run-ticket",
    ticket: "feat/04",
    tickets,
    listVersion: 10,
    providers: ["claude-code"],
    quotaBody: singleProviderQuotaBody,
  });
  assert.match(single.confirmations[0], /Estimate: 14–22 min · 39–56k out · 3\.2–6\.2M total · ~38% rework · typically 1 line when changed/);
  assert.match(single.confirmations[0], fixerWarning);

  const batch = await clickAction({
    action: "run",
    tickets,
    listVersion: 10,
    providers: ["claude-code"],
    quotaBody: singleProviderQuotaBody,
  });
  assert.match(batch.confirmations[0], /feat\/04\n  14–22 min · 39–56k out · 3\.2–6\.2M total · ~38% rework · typically 1 line when changed\nfeat\/05/);
  assert.match(batch.confirmations[0], fixerWarning);
});

test("Run dialog preserves older ticket-list behaviour when /quota omits suggestion", async () => {
  const providers = ["claude-code", "antigravity"];
  const list = {
    listVersion: 7,
    providers,
    features: [{
      slug: "feat",
      tickets: [
        { id: "feat/01", ready: true, state: "ready", provider: "antigravity" },
        { id: "feat/02", ready: true, state: "ready", provider: "claude-code" },
      ],
    }],
  };
  const oldQuota = { project: "demo", reason: null, quota: { schemaVersion: 1, quotas: [{ provider: "claude-code", limits: [], unknown: "none yet" }] } };

  const single = await openRunDialog({ action: "run-ticket", ticket: "feat/02", list, quotaBody: oldQuota });
  assert.doesNotMatch(single.dlg.innerHTML, /data-suggestion-reason/);
  assert.doesNotMatch(single.dlg.innerHTML, /had low quota when read/);
  assert.match(single.dlg.innerHTML, /value="antigravity" checked> Antigravity \(suggested\)/);
  assert.deepEqual(single.spans.map((s) => [s.ticket, s.textContent]), [["feat/02", "Antigravity"]]);
  assert.equal(await single.finish("run"), "antigravity");

  const batch = await openRunDialog({ action: "run", list, quotaBody: { project: "demo", quota: null, reason: "too old" } });
  assert.doesNotMatch(batch.dlg.innerHTML, /data-suggestion-reason/);
  assert.match(batch.dlg.innerHTML, /Quotas unknown: too old/);
  assert.deepEqual(batch.spans.map((s) => [s.ticket, s.textContent]), [
    ["feat/01", "Antigravity"],
    ["feat/02", "Claude Code"],
  ]);
  assert.equal(await batch.finish("run"), "alternate");
});

// From the built Isengard's quota --json with a saved Claude Code limit event. Timestamps are fixed.
const fixerQuota = {
  schemaVersion: 1,
  quotas: [
    {
      provider: "claude-code",
      limits: [
        {
          label: "5-hour",
          remaining: 0.08,
          resetsAt: "2026-12-25T10:00:00.000Z",
          readAt: "2026-12-25T09:00:00.000Z",
        },
      ],
      fixerAdvisory: { model: "opus", limit: "5-hour", remainingPercent: 8 },
    },
    {
      provider: "antigravity",
      limits: [],
      unknown: "not signed in: run `isengard login antigravity`",
    },
  ],
  suggestion: { providers: ["claude-code", "antigravity"] },
};
const fixerQuotaBody = { project: "demo", reason: null, quota: fixerQuota };
const mixedRunTickets = [
  { id: "feat/01", ready: false, state: "blocked" },
  { id: "feat/02", ready: true, state: "answered", provider: "antigravity" },
  { id: "feat/03", ready: true, state: "paused", provider: "claude-code" },
  { id: "feat/04", ready: true, state: "ready" },
  { id: "feat/05", ready: true, state: "ready" },
];
const mixedRunList = {
  providers: fixerQuota.suggestion.providers,
  features: [{ tickets: mixedRunTickets }],
};
const fixerWarning =
  /Claude Code's fixer \(opus\) had low quota when read \(5-hour, 8% remaining\)\./;

test("/quota forwards the fixer advisory unchanged", async () => {
  await makeChoiceProject(
    "fixer-quota",
    listWith({ providers: mixedRunList.providers }),
    JSON.stringify(fixerQuota),
  );
  const response = await fetch(`http://127.0.0.1:${port}/quota?project=fixer-quota`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.quota, fixerQuota);
});

test("Run ready tickets shows low fixer quota once in the affected provider row", async () => {
  for (const maxTickets of [3, null]) {
    const dialog = await openRunDialog({
      action: "run",
      list: mixedRunList,
      quotaBody: fixerQuotaBody,
      limits: { maxTickets },
    });
    const rows = [...dialog.dlg.innerHTML.matchAll(/<li><b>[^<]+<\/b>.*?<\/li>/g)].map(
      ([row]) => row,
    );
    assert.equal(rows.length, 2);
    assert.match(rows[0], /^<li><b>Claude Code<\/b>/);
    assert.match(rows[0], fixerWarning);
    assert.match(rows[1], /^<li><b>Antigravity<\/b>/);
    assert.equal(dialog.dlg.innerHTML.match(/had low quota when read/g)?.length, 1);
    assert.equal(await dialog.finish("run"), "alternate");
  }
});

test("Run omits low fixer quota when only continuations are selected", async () => {
  for (const selection of [
    { action: "run", limits: { maxTickets: 2 } },
    { action: "run-ticket", ticket: "feat/02" },
  ]) {
    const dialog = await openRunDialog({
      ...selection,
      list: mixedRunList,
      quotaBody: fixerQuotaBody,
    });
    assert.doesNotMatch(dialog.dlg.innerHTML, /had low quota when read/);
    await dialog.finish("cancel");
  }
});

test("Run applies the session limit in Isengard's ready order across features", async () => {
  const list = {
    ...mixedRunList,
    features: [
      {
        slug: "Zebra",
        tickets: [{ id: "Zebra/01", ready: true, state: "ready" }],
      },
      {
        slug: "alpha",
        tickets: [
          {
            id: "alpha/01",
            ready: true,
            state: "paused",
            provider: "claude-code",
          },
        ],
      },
    ],
  };
  const dialog = await openRunDialog({
    action: "run",
    list,
    quotaBody: fixerQuotaBody,
    limits: { maxTickets: 1 },
  });
  assert.doesNotMatch(dialog.dlg.innerHTML, fixerWarning);
  await dialog.finish("cancel");
});

test("Run escapes fixer advisory values and shows available details", async () => {
  const provider = "provider<test>";
  const list = { ...mixedRunList, providers: [provider, "antigravity"] };
  const quotaBody = {
    quota: {
      quotas: [
        { provider, limits: [], fixerAdvisory: { model: "model<test>", limit: "limit<test>" } },
      ],
    },
  };
  const dialog = await openRunDialog({ action: "run-ticket", ticket: "feat/04", list, quotaBody });
  assert.match(
    dialog.dlg.innerHTML,
    /provider&lt;test&gt;'s fixer \(model&lt;test&gt;\) had low quota when read \(limit&lt;test&gt;\)\./,
  );
  await dialog.finish("cancel");
});

test("Run still offers the provider choice when the quota request fails", async () => {
  const dialog = await openRunDialog({
    action: "run-ticket",
    ticket: "feat/04",
    list: mixedRunList,
    quotaBody: new Error("quota request failed"),
  });
  assert.match(dialog.dlg.innerHTML, /Quotas unknown: Error: quota request failed/);
  assert.doesNotMatch(dialog.dlg.innerHTML, /had low quota when read/);
  assert.equal(await dialog.finish("run"), "claude-code");
});

const planProviders = ["antigravity", "claude-code"];
// From `isengard quota --json` in a project with Claude Code in reserve. The sign-in path is redacted.
const planQuota = {
  schemaVersion: 1,
  quotas: [
    {
      provider: "antigravity",
      limits: [],
      unknown: "not signed in: run `isengard login antigravity`",
    },
    {
      provider: "claude-code",
      limits: [],
      unknown:
        "no Claude Code limit event has been seen yet; one is recorded during any Claude Code run",
    },
  ],
  suggestion: {
    providers: ["claude-code"],
    reason:
      "Suggesting reserve: Antigravity has no sign-in for Isengard (/home/dev/isengard-home/antigravity/.gemini/antigravity-cli/antigravity-oauth-token is missing). Run `isengard login antigravity`.",
  },
};

async function clickAction({
  action = "plan",
  ticket,
  tickets = [],
  features,
  listVersion = 8,
  limits,
  quotaBody,
  deferQuota = false,
  confirmResult = true,
  plan = "ready",
  providers = planProviders,
  version,
  demo = false,
  otherDevice = false,
  session,
  DateType = Date,
} = {}) {
  const html = await readFile(INDEX, "utf8");
  const timeSrc = html.match(/const fmtResetTime = [\s\S]*?\n};\n/)[0];
  const estimateSrc = html.match(/const fmtEstimateDuration = [\s\S]*?\nconst hasAnyProviderEstimate = [\s\S]*?\n};\n/)?.[0] ?? "";
  const src = html.slice(html.indexOf("const ACTION_NEEDS ="), html.indexOf("const ticketsHtml ="));
  const minVersion = src.match(/const PLAN_PROVIDER_NEEDS = "([^"]+)";/)[1];
  const project = {
    name: "demo",
    isengardInstalled: true,
    isengardVersion: version ?? minVersion,
    ...(limits ? { limits } : {}),
    session,
  };
  const feature = demo ? "demo-next" : "feat";
  const list = {
    source: "isengard",
    listVersion,
    providers,
    features: features ?? [{ slug: feature, plan, planPaused: { role: "reviewer" }, tickets }],
  };
  const dialog = providerDialog();
  const requests = [],
    confirmations = [],
    confirmRequests = [],
    draws = [];
  let click, helpers, quotaRequested, resolveQuota;
  const quotaStarted = new Promise((resolve) => {
    quotaRequested = resolve;
  });
  let nextConfirm = confirmResult;
  const globals = {
    Date: DateType,
    document: dialog.document,
    esc,
    demo,
    state: { projects: [project], otherDevice },
    draw() {
      if (!helpers) return;
      draws.push({
        pending: helpers.pendingActions.has(project.name),
        reply: helpers.actionReplies.get(project.name) ?? null,
        actionsMarkup: helpers.actionsHtml(project, list),
      });
    },
    demoProjects: () => [{ name: project.name, demoPlace: "demo", tickets: [] }],
    ticketLists: new Map([[project.name, { data: list }]]),
    keptCount: () => 2,
    addEventListener(type, listener) {
      assert.equal(type, "click");
      click = listener;
    },
    confirm(message) {
      confirmations.push(message);
      confirmRequests.push(requests.map(([url]) => url));
      return typeof nextConfirm === "function" ? nextConfirm(message) : nextConfirm;
    },
    async fetch(url, options) {
      requests.push([url, options]);
      if (url !== "/action") {
        let body = quotaBody;
        if (deferQuota && !resolveQuota) {
          const pending = new Promise((resolve) => {
            resolveQuota = resolve;
          });
          quotaRequested();
          body = await pending;
        }
        if (body instanceof Error) throw body;
        return { ok: true, json: async () => body };
      }
      return { ok: true, json: async () => ({ started: true }) };
    },
  };
  const demoSrc = html.match(/function demoTicketList\([\s\S]*?\n}\n/)[0];
  helpers = new Function(
    ...Object.keys(globals),
    `${timeSrc}\n${estimateSrc}\n${src}\n${demoSrc}\nreturn { pendingActions, actionReplies, actionsHtml, ticketActionsHtml };`,
  )(...Object.values(globals));
  const buttonFor = (act = action, t = ticket) => ({
    dataset: {
      act,
      project: project.name,
      feature: act === "plan" ? feature : undefined,
      ticket: t,
    },
  });
  const promise = click({ target: { closest: () => buttonFor() } });
  await Promise.race(deferQuota ? [quotaStarted, promise] : [dialog.shown, promise]);
  return {
    ...dialog,
    ...helpers,
    project,
    list,
    requests,
    confirmations,
    confirmRequests,
    draws,
    promise,
    resolveQuota(body = quotaBody) {
      assert.ok(resolveQuota, "Expected a pending quota fetch");
      resolveQuota(body);
      return promise;
    },
    clickAgain({ act = action, ticket: nextTicket = ticket, confirmResult: result = true } = {}) {
      nextConfirm = result;
      return click({ target: { closest: () => buttonFor(act, nextTicket) } });
    },
    submit(label) {
      const buttons = [
        ...dialog.dlg.innerHTML.matchAll(/<button value="([^"]+)"[^>]*>([^<]+)<\/button>/g),
      ];
      const button = buttons.find(([, , text]) => text === label);
      assert.ok(button, `Expected a ${label} button`);
      dialog.finish(button[1]);
      return promise;
    },
  };
}

const clickPlan = clickAction;

for (const otherDevice of [false, true]) {
  const device = otherDevice ? "another device" : "the local device";
  test(`Stop now asks before interrupting an agent on ${device}`, async () => {
    const result = await clickAction({
      action: "stop-now",
      otherDevice,
      session: { state: "running" },
      confirmResult: false,
    });
    const prompt =
      "Stop now? This interrupts the agent working now at once. Choose Stop after this ticket to let the agent finish the current ticket.";
    assert.deepEqual(result.confirmations, [prompt]);
    assert.deepEqual(result.requests, []);
    assert.match(
      result.actionsHtml(result.project, result.list),
      /<button data-act="stop-now" data-project="demo">Stop now<\/button>/,
    );

    await result.clickAgain();
    assert.deepEqual(result.confirmations, [prompt, prompt]);
    assert.deepEqual(result.confirmRequests, [[], []]);
    assert.deepEqual(result.requests, [
      ["/action", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ project: "demo", action: "stop-now" }),
      }],
    ]);
  });
}

test("Stop after this ticket sends the stop action without confirmation", async () => {
  const result = await clickAction({ action: "stop", session: { state: "running" } });
  assert.deepEqual(result.confirmations, []);
  assert.deepEqual(result.requests, [
    ["/action", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ project: "demo", action: "stop" }),
    }],
  ]);
});

// Matches `isengard quota --json` in a single-provider project with a saved Claude Code limit event.
const singleProviderQuotaBody = {
  project: "demo",
  reason: null,
  quota: {
    schemaVersion: 1,
    quotas: [fixerQuota.quotas[0]],
    suggestion: { providers: ["claude-code"] },
  },
};

test("Single-provider Run and Run ready tickets warn before POST /action and stay pending while reading quota", async () => {
  const single = await clickAction({
    action: "run-ticket",
    ticket: "feat/04",
    tickets: mixedRunTickets,
    providers: ["claude-code"],
    quotaBody: singleProviderQuotaBody,
    deferQuota: true,
  });
  assert.deepEqual(single.requests, [["/quota?project=demo", undefined]]);
  assert.equal(single.confirmations.length, 0);
  assert.equal(single.pendingActions.has("demo"), true);
  assert.deepEqual(single.actionReplies.get("demo"), { ok: true, text: "Checking quotas…" });
  assert.match(single.draws.at(-1).actionsMarkup, /<button data-act="run"[^>]*disabled/);
  assert.match(
    single.ticketActionsHtml(single.project, mixedRunTickets[3]),
    /<button data-act="run-ticket"[^>]*disabled/,
  );

  // A second click while quota is in flight does not start a second quota fetch.
  await single.clickAgain();
  assert.deepEqual(single.requests, [["/quota?project=demo", undefined]]);

  await single.resolveQuota(singleProviderQuotaBody);
  assert.equal(single.confirmations.length, 1);
  assert.deepEqual(single.confirmRequests, [["/quota?project=demo"]]);
  assert.match(
    single.confirmations[0],
    /^Run feat\/04 in demo\? An agent will start work on it and spend tokens\./,
  );
  assert.match(single.confirmations[0], fixerWarning);
  assert.equal(single.confirmations[0].match(/had low quota when read/g)?.length, 1);
  assert.equal(single.pendingActions.has("demo"), false);
  const [singleUrl, singleOptions] = single.requests.at(-1);
  assert.equal(singleUrl, "/action");
  assert.equal(singleOptions.method, "POST");
  assert.deepEqual(JSON.parse(singleOptions.body), {
    project: "demo",
    action: "run-ticket",
    ticket: "feat/04",
  });

  // Run ready tickets with mixed continuations and multiple new tickets shows one warning.
  for (const maxTickets of [3, null]) {
    const batch = await clickAction({
      action: "run",
      tickets: mixedRunTickets,
      providers: ["claude-code"],
      limits: { maxTickets },
      quotaBody: singleProviderQuotaBody,
    });
    assert.equal(batch.dlg.innerHTML, "");
    assert.equal(batch.confirmations.length, 1);
    assert.deepEqual(batch.confirmRequests, [["/quota?project=demo"]]);
    assert.match(batch.confirmations[0], /^Run the ready tickets in demo\?/);
    assert.match(batch.confirmations[0], fixerWarning);
    assert.equal(batch.confirmations[0].match(/had low quota when read/g)?.length, 1);
    const [batchUrl, batchOptions] = batch.requests.at(-1);
    assert.equal(batchUrl, "/action");
    assert.deepEqual(JSON.parse(batchOptions.body), { project: "demo", action: "run" });
  }
});

test("Cancelling a single-provider Run confirmation sends no action and leaves Run available again", async () => {
  for (const selection of [
    { action: "run-ticket", ticket: "feat/04", expectedBody: { project: "demo", action: "run-ticket", ticket: "feat/04" } },
    { action: "run", expectedBody: { project: "demo", action: "run" } },
  ]) {
    const cancelled = await clickAction({
      action: selection.action,
      ticket: selection.ticket,
      tickets: mixedRunTickets,
      providers: ["claude-code"],
      quotaBody: singleProviderQuotaBody,
      confirmResult: false,
    });
    assert.equal(cancelled.confirmations.length, 1);
    assert.match(cancelled.confirmations[0], fixerWarning);
    assert.deepEqual(cancelled.requests, [["/quota?project=demo", undefined]]);
    assert.equal(cancelled.pendingActions.has("demo"), false);
    assert.equal(cancelled.actionReplies.has("demo"), false);
    assert.doesNotMatch(cancelled.draws.at(-1).actionsMarkup, /<button data-act="run"[^>]*disabled/);
    assert.doesNotMatch(
      cancelled.ticketActionsHtml(cancelled.project, mixedRunTickets[3]),
      /<button data-act="run-ticket"[^>]*disabled/,
    );

    // Accepting on the next click starts the same Run action.
    await cancelled.clickAgain({ confirmResult: true });
    const [url, options] = cancelled.requests.at(-1);
    assert.equal(url, "/action");
    assert.deepEqual(JSON.parse(options.body), selection.expectedBody);
  }
});

test("Single-provider resume-only runs, session-limit cutoffs, non-Run actions and older lists omit fixer warnings", async () => {
  const onlyContinuations = mixedRunTickets.filter((t) => t.state === "answered" || t.state === "paused");
  const crossFeature = [
    { slug: "Zebra", tickets: [{ id: "Zebra/01", ready: true, state: "ready" }] },
    {
      slug: "alpha",
      tickets: [{ id: "alpha/01", ready: true, state: "paused", provider: "claude-code" }],
    },
  ];
  const retryTickets = [{ id: "feat/09", ready: false, state: "branch-kept" }];
  const cases = [
    { action: "run-ticket", ticket: "feat/02", tickets: mixedRunTickets },
    { action: "run-ticket", ticket: "feat/03", tickets: mixedRunTickets },
    { action: "run", tickets: onlyContinuations },
    { action: "run", tickets: mixedRunTickets, limits: { maxTickets: 2 } },
    { action: "run", features: crossFeature, limits: { maxTickets: 1 } },
    { action: "watch", tickets: mixedRunTickets },
    { action: "plan", tickets: mixedRunTickets },
    { action: "merge", ticket: "feat/04", tickets: mixedRunTickets },
    { action: "retry", ticket: "feat/09", tickets: retryTickets },
    { action: "run-ticket", ticket: "feat/04", tickets: mixedRunTickets, listVersion: 2 },
    { action: "run-ticket", ticket: "feat/04", tickets: mixedRunTickets, providers: [] },
  ];
  for (const scenario of cases) {
    const res = await clickAction({
      providers: ["claude-code"],
      quotaBody: singleProviderQuotaBody,
      ...scenario,
    });
    assert.equal(res.confirmations.length, 1, JSON.stringify(scenario));
    assert.doesNotMatch(res.confirmations[0], /had low quota when read/, JSON.stringify(scenario));
    assert.deepEqual(
      res.requests.map(([url]) => url),
      ["/action"],
      JSON.stringify(scenario),
    );
  }
});

test("Single-provider Run stays usable with ordinary confirmation when quota is old, unavailable or unreadable", async () => {
  const reports = [
    {
      project: "demo",
      reason: null,
      quota: {
        schemaVersion: 1,
        quotas: [
          {
            provider: "claude-code",
            limits: [
              {
                label: "5-hour",
                remaining: 0.08,
                resetsAt: "2026-12-25T10:00:00.000Z",
                readAt: "2026-12-25T09:00:00.000Z",
              },
            ],
          },
        ],
      },
    },
    { project: "demo", quota: null, reason: "this Isengard (0.14.0) is too old to report quotas" },
    new Error("quota request failed"),
    { project: "demo", quota: {} },
    {
      project: "demo",
      reason: null,
      quota: {
        schemaVersion: 1,
        quotas: [
          {
            provider: "antigravity",
            limits: [],
            fixerAdvisory: { model: "gemini", limit: "5-hour", remainingPercent: 5 },
          },
        ],
      },
    },
  ];
  for (const quotaBody of reports) {
    const accepted = await clickAction({
      action: "run-ticket",
      ticket: "feat/04",
      tickets: mixedRunTickets,
      providers: ["claude-code"],
      quotaBody,
      confirmResult: true,
    });
    assert.equal(accepted.confirmations.length, 1);
    assert.equal(
      accepted.confirmations[0],
      "Run feat/04 in demo? An agent will start work on it and spend tokens.",
    );
    assert.deepEqual(
      accepted.requests.map(([url]) => url),
      ["/quota?project=demo", "/action"],
    );
    assert.deepEqual(JSON.parse(accepted.requests[1][1].body), {
      project: "demo",
      action: "run-ticket",
      ticket: "feat/04",
    });

    const cancelled = await clickAction({
      action: "run-ticket",
      ticket: "feat/04",
      tickets: mixedRunTickets,
      providers: ["claude-code"],
      quotaBody,
      confirmResult: false,
    });
    assert.deepEqual(cancelled.requests, [["/quota?project=demo", undefined]]);
    assert.equal(cancelled.pendingActions.has("demo"), false);
    assert.equal(cancelled.actionReplies.has("demo"), false);
  }
});

test("Run posts the selected provider even when its fixer quota is low", async () => {
  const quotaBody = {
    ...fixerQuotaBody,
    quota: { ...fixerQuota, suggestion: { providers: ["antigravity", "claude-code"] } },
  };
  const dialog = await clickAction({
    action: "run-ticket",
    ticket: "feat/04",
    tickets: mixedRunTickets,
    quotaBody,
  });
  assert.deepEqual(dialog.requests, [["/quota?project=demo", undefined]]);
  assert.match(dialog.dlg.innerHTML, fixerWarning);
  assert.match(dialog.dlg.innerHTML, /value="antigravity" checked> Antigravity \(suggested\)/);
  assert.match(dialog.dlg.innerHTML, /value="claude-code"> Claude Code<\/label>/);
  dialog.choose("claude-code");
  await dialog.submit("Run");
  const [url, options] = dialog.requests.at(-1);
  assert.equal(url, "/action");
  assert.equal(options.method, "POST");
  assert.deepEqual(JSON.parse(options.body), {
    project: "demo",
    action: "run-ticket",
    ticket: "feat/04",
    provider: "claude-code",
  });
});

test("Plan and Watch omit fixer advisories", async () => {
  const plan = await clickPlan({ quotaBody: fixerQuotaBody });
  assert.match(plan.dlg.innerHTML, /<b>Claude Code<\/b>/);
  assert.doesNotMatch(plan.dlg.innerHTML, /had low quota when read/);
  await plan.submit("Cancel");

  const watch = await clickAction({
    action: "watch",
    tickets: mixedRunTickets,
    quotaBody: fixerQuotaBody,
  });
  assert.equal(watch.confirmations.length, 1);
  assert.doesNotMatch(watch.confirmations[0], /had low quota when read/);
  assert.deepEqual(
    watch.requests.map(([url]) => url),
    ["/action"],
  );
});

async function checkDialogQuota(quotaBody, check, DateType) {
  const run = await openRunDialog({
    action: "run",
    list: { providers: planProviders, features: [] },
    quotaBody,
    DateType,
  });
  check(run.dlg.innerHTML);
  await run.finish("cancel");

  const plan = await clickPlan({ quotaBody, DateType });
  check(plan.dlg.innerHTML);
  await plan.submit("Cancel");
}

test("Run and Plan show quota times on the local calendar", async (t) => {
  const previousZone = process.env.TZ;
  process.env.TZ = "Asia/Kolkata";
  t.after(() => {
    if (previousZone === undefined) delete process.env.TZ;
    else process.env.TZ = previousZone;
  });
  class FixedDate extends Date {
    constructor(value = "2026-12-27T23:00:00.000Z") {
      super(value);
    }
  }
  const quotaBody = {
    quota: {
      schemaVersion: 1,
      quotas: [
        {
          provider: "codex",
          limits: [
            {
              label: "5-hour",
              remaining: 0.65,
              resetsAt: "2026-12-27T23:52:36.000Z",
              readAt: "2026-12-27T22:07:00.000Z",
            },
            {
              label: "7-day",
              remaining: 0.97,
              resetsAt: "2026-12-28T22:35:00.000Z",
              readAt: "2026-12-27T15:07:00.000Z",
            },
          ],
        },
        {
          provider: "claude-code",
          limits: [],
          unknown: "quota unavailable",
          lastSeenAt: "2026-12-27T22:05:00.000Z",
        },
        {
          provider: "antigravity",
          limits: [],
          unknown: "quota unavailable",
          lastSeenAt: "2026-12-27T16:05:00.000Z",
        },
      ],
    },
  };
  await checkDialogQuota(
    quotaBody,
    (markup) => {
      assert.match(markup, /5-hour: 65% left, resets 05:22, read 03:37</);
      assert.match(
        markup,
        /7-day: 97% left, resets 2026-12-29 04:05, read 2026-12-27 20:37</,
      );
      assert.match(
        markup,
        /Claude Code<\/b> · unknown: quota unavailable \(last seen 03:35\)<\/li>/,
      );
      assert.match(
        markup,
        /Antigravity<\/b> · unknown: quota unavailable \(last seen 2026-12-27 21:35\)<\/li>/,
      );
    },
    FixedDate,
  );
});

test("Run and Plan handle missing and unreadable quota times", async () => {
  const quotaBody = {
    quota: {
      schemaVersion: 1,
      quotas: [
        {
          provider: "codex",
          limits: [
            { label: "5-hour", remaining: 0.65, resetsAt: null, readAt: null },
            {
              label: "7-day",
              remaining: 0.97,
              resetsAt: "bad date",
              readAt: "bad date",
            },
          ],
        },
        { provider: "claude-code", limits: [], unknown: "quota unavailable" },
        {
          provider: "antigravity",
          limits: [],
          unknown: "quota unavailable",
          lastSeenAt: "bad date",
        },
      ],
    },
  };
  await checkDialogQuota(quotaBody, (markup) => {
    assert.match(markup, /5-hour: 65% left, reset unknown<br>/);
    assert.match(markup, /7-day: 97% left, reset unknown<\/li>/);
    assert.match(markup, /Claude Code<\/b> · unknown: quota unavailable<\/li>/);
    assert.match(markup, /Antigravity<\/b> · unknown: quota unavailable<\/li>/);
    assert.doesNotMatch(markup, /Invalid Date|, read|last seen/);
  });
});

test("Plan opens with Isengard's suggestion and sends the chosen provider", async () => {
  const dialog = await clickPlan({
    quotaBody: { project: "demo", quota: planQuota, reason: null },
  });
  assert.deepEqual(dialog.requests, [["/quota?project=demo", undefined]]);
  assert.deepEqual(dialog.confirmations, []);
  assert.match(dialog.dlg.innerHTML, /<h3>Plan feat in demo<\/h3>/);
  assert.match(dialog.dlg.innerHTML, /<b>Antigravity<\/b> · unknown: not signed in/);
  assert.match(dialog.dlg.innerHTML, /<b>Claude Code<\/b> · unknown: no Claude Code limit event/);
  assert.match(
    dialog.dlg.innerHTML,
    /<p data-suggestion-reason>Suggesting reserve: Antigravity has no sign-in/,
  );
  assert.match(dialog.dlg.innerHTML, /value="claude-code" checked> Claude Code \(suggested\)/);
  assert.match(dialog.dlg.innerHTML, /value="antigravity"> Antigravity<\/label>/);
  dialog.choose("antigravity");
  await dialog.submit("Plan");
  const [url, options] = dialog.requests.at(-1);
  assert.equal(url, "/action");
  assert.equal(options.method, "POST");
  assert.deepEqual(JSON.parse(options.body), {
    project: "demo",
    action: "plan",
    feature: "feat",
    provider: "antigravity",
  });
});

test("Plan selects alternate when quotas or the suggestion are missing", async () => {
  for (const [quotaBody, unknown] of [
    [
      {
        quota: {
          schemaVersion: planQuota.schemaVersion,
          quotas: planQuota.quotas,
        },
      },
      null,
    ],
    [{ quota: null, reason: "too old" }, /Quotas unknown: too old/],
    [new Error("quota request failed"), /Quotas unknown: Error: quota request failed/],
  ]) {
    const dialog = await clickPlan({ quotaBody });
    if (unknown) assert.match(dialog.dlg.innerHTML, unknown);
    assert.doesNotMatch(dialog.dlg.innerHTML, /data-suggestion-reason/);
    assert.match(dialog.dlg.innerHTML, /value="alternate" checked> suggested by Isengard<\/label>/);
    assert.match(dialog.dlg.innerHTML, /value="antigravity"> Antigravity<\/label>/);
    assert.match(dialog.dlg.innerHTML, /value="claude-code"> Claude Code<\/label>/);
    await dialog.submit("Plan");
    const [url, options] = dialog.requests.at(-1);
    assert.equal(url, "/action");
    assert.deepEqual(JSON.parse(options.body), {
      project: "demo",
      action: "plan",
      feature: "feat",
      provider: "alternate",
    });
  }
});

test("Cancelling the Plan dialog sends no action", async () => {
  const dialog = await clickPlan({
    quotaBody: { project: "demo", quota: planQuota, reason: null },
  });
  assert.ok(dialog.dlg.innerHTML);
  await dialog.submit("Cancel");
  assert.deepEqual(dialog.requests, [["/quota?project=demo", undefined]]);
});

test("Plan confirms with no provider for paused and answered plans, one provider or older Isengard", async () => {
  for (const [options, confirmation] of [
    [{ plan: "paused" }, /^Continue planning feat in demo from reviewer\?/],
    [{ plan: "answered" }, /^Plan feat in demo\?/],
    [{ providers: ["claude-code"] }, /^Plan feat in demo\?/],
    [{ version: "0.23.1" }, /^Plan feat in demo\?/],
  ]) {
    const dialog = await clickPlan(options);
    assert.equal(dialog.dlg.innerHTML, "");
    assert.equal(dialog.confirmations.length, 1);
    assert.match(dialog.confirmations[0], confirmation);
    assert.equal(dialog.requests.length, 1);
    const [url, request] = dialog.requests[0];
    assert.equal(url, "/action");
    assert.deepEqual(JSON.parse(request.body), {
      project: "demo",
      action: "plan",
      feature: "feat",
    });
  }
});

test("Demo Plan uses its sample quotas and starts nothing", async () => {
  const dialog = await clickPlan({ demo: true });
  assert.match(dialog.dlg.innerHTML, /<h3>Plan demo-next in demo<\/h3>/);
  assert.match(dialog.dlg.innerHTML, /5-hour window: 18% left/);
  await dialog.submit("Plan");
  assert.deepEqual(dialog.requests, []);
});

const notes = async (name) => (await readFile(join(projects, name, "notes.jsonl"), "utf8").catch(() => "")).split("\n").filter(Boolean).map((l) => JSON.parse(l));
const fixes = async (name) => (await calls(name)).filter((c) => c.args[0] === "fix");
const exists = (path) => readFile(path).then(() => true, () => false);

test("fix without a note runs `fix <ticket>` detached, with no note file", async () => {
  const r = await post({ project: "fixing", action: "fix", ticket: "feat/02" });
  assert.equal(r.status, 200);
  assert.match(r.body.log, /-fix\.log$/);
  assert.deepEqual((await fixes("fixing")).at(-1).args, ["fix", "feat/02"]);
  for (const note of ["", "  \n\t "]) {
    const before = (await fixes("fixing")).length;
    assert.equal((await post({ project: "fixing", action: "fix", ticket: "feat/02", note })).status, 200);
    assert.deepEqual((await fixes("fixing")).slice(before).map((c) => c.args), [["fix", "feat/02"]]);
  }
  assert.equal((await notes("fixing")).length, 0);
});

test("a fix's note goes to a mode-0600 file in a private folder, never to --note, and the folder is removed", async () => {
  const note = "Rename the helper, with \"quotes\" and a second line\nsecret wording";
  const r = await post({ project: "fixing", action: "fix", ticket: "feat/02", note });
  assert.equal(r.status, 200);
  const call = (await fixes("fixing")).at(-1);
  assert.equal(call.args[0], "fix");
  assert.equal(call.args[2], "--note-file");
  assert.equal(call.args.length, 4);
  assert.ok(!call.args.includes("--note"));
  assert.ok(!JSON.stringify(call.args).includes("secret wording"));
  const seen = (await notes("fixing")).at(-1);
  assert.equal(seen.file, call.args[3]);
  assert.equal(seen.content, note);
  assert.equal(seen.mode, 0o600);
  assert.equal(seen.dirMode, 0o700);
  assert.equal(await exists(seen.file), false, "the file is gone once the process ended");
  assert.equal(await exists(join(seen.file, "..")), false);
  assert.ok(!(await readFile(join(projects, "fixing", r.body.log), "utf8")).includes("secret wording"));
});

test("a refused fix comes back, and its note file is removed", async () => {
  const r = await post({ project: "fixing", action: "fix", ticket: "feat/14", note: "my note" });
  assert.equal(r.status, 409);
  assert.match(r.body.error, /Nothing to fix\.$/);
  const seen = (await notes("fixing")).at(-1);
  assert.equal(await exists(seen.file), false);
});

test("a fix that goes on in the background loses its note file once the start was answered", async () => {
  const r = await post({ project: "fixing", action: "fix", ticket: "feat/16", note: "stays private" });
  assert.equal(r.status, 200);
  assert.equal(r.body.started, true);
  const seen = (await notes("fixing")).at(-1);
  assert.equal(seen.content, "stays private");
  assert.equal(await exists(seen.file), false);
});

test("fix refuses an unknown project, a bad ticket and a bad note, and runs nothing", async () => {
  const before = (await fixes("fixing")).length;
  assert.equal((await post({ project: "nope", action: "fix", ticket: "feat/02" })).status, 404);
  for (const body of [{}, { ticket: "feat/plan" }, { ticket: "--note=x" }, { ticket: "feat/02", note: 5 }, { ticket: "feat/02", note: { a: 1 } }, { ticket: "../x/01" }]) {
    assert.equal((await post({ project: "fixing", action: "fix", ...body })).status, 400, JSON.stringify(body));
  }
  assert.equal((await post({ project: "fixing", action: "merge", ticket: "feat/02", note: "x" })).status, 400);
  const long = await post({ project: "fixing", action: "fix", ticket: "feat/02", note: "x".repeat(100001) });
  assert.equal(long.status, 400);
  assert.match(long.body.error, /too long/);
  assert.equal((await fixes("fixing")).length, before);
});

test("fix needs Isengard 0.17.0, and says so", async () => {
  const r = await post({ project: "sixteen", action: "fix", ticket: "feat/02", note: "x" });
  assert.equal(r.status, 409);
  assert.equal(r.body.needs, "0.17.0");
  assert.equal((await calls("sixteen")).length, 0);
});

test("fix passes the own-page check", async () => {
  const r = await post({ project: "fixing", action: "fix", ticket: "feat/02" }, { origin: "http://evil.example" });
  assert.equal(r.status, 403);
});

// ---- Antigravity's model switches, in the form `isengard quota --json` gives them ----
const switchReason = "antigravity's Claude and GPT models: Weekly Limit Remaining is at 3% (minimum 10%), resets 2027-01-01 19:21";
const switchOf = (role, from) => ({ role, from, to: "gemini-4-neon-high", reason: switchReason });
const allSwitches = [
  switchOf("implementer", "claude-sonnet-5-5-medium"),
  switchOf("reviewer", "claude-sonnet-5-5-medium"),
  switchOf("planner", "claude-opus-5-5-medium"),
  switchOf("merger", "claude-opus-5-5-medium"),
  switchOf("fixer", "claude-opus-5-5-medium"),
];
const agyQuotaBody = (switches, antigravity = {}) => ({
  project: "demo",
  reason: null,
  quota: {
    schemaVersion: 1,
    quotas: [
      { provider: "claude-code", limits: [] },
      { provider: "antigravity", limits: [], ...antigravity, ...(switches ? { switches } : {}) },
    ],
    suggestion: { providers: ["antigravity"] },
  },
});
const switchedRoles = (text) => [...text.matchAll(/The (\S+) would run on gemini-4-neon-high instead of (\S+): antigravity's Claude/g)].map(([, role, from]) => `${role} ${from}`);
const PLAN_ROLES = ["reviewer claude-sonnet-5-5-medium", "planner claude-opus-5-5-medium"];
const RUN_ROLES = ["implementer claude-sonnet-5-5-medium", "reviewer claude-sonnet-5-5-medium"];
const agyTickets = [
  { id: "feat/01", ready: true, state: "ready", provider: "antigravity" },
  { id: "feat/02", ready: true, state: "paused", provider: "antigravity" },
  { id: "feat/03", ready: true, state: "answered", provider: "claude-code" },
];

test("/quota passes switches on, and an Isengard that omits them gives no error", async () => {
  for (const [name, switches] of [["switches-new", allSwitches], ["switches-old", undefined]]) {
    const { quota } = agyQuotaBody(switches);
    await makeChoiceProject(name, listWith({ providers: planProviders }), JSON.stringify(quota));
    const response = await fetch(`http://127.0.0.1:${port}/quota?project=${name}`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.reason, null);
    assert.deepEqual(body.quota, quota);
  }
});

test("The Run and Plan dialogs show the switches of the roles they start, also when the quota is unknown", async () => {
  for (const antigravity of [{}, { unknown: "agy usage timed out" }]) {
    const quotaBody = agyQuotaBody(allSwitches, antigravity);
    for (const [options, expected] of [
      [{ action: "plan" }, PLAN_ROLES],
      [{ action: "run", tickets: agyTickets }, RUN_ROLES],
      [{ action: "run-ticket", ticket: "feat/01", tickets: agyTickets }, RUN_ROLES],
    ]) {
      const dialog = await clickAction({ ...options, quotaBody });
      assert.deepEqual(switchedRoles(dialog.dlg.innerHTML), expected);
      assert.match(dialog.dlg.innerHTML, /resets 2027-01-01 19:21/);
      assert.deepEqual(dialog.requests.map(([url]) => url), ["/quota?project=demo"]);
      await dialog.submit("Cancel");
    }
  }
});

test("The dialogs escape switches, skip malformed ones and look the same without any", async () => {
  const shown = async (switches) => {
    const dialog = await clickAction({ quotaBody: agyQuotaBody(switches) });
    await dialog.submit("Cancel");
    return dialog.dlg.innerHTML;
  };
  const plain = await shown(undefined);
  assert.doesNotMatch(plain, /would run on/);
  for (const none of [[], "planner", [null, { role: "planner" }], [switchOf("fixer", "x")]]) assert.equal(await shown(none), plain);
  const hostile = await shown([{ ...switchOf("planner", "<i>m</i>"), reason: "<b>low</b>" }]);
  assert.match(hostile, /instead of &lt;i&gt;m&lt;\/i&gt;: &lt;b&gt;low&lt;\/b&gt;/);
});

test("Confirmations on Antigravity name the switches before anything starts", async () => {
  const planRun = (fields) => [{ slug: "feat", tickets: [], planPaused: { role: "reviewer" }, ...fields }];
  const ranOn = (provider) => ({ pause: null, runs: [{ provider: "claude-code" }, { provider }] });
  for (const [options, expected] of [
    [{ action: "plan", providers: ["antigravity"] }, PLAN_ROLES],
    [{ action: "run", providers: ["antigravity"], tickets: agyTickets }, RUN_ROLES],
    [{ action: "run-ticket", ticket: "feat/02", providers: ["antigravity"], tickets: agyTickets }, RUN_ROLES],
    [{ action: "run-ticket", ticket: "feat/02", tickets: agyTickets }, RUN_ROLES],
    [{ action: "run", tickets: agyTickets.slice(1) }, RUN_ROLES],
    [{ action: "plan", features: planRun({ plan: "paused", planRun: { pause: { provider: "antigravity" }, runs: [] } }) }, PLAN_ROLES],
    [{ action: "plan", features: planRun({ plan: "answered", planRun: ranOn("antigravity") }) }, PLAN_ROLES],
    // A provider no longer listed: Isengard goes on with the primary, Antigravity here.
    [{ action: "plan", features: planRun({ plan: "answered", planRun: ranOn("codex") }) }, PLAN_ROLES],
  ]) {
    const label = JSON.stringify(options);
    const res = await clickAction({ ...options, quotaBody: agyQuotaBody(allSwitches), confirmResult: false });
    assert.equal(res.confirmations.length, 1, label);
    assert.deepEqual(switchedRoles(res.confirmations[0]), expected, label);
    assert.deepEqual(res.requests.map(([url]) => url), ["/quota?project=demo"], label);
    assert.equal(res.pendingActions.has("demo"), false);

    const older = await clickAction({ ...options, quotaBody: agyQuotaBody(undefined) });
    assert.deepEqual(older.confirmations, [res.confirmations[0].split("\n\nThe ")[0]], label);
    assert.equal(older.requests.at(-1)[0], "/action", label);
  }
});

test("Confirmations that start nothing on Antigravity ask for no quota", async () => {
  const claudePlan = [{ slug: "feat", plan: "answered", tickets: [], planRun: { pause: null, runs: [{ provider: "claude-code" }] } }];
  for (const options of [
    { action: "run-ticket", ticket: "feat/03", tickets: agyTickets },
    { action: "run", tickets: agyTickets.slice(1).reverse(), limits: { maxTickets: 1 } },
    { action: "plan", features: claudePlan },
    { action: "plan", providers: ["claude-code"] },
    { action: "watch", providers: ["antigravity"], tickets: agyTickets },
    { action: "merge", ticket: "feat/01", providers: ["antigravity"], tickets: agyTickets },
  ]) {
    const res = await clickAction({ ...options, quotaBody: agyQuotaBody(allSwitches) });
    assert.doesNotMatch(res.confirmations[0], /would run on/, JSON.stringify(options));
    assert.deepEqual(res.requests.map(([url]) => url), ["/action"], JSON.stringify(options));
  }
});

test("An Antigravity confirmation still asks when the quota can't be read", async () => {
  for (const quotaBody of [new Error("offline"), { project: "demo", quota: null, reason: "too old" }]) {
    const res = await clickAction({ action: "plan", providers: ["antigravity"], quotaBody });
    assert.deepEqual(res.confirmations.map((c) => c.split("?")[0]), ["Plan feat in demo"]);
    assert.equal(res.requests.at(-1)[0], "/action");
  }
});
