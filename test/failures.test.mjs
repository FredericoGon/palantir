import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { serverPort } from "./server-ready.mjs";
import { mkdtemp, mkdir, writeFile, cp, rm, chmod, symlink, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SERVER = fileURLToPath(new URL("../server.mjs", import.meta.url));
const INDEX = fileURLToPath(new URL("../index.html", import.meta.url));
const ROOT = fileURLToPath(new URL("./fixtures/failures/projects/", import.meta.url));
const OLD_ROOT = fileURLToPath(new URL("./fixtures/merger/projects/", import.meta.url));
let tmp, projects, port, child;

async function makeProject(name, root, fixture, version = "0.14.0") {
  const dir = join(projects, name);
  await cp(join(root, fixture), dir, { recursive: true });
  const pkg = join(dir, "node_modules", "@fredericogon", "isengard");
  await mkdir(join(pkg, "dist"), { recursive: true });
  await mkdir(join(dir, "node_modules", ".bin"), { recursive: true });
  await writeFile(join(pkg, "package.json"), JSON.stringify({ name: "@fredericogon/isengard", version }));
  const cli = join(pkg, "dist", "cli.js");
  await writeFile(cli, `#!/usr/bin/env node\nprocess.stdout.write(require("fs").readFileSync(${JSON.stringify(join(root, fixture, "tickets.json"))}, "utf8"));\n`);
  await symlink("../@fredericogon/isengard/dist/cli.js", join(dir, "node_modules", ".bin", "isengard"));
  await chmod(cli, 0o755);
}

const get = async (path) => (await fetch(`http://127.0.0.1:${port}${path}`)).json();
const byId = (list) => Object.fromEntries(list.map((t) => [t.id, t]));

before(async () => {
  tmp = await mkdtemp(join(tmpdir(), "palantir-failures-"));
  projects = join(tmp, "projects");
  await mkdir(projects);
  await makeProject("demo-failures", ROOT, "demo-failures");
  await makeProject("old-v7", OLD_ROOT, "demo-look-again", "0.10.0");
  child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, PORT: "0", PROJECTS_DIR: projects, PALANTIR_CONFIG: join(tmp, "none.json"), ISENGARD_HOME: join(tmp, "no-home") },
    stdio: ["ignore", "pipe", "inherit"],
  });
  port = await serverPort(child);
});
after(async () => { child?.removeAllListeners("exit"); child?.kill(); await rm(tmp, { recursive: true, force: true }); });

test("/state and /tickets expose failure kinds for failed tickets, plans, and merges", async () => {
  const s = await get("/state");
  const t = byId(s.projects.find((p) => p.name === "demo-failures").tickets);

  assert.equal(t["demo/01"].outcome, "failed");
  assert.deepEqual(t["demo/01"].failure, {
    kind: "limit-reached",
    message: "antigravity reported an error:\n5-hour third-party usage limit reached. Resets in 43m33s.",
    limit: "5-hour third-party",
    resetsAt: "2026-12-15T20:57:00.000Z",
  });
  assert.equal(t["demo/01"].runs[0].failure.kind, "limit-reached");

  assert.equal(t["demo/02"].failure.kind, "limit-reached");
  assert.equal(t["demo/02"].failure.resetsAt, null);
  assert.equal(t["demo/02"].failure.limit, null);

  assert.equal(t["demo/03"].failure.kind, "went-silent");
  assert.equal(t["demo/04"].failure.kind, "did-not-start");
  assert.equal(t["demo/05"].failure.kind, "stopped");
  assert.equal(t["demo/06"].failure.kind, "other");
  assert.match(t["demo/06"].failure.message, /<script>alert\("xss"\)<\/script>/);

  // Failed plan
  assert.equal(t["planfail/plan"].plan, true);
  assert.equal(t["planfail/plan"].outcome, "failed");
  assert.equal(t["planfail/plan"].failure.kind, "limit-reached");
  assert.equal(t["planfail/plan"].failure.resetsAt, "2026-12-15T20:57:00.000Z");

  // Failed merge (failure is recorded on the merger's run record, not on the not-merged ticket record)
  assert.equal(t["demo/08"].outcome, "not-merged");
  assert.equal(t["demo/08"].failure.kind, "limit-reached");
  assert.equal(t["demo/08"].failure.resetsAt, "2026-12-15T20:57:00.000Z");

  // /tickets carries them on tickets and planRun
  const r = await get("/tickets?project=demo-failures");
  const listed = byId(r.features.flatMap((f) => f.tickets));
  assert.equal(listed["demo/01"].record.failure.kind, "limit-reached");
  assert.equal(listed["demo/08"].record.failure.kind, "limit-reached");
  const planFeat = r.features.find((f) => f.slug === "planfail");
  assert.equal(planFeat.planRun.failure.kind, "limit-reached");
});

