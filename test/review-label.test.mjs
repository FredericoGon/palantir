import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtemp, mkdir, writeFile, readFile, rm, chmod, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SERVER = fileURLToPath(new URL("../server.mjs", import.meta.url));
const INDEX = fileURLToPath(new URL("../index.html", import.meta.url));
let tmp, projects, port, child;

const spare = () => new Promise((resolve, reject) => {
  const s = createServer();
  s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
  s.on("error", reject);
});
const getJson = async (path) => (await fetch(`http://127.0.0.1:${port}${path}`)).json();

// Ticket records in the form Isengard (schema 11) writes them, copied from a run of the engine's own tests.
const ticketRecord = (ticket, n, over) => ({
  schemaVersion: 11, kind: "ticket", session: `s${n}`, project: "demo", ticket, ticketPath: `.scratch/shire/issues/${ticket.slice(-2)}-a.md`,
  branch: `sandcastle/${ticket}-a`, startedAt: `2026-12-11T1${n}:00:00.000Z`, ticketBlob: "4e559011a6b7d16d3ef0b09ae1dfeb004f029ad1", startedBy: "run",
  endedAt: `2026-12-11T1${n}:30:00.000Z`, outcome: "done", pullRequest: `https://example.test/pull/${n}`, ...over,
});
const fixBody = { comments: [{ label: "C1", id: "PRRC_1", body: "rename it" }], report: { C1: { result: "changed", explanation: "Renamed." } }, startCommit: "abc123", summaryComment: null, warnings: [], failedRef: null };
const REASON = "a check is left for you";
const RECORDS = [
  ticketRecord("shire/01", 1, { review: { verdict: "ready" } }),
  ticketRecord("shire/02", 1, { outcome: "ready-for-human", review: { verdict: "look-first", reason: REASON } }),
  ticketRecord("shire/03", 1, { review: { verdict: "none" } }),
  // An older record, from before the review was recorded.
  { ...ticketRecord("shire/04", 1, {}), schemaVersion: 10 },
  ticketRecord("shire/05", 1, { review: { verdict: "excellent", reason: "made up" } }),
  // A fix after the review: the latest record has no review of its own.
  ticketRecord("shire/06", 1, { review: { verdict: "look-first", reason: REASON } }),
  ticketRecord("shire/06", 2, { startedBy: "fix", outcome: "fixed", fix: fixBody }),
  // Merged by `isengard merge` after the review.
  ticketRecord("shire/07", 1, { review: { verdict: "ready" } }),
  ticketRecord("shire/07", 2, { startedBy: "merge", outcome: "merged" }),
  // An unknown verdict in the latest record that has one hides the older, known one.
  ticketRecord("shire/08", 1, { review: { verdict: "ready" } }),
  ticketRecord("shire/08", 2, { review: { verdict: "maybe" } }),
  // A reason that isn't a string is dropped, and the verdict kept.
  ticketRecord("shire/09", 1, { review: { verdict: "look-first", reason: { html: "<b>x</b>" } } }),
];
const listed = (n, state) => ({ id: `shire/0${n}`, path: `.scratch/shire/issues/0${n}-a.md`, title: `0${n}`, branch: `sandcastle/shire/0${n}-a`, status: "done", blockedBy: [], ready: false, state, reason: "waiting" });
const LIST = {
  schemaVersion: 7, base: "main", source: "local", providers: ["claude-code"],
  features: [{ slug: "shire", specPath: ".scratch/shire/spec.md", specStatus: "planned", plan: null, tickets: [
    listed(1, "awaiting-review"), listed(2, "awaiting-review"), listed(3, "awaiting-review"), listed(4, "awaiting-review"),
    listed(5, "awaiting-review"), listed(6, "awaiting-review"), listed(7, "done"), listed(8, "awaiting-review"), listed(9, "awaiting-review"),
  ] }],
};

