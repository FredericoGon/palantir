import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { serverPort } from "./server-ready.mjs";
import { mkdtemp, mkdir, writeFile, readFile, rm, chmod, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SERVER = fileURLToPath(new URL("../server.mjs", import.meta.url));
const INDEX = fileURLToPath(new URL("../index.html", import.meta.url));
const NOTE = "Please rename the helper to something clearer, my private wording";
let tmp, projects, port, child;

const getJson = async (path) => (await fetch(`http://127.0.0.1:${port}${path}`)).json();
const getText = async (path) => (await fetch(`http://127.0.0.1:${port}${path}`)).text();

const ticketRecord = (ticket, n, over) => ({
  kind: "ticket", session: `s${n}`, project: "demo", ticket, ticketPath: `.scratch/shire/issues/0${n}.md`,
  branch: `sandcastle/${ticket}-x`, startedAt: `2026-12-11T1${n}:00:00.000Z`, endedAt: `2026-12-11T1${n}:30:00.000Z`,
  startedBy: "run", outcome: "done", pullRequest: `https://github.com/example/demo/pull/${n}`, ...over,
});
const runRecord = (ticket, n, role, over) => ({
  kind: "run", session: `s${n}`, project: "demo", ticket, role, model: "opus", branch: `sandcastle/${ticket}-x`,
  startedAt: `2026-12-11T1${n}:00:00.000Z`, endedAt: `2026-12-11T1${n}:20:00.000Z`, outcome: "committed",
  tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4, total: 10 }, ...over,
});
const fixBody = (over) => ({ note: NOTE, comments: [{ label: "C1", id: "PRRC_1", body: "rename it" }], report: { N: { result: "changed", explanation: "Renamed." } }, startCommit: "abc123", summaryComment: "https://github.com/example/demo/pull/1#issuecomment-9", warnings: [], ...over });

// Schema 10 fix records, a schema 9 ticket, and a fix that failed with its fixer run's failure.
const RECORDS = [
  { schemaVersion: 9, ...ticketRecord("shire/01", 1, {}) },
  { schemaVersion: 10, ...runRecord("shire/02", 2, "implementer", {}) },
  { schemaVersion: 10, ...ticketRecord("shire/02", 2, {}) },
  { schemaVersion: 10, ...runRecord("shire/02", 3, "fixer", {}) },
  { schemaVersion: 10, ...ticketRecord("shire/02", 3, { startedBy: "fix", outcome: "fixed", fix: fixBody({ failedRef: null }) }) },
  { schemaVersion: 10, ...ticketRecord("shire/03", 4, {}) },
  { schemaVersion: 10, ...runRecord("shire/03", 5, "fixer", { outcome: "failed", failure: { kind: "went-silent", message: "Agent idle for 600 seconds", limit: null, resetsAt: null } }) },
  { schemaVersion: 10, ...ticketRecord("shire/03", 5, { startedBy: "fix", outcome: "not-fixed", reason: "the fixer failed", fix: fixBody({ failedRef: "refs/isengard/failed/x" }) }) },
  { schemaVersion: 10, ...ticketRecord("shire/04", 6, { startedBy: "fix", outcome: "not-fixed", reason: "the push was rejected", fix: fixBody() }) },
  // Unsuccessful fixes on a "look again" ticket and on a check-failed one, the second after the fixer's own Question.
  { schemaVersion: 9, ...ticketRecord("shire/05", 1, { startedBy: "merge", outcome: "look-again" }) },
  { schemaVersion: 10, ...ticketRecord("shire/05", 2, { startedBy: "fix", outcome: "not-fixed", reason: "no commits", fix: fixBody() }) },
  { schemaVersion: 10, ...ticketRecord("shire/06", 1, { outcome: "check-failed" }) },
  { schemaVersion: 10, ...ticketRecord("shire/06", 2, { startedBy: "fix", outcome: "asked", fix: fixBody() }) },
  { schemaVersion: 10, ...ticketRecord("shire/06", 3, { startedBy: "answer", outcome: "not-fixed", reason: "no commits", fix: fixBody({ resumed: true }) }) },
];
const list = (version, withLastFix) => ({
  schemaVersion: version, base: "main", source: "local", providers: ["claude-code"],
  features: [{ slug: "shire", specPath: ".scratch/shire/spec.md", specStatus: "planned", plan: null, tickets: [
    { id: "shire/01", path: ".scratch/shire/issues/01.md", title: "01", branch: "sandcastle/shire/01-x", status: "done", blockedBy: [], ready: false, state: "awaiting-review", reason: "waiting" },
    { id: "shire/02", path: ".scratch/shire/issues/02.md", title: "02", branch: "sandcastle/shire/02-x", status: "done", blockedBy: [], ready: false, state: "awaiting-review", reason: "waiting", ...(withLastFix ? { lastFix: { outcome: "fixed", reason: null, failedRef: null } } : {}) },
    { id: "shire/03", path: ".scratch/shire/issues/03.md", title: "03", branch: "sandcastle/shire/03-x", status: "done", blockedBy: [], ready: false, state: "awaiting-review", reason: "waiting", ...(withLastFix ? { lastFix: { outcome: "not-fixed", reason: "the fixer failed", failedRef: "refs/isengard/failed/x", note: NOTE } } : {}) },
  ] }],
});

