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
const PAUSED_ROOT = fileURLToPath(new URL("./fixtures/paused/projects/", import.meta.url));
const OLD_ROOT = fileURLToPath(new URL("./fixtures/planner/projects/", import.meta.url));

let tmp, projects, port, child;

const LOW_QUOTA_MSG = "antigravity's Claude / GPT Models: Five Hour Limit Remaining is at 4% (minimum 10%), resets 2026-12-15 20:57";

async function makeProject(name, root, fixture, { version = "0.14.0", slowRefusalMs = 0 } = {}) {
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
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(join(dir, "calls.jsonl"))}, JSON.stringify({ args }) + "\\n");
if (args[0] === "tickets") {
  process.stdout.write(fs.readFileSync(${JSON.stringify(ticketsPath)}, "utf8"));
  process.exit(0);
}
if (${slowRefusalMs} > 0 && (args.includes("demo/01") || args.includes("planhit") || args.includes("demo/05"))) {
  setTimeout(() => {
    console.error(${JSON.stringify(LOW_QUOTA_MSG)});
    process.exit(1);
  }, ${slowRefusalMs});
  return;
}
console.log("Started " + args.join(" "));
setTimeout(() => {}, 50);
`);
  await symlink("../@fredericogon/isengard/dist/cli.js", join(dir, "node_modules", ".bin", "isengard"));
  await chmod(cli, 0o755);
  return dir;
}

const get = async (path) => (await fetch(`http://127.0.0.1:${port}${path}`)).json();
const post = async (body) => {
  const res = await fetch(`http://127.0.0.1:${port}/action`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: `http://localhost:${port}` },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};
const byId = (list) => Object.fromEntries(list.map((t) => [t.id, t]));
const calls = async (name) =>
  (await readFile(join(projects, name, "calls.jsonl"), "utf8").catch(() => ""))
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));

