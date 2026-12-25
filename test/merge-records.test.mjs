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

const getText = async (path) => (await fetch(`http://127.0.0.1:${port}${path}`)).text();
const get = async (path) => JSON.parse(await getText(path));
const byId = (list) => Object.fromEntries(list.map((t) => [t.id, t]));

const MERGE_SECRETS = [
  "MERGE_CHECK_SECRET_OUTPUT_BASE",
  "MERGE_CHECK_SECRET_OUTPUT_BRANCH",
  "MERGE_CHECK_SECRET_OUTPUT_AFTER_MERGER",
];

before(async () => {
  tmp = await mkdtemp(join(tmpdir(), "palantir-merge-"));
  projects = join(tmp, "projects");
  await mkdir(projects);
  await makeProject("demo", "demo", "demo-look-again");
  await makeProject("again", "demo-look-again", "demo-look-again");
  await makeProject("failed", "demo-merge-failed", "demo-merge-failed");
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

test("a failed merge from the real fixture shows its reason with failed commands and never leaks check output", async () => {
  // Confirm the real fixture on disk holds the check output before asserting it never reaches GET responses.
  const raw = await readFile(join(ROOT, "demo-merge-failed", ".isengard", "runs.jsonl"), "utf8");
  for (const secret of MERGE_SECRETS) assert.match(raw, new RegExp(secret));

  const stateText = await getText("/state");
  const ticketsText = await getText("/tickets?project=failed");
  const fileText = await getText("/file?project=failed&path=.isengard/runs.jsonl");
  for (const secret of MERGE_SECRETS) {
    assert.doesNotMatch(stateText, new RegExp(secret), "/state must never include merge check output");
    assert.doesNotMatch(ticketsText, new RegExp(secret), "/tickets must never include merge check output");
    assert.doesNotMatch(fileText, new RegExp(secret), "/file must never serve .isengard/runs.jsonl");
  }

  const s = JSON.parse(stateText);
  const t = byId(s.projects.find((p) => p.name === "failed").tickets);
  assert.equal(t["cart/01"].outcome, "not-merged");
  assert.equal(t["cart/01"].startedBy, "merge");
  assert.equal(t["cart/01"].failure, null);
  assert.equal(t["cart/01"].merge, undefined);
  assert.equal(t["cart/01"].runs.length, 0);
  assert.match(t["cart/01"].reason, /base itself is broken/);
  assert.match(t["cart/01"].reason, /`node check\.mjs`/);
  assert.match(t["cart/01"].reason, /\.isengard\/runs\.jsonl/);

  assert.equal(t["cart/02"].outcome, "not-merged");
  assert.equal(t["cart/02"].startedBy, "merge");
  assert.equal(t["cart/02"].failure, null);
  assert.equal(t["cart/02"].merge, undefined);
  assert.deepEqual(t["cart/02"].runs.map((r) => r.role), ["merger"]);
  assert.match(t["cart/02"].reason, /still failed after the merger/);
  assert.match(t["cart/02"].reason, /`node check\.mjs`/);
  assert.match(t["cart/02"].reason, /\.isengard\/runs\.jsonl/);

  const listed = byId(JSON.parse(ticketsText).features.flatMap((f) => f.tickets));
  assert.equal(listed["cart/01"].state, "awaiting-review");
  assert.equal(listed["cart/01"].record.outcome, "not-merged");
  assert.equal(listed["cart/01"].record.merge, undefined);
  assert.equal(listed["cart/02"].state, "awaiting-review");
  assert.equal(listed["cart/02"].record.outcome, "not-merged");
  assert.equal(listed["cart/02"].record.merge, undefined);
});

test("after a failed merge the card shows the full reason and Merge can still be clicked", async () => {
  const html = await readFile(INDEX, "utf8");
  const escSrc = html.match(/const esc = .*\n/)[0];
  const helpersSrc = html.match(/const fmtNum = [\s\S]*?\nconst ticketCard = [\s\S]*?\n};\n/)[0];
  const pullSrc = html.match(/const pullHtml = [\s\S]*?\nconst mergeBtn = .*\n/)[0];
  const stateSrc = html.match(/const STATE_WORDS = [\s\S]*?\nconst listedTicketHtml = [\s\S]*?\n};\n/)[0];
  const actionsSrc = html.match(/const ACTION_NEEDS = [\s\S]*?\nconst limitsOf = .*\n/)[0];
  const rawPrs = JSON.parse(await readFile(join(ROOT, "demo-merge-failed", "gh-pr-list.json"), "utf8"));
  const pulls = rawPrs.map((pr) => ({ number: pr.number, url: pr.url, branch: pr.headRefName, head: pr.headRefOid, draft: pr.isDraft, mergeable: pr.mergeable }));
  const pullLists = new Map([["failed", { data: { pulls, reason: null } }]]);
  const fn = new Function(
    "addEventListener", "ago", "pullLists",
    `${escSrc}\n${helpersSrc}\n${pullSrc}\n${stateSrc}\n${actionsSrc}\nreturn { listedTicketHtml, ticketCard };`,
  );
  const { listedTicketHtml } = fn(() => {}, () => "1m ago", pullLists);

  const r = await get("/tickets?project=failed");
  const listed = byId(r.features.flatMap((f) => f.tickets));
  const p = { name: "failed", isengardInstalled: true, isengardVersion: "0.23.1", session: null, watch: null };

  for (const id of ["cart/01", "cart/02"]) {
    const out = listedTicketHtml(p, listed[id]);
    assert.ok(out.includes(`not merged: ${listed[id].record.reason}`), `${id} should show the full reason`);
    assert.match(out, /`node check\.mjs`/);
    assert.match(out, /\.isengard\/runs\.jsonl/);
    assert.match(out, new RegExp(`data-act="merge"[^>]*data-ticket="${id}"`), `${id} keeps a clickable Merge button`);
    assert.doesNotMatch(out, new RegExp(`data-act="merge"[^>]*data-ticket="${id}"[^>]*disabled`));
    for (const secret of MERGE_SECRETS) assert.doesNotMatch(out, new RegExp(secret));
  }
});

test("the question before a merge says an agent starts only on a conflict or a failed check", async () => {
  const html = await readFile(INDEX, "utf8");
  const confirmSrc = html.match(/function confirmText\([\s\S]*?\n}\n/)[0];
  const providersSrc = html.match(/const providersOfList = .*\nconst keepsProvider = .*\n/)[0];
  const confirmText = new Function(`${providersSrc}\n${confirmSrc}\nreturn confirmText;`)();

  const text = confirmText({ name: "demo" }, "merge", "cart/02", null, null);
  assert.match(text, /Merge cart\/02 in demo\?/);
  assert.match(text, /agent starts, and spends tokens, only on a conflict or a failed check/i);
  assert.doesNotMatch(text, /click Merge again/i);
  assert.doesNotMatch(text, /If it has to resolve conflicts/i);
  assert.match(text, /20 minutes/);
});