before(async () => {
  tmp = await mkdtemp(join(tmpdir(), "palantir-review-label-"));
  projects = join(tmp, "projects");
  const dir = join(projects, "demo");
  const pkg = join(dir, "node_modules", "@fredericogon", "isengard");
  await mkdir(join(pkg, "dist"), { recursive: true });
  await mkdir(join(dir, "node_modules", ".bin"), { recursive: true });
  await mkdir(join(dir, ".isengard"), { recursive: true });
  await writeFile(join(pkg, "package.json"), JSON.stringify({ name: "@fredericogon/isengard", version: "0.23.1" }));
  const cli = join(pkg, "dist", "cli.js");
  await writeFile(cli, `#!/usr/bin/env node\nprocess.stdout.write(${JSON.stringify(JSON.stringify(LIST))});\n`);
  await chmod(cli, 0o755);
  await symlink("../@fredericogon/isengard/dist/cli.js", join(dir, "node_modules", ".bin", "isengard"));
  await writeFile(join(dir, ".isengard", "runs.jsonl"), RECORDS.map((r) => JSON.stringify(r)).join("\n") + "\n");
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

const stateTickets = async () => Object.fromEntries((await getJson("/state")).projects.find((p) => p.name === "demo").tickets.map((t) => [t.id, t]));
const listTickets = async () => Object.fromEntries((await getJson("/tickets?project=demo")).features.flatMap((f) => f.tickets).map((t) => [t.id, t]));

test("server.mjs passes review from the latest ticket record that has one, and drops an unknown verdict", async () => {
  const t = await stateTickets();
  assert.deepEqual(t["shire/01"].review, { verdict: "ready", reason: null, beforeFix: false });
  assert.deepEqual(t["shire/02"].review, { verdict: "look-first", reason: REASON, beforeFix: false });
  assert.deepEqual(t["shire/03"].review, { verdict: "none", reason: null, beforeFix: false });
  assert.equal(t["shire/04"].review, null);
  assert.equal(t["shire/05"].review, null);
  assert.deepEqual(t["shire/06"].review, { verdict: "look-first", reason: REASON, beforeFix: true });
  assert.equal(t["shire/06"].outcome, "fixed");
  assert.deepEqual(t["shire/07"].review, { verdict: "ready", reason: null, beforeFix: false });
  assert.equal(t["shire/08"].review, null);
  assert.deepEqual(t["shire/09"].review, { verdict: "look-first", reason: null, beforeFix: false });
  const r = await listTickets();
  assert.deepEqual(r["shire/02"].record.review, { verdict: "look-first", reason: REASON, beforeFix: false });
  assert.equal(r["shire/04"].record.review, null);
});

async function page() {
  const html = await readFile(INDEX, "utf8");
  const escSrc = html.match(/const esc = .*\n/)[0];
  const helpersSrc = html.match(/const fmtNum = [\s\S]*?\nconst ticketCard = [\s\S]*?\n};\n/)[0];
  const stateSrc = html.match(/const STATE_WORDS = [\s\S]*?\nconst listedTicketHtml = [\s\S]*?\n};\n/)[0];
  const actionsSrc = html.match(/const ACTION_NEEDS = [\s\S]*?\nconst limitsOf = .*\n/)[0];
  const demoSrc = html.match(/function demoTickets\(feat\) \{[\s\S]*?\n}\n/)[0];
  const demoListSrc = html.match(/function demoTicketList\(p\) \{[\s\S]*?\n}\n/)[0];
  const fn = new Function(
    "addEventListener", "ago", "pullHtml",
    `${escSrc}\n${helpersSrc}\n${stateSrc}\n${actionsSrc}\n${demoSrc}\n${demoListSrc}\nreturn { reviewLabelHtml, ticketCard, listedTicketHtml, demoTickets, demoTicketList };`,
  );
  // An open pull request row, as pullHtml draws it once GitHub has answered, with the label beside the link.
  const pullRow = (_p, _branch, _rec, _id, label = "") => `<div class="row pull"><a href="#">#1</a>${label}</div>`;
  return { html, ...fn(() => {}, () => "1m ago", pullRow) };
}
const P = { name: "demo", isengardInstalled: true, isengardVersion: "0.23.1" };
const labels = (html) => html.match(/class="review-label[^"]*"/g) ?? [];