test("a ticket or merge that succeeded after a failed attempt has no current failure", async () => {
  const s = await get("/state");
  const t = byId(s.projects.find((p) => p.name === "demo-failures").tickets);

  assert.equal(t["demo/07"].outcome, "done");
  assert.equal(t["demo/07"].failure, null);
  assert.equal(t["demo/07"].runs[0].failure.kind, "limit-reached", "the earlier failed run keeps its failure in history");

  assert.equal(t["demo/09"].outcome, "merged");
  assert.equal(t["demo/09"].failure, null);
  assert.equal(t["demo/09"].runs[0].failure.kind, "limit-reached");
});

test("older schema version 7 records without failures have failure: null", async () => {
  const s = await get("/state");
  const p = s.projects.find((x) => x.name === "old-v7");
  assert.ok(p.tickets.length > 0);
  for (const t of p.tickets) {
    assert.equal(t.failure, null);
    for (const r of t.runs) assert.equal(r.failure, null);
  }
});

// Helper to extract and evaluate the page's failure formatting and card rendering functions from index.html.
async function loadPageHelpers() {
  const html = await readFile(INDEX, "utf8");
  const escSrc = html.match(/const esc = .*\n/)[0];
  const helpersSrc = html.match(/const fmtNum = [\s\S]*?\nconst ticketCard = [\s\S]*?\n};\n/)[0];
  const planSrc = html.match(/const runningNow = .*\n/)[0] + html.match(/const planRunHtml = .*\n/)[0];
  const demoSrc = html.match(/function demoTickets\(feat\) \{[\s\S]*?\n}\n/)[0];
const fn = new Function(
    "addEventListener", "ago", "planPullHtml", "openFileBtn", "ticketActionsHtml", "pullHtml",
    `${escSrc}\n${helpersSrc}\nconst STATE_WORDS = { skipped: "skipped", "awaiting-review": "awaiting review" };\nconst STATE_CHIP = { skipped: "failed", "awaiting-review": "done" };\n${planSrc}\n${html.match(/const listedTicketHtml = [\s\S]*?\n};\n/)[0]}\n${demoSrc}\nreturn { fmtResetTime, failureLine, failureHtml, outcomeWord, ticketCard, planRunHtml, listedTicketHtml, demoTickets, openQs };`,
  );
  return {
    html,
    ...fn(() => {}, () => "1m ago", () => "", () => "", () => "", () => ""),
  };
}

test("index.html script parses without syntax errors", async () => {
  const html = await readFile(INDEX, "utf8");
  const script = html.match(/<script>([\s\S]*)<\/script>/)[1];
  assert.doesNotThrow(() => new Function(script));
});

test("failureLine formats every kind, local time today, local date+time on another day, and unknown reset", async () => {
  const { failureLine } = await loadPageHelpers();
  const today = new Date(2026, 11, 15, 14, 0, 0);
  const sameDay = new Date(2026, 11, 15, 20, 57, 0).toISOString();
  const nextDay = new Date(2026, 11, 16, 8, 5, 0).toISOString();

  assert.equal(failureLine({ kind: "limit-reached", message: "full", resetsAt: sameDay }, today), "Limit reached, resets 20:57");
  assert.equal(failureLine({ kind: "limit-reached", message: "full", resetsAt: nextDay }, today), "Limit reached, resets 2026-12-16 08:05");
  assert.equal(failureLine({ kind: "limit-reached", message: "full", resetsAt: null }, today), "Limit reached");
  assert.equal(failureLine({ kind: "limit-reached", message: "full" }, today), "Limit reached");
  assert.equal(failureLine({ kind: "limit-reached", message: "full", resetsAt: "not-a-date" }, today), "Limit reached");

  assert.equal(failureLine({ kind: "went-silent", message: "Agent idle for 600s" }, today), "Went silent");
  assert.equal(failureLine({ kind: "did-not-start", message: "setup failed" }, today), "Didn't start");
  assert.equal(failureLine({ kind: "stopped", message: "aborted" }, today), "Stopped");
  assert.equal(failureLine({ kind: "other", message: "First line of error\nSecond line\nThird line" }, today), "First line of error");
  assert.equal(failureLine({ kind: "other", message: "\n  Leading blank line\nSecond" }, today), "Leading blank line");
  assert.equal(failureLine(null, today), "");
});