async function makeProject(name, tickets) {
  const dir = join(projects, name);
  const pkg = join(dir, "node_modules", "@fredericogon", "isengard");
  await mkdir(join(pkg, "dist"), { recursive: true });
  await mkdir(join(dir, "node_modules", ".bin"), { recursive: true });
  await mkdir(join(dir, ".isengard"), { recursive: true });
  await writeFile(join(pkg, "package.json"), JSON.stringify({ name: "@fredericogon/isengard", version: "0.17.0" }));
  const cli = join(pkg, "dist", "cli.js");
  await writeFile(cli, `#!/usr/bin/env node\nprocess.stdout.write(${JSON.stringify(JSON.stringify(tickets))});\n`);
  await chmod(cli, 0o755);
  await symlink("../@fredericogon/isengard/dist/cli.js", join(dir, "node_modules", ".bin", "isengard"));
  await writeFile(join(dir, ".isengard", "runs.jsonl"), RECORDS.map((r) => JSON.stringify(r)).join("\n") + "\n");
}

before(async () => {
  tmp = await mkdtemp(join(tmpdir(), "palantir-fix-"));
  projects = join(tmp, "projects");
  await mkdir(projects);
  await makeProject("v7", list(7, true));
  await makeProject("v6", list(6, false));
  child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, PORT: "0", PROJECTS_DIR: projects, PALANTIR_CONFIG: join(tmp, "none.json"), ISENGARD_HOME: join(tmp, "no-home") },
    stdio: ["ignore", "pipe", "inherit"],
  });
  port = await serverPort(child);
});
after(async () => { child?.removeAllListeners("exit"); child?.kill(); await rm(tmp, { recursive: true, force: true }); });

const byId = (r) => Object.fromEntries(r.features.flatMap((f) => f.tickets).map((t) => [t.id, t]));

test("records of schema 9 and 10 both display, and a fixed ticket shows its outcome", async () => {
  const s = await getJson("/state");
  const t = Object.fromEntries(s.projects.find((p) => p.name === "v7").tickets.map((x) => [x.id, x]));
  assert.equal(t["shire/01"].outcome, "done");
  assert.equal(t["shire/02"].outcome, "fixed");
  assert.equal(t["shire/02"].startedBy, "fix");
  assert.equal(t["shire/02"].pullRequest, "https://github.com/example/demo/pull/3");
  assert.deepEqual(t["shire/02"].runs.map((r) => r.role), ["implementer", "fixer"]);
  assert.equal(t["shire/02"].fix.comments, 1);
  assert.match(t["shire/02"].fix.summaryComment, /issuecomment-9/);
});

test("a not-fixed record takes the fixer run's failure when it has none of its own", async () => {
  const s = await getJson("/state");
  const t = Object.fromEntries(s.projects.find((p) => p.name === "v7").tickets.map((x) => [x.id, x]));
  assert.equal(t["shire/03"].outcome, "not-fixed");
  assert.equal(t["shire/03"].reason, "the fixer failed");
  assert.equal(t["shire/03"].failure.kind, "went-silent");
  assert.equal(t["shire/03"].fix.failedRef, "refs/isengard/failed/x");
  assert.equal(t["shire/04"].failure, null);
});