before(async () => {
  tmp = await mkdtemp(join(tmpdir(), "palantir-paused-"));
  projects = join(tmp, "projects");
  await mkdir(projects);
  await makeProject("demo-paused", PAUSED_ROOT, "demo-paused");
  await makeProject("slow-quota", PAUSED_ROOT, "demo-paused", { slowRefusalMs: 4000 });
  await makeProject("older-plan", OLD_ROOT, "plan-trial", { version: "0.10.0" });
  await cp(join(PAUSED_ROOT, "session-quota-skip"), join(projects, "session-quota-skip"), { recursive: true });

  // Live watch project skipping a ticket for quota (pid set to this live test process)
  await cp(join(PAUSED_ROOT, "watch-quota-skip"), join(projects, "watch-quota-skip"), { recursive: true });
  const watchStatusPath = join(projects, "watch-quota-skip", ".isengard", "status.json");
  const watchStatus = JSON.parse(await readFile(watchStatusPath, "utf8"));
  watchStatus.watch.pid = process.pid;
  await writeFile(watchStatusPath, JSON.stringify(watchStatus));

  // Fresh watch-only project: no logs, no records, empty session id, only a live watch skipping for quota
  await mkdir(join(projects, "watch-only-quota", ".isengard"), { recursive: true });
  await writeFile(
    join(projects, "watch-only-quota", ".isengard", "status.json"),
    JSON.stringify({ ...watchStatus, session: "", skipped: [] }),
  );

  // Start server with its DEFAULT wait times (do NOT override PALANTIR_EARLY_EXIT_MS or PALANTIR_MERGE_WAIT_MS).
  child = spawn(process.execPath, [SERVER], {
    env: {
      ...process.env,
      PORT: "0",
      PROJECTS_DIR: projects,
      PALANTIR_CONFIG: join(tmp, "none.json"),
      ISENGARD_HOME: join(tmp, "no-home"),
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  port = await serverPort(child);
});

after(async () => {
  child?.removeAllListeners("exit");
  child?.kill();
  await rm(tmp, { recursive: true, force: true });
});

test("/state and /tickets expose paused tickets, paused plans, lowLimit, pause, and clear them once continued", async () => {
  const s = await get("/state");
  const t = byId(s.projects.find((p) => p.name === "demo-paused").tickets);

  // Hit limit while running reviewer
  assert.equal(t["demo/01"].outcome, "paused");
  assert.deepEqual(t["demo/01"].pause, { role: "reviewer", provider: "antigravity", question: null });
  assert.equal(t["demo/01"].failure.kind, "limit-reached");
  assert.equal(t["demo/01"].failure.resetsAt, "2026-12-15T20:57:00.000Z");
  assert.equal(t["demo/01"].lowLimit, null);

  // Quota low before reviewer started (with reset time)
  assert.equal(t["demo/02"].outcome, "paused");
  assert.deepEqual(t["demo/02"].pause, { role: "reviewer", provider: "claude-code", question: null });
  assert.equal(t["demo/02"].failure, null);
  assert.equal(t["demo/02"].lowLimit.limit, "5-hour");
  assert.equal(t["demo/02"].lowLimit.resetsAt, "2026-12-16T08:05:00.000Z");
  assert.match(t["demo/02"].lowLimit.reason, /claude-code's 5-hour is at 4%/);

  // Quota low before reviewer started (unknown reset time)
  assert.equal(t["demo/03"].outcome, "paused");
  assert.equal(t["demo/03"].lowLimit.resetsAt, null);

  // Continued after pause and finished -> pause and lowLimit cleared
  assert.equal(t["demo/05"].outcome, "done");
  assert.equal(t["demo/05"].pause, null);
  assert.equal(t["demo/05"].lowLimit, null);
  assert.equal(t["demo/05"].failure, null);

  // Paused plans in records
  assert.equal(t["planhit/plan"].outcome, "paused");
  assert.equal(t["planhit/plan"].failure.kind, "limit-reached");
  assert.equal(t["planlow/plan"].outcome, "paused");
  assert.equal(t["planlow/plan"].lowLimit.limit, "5-hour");

  // /tickets schema v4 carries paused, planPaused, and provider
  const r = await get("/tickets?project=demo-paused");
  assert.equal(r.listVersion, 4);
  assert.deepEqual(r.providers, ["claude-code", "antigravity"]);
  const listed = byId(r.features.flatMap((f) => f.tickets));
  assert.equal(listed["demo/01"].state, "paused");
  assert.equal(listed["demo/01"].ready, true);
  assert.equal(listed["demo/01"].provider, "antigravity");
  assert.deepEqual(listed["demo/01"].paused, { role: "reviewer", limit: "5-hour third-party", resetsAt: "2026-12-15T20:57:00.000Z" });
  assert.equal(listed["demo/02"].provider, "claude-code");
  assert.equal(listed["demo/04"].state, "ready");
  assert.equal(listed["demo/04"].paused, null);

  const planHit = r.features.find((f) => f.slug === "planhit");
  assert.equal(planHit.plan, "paused");
  assert.deepEqual(planHit.planPaused, { role: "reviewer", limit: "5-hour third-party", resetsAt: "2026-12-15T20:57:00.000Z" });
  const planLow = r.features.find((f) => f.slug === "planlow");
  assert.equal(planLow.plan, "paused");
  assert.deepEqual(planLow.planPaused, { role: "reviewer", limit: "5-hour", resetsAt: "2026-12-15T20:57:00.000Z" });
  const planReady = r.features.find((f) => f.slug === "planready");
  assert.equal(planReady.plan, "ready");
  assert.equal(planReady.planPaused, null);
});

test("projects on an older Isengard without pause fields work as before", async () => {
  const s = await get("/state");
  const old = s.projects.find((p) => p.name === "older-plan");
  assert.ok(old.tickets.length > 0);
  for (const t of old.tickets) {
    assert.equal(t.lowLimit, null);
    assert.equal(t.pause, null);
  }
  const r = await get("/tickets?project=older-plan");
  assert.equal(r.listVersion, 2);
  for (const f of r.features) {
    assert.equal(f.planPaused, null);
    for (const t of f.tickets) assert.equal(t.paused, null);
  }
});

test("plan action allows a paused plan and runs `plan <feature>` detached", async () => {
  const r = await post({ project: "demo-paused", action: "plan", feature: "planlow" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const c = (await calls("demo-paused")).filter((x) => x.args[0] === "plan");
  assert.deepEqual(c.at(-1).args, ["plan", "planlow"]);
});

test("Run, Plan and Merge return Isengard's quota refusal even when it takes 4 seconds to arrive", async () => {
  const [runRes, planRes, mergeRes] = await Promise.all([
    post({ project: "slow-quota", action: "run-ticket", ticket: "demo/01" }),
    post({ project: "slow-quota", action: "plan", feature: "planhit" }),
    post({ project: "slow-quota", action: "merge", ticket: "demo/05" }),
  ]);
  for (const [label, r] of [["run-ticket", runRes], ["plan", planRes], ["merge", mergeRes]]) {
    assert.equal(r.status, 409, `${label} should return 409, got ${r.status}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.error, LOW_QUOTA_MSG);
  }
});

test("sessions and watches that skipped tickets for quota expose the skip reason in /state", async () => {
  const s = await get("/state");
  const sess = s.projects.find((p) => p.name === "session-quota-skip");
  assert.ok(sess, "session-only quota-skipped project should appear in /state");
  assert.equal(sess.session.skipped.length, 1);
  assert.equal(sess.session.skipped[0].ticket, "feat/01");
  assert.equal(sess.session.skipped[0].reason, LOW_QUOTA_MSG);

  const watched = s.projects.find((p) => p.name === "watch-quota-skip");
  assert.ok(watched?.watch?.alive);
  assert.equal(watched.watch.skipped.length, 1);
  assert.equal(watched.watch.skipped[0].ticket, "feat/01");
  assert.equal(watched.watch.skipped[0].reason, LOW_QUOTA_MSG);

  const watchOnly = s.projects.find((p) => p.name === "watch-only-quota");
  assert.ok(watchOnly, "live watch project with no logs, records, or session should still appear in /state");
  assert.equal(watchOnly.session, null);
  assert.equal(watchOnly.watch.alive, true);
  assert.equal(watchOnly.watch.skipped[0].reason, LOW_QUOTA_MSG);
});

async function loadPageHelpers() {
  const html = await readFile(INDEX, "utf8");
  const escSrc = html.match(/const esc = .*\n/)[0];
  const helpersSrc = html.match(/const fmtNum = [\s\S]*?\nconst ticketCard = [\s\S]*?\n};\n/)[0];
  const stateAndPlanSrc = html.match(/const STATE_WORDS = [\s\S]*?\nconst listedTicketHtml = [\s\S]*?\n};\n/)[0];
  const actionsSrc = html.match(/const ACTION_NEEDS = [\s\S]*?\nconst limitsOf = .*\n/)[0];
  const confirmSrc = html.match(/function confirmText\([\s\S]*?\n}\n/)[0];
  const providerSrc = html.match(/const providersOfList = [\s\S]*?\nasync function askProvider\([\s\S]*?\n}\n/)[0];
  const bannerSrc = html.match(/const watchLine = [\s\S]*?\nconst queueBanner = [\s\S]*?\n};\n/)[0];
  const demoSrc = html.match(/function demoTickets\(feat\) \{[\s\S]*?\n}\n/)[0];
  const demoListSrc = html.match(/function demoTicketList\(p\) \{[\s\S]*?\n}\n/)[0];

  const fn = new Function(
    "addEventListener", "ago", "pullHtml",
    `${escSrc}\n${helpersSrc}\n${stateAndPlanSrc}\n${actionsSrc}\n${confirmSrc}\n${providerSrc}\n${bannerSrc}\n${demoSrc}\n${demoListSrc}\nreturn {
      fmtResetTime, failureLine, lowLimitLine, pausedLine, failureHtml, outcomeWord,
      ticketCard, STATE_WORDS, STATE_CHIP, PLAN_WORDS, PLAN_CHIP, planChip, planButton,
      planRunHtml, listedTicketHtml, ticketActionsHtml, actionsHtml, actionBtn,
      confirmText, providersOfList, keepsProvider, askProvider, startingText,
      pendingActions, actionReplies, watchLine, queueBanner, demoTickets, demoTicketList, openQs
    };`,
  );
  return {
    html,
    ...fn(() => {}, () => "1m ago", () => ""),
  };
}

test("paused tickets and paused plans have their own chip, distinct from failed and awaiting review", async () => {
  const { html, STATE_CHIP, STATE_WORDS, PLAN_CHIP, PLAN_WORDS, planChip, listedTicketHtml, ticketCard } = await loadPageHelpers();

  assert.match(html, /--pause:\s*#/);
  assert.match(html, /\.c-paused\s*\{\s*background:\s*var\(--pause\)/);

  assert.equal(STATE_WORDS.paused, "paused");
  assert.equal(STATE_CHIP.paused, "paused");
  assert.notEqual(STATE_CHIP.paused, STATE_CHIP.skipped);
  assert.notEqual(STATE_CHIP.paused, STATE_CHIP["awaiting-review"]);

  assert.equal(PLAN_WORDS.paused, "plan paused");
  assert.equal(PLAN_CHIP.paused, "paused");
  assert.notEqual(PLAN_CHIP.paused, PLAN_CHIP["awaiting-review"]);

  const p = { name: "demo-paused", isengardInstalled: true, isengardVersion: "0.14.0" };
  const pausedTicketHtml = listedTicketHtml(p, {
    id: "demo/01", title: "01: Reviewer hit limit", state: "paused", ready: true, reason: null,
    path: ".scratch/demo/issues/01-hit-limit.md", branch: "sandcastle/demo/01-hit-limit",
    provider: "antigravity", paused: { role: "reviewer", limit: "5-hour third-party", resetsAt: "2026-12-15T20:57:00.000Z" },
    record: {
      id: "demo/01", outcome: "paused", startedBy: "run", attempts: 1, pullRequest: null,
      tokens: { total: null }, retroTokens: { total: null }, question: null, answered: null,
      pause: { role: "reviewer", provider: "antigravity", question: null },
      failure: { kind: "limit-reached", message: "limit hit", limit: "5-hour third-party", resetsAt: "2026-12-15T20:57:00.000Z" },
      lowLimit: null, runs: [],
    },
  });
  assert.match(pausedTicketHtml, /<span class="chip c-paused">paused<\/span>/);
  assert.equal((pausedTicketHtml.match(/class="chip c-paused"/g) ?? []).length, 1, "should not duplicate paused chip");

  const pausedPlanChip = planChip({ slug: "planlow", plan: "paused" });
  assert.match(pausedPlanChip, /<span class="chip c-paused">plan paused<\/span>/);

  // Fallback ticketCard without listedTicketHtml still shows the paused chip
  const standaloneCard = ticketCard(p, {
    id: "demo/02", outcome: "paused", startedBy: "run", attempts: 1, pullRequest: null,
    tokens: { total: null }, retroTokens: { total: null }, question: null, answered: null,
    pause: { role: "reviewer", provider: "claude-code", question: null },
    failure: null,
    lowLimit: { limit: "5-hour", resetsAt: "2026-12-15T20:57:00.000Z", reason: "claude-code's 5-hour is at 4%" },
    runs: [],
  });
  assert.match(standaloneCard, /<span class="chip c-paused">paused<\/span>/);
});

test("paused line formats Limit reached vs Quota low with local time, date when not today, and unknown reset", async () => {
  const { pausedLine, ticketCard, planRunHtml } = await loadPageHelpers();
  const today = new Date(2026, 11, 15, 14, 0, 0);
  const sameDay = new Date(2026, 11, 15, 20, 57, 0).toISOString();
  const nextDay = new Date(2026, 11, 16, 8, 5, 0).toISOString();

  // Hit limit while running
  assert.equal(pausedLine({ failure: { kind: "limit-reached", message: "m", resetsAt: sameDay }, lowLimit: null }, today), "Limit reached, resets 20:57");
  assert.equal(pausedLine({ failure: { kind: "limit-reached", message: "m", resetsAt: nextDay }, lowLimit: null }, today), "Limit reached, resets 2026-12-16 08:05");
  assert.equal(pausedLine({ failure: { kind: "limit-reached", message: "m", resetsAt: null }, lowLimit: null }, today), "Limit reached");

  // Role never started (low quota)
  assert.equal(pausedLine({ failure: null, lowLimit: { limit: "5-hour", resetsAt: sameDay, reason: "low" } }, today), "Quota low, resets 20:57");
  assert.equal(pausedLine({ failure: null, lowLimit: { limit: "5-hour", resetsAt: nextDay, reason: "low" } }, today), "Quota low, resets 2026-12-16 08:05");
  assert.equal(pausedLine({ failure: null, lowLimit: { limit: "5-hour", resetsAt: null, reason: "low" } }, today), "Quota low");

  // Host timezone check (America/Los_Angeles)
  const html = await readFile(INDEX, "utf8");
  const src = html.match(/const fmtResetTime = [\s\S]*?\nconst pausedLine = [\s\S]*?\n};\n/)[0];
  const probe = `
    ${src}
    const now = new Date("2026-12-16T02:00:00.000Z"); // 2026-12-15 18:00 America/Los_Angeles
    const sameLocal = "2026-12-16T04:57:00.000Z";     // 2026-12-15 20:57 local
    const nextLocal = "2026-12-16T08:05:00.000Z";     // 2026-12-16 00:05 local
    process.stdout.write(JSON.stringify([
      pausedLine({ lowLimit: { limit: "5-hour", resetsAt: sameLocal, reason: "r" } }, now),
      pausedLine({ lowLimit: { limit: "5-hour", resetsAt: nextLocal, reason: "r" } }, now),
    ]));
  `;
  const tzOut = await new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ["-e", probe], { env: { ...process.env, TZ: "America/Los_Angeles" }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    p.stdout.on("data", (d) => { stdout += d; });
    p.stderr.on("data", (d) => { stderr += d; });
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve(stdout) : reject(new Error(`exit ${code}: ${stderr}`))));
  });
  assert.deepEqual(JSON.parse(tzOut), ["Quota low, resets 20:57", "Quota low, resets 2026-12-16 00:05"]);

  // Rendered on real fixtures (paused ticket and paused plan)
  const s = await get("/state");
  const t = byId(s.projects.find((x) => x.name === "demo-paused").tickets);
  const proj = { name: "demo-paused" };
  const hitCard = ticketCard(proj, t["demo/01"]);
  assert.match(hitCard, /Limit reached, resets /);
  assert.match(hitCard, /paused at reviewer/);
  assert.match(hitCard, /5-hour third-party usage limit reached/);

  const lowCard = ticketCard(proj, t["demo/02"]);
  assert.match(lowCard, /Quota low, resets /);
  assert.match(lowCard, /claude-code's 5-hour is at 4%/);

  const unknownCard = ticketCard(proj, t["demo/03"]);
  assert.match(unknownCard, /<summary class="t-paused">Quota low<\/summary>/);

  const planHitHtml = planRunHtml(proj, { slug: "planhit", plan: "paused", planRun: t["planhit/plan"] });
  assert.match(planHitHtml, /<b>plan<\/b>/);
  assert.match(planHitHtml, /Limit reached, resets /);

  const planLowHtml = planRunHtml(proj, { slug: "planlow", plan: "paused", planRun: t["planlow/plan"] });
  assert.match(planLowHtml, /<b>plan<\/b>/);
  assert.match(planLowHtml, /Quota low, resets /);
});

test("Run and Plan are offered for paused work in the same place as unstarted work", async () => {
  const { ticketActionsHtml, planButton } = await loadPageHelpers();
  const idle = { name: "demo-paused", isengardInstalled: true, isengardVersion: "0.14.0", session: null, watch: null };
  const alive = { ...idle, session: { state: "running" } };

  const readyActions = ticketActionsHtml(idle, { id: "demo/04", state: "ready", ready: true });
  const pausedActions = ticketActionsHtml(idle, { id: "demo/01", state: "paused", ready: true });
  assert.match(readyActions, /data-act="run-ticket"[^>]*>Run<\/button>/);
  assert.match(pausedActions, /data-act="run-ticket"[^>]*data-ticket="demo\/01"[^>]*>Run<\/button>/);
  assert.equal(ticketActionsHtml(alive, { id: "demo/01", state: "paused", ready: true }), "");

  const readyPlan = planButton(idle, { slug: "planready", plan: "ready" });
  const pausedPlan = planButton(idle, { slug: "planlow", plan: "paused" });
  assert.match(readyPlan, /data-act="plan"[^>]*>Plan<\/button>/);
  assert.match(pausedPlan, /data-act="plan"[^>]*data-feature="planlow"[^>]*>Plan<\/button>/);
  assert.equal(planButton(alive, { slug: "planlow", plan: "paused" }), "");
});

test("with two providers, paused tickets are not asked for a provider and say which provider they continue on", async () => {
  const { keepsProvider, confirmText, html } = await loadPageHelpers();
  const r = await get("/tickets?project=demo-paused");
  const p = { name: "demo-paused", limits: { maxTickets: null, intervalMinutes: 5, maxTicketsPerDay: 10 } };

  const all = r.features.flatMap((f) => f.tickets);
  const pausedTicket = all.find((t) => t.id === "demo/01");
  const readyTicket = all.find((t) => t.id === "demo/04");
  assert.equal(keepsProvider(pausedTicket), true);
  assert.equal(keepsProvider({ state: "answered" }), true);
  assert.equal(keepsProvider(readyTicket), false);

  // Click handler skips askProvider when all taken tickets keep their provider (answered or paused)
  assert.match(html, /taken\.every\(keepsProvider\)/);

  // Single paused ticket confirmation names the provider it continues on
  const singleConfirm = confirmText(p, "run-ticket", "demo/01", r, null);
  assert.match(singleConfirm, /antigravity/);
  assert.match(singleConfirm, /demo\/01/);

  // Run ready tickets when every ready ticket is paused lists each ticket with its provider
  const pausedOnlyList = {
    ...r,
    features: [{ ...r.features[0], tickets: all.filter((t) => t.state === "paused") }],
  };
  const allPausedConfirm = confirmText(p, "run", null, pausedOnlyList, null);
  assert.match(allPausedConfirm, /demo\/01.*antigravity/);
  assert.match(allPausedConfirm, /demo\/02.*claude-code/);

  // askProvider dialog separates paused tickets from choosing and shows their provider
  assert.match(html, /Continuing paused tickets/);
});

test("starting normally gives visible feedback while waiting and there is no button to ignore the quota", async () => {
  const { html, startingText, actionsHtml, pendingActions, actionReplies } = await loadPageHelpers();
  const p = { name: "demo-paused", isengardInstalled: true, isengardVersion: "0.14.0", session: null, watch: null };
  const d = { source: "isengard", features: [{ tickets: [{ id: "demo/01", ready: true }] }] };

  assert.match(startingText("run-ticket", "demo/01"), /demo\/01/);
  assert.match(startingText("run"), /ready tickets/i);
  assert.match(startingText("plan", null, "planhit"), /planhit/);
  assert.match(startingText("merge", "demo/05"), /demo\/05/);
  assert.match(startingText("watch"), /watch/i);

  pendingActions.add(p.name);
  actionReplies.set(p.name, { ok: true, text: startingText("run-ticket", "demo/01") });
  const waitingHtml = actionsHtml(p, d);
  assert.match(waitingHtml, /Starting demo\/01/);
  assert.match(waitingHtml, /<button data-act="run"[^>]*disabled/);
  pendingActions.delete(p.name);
  actionReplies.delete(p.name);

  // No ignore-quota button or flag anywhere in Palantír
  const serverSrc = await readFile(SERVER, "utf8");
  assert.doesNotMatch(html, /ignore-quota|ignoreQuota|Ignore quota/i);
  assert.doesNotMatch(serverSrc, /ignore-quota|ignoreQuota/i);
});

test("the spec queue shows quota skips from a session or Watch", async () => {
  const { queueBanner, watchLine } = await loadPageHelpers();
  const s = await get("/state");
  const sess = s.projects.find((p) => p.name === "session-quota-skip").session;
  const watch = s.projects.find((p) => p.name === "watch-quota-skip").watch;

  const sessHtml = queueBanner({ session: sess }, "feat");
  assert.match(sessHtml, /<b>SKIPPED<\/b>/);
  assert.match(sessHtml, /feat\/01/);
  assert.match(sessHtml, /Five Hour Limit Remaining is at 4%/);

  const watchHtml = queueBanner({ watch }, "feat");
  assert.match(watchHtml, /<b>SKIPPED<\/b>/);
  assert.match(watchHtml, /feat\/01/);
  assert.match(watchHtml, /Five Hour Limit Remaining is at 4%/);
  assert.match(watchLine(watch), /<b>WATCH<\/b>/);
  assert.doesNotMatch(watchLine(watch), /SKIPPED|feat\/01/);
});

test("the spec queue filters queued and skipped tickets by exact feature", async () => {
  const { queueBanner } = await loadPageHelpers();
  const skip = { ticket: "feat/02", reason: "blocked by <review>" };
  const project = {
    session: {
      queue: [{ ticket: "feat/01" }, { ticket: "feat-next/01" }],
      skipped: [skip, { ticket: "feat-next/02", reason: "awaiting review" }],
    },
    watch: { skipped: [skip, { ticket: "feat/03", reason: "daily cap reached" }] },
  };

  const html = queueBanner(project, "feat");
  assert.match(html, /<b>QUEUED<\/b> feat\/01/);
  assert.match(html, /<b>SKIPPED<\/b> feat\/02.*blocked by &lt;review&gt;/);
  assert.match(html, /feat\/03.*daily cap reached/);
  assert.doesNotMatch(html, /feat-next/);
  assert.equal(html.match(/feat\/02/g).length, 1);
  assert.equal(queueBanner(project, "empty"), "");
  assert.equal(queueBanner(project), "");
});

test("demo data includes a paused ticket", async () => {
  const { demoTickets, demoTicketList, listedTicketHtml } = await loadPageHelpers();
  const tickets = demoTickets("shire");
  const paused = tickets.find((t) => t.outcome === "paused");
  assert.ok(paused, "demoTickets should include a paused ticket");
  assert.ok(paused.pause?.role, "demo paused ticket should record the role it continues from");
  assert.ok(paused.pause?.provider, "demo paused ticket should record the provider it continues on");
  assert.ok(paused.lowLimit || paused.failure, "demo paused ticket should record why it paused");

  const p = { name: "demo-shire (fake)", demoPlace: "shire", tickets };
  const list = demoTicketList(p);
  const listed = list.features.flatMap((f) => f.tickets).find((t) => t.state === "paused");
  assert.ok(listed, "demoTicketList should include a paused ticket");
  assert.equal(listed.ready, true);
  assert.ok(listed.provider);
  assert.ok(listed.paused);
  const html = listedTicketHtml(p, listed);
  assert.match(html, /<span class="chip c-paused">paused<\/span>/);
  assert.match(html, /Quota low, resets (?:\d{4}-\d{2}-\d{2} )?\d{2}:\d{2}/);
});