test("ticketCard shows the failure line and escapes the full message as plain text", async () => {
  const { ticketCard } = await loadPageHelpers();
  const p = { name: "demo-failures" };
  const hostile = `<img src=x onerror=alert(1)> & **bold** \`code\`\nsecond line <script>boom()</script>`;
  const card = ticketCard(p, {
    id: "demo/06", outcome: "failed", startedBy: "run", attempts: 1, pullRequest: null,
    tokens: { total: null }, retroTokens: { total: null }, question: null, answered: null,
    failure: { kind: "other", message: hostile, limit: null, resetsAt: null },
    runs: [],
  });
  assert.match(card, /<details class="failure" data-q="fail\|demo-failures\|demo\/06">/);
  assert.match(card, /<summary class="t-failed">&lt;img src=x onerror=alert\(1\)&gt; &amp; \*\*bold\*\* `code`<\/summary>/);
  assert.match(card, /<pre class="failure-msg">&lt;img src=x onerror=alert\(1\)&gt; &amp; \*\*bold\*\* `code`\nsecond line &lt;script&gt;boom\(\)&lt;\/script&gt;<\/pre>/);
  assert.doesNotMatch(card, /<script>/);
  assert.doesNotMatch(card, /<img/);
  assert.doesNotMatch(card, /<b>bold<\/b>/);
  assert.doesNotMatch(card, /<code>code<\/code>/);
});

test("failed plan and failed merge show the same failure line; succeeded and older tickets do not", async () => {
  const { ticketCard, planRunHtml, outcomeWord } = await loadPageHelpers();
  const s = await get("/state");
  const t = byId(s.projects.find((p) => p.name === "demo-failures").tickets);
  const p = { name: "demo-failures" };

  // Failed plan
  const planHtml = planRunHtml(p, { slug: "planfail", plan: "ready", planRun: t["planfail/plan"] });
  assert.match(planHtml, /<b>plan<\/b>/);
  assert.match(planHtml, /<summary class="t-failed">Limit reached, resets /);
  assert.match(planHtml, /5-hour third-party usage limit reached/);

  // Failed merge (not-merged with merger failure)
  assert.equal(outcomeWord(t["demo/08"]), "not merged");
  const mergeHtml = ticketCard(p, t["demo/08"]);
  assert.match(mergeHtml, /<summary class="t-failed">Limit reached, resets /);
  assert.match(mergeHtml, /5-hour third-party usage limit reached/);
  assert.doesNotMatch(mergeHtml, /not merged: The merger failed/);

  // Non-merger not-merged without failure still shows its reason
  assert.equal(outcomeWord({ outcome: "not-merged", reason: "Checks are running.", failure: null, startedBy: "merge" }), "not merged: Checks are running.");

  // Succeeded after a failed attempt does not show the old failure
  const recoveredHtml = ticketCard(p, t["demo/07"]);
  assert.doesNotMatch(recoveredHtml, /class="failure"/);
  assert.doesNotMatch(recoveredHtml, /Limit reached/);

  // Succeeded merge after a failed merge does not show the old failure
  const mergedHtml = ticketCard(p, t["demo/09"]);
  assert.doesNotMatch(mergedHtml, /class="failure"/);
  assert.doesNotMatch(mergedHtml, /Limit reached/);

  // Older record without failure renders no failure element
  const oldState = s.projects.find((x) => x.name === "old-v7");
  for (const oldTicket of oldState.tickets) {
    assert.doesNotMatch(ticketCard({ name: "old-v7" }, oldTicket), /class="failure"/);
  }
});