test("an unsuccessful fix keeps the outcome the ticket stood at, also after its own Question", async () => {
  const s = await getJson("/state");
  const t = Object.fromEntries(s.projects.find((p) => p.name === "v7").tickets.map((x) => [x.id, x]));
  assert.deepEqual([t["shire/02"].standing, t["shire/03"].standing, t["shire/04"].standing], ["fixed", "done", null]);
  assert.deepEqual([t["shire/05"].outcome, t["shire/05"].standing], ["not-fixed", "look-again"]);
  assert.deepEqual([t["shire/06"].outcome, t["shire/06"].standing], ["not-fixed", "check-failed"]);
  assert.ok(!("beforeAsked" in t["shire/06"]));
});

test("the note never reaches the page", async () => {
  for (const path of ["/state", "/tickets?project=v7", "/tickets?project=v6"]) {
    const text = await getText(path);
    assert.ok(!text.includes(NOTE), `${path} holds the note`);
    assert.ok(!/"note":"Please/.test(text));
  }
  const s = await getJson("/state");
  for (const p of s.projects) for (const t of p.tickets) assert.ok(!t.fix || !("note" in t.fix));
  const r = await getJson("/tickets?project=v7");
  for (const t of Object.values(byId(r))) assert.ok(!t.lastFix || !("note" in t.lastFix));
});

test("GET /tickets forwards lastFix of a list of schema 7", async () => {
  const r = await getJson("/tickets?project=v7");
  assert.equal(r.listVersion, 7);
  const t = byId(r);
  assert.deepEqual(t["shire/02"].lastFix, { outcome: "fixed", reason: null, failedRef: null });
  assert.deepEqual(t["shire/03"].lastFix, { outcome: "not-fixed", reason: "the fixer failed", failedRef: "refs/isengard/failed/x" });
  assert.equal(t["shire/01"].lastFix, null);
  assert.equal(t["shire/03"].record.outcome, "not-fixed");
});

test("a list of schema 6 still works, with no lastFix", async () => {
  const r = await getJson("/tickets?project=v6");
  assert.equal(r.listVersion, 6);
  const t = byId(r);
  assert.equal(t["shire/02"].lastFix, null);
  assert.equal(t["shire/02"].state, "awaiting-review");
  assert.equal(t["shire/02"].record.outcome, "fixed");
});

async function page() {
  const html = await readFile(INDEX, "utf8");
  const escSrc = html.match(/const esc = .*\n/)[0];
  const helpersSrc = html.match(/const fmtNum = [\s\S]*?\nconst ticketCard = [\s\S]*?\n};\n/)[0];
  const planSrc = html.match(/const runningNow = .*\n/)[0] + html.match(/const planRunHtml = .*\n/)[0];
  const demoSrc = html.match(/function demoTickets\(feat\) \{[\s\S]*?\n}\n/)[0];
  const demoListSrc = html.match(/function demoTicketList\(p\) \{[\s\S]*?\n}\n/)[0];
  const listedSrc = html.match(/const listedTicketHtml = [\s\S]*?\n};\n/)[0];
  const fn = new Function(
    "addEventListener", "ago", "planPullHtml", "openFileBtn", "ticketActionsHtml", "pullHtml",
    `${escSrc}\n${helpersSrc}\nconst STATE_WORDS = { "awaiting-review": "awaiting review" };\nconst STATE_CHIP = { "awaiting-review": "done" };\n${planSrc}\n${listedSrc}\n${demoSrc}\n${demoListSrc}\nreturn { outcomeWord, ticketCard, listedTicketHtml, demoTickets, demoTicketList };`,
  );
  return fn(() => {}, () => "1m ago", () => "", () => "", () => "", () => "");
}

