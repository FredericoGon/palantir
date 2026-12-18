import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtemp, mkdir, writeFile, cp, rm, chmod, symlink, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SERVER = fileURLToPath(new URL("../server.mjs", import.meta.url));
const INDEX = fileURLToPath(new URL("../index.html", import.meta.url));
const CHECK_ROOT = fileURLToPath(new URL("./fixtures/check/projects/", import.meta.url));
const OLD_ROOT = fileURLToPath(new URL("./fixtures/paused/projects/", import.meta.url));

const SECRET_OUTPUT = "CHECK_SECRET_OUTPUT_DO_NOT_LEAK";
const SECRET_FAILURE = "FAIL test/widget.test.mjs";

let tmp, projects, port, child;

const spare = () => new Promise((resolve, reject) => {
  const s = createServer();
  s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
  s.on("error", reject);
});

async function makeProject(name, root, fixture, { version = "0.15.0" } = {}) {
  const dir = join(projects, name);
  await cp(join(root, fixture), dir, { recursive: true });
  const pkg = join(dir, "node_modules", "@fredericogon", "isengard");
  await mkdir(join(pkg, "dist"), { recursive: true });
  await mkdir(join(dir, "node_modules", ".bin"), { recursive: true });
  await writeFile(join(pkg, "package.json"), JSON.stringify({ name: "@fredericogon/isengard", version }));
  const cli = join(pkg, "dist", "cli.js");
  const ticketsPath = join(root, fixture, "tickets.json");
  await writeFile(cli, `#!/usr/bin/env node
const fs = require("fs");
if (process.argv.slice(2).join(" ") !== "tickets --json") { console.error("unexpected args"); process.exit(2); }
process.stdout.write(fs.readFileSync(${JSON.stringify(ticketsPath)}, "utf8"));
`);
  await symlink("../@fredericogon/isengard/dist/cli.js", join(dir, "node_modules", ".bin", "isengard"));
  await chmod(cli, 0o755);
  return dir;
}

const getText = async (path) => (await fetch(`http://127.0.0.1:${port}${path}`)).text();
const get = async (path) => JSON.parse(await getText(path));
const byId = (list) => Object.fromEntries(list.map((t) => [t.id, t]));