test("failureLine formats local time and date using the host timezone, not UTC", async () => {
  const html = await readFile(INDEX, "utf8");
  const src = html.match(/const fmtResetTime = [\s\S]*?\nconst failureLine = [\s\S]*?\n};\n/)[0];
  const probe = `
    ${src}
    const now = new Date("2026-12-16T02:00:00.000Z"); // 2026-12-15 18:00 in America/Los_Angeles
    const sameLocalDay = "2026-12-16T04:57:00.000Z";  // 2026-12-15 20:57 local
    const nextLocalDay = "2026-12-16T08:05:00.000Z";  // 2026-12-16 00:05 local
    process.stdout.write(JSON.stringify([
      failureLine({ kind: "limit-reached", message: "m", resetsAt: sameLocalDay }, now),
      failureLine({ kind: "limit-reached", message: "m", resetsAt: nextLocalDay }, now),
    ]));
  `;
  const out = await new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ["-e", probe], { env: { ...process.env, TZ: "America/Los_Angeles" }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    p.stdout.on("data", (d) => { stdout += d; });
    p.stderr.on("data", (d) => { stderr += d; });
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve(stdout) : reject(new Error(`exit ${code}: ${stderr}`))));
  });
  assert.deepEqual(JSON.parse(out), ["Limit reached, resets 20:57", "Limit reached, resets 2026-12-16 00:05"]);
});

test("a later not-merged session without a failed merger does not inherit an older merger failure", async () => {
  const dir = join(projects, "merge-retry-checks");
  await mkdir(join(dir, ".isengard"), { recursive: true });
  const records = [
    { schemaVersion: 8, kind: "run", session: "m1", project: "merge-retry-checks", ticket: "f/01", ticketPath: "p", branch: "b", role: "merger", roleHash: "abc", provider: "antigravity", model: "opus", startedAt: "2026-12-15T18:00:00.000Z", endedAt: "2026-12-15T18:01:00.000Z", outcome: "failed", failure: { kind: "limit-reached", message: "limit hit", resetsAt: "2026-12-15T20:00:00.000Z" }, start: "new", tokens: { input: null, output: null, cacheRead: null, cacheWrite: null }, commits: [], retro: { outcome: "skipped", reason: "limit reached", tokens: { input: null, output: null, cacheRead: null, cacheWrite: null }, commits: [], findings: [] } },
    { schemaVersion: 8, kind: "ticket", session: "m1", project: "merge-retry-checks", ticket: "f/01", ticketPath: "p", branch: "b", startedAt: "2026-12-15T18:00:00.000Z", ticketBlob: null, startedBy: "merge", endedAt: "2026-12-15T18:01:01.000Z", outcome: "not-merged", pullRequest: "https://github.com/example/demo/pull/1", reason: "The merger failed: limit hit" },
    { schemaVersion: 8, kind: "ticket", session: "m2", project: "merge-retry-checks", ticket: "f/01", ticketPath: "p", branch: "b", startedAt: "2026-12-15T20:05:00.000Z", ticketBlob: null, startedBy: "merge", endedAt: "2026-12-15T20:05:02.000Z", outcome: "not-merged", pullRequest: "https://github.com/example/demo/pull/1", reason: "Checks are running." },
  ];
  await writeFile(join(dir, ".isengard", "runs.jsonl"), records.map((r) => JSON.stringify(r)).join("\n") + "\n");
  const s = await get("/state");
  const ticket = s.projects.find((p) => p.name === "merge-retry-checks").tickets[0];
  assert.equal(ticket.outcome, "not-merged");
  assert.equal(ticket.reason, "Checks are running.");
  assert.equal(ticket.failure, null);
});