test("the page says awaiting review · fixed with the pull request link, and not fixed with its reason", async () => {
  const { outcomeWord, ticketCard } = await page();
  assert.equal(outcomeWord({ outcome: "fixed", startedBy: "fix" }), "awaiting review · fixed");
  assert.equal(outcomeWord({ outcome: "not-fixed", reason: "the push was rejected", failure: null, startedBy: "fix" }), "not fixed: the push was rejected");
  assert.equal(outcomeWord({ outcome: "asked", startedBy: "fix" }), "asked (fix)");
  const rec = { id: "shire/02", outcome: "fixed", startedBy: "fix", attempts: 2, pullRequest: "https://github.com/example/demo/pull/3", tokens: { total: null }, retroTokens: { total: null }, question: null, answered: null, failure: null, runs: [], fix: { comments: 1, summaryComment: null, failedRef: null, warnings: [] } };
  const card = ticketCard({ name: "demo" }, rec);
  assert.match(card, /awaiting review · fixed/);
  assert.match(card, /href="https:\/\/github.com\/example\/demo\/pull\/3"/);
  const bad = ticketCard({ name: "demo" }, { ...rec, outcome: "not-fixed", reason: "the push was rejected", pullRequest: null });
  assert.match(bad, /not fixed: the push was rejected/);
});

test("a listed ticket without a record shows its last unsuccessful fix", async () => {
  const { listedTicketHtml } = await page();
  const html = listedTicketHtml({ name: "demo" }, { id: "shire/03", title: "03", state: "awaiting-review", path: null, record: null, lastFix: { outcome: "not-fixed", reason: "the push was rejected", failedRef: null } });
  assert.match(html, /not fixed: the push was rejected/);
});

const REC = { id: "shire/05", outcome: "not-fixed", reason: "no commits", startedBy: "fix", attempts: 2, pullRequest: "https://github.com/example/demo/pull/5", tokens: { total: null }, retroTokens: { total: null }, question: null, answered: null, failure: null, runs: [] };

test("after an unsuccessful fix a check-failed ticket still shows its draft, and a look-again one still says look again", async () => {
  const { ticketCard, listedTicketHtml } = await page();
  const rec = { ...REC, standing: "check-failed" };
  const card = ticketCard({ name: "demo" }, rec);
  assert.match(card, /class="ticket check-failed"/);
  assert.match(card, />draft pull request</);
  assert.match(card, /not fixed: no commits/);
  const listed = listedTicketHtml({ name: "demo" }, { id: "shire/05", title: "05", state: "check-failed", path: null, record: rec });
  assert.doesNotMatch(listed, /c-check-failed">check failed<[\s\S]*c-check-failed">check failed</, "the list's own chip says it already");

  const html = await readFile(INDEX, "utf8");
  const src = html.match(/const pullHtml = [\s\S]*?\n};\n/)[0];
  const pullHtml = new Function("pullLists", "safeUrl", "esc", "mergeBtn", "fixBtn", `${src}\nreturn pullHtml;`)(
    new Map([["demo", { data: { pulls: [{ branch: "b", number: 5, url: "https://github.com/example/demo/pull/5", mergeable: "MERGEABLE" }] } }]]), (u) => u, String, () => "", () => "");
  assert.match(pullHtml({ name: "demo" }, "b", { ...REC, standing: "look-again" }, "shire/05"), /look again/);
  assert.match(pullHtml({ name: "demo" }, "b", { ...REC, standing: "done" }, "shire/05"), /merges cleanly/);
});

test("a fixed ticket merged by hand no longer says awaiting review", async () => {
  const { listedTicketHtml } = await page();
  const at = (state) => listedTicketHtml({ name: "demo" }, { id: "shire/05", title: "05", state, path: null, record: { ...REC, outcome: "fixed", reason: null } });
  assert.match(at("awaiting-review"), /awaiting review · fixed/);
  assert.doesNotMatch(at("done"), /awaiting review/);
  assert.match(at("done"), />fixed · ran 2 times</);
});