before(async () => {
  tmp = await mkdtemp(join(tmpdir(), "palantir-check-"));
  projects = join(tmp, "projects");
  await mkdir(projects);
  await makeProject("demo-check", CHECK_ROOT, "demo-check", { version: "0.15.0" });
  await makeProject("demo-no-check", CHECK_ROOT, "demo-no-check", { version: "0.15.0" });
  await makeProject("older-isengard", OLD_ROOT, "demo-paused", { version: "0.14.0" });

  // A ticket whose earlier record had a check, followed by a later `merged` record without a check
  const mergedDir = join(projects, "merged-after-check");
  await cp(join(CHECK_ROOT, "demo-check"), mergedDir, { recursive: true });
  const existing = await readFile(join(mergedDir, ".isengard", "runs.jsonl"), "utf8");
  const mergedRecord = {
    schemaVersion: 9,
    kind: "ticket",
    session: "merge-session-1",
    project: "merged-after-check",
    ticket: "demo/01",
    ticketPath: ".scratch/demo/issues/01-check-passed.md",
    branch: "sandcastle/demo/01-check-passed",
    startedAt: "2026-12-18T02:00:00.000Z",
    ticketBlob: null,
    startedBy: "merge",
    endedAt: "2026-12-18T02:00:05.000Z",
    outcome: "merged",
    pullRequest: "https://example.test/demo-check/pull/1",
  };
  await writeFile(join(mergedDir, ".isengard", "runs.jsonl"), `${existing}${JSON.stringify(mergedRecord)}\n`);

  port = await spare();
  child = spawn(process.execPath, [SERVER], {
    env: {
      ...process.env,
      PORT: String(port),
      PROJECTS_DIR: projects,
      PALANTIR_CONFIG: join(tmp, "none.json"),
      ISENGARD_HOME: join(tmp, "no-home"),
    },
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

test("/state and /tickets expose check.outcome and check-failed pullRequest, never check attempts or output", async () => {
  // Confirm the real fixture on disk actually contains failing check output before testing it does not leak.
  const rawRecords = await readFile(join(CHECK_ROOT, "demo-check", ".isengard", "runs.jsonl"), "utf8");
  assert.match(rawRecords, new RegExp(SECRET_OUTPUT));
  assert.match(rawRecords, new RegExp(SECRET_FAILURE));

  const stateText = await getText("/state");
  assert.doesNotMatch(stateText, new RegExp(SECRET_OUTPUT), "check command output must never appear in /state");
  assert.doesNotMatch(stateText, new RegExp(SECRET_FAILURE), "check command output must never appear in /state");

  const s = JSON.parse(stateText);
  const t = byId(s.projects.find((p) => p.name === "demo-check").tickets);

  assert.equal(t["demo/01"].outcome, "done");
  assert.equal(t["demo/01"].check, "passed");
  assert.equal(t["demo/01"].pullRequest, "https://example.test/demo-check/pull/1");

  assert.equal(t["demo/02"].outcome, "done");
  assert.equal(t["demo/02"].check, "fixed");
  assert.equal(t["demo/02"].pullRequest, "https://example.test/demo-check/pull/2");

  assert.equal(t["demo/03"].outcome, "check-failed");
  assert.equal(t["demo/03"].check, "failed");
  assert.equal(t["demo/03"].pullRequest, "https://example.test/demo-check/pull/3");

  // Ticket carries only the check outcome string, never an object with attempts/commands/output
  for (const id of ["demo/01", "demo/02", "demo/03"]) {
    assert.equal(typeof t[id].check, "string");
  }

  // Latest ticket record without a check clears check back to null
  const merged = byId(s.projects.find((p) => p.name === "merged-after-check").tickets);
  assert.equal(merged["demo/01"].outcome, "merged");
  assert.equal(merged["demo/01"].check, null);

  const ticketsText = await getText("/tickets?project=demo-check");
  assert.doesNotMatch(ticketsText, new RegExp(SECRET_OUTPUT), "check command output must never appear in /tickets");
  assert.doesNotMatch(ticketsText, new RegExp(SECRET_FAILURE), "check command output must never appear in /tickets");

  const r = JSON.parse(ticketsText);
  assert.equal(r.listVersion, 5);
  const listed = byId(r.features.flatMap((f) => f.tickets));
  assert.equal(listed["demo/03"].state, "check-failed");
  assert.equal(listed["demo/03"].ready, false);
  assert.equal(listed["demo/03"].pullRequest, "https://example.test/demo-check/pull/3");
  assert.equal(listed["demo/03"].record.check, "failed");
  assert.equal(listed["demo/01"].pullRequest, null);
  assert.equal(listed["demo/01"].record.check, "passed");
  assert.equal(listed["demo/02"].record.check, "fixed");
});

test("records without check and projects on an older Isengard have check: null", async () => {
  const s = await get("/state");
  const noCheck = s.projects.find((p) => p.name === "demo-no-check");
  assert.equal(noCheck.tickets.length, 1);
  assert.equal(noCheck.tickets[0].outcome, "done");
  assert.equal(noCheck.tickets[0].check, null);

  const older = s.projects.find((p) => p.name === "older-isengard");
  assert.ok(older.tickets.length > 0);
  for (const t of older.tickets) assert.equal(t.check, null);

  const r = await get("/tickets?project=older-isengard");
  for (const t of r.features.flatMap((f) => f.tickets)) {
    assert.equal(t.pullRequest, null);
    if (t.record) assert.equal(t.record.check, null);
  }
});

async function loadPageHelpers() {
  const html = await readFile(INDEX, "utf8");
  const escSrc = html.match(/const esc = .*\n/)[0];
  const helpersSrc = html.match(/const fmtNum = [\s\S]*?\nconst ticketCard = [\s\S]*?\n};\n/)[0];
  const stateAndPlanSrc = html.match(/const STATE_WORDS = [\s\S]*?\nconst listedTicketHtml = [\s\S]*?\n};\n/)[0];
  const actionsSrc = html.match(/const ACTION_NEEDS = [\s\S]*?\nconst limitsOf = .*\n/)[0];
  const demoSrc = html.match(/function demoTickets\(feat\) \{[\s\S]*?\n}\n/)[0];
  const demoListSrc = html.match(/function demoTicketList\(p\) \{[\s\S]*?\n}\n/)[0];

  const fn = new Function(
    "addEventListener", "ago", "pullHtml",
    `${escSrc}\n${helpersSrc}\n${stateAndPlanSrc}\n${actionsSrc}\n${demoSrc}\n${demoListSrc}\nreturn {
      outcomeWord, checkMarkerHtml, ticketCard, STATE_WORDS, STATE_CHIP,
      listedTicketHtml, demoTickets, demoTicketList
    };`,
  );
  return {
    html,
    ...fn(() => {}, () => "1m ago", () => ""),
  };
}

test("check-failed has its own chip distinct from failed, paused and awaiting review, and links its draft pull request", async () => {
  const { html, STATE_WORDS, STATE_CHIP, listedTicketHtml, ticketCard } = await loadPageHelpers();

  assert.match(html, /--check-fail:\s*#/);
  assert.match(html, /\.c-check-failed\s*\{\s*background:\s*var\(--check-fail\)/);

  assert.equal(STATE_WORDS["check-failed"], "check failed");
  assert.equal(STATE_CHIP["check-failed"], "check-failed");
  assert.notEqual(STATE_CHIP["check-failed"], STATE_CHIP.skipped);
  assert.notEqual(STATE_CHIP["check-failed"], STATE_CHIP.paused);
  assert.notEqual(STATE_CHIP["check-failed"], STATE_CHIP["awaiting-review"]);

  const r = await get("/tickets?project=demo-check");
  const listed = byId(r.features.flatMap((f) => f.tickets));
  const p = { name: "demo-check", isengardInstalled: true, isengardVersion: "0.15.0" };

  // Listed check-failed ticket (with real record)
  const failedHtml = listedTicketHtml(p, listed["demo/03"]);
  assert.match(failedHtml, /<span class="chip c-check-failed">check failed<\/span>/);
  assert.equal((failedHtml.match(/class="chip c-check-failed"/g) ?? []).length, 1, "should not duplicate check-failed chip");
  assert.match(failedHtml, /href="https:\/\/example\.test\/demo-check\/pull\/3"/);
  assert.equal((failedHtml.match(/href="https:\/\/example\.test\/demo-check\/pull\/3"/g) ?? []).length, 1, "should not duplicate draft pull request link");
  assert.match(failedHtml, /class="check-mark ck-failed"/);
  assert.doesNotMatch(failedHtml, new RegExp(SECRET_OUTPUT));
  assert.doesNotMatch(failedHtml, new RegExp(SECRET_FAILURE));

  // Listed check-failed ticket without a local record still links t.pullRequest
  const noRecHtml = listedTicketHtml(p, { ...listed["demo/03"], record: null });
  assert.match(noRecHtml, /<span class="chip c-check-failed">check failed<\/span>/);
  assert.match(noRecHtml, /href="https:\/\/example\.test\/demo-check\/pull\/3"/);

  // Standalone ticketCard (e.g. records-only view) shows the check-failed chip, marker and draft PR link
  const standaloneHtml = ticketCard(p, listed["demo/03"].record);
  assert.match(standaloneHtml, /<span class="chip c-check-failed">check failed<\/span>/);
  assert.match(standaloneHtml, /href="https:\/\/example\.test\/demo-check\/pull\/3"/);
  assert.match(standaloneHtml, /class="check-mark ck-failed"/);
});

test("finished tickets with check show passed, fixed or failed markers; tickets without check show no marker", async () => {
  const { listedTicketHtml, ticketCard } = await loadPageHelpers();
  const r = await get("/tickets?project=demo-check");
  const listed = byId(r.features.flatMap((f) => f.tickets));
  const p = { name: "demo-check", isengardInstalled: true, isengardVersion: "0.15.0" };

  const passedHtml = listedTicketHtml(p, listed["demo/01"]);
  assert.match(passedHtml, /class="check-mark ck-passed"[^>]*>[^<]*passed/i);
  assert.doesNotMatch(passedHtml, /ck-fixed|ck-failed|c-check-failed/);

  const fixedHtml = listedTicketHtml(p, listed["demo/02"]);
  assert.match(fixedHtml, /class="check-mark ck-fixed"[^>]*>[^<]*fixed/i);
  assert.doesNotMatch(fixedHtml, new RegExp(SECRET_OUTPUT));
  assert.doesNotMatch(fixedHtml, /ck-passed|ck-failed|c-check-failed/);

  const readyHtml = listedTicketHtml(p, listed["demo/04"]);
  assert.doesNotMatch(readyHtml, /check-mark|c-check-failed/);

  // Project without check configured
  const noCheckRes = await get("/tickets?project=demo-no-check");
  const plain = noCheckRes.features[0].tickets[0];
  const plainHtml = listedTicketHtml({ name: "demo-no-check", isengardInstalled: true, isengardVersion: "0.15.0" }, plain);
  assert.doesNotMatch(plainHtml, /check-mark|c-check-failed/);

  // Older Isengard project records without check
  const oldState = await get("/state");
  const oldProj = oldState.projects.find((x) => x.name === "older-isengard");
  for (const t of oldProj.tickets) {
    const card = ticketCard({ name: "older-isengard" }, t);
    assert.doesNotMatch(card, /check-mark|c-check-failed/);
  }
});

test("demo data includes a check-failed ticket and passed and fixed markers", async () => {
  const { demoTickets, demoTicketList, listedTicketHtml } = await loadPageHelpers();
  const tickets = demoTickets("shire");

  const passed = tickets.find((t) => t.check === "passed");
  const fixed = tickets.find((t) => t.check === "fixed");
  const checkFailed = tickets.find((t) => t.outcome === "check-failed" && t.check === "failed");
  assert.ok(passed, "demoTickets should include a ticket with check: passed");
  assert.ok(fixed, "demoTickets should include a ticket with check: fixed");
  assert.ok(checkFailed, "demoTickets should include a check-failed ticket with check: failed");
  assert.ok(checkFailed.pullRequest, "demo check-failed ticket should have a draft pull request link");

  const p = { name: "demo-shire (fake)", demoPlace: "shire", tickets };
  const list = demoTicketList(p);
  const all = list.features.flatMap((f) => f.tickets);

  const listedFailed = all.find((t) => t.state === "check-failed");
  assert.ok(listedFailed, "demoTicketList should include a check-failed ticket");
  assert.equal(listedFailed.pullRequest, checkFailed.pullRequest);
  const failedHtml = listedTicketHtml(p, listedFailed);
  assert.match(failedHtml, /<span class="chip c-check-failed">check failed<\/span>/);
  assert.match(failedHtml, /class="check-mark ck-failed"/);
  assert.match(failedHtml, new RegExp(`href="${checkFailed.pullRequest.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`));

  const listedPassed = all.find((t) => t.id === passed.id);
  assert.match(listedTicketHtml(p, listedPassed), /class="check-mark ck-passed"/);

  const listedFixed = all.find((t) => t.id === fixed.id);
  assert.match(listedTicketHtml(p, listedFixed), /class="check-mark ck-fixed"/);
});