test("ticketCard keeps opened failure details open across redraws and listedTicketHtml preserves the failure block", async () => {
  const { ticketCard, listedTicketHtml, openQs } = await loadPageHelpers();
  const p = { name: "demo-failures" };
  const rec = {
    id: "demo/03", outcome: "failed", startedBy: "run", attempts: 1, pullRequest: null,
    tokens: { total: null }, retroTokens: { total: null }, question: null, answered: null,
    failure: { kind: "went-silent", message: "Agent idle for 600 seconds", limit: null, resetsAt: null },
    runs: [],
  };
  assert.doesNotMatch(ticketCard(p, rec), /data-q="fail\|demo-failures\|demo\/03" open/);
  openQs.add("fail|demo-failures|demo/03");
  assert.match(ticketCard(p, rec), /data-q="fail\|demo-failures\|demo\/03" open/);

  const listed = listedTicketHtml(p, { id: "demo/03", title: "03: Went silent", state: "skipped", reason: "needs a human after failed", branch: "sandcastle/demo/03-silent", path: ".scratch/demo/issues/03-silent.md", record: rec });
  assert.match(listed, /03: Went silent/);
  assert.match(listed, /<summary class="t-failed">Went silent<\/summary>/);
  assert.match(listed, /<pre class="failure-msg">Agent idle for 600 seconds<\/pre>/);
});

test("ticketCard keeps an opened run's details open across redraws, and only that run's", async () => {
  const { ticketCard, openQs } = await loadPageHelpers();
  const tokens = { total: 1, input: 1, output: 0, cacheRead: 0, cacheWrite: 0 };
  const run = { role: "implementer", model: "m", outcome: "committed", tokens };
  const rec = { id: "f/01", tokens, runs: [run, run] };
  const runsOf = (project, ticket) => ticketCard({ name: project }, ticket).match(/<details class="run"[^>]*>/g);
  const closed = runsOf("demo", rec);
  const keys = closed.map((tag) => tag.match(/data-q="([^"]+)"/)?.[1]);
  assert.ok(keys.every(Boolean), "every run needs a key for the page to remember it");
  assert.equal(new Set(keys).size, 2);
  assert.ok(closed.every((tag) => !tag.includes(" open")));

  openQs.add(keys[1]);
  const isOpen = (project, ticket) => runsOf(project, ticket).map((tag) => tag.endsWith(" open>"));
  assert.deepEqual(isOpen("demo", rec), [false, true]);
  assert.deepEqual(isOpen("demo", { ...rec, runs: [run, run, run] }), [false, true, false], "a new run leaves the open one open");
  assert.deepEqual(isOpen("other", rec), [false, false]);
  assert.deepEqual(isOpen("demo", { ...rec, id: "f/02" }), [false, false]);
});

test("demo data includes a ticket that hit a limit", async () => {
  const { demoTickets, ticketCard } = await loadPageHelpers();
  const tickets = demoTickets("shire");
  const limited = tickets.find((t) => t.outcome === "failed" && t.failure?.kind === "limit-reached");
  assert.ok(limited, "demo data should have a failed ticket that hit a limit");
  assert.ok(limited.failure.resetsAt, "demo limit failure should have a reset time");
  assert.ok(limited.failure.message, "demo limit failure should have a full message");
  const card = ticketCard({ name: "demo-shire (fake)" }, limited);
  assert.match(card, /Limit reached, resets (?:\d{4}-\d{2}-\d{2} )?\d{2}:\d{2}/);
});

test("ticketCard shows a switched run's models and reason as plain text, and nothing for other runs", async () => {
  const { ticketCard } = await loadPageHelpers();
  const tokens = { total: 1, input: 1, output: 0, cacheRead: 0, cacheWrite: 0 };
  const card = (fields) => ticketCard({ name: "demo" }, { id: "f/01", tokens, runs: [{ role: "planner", model: "gemini-4-neon-high", outcome: "committed", tokens, ...fields }] });
  const switched = card({ switchedFrom: { model: "claude-opus-5-5-medium", reason: "at 3% <b>(minimum 10%)</b>" } });
  assert.match(switched, /<summary>planner · gemini-4-neon-high <span class="t-paused">instead of claude-opus-5-5-medium<\/span> · /);
  assert.ok(switched.includes("Ran on gemini-4-neon-high instead of claude-opus-5-5-medium: at 3% &lt;b&gt;(minimum 10%)&lt;/b&gt;</div>"));
  const plain = card({});
  assert.match(plain, /<summary>planner · gemini-4-neon-high · /);
  assert.doesNotMatch(plain, /instead of/);
  assert.equal(card({ switchedFrom: null }), plain);
});