test("the demo has a fixed ticket", async () => {
  const { demoTickets, demoTicketList, listedTicketHtml } = await page();
  const p = { name: "demo", tickets: demoTickets("shire") };
  const listed = demoTicketList(p).features.flatMap((f) => f.tickets).find((x) => x.lastFix?.outcome === "fixed");
  assert.equal(listed.id, "shire/10");
  assert.match(listedTicketHtml(p, listed), /awaiting review · fixed/);
  const t = demoTickets("shire").find((x) => x.outcome === "fixed");
  assert.ok(t, "a fixed ticket");
  assert.equal(t.startedBy, "fix");
  assert.deepEqual(t.runs.map((r) => r.role), ["implementer", "fixer"]);
  assert.ok(t.runs.every((r) => r.schemaVersion === 10));
  assert.equal(t.runs[1].retro.outcome, "done");
  assert.ok(t.pullRequest);
  assert.ok(!("note" in t.fix));
  const html = await readFile(INDEX, "utf8");
  assert.match(html, /listVersion: 9/);
});

// The Fix button, from the page's own source.
async function buttons() {
  const html = await readFile(INDEX, "utf8");
  const src = html.match(/const fixBtn = .*\n/)[0] + html.match(/const ticketActionsHtml = [\s\S]*?\n};\n/)[0] + html.match(/const actionBlock = [\s\S]*?\n};\n/)[0] + html.match(/const actionBtn = [\s\S]*?\n};\n/)[0] + html.match(/const versionAtLeast = [\s\S]*?\n};\n/)[0] + html.match(/const ACTION_NEEDS = .*\n/)[0];
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const pullSrc = html.match(/const pullHtml = [\s\S]*?\n};\n/)[0] + html.match(/const mergeBtn = .*\n/)[0];
  const run = new Function("esc", "isAlive", "pendingActions", "safeUrl", "pullLists", `${src}\n${pullSrc}\nreturn { ticketActionsHtml, pullHtml, fixBtn };`);
  const pulls = new Map([["demo", { data: { pulls: [{ branch: "b", number: 5, url: "https://github.com/example/demo/pull/5", mergeable: "MERGEABLE" }] } }]]);
  return run(esc, (p) => p.alive === true, new Set(), (u) => u, pulls);
}
const proj = (over) => ({ name: "demo", isengardInstalled: true, isengardVersion: "0.17.0", ...over });

test("the Fix button sits beside Merge on an open pull request, and on check-failed tickets", async () => {
  const { pullHtml, ticketActionsHtml } = await buttons();
  const pull = pullHtml(proj(), "b", { outcome: "done" }, "shire/02");
  assert.match(pull, /data-act="merge"[\s\S]*data-act="fix" data-project="demo" data-ticket="shire\/02"/);
  assert.match(pullHtml(proj(), "nope", null, "shire/02"), /^((?!data-act="fix").)*$/s, "no open pull request, no button");
  assert.match(ticketActionsHtml(proj(), { id: "shire/06", state: "check-failed" }), /data-act="fix"/);
  assert.doesNotMatch(ticketActionsHtml(proj(), { id: "shire/06", state: "paused" }), /data-act="fix"/);
  assert.doesNotMatch(pullHtml(proj(), "b", { outcome: "done" }, "shire/plan"), /data-act="fix"/, "a plan can't be fixed");
});

test("the Fix button is hidden while work is alive, and disabled before Isengard 0.17.0", async () => {
  const { pullHtml, ticketActionsHtml } = await buttons();
  assert.doesNotMatch(pullHtml(proj({ alive: true }), "b", null, "shire/02"), /data-act="fix"/);
  assert.equal(ticketActionsHtml(proj({ alive: true }), { id: "shire/06", state: "check-failed" }), "");
  const old = pullHtml(proj({ isengardVersion: "0.16.0" }), "b", null, "shire/02");
  assert.match(old, /data-act="fix"[^>]* disabled title="needs Isengard 0.17.0; installed 0.16.0"/);
});