test("the card shows each verdict's words beside the check's marker, with the reason", async () => {
  const { ticketCard } = await page();
  const t = await stateTickets();
  const ready = ticketCard(P, { ...t["shire/01"], check: "passed" });
  assert.match(ready, /class="check-mark ck-passed"[^>]*>[^<]*<\/span><span class="review-label rv-ready"[^>]*>ready for you<\/span>/);
  const look = ticketCard(P, t["shire/02"]);
  assert.match(look, /<span class="review-label rv-look-first"[^>]*>look first<\/span><span class="muted review-reason">a check is left for you<\/span>/);
  assert.match(ticketCard(P, t["shire/03"]), /<span class="review-label rv-none"[^>]*>no report<\/span>/);
  assert.match(ticketCard(P, t["shire/09"]), /rv-look-first/);
  assert.doesNotMatch(ticketCard(P, t["shire/09"]), /review-reason/);
});

test("a ticket with no review or an unknown verdict shows no label", async () => {
  const { ticketCard, listedTicketHtml } = await page();
  const t = await stateTickets();
  for (const id of ["shire/04", "shire/05", "shire/08"]) assert.deepEqual(labels(ticketCard(P, t[id])), [], id);
  const r = await listTickets();
  for (const id of ["shire/04", "shire/05", "shire/08"]) assert.deepEqual(labels(listedTicketHtml(P, r[id])), [], id);
  assert.equal(labels(ticketCard(P, { ...t["shire/01"], review: undefined })).length, 0);
});