test("action buttons without Isengard name the missing file and how to install it, without the project path", async () => {
  const { pullHtml, ticketActionsHtml } = await buttons();
  const expected = "No Isengard installed (node_modules/.bin/isengard). Run npm install in the project&#39;s folder.";
  const escExpected = expected.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const bare = proj({ isengardInstalled: false, isengardVersion: null });
  const pull = pullHtml(bare, "b", null, "shire/02");
  assert.match(pull, new RegExp(`data-act="fix"[^>]* disabled title="${escExpected}"`));
  assert.match(pull, new RegExp(`data-act="merge"[^>]* disabled title="${escExpected}"`));
  assert.match(pull, new RegExp(`<span class="muted why">${escExpected}</span>`));
  const actions = ticketActionsHtml(bare, { id: "shire/06", state: "check-failed", ready: true });
  assert.match(actions, new RegExp(`data-act="run-ticket"[^>]* disabled title="${escExpected}"`));
  assert.match(actions, new RegExp(`data-act="fix"[^>]* disabled title="${escExpected}"`));
  assert.doesNotMatch(actions, /\/home\//);
});

test("both files gate fix at 0.17.0", async () => {
  const html = await readFile(INDEX, "utf8"), server = await readFile(SERVER, "utf8");
  assert.match(html.match(/const ACTION_NEEDS = .*\n/)[0], /fix: "0\.17\.0"/);
  assert.match(server.match(/const ACTION_NEEDS = .*\n/)[0], /fix: "0\.17\.0"/);
});

test("the Fix dialog names the open pull request, or a check-failed ticket's draft", async () => {
  const html = await readFile(INDEX, "utf8");
  const fixPullUrl = new Function("safeUrl", `${html.match(/const fixPullUrl = [\s\S]*?\n};\n/)[0]}\nreturn fixPullUrl;`)((u) => (/^https:/.test(u ?? "") ? u : null));
  const pr = (n) => `https://github.com/example/demo/pull/${n}`;
  const list = { features: [{ tickets: [{ id: "shire/02", branch: "b", record: { pullRequest: pr(1) } }, { id: "shire/06", branch: "c", pullRequest: pr(6) }, { id: "shire/07" }] }] };
  assert.equal(fixPullUrl(list, [{ branch: "b", url: pr(2) }], "shire/02"), pr(2));
  assert.equal(fixPullUrl(list, undefined, "shire/06"), pr(6));
  assert.equal(fixPullUrl(list, [], "shire/07"), null);
  assert.equal(fixPullUrl(undefined, undefined, "shire/02"), null);
});

// The dialog's own code, with the page around it stubbed.
test("a refused fix replaces the dialog's content and stays on the project's card", async () => {
  const html = await readFile(INDEX, "utf8");
  const src = html.slice(html.indexOf("const FIX_SKIP_WORDS = "), html.indexOf("// The open pull request on the ticket's branch or,")) + html.match(/function askFix\([\s\S]*?\n}\n/)[0];
  const on = {}, status = {}, sent = [], actionReplies = new Map(), pending = new Set();
  const dlg = { addEventListener: (k, f) => { on[k] = f; }, querySelector: (q) => (q === "#fix-note" ? { value: "a note" } : status), showModal() {}, close() {}, remove() {} };
  const document = { createElement: () => dlg, body: { append() {} } };
  const fetchStub = async (url, o) => { if (url.startsWith("/fix-list")) return { ok: true, json: async () => ({ comments: [], skipped: [], checkFailing: false, refusal: null }) }; sent.push({ url, body: JSON.parse(o.body), status: status.textContent }); return { ok: false, json: async () => ({ error: "Nothing to <fix>." }) }; };
  const esc = (s) => String(s).replace(/</g, "&lt;");
  const askFix = new Function("document", "fetch", "esc", "actionReplies", "pendingActions", "ticketLists", "draw", "startingText", `${src}\nreturn askFix;`)(
    document, fetchStub, esc, actionReplies, pending, new Map(), () => {}, (a, t) => `Starting ${a} ${t}`);
  askFix({ name: "demo" }, "shire/02", null);
  await new Promise((r) => setTimeout(r, 10));
  await on.click({ target: { closest: () => ({}) } });
  assert.deepEqual(sent, [{ url: "/action", body: { project: "demo", action: "fix", ticket: "shire/02", note: "a note" }, status: "Starting fix shire/02" }]);
  assert.match(dlg.innerHTML, /Nothing to &lt;fix>\./);
  assert.doesNotMatch(dlg.innerHTML, /data-start-fix/);
  assert.deepEqual(actionReplies.get("demo"), { ok: false, text: "Nothing to <fix>." });
  assert.equal(pending.size, 0);
});