test("the list shows the label beside the pull request, with the reason in its tooltip, and only once", async () => {
  const { listedTicketHtml } = await page();
  const r = await listTickets();
  const html = listedTicketHtml(P, r["shire/02"]);
  assert.match(html, /<div class="row pull"><a href="#">#1<\/a><span class="review-label rv-look-first" title="[^"]*a check is left for you[^"]*">look first<\/span><\/div>/);
  assert.equal(labels(html).length, 1);
  assert.doesNotMatch(html, /review-reason/);
  assert.match(listedTicketHtml(P, r["shire/01"]), /class="row pull"><a href="#">#1<\/a><span class="review-label rv-ready"[^>]*>ready for you</);
  assert.match(listedTicketHtml(P, r["shire/03"]), /class="row pull"><a href="#">#1<\/a><span class="review-label rv-none"[^>]*>no report</);
});

test("the list keeps the label on the card while the pull request row isn't drawn yet", async () => {
  const html = await readFile(INDEX, "utf8");
  const src = [html.match(/const esc = .*\n/)[0], html.match(/const fmtNum = [\s\S]*?\nconst ticketCard = [\s\S]*?\n};\n/)[0], html.match(/const STATE_WORDS = [\s\S]*?\nconst listedTicketHtml = [\s\S]*?\n};\n/)[0], html.match(/const ACTION_NEEDS = [\s\S]*?\nconst limitsOf = .*\n/)[0]].join("\n");
  const noPull = new Function("addEventListener", "ago", "pullHtml", `${src}\nreturn listedTicketHtml;`)(() => {}, () => "1m ago", () => "");
  const r = await listTickets();
  const out = noPull(P, r["shire/02"]);
  assert.equal(labels(out).length, 1);
  assert.match(out, /review-reason">a check is left for you</);
});

test("after a fix the label stays with a tooltip saying it is from before the fix; after a merge it is gone", async () => {
  const { ticketCard, listedTicketHtml } = await page();
  const t = await stateTickets();
  const fixed = ticketCard(P, t["shire/06"]);
  assert.match(fixed, /<span class="review-label rv-look-first" title="[^"]*from before the fix[^"]*">look first<\/span>/);
  const notFixed = ticketCard(P, t["shire/02"]);
  assert.doesNotMatch(notFixed, /before the fix/);
  const r = await listTickets();
  assert.match(listedTicketHtml(P, r["shire/06"]), /title="[^"]*a check is left for you[^"]*from before the fix[^"]*">look first</);
  assert.deepEqual(labels(ticketCard(P, t["shire/07"])), []);
  assert.deepEqual(labels(listedTicketHtml(P, r["shire/07"])), []);
  // Merged by hand: only the list knows the ticket is done.
  const byHand = { ...r["shire/01"], state: "done" };
  assert.deepEqual(labels(listedTicketHtml(P, byHand)), []);
});

test("every text in the label goes through esc", async () => {
  const { reviewLabelHtml } = await page();
  const evil = { outcome: "done", review: { verdict: "look-first", reason: `<img src=x onerror="alert(1)">`, beforeFix: false } };
  for (const out of [reviewLabelHtml(evil), reviewLabelHtml(evil, true)]) {
    assert.doesNotMatch(out, /<img/);
    assert.match(out, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
  }
});

test("the demo data shows one ticket with each label", async () => {
  const { demoTickets, demoTicketList, listedTicketHtml, ticketCard } = await page();
  const tickets = demoTickets("shire");
  for (const verdict of ["ready", "look-first", "none"]) {
    const t = tickets.find((x) => x.review?.verdict === verdict);
    assert.ok(t, `a demo ticket with ${verdict}`);
    assert.match(ticketCard(P, t), new RegExp(`class="review-label rv-${verdict}"`));
  }
  const p = { name: "demo-shire (fake)", demoPlace: "shire", tickets };
  const shown = demoTicketList(p).features.flatMap((f) => f.tickets).map((t) => listedTicketHtml(p, t)).join("");
  for (const verdict of ["ready", "look-first", "none"]) assert.match(shown, new RegExp(`class="review-label rv-${verdict}"`), verdict);
  assert.match(shown, /from before the fix/);
});

test("pullHtml puts the label right after the pull request, also when its state is unknown or none is open", async () => {
  const html = await readFile(INDEX, "utf8");
  const src = html.match(/const mergeBtn = .*\n/)[0] + html.match(/const fixBtn = .*\n/)[0] + html.match(/const pullHtml = [\s\S]*?\n};\n/)[0];
  const esc = (s) => String(s ?? "");
  const safeUrl = (u) => (/^https:\/\//.test(u ?? "") ? u : null);
  const make = (data) => new Function("pullLists", "esc", "safeUrl", "isAlive", "actionBtn", `${src}return pullHtml;`)(new Map([["demo", data]]), esc, safeUrl, () => true, () => "");
  const LABEL = `<span class="review-label rv-ready">ready for you</span>`;
  const open = make({ data: { pulls: [{ number: 4, url: "https://example.test/pull/4", branch: "b", head: "h", draft: false, mergeable: "MERGEABLE" }], reason: null } });
  assert.match(open({ name: "demo" }, "b", null, "shire/01", LABEL), /#4<\/a><span class="review-label rv-ready">ready for you<\/span><span class="chip c-done">/);
  assert.doesNotMatch(open({ name: "demo" }, "b", null, "shire/01"), /review-label/);
  assert.match(open({ name: "demo" }, "other", null, "shire/01", LABEL), /no open pull request for this branch<\/span><span class="review-label/);
  const unknown = make({ data: { pulls: [], reason: "gh is not installed here" } });
  assert.match(unknown({ name: "demo" }, "b", { pullRequest: "https://example.test/pull/4" }, "shire/01", LABEL), />pull request<\/a><span class="review-label rv-ready">ready for you<\/span><span class="chip c-stalled">state unknown/);
});
