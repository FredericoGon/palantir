import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { serverPort } from "./server-ready.mjs";
import { mkdtemp, mkdir, readFile, writeFile, utimes, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SERVER = fileURLToPath(new URL("../server.mjs", import.meta.url));
const INDEX = fileURLToPath(new URL("../index.html", import.meta.url));

let tmp, projects, port, child;

async function writeLog(project, file, text, ageMs = 0) {
  const dir = join(projects, project, ".sandcastle", "logs");
  await mkdir(dir, { recursive: true });
  const path = join(dir, file);
  await writeFile(path, text);
  const when = new Date(Date.now() - ageMs);
  await utimes(path, when, when);
}

const log = (agent, tail = "") =>
  `--- Run started: 2026-01-01T10:00:00Z ---\n  Agent: ${agent}\n  Branch: sandcastle/${agent}\nAgent started\nRead(file.txt)\n${tail}`;

async function state() {
  const res = await fetch(`http://127.0.0.1:${port}/state`);
  return res.json();
}

before(async () => {
  tmp = await mkdtemp(join(tmpdir(), "palantir-test-"));
  projects = join(tmp, "projects");
  await mkdir(projects);

  await writeLog("alpha", "implementer-feat-01.log", log("implementer-feat-01", "Run complete\n"));
  await writeLog("alpha", "reviewer-feat-01.log", log("reviewer-feat-01", "Run failed: boom\n"));
  await writeLog("alpha", "implementer-feat-02.log", log("implementer-feat-02"), 0);
  await writeLog("alpha", "implementer-feat-03.log", log("implementer-feat-03"), 10 * 60_000);
  const T = (m) => `2026-02-01T10:${m}:00Z`;
  const tok = (input, output, cacheRead, cacheWrite) => ({ input, output, cacheRead, cacheWrite });
  const run2 = (role, ticket, session, start, end, outcome, tokens) => ({ schemaVersion: 2, kind: "run", session, project: "beta", ticket, ticketPath: `.scratch/${ticket.split("/")[0]}/issues/${ticket.split("/")[1]}-x.md`, role, provider: "claude-code", model: "opus", startedAt: T(start), endedAt: T(end), outcome, tokens, branch: "b", commits: [] });
  const ticket2 = (ticket, session, end, outcome, pullRequest) => ({ schemaVersion: 2, kind: "ticket", session, project: "beta", ticket, ticketPath: "p", branch: "b", endedAt: T(end), outcome, pullRequest });
  const v1 = { schemaVersion: 1, project: "beta", ticket: "feat/02", ticketPath: "p", role: "implementer", provider: null, model: "opus", startedAt: T("00"), endedAt: T("05"), outcome: "done", tokens: tok(5, 5, 5, 5), branch: "b", commits: [], pullRequest: "https://github.com/o/r/pull/2" };
  const recs = [
    v1,
    { ...v1, role: "reviewer", startedAt: T("05"), endedAt: T("07") },
    { ...v1, startedAt: T("08"), endedAt: T("09") },
    run2("implementer", "feat/01", "s1", "10", "20", "committed", tok(10, 20, 30, 40)),
    run2("reviewer", "feat/01", "s1", "20", "25", "no-commits", tok(1, 2, 3, 4)),
    ticket2("feat/01", "s1", "25", "failed", null),
    run2("implementer", "feat/01", "s2", "30", "40", "committed", tok(null, null, null, null)),
    ticket2("feat/01", "s2", "41", "done", "https://github.com/o/r/pull/1"),
  ];
  await mkdir(join(projects, "beta", ".isengard"), { recursive: true });
  await writeFile(join(projects, "beta", ".isengard", "runs.jsonl"), recs.map((r) => JSON.stringify(r)).join("\n") + "\n");
  await writeLog("beta", "implementer-feat-01.log", log("implementer-feat-01", "Run failed: log says failed\n").replace("2026-01-01T10:00:00Z", T("29")));
  await writeLog("beta", "reviewer-feat-01.log", log("reviewer-feat-01").replace("2026-01-01T10:00:00Z", T("20")));
  await mkdir(join(projects, "empty", ".sandcastle", "logs"), { recursive: true });
  await mkdir(join(projects, "no-sandcastle"), { recursive: true });

  const config = join(tmp, "palantir.config.json");
  await writeFile(config, JSON.stringify({ places: { alpha: "shire" }, roles: { implementer: "sam" } }));

  child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, PORT: "0", PROJECTS_DIR: projects, PALANTIR_CONFIG: config, ISENGARD_HOME: join(tmp, "no-home") },
    stdio: ["ignore", "pipe", "inherit"],
  });
  port = await serverPort(child);
});

after(async () => {
  child?.removeAllListeners("exit");
  child?.kill();
  await rm(tmp, { recursive: true, force: true });
});

const run = (s, file) => s.projects.find((p) => p.name === "alpha").runs.find((r) => r.file === file);

test("a run ending with Run complete is done", async () => {
  assert.equal(run(await state(), "implementer-feat-01.log").status, "done");
});

test("a run with a failure marker is failed", async () => {
  const r = run(await state(), "reviewer-feat-01.log");
  assert.equal(r.status, "failed");
  assert.match(r.error, /^Run failed/);
});

test("a run with no end marker and a fresh log is running", async () => {
  assert.equal(run(await state(), "implementer-feat-02.log").status, "running");
});

test("a run with no end marker and an old log is stalled", async () => {
  assert.equal(run(await state(), "implementer-feat-03.log").status, "stalled");
});

test("a run's role comes from its name", async () => {
  const s = await state();
  assert.equal(run(s, "implementer-feat-01.log").role, "implementer");
  assert.equal(run(s, "reviewer-feat-01.log").role, "reviewer");
});

test("a project's place and role names come from the config", async () => {
  const s = await state();
  assert.equal(s.config.places.alpha, "shire");
  assert.equal(s.config.roles.implementer, "sam");
});

test("projects with no Sandcastle logs are left out", async () => {
  const names = (await state()).projects.map((p) => p.name);
  assert.deepEqual(names, ["alpha", "beta"]);
});

test("projects named in the config's order come first, the rest follow by name", async () => {
  const config = join(tmp, "palantir.config.json");
  const before = await readFile(config, "utf8");
  await writeFile(config, JSON.stringify({ ...JSON.parse(before), order: ["beta"] }));
  try {
    assert.deepEqual((await state()).projects.map((p) => p.name), ["beta", "alpha"]);
  } finally {
    await writeFile(config, before);
  }
});

const beta = async () => (await state()).projects.find((p) => p.name === "beta");
const ticketOf = async (id) => (await beta()).tickets.find((t) => t.id === id);

test("tickets carry runs, total tokens, attempts and the pull request", async () => {
  const t = await ticketOf("feat/01");
  assert.equal(t.attempts, 2);
  assert.equal(t.outcome, "done");
  assert.equal(t.pullRequest, "https://github.com/o/r/pull/1");
  assert.equal(t.runs.length, 3);
  assert.deepEqual(t.runs.map((r) => [r.role, r.outcome, r.durationMs]), [["implementer", "committed", 600000], ["reviewer", "no-commits", 300000], ["implementer", "committed", 600000]]);
  assert.deepEqual(t.tokens, { total: 110, output: 22, input: 11, cacheRead: 33, cacheWrite: 44 });
  assert.equal(t.runs[0].tokens.total, 100);
  assert.equal(t.runs[2].tokens.total, null);
});

test("version 1 records count one attempt per pipeline, with unknown tokens", async () => {
  const t = await ticketOf("feat/02");
  assert.equal(t.runs.length, 3);
  assert.equal(t.attempts, 2);
  assert.equal(t.outcome, "done");
  assert.equal(t.pullRequest, "https://github.com/o/r/pull/2");
  assert.equal(t.tokens.total, null);
  assert.equal(t.runs[0].tokens.total, null);
  assert.equal(t.runs[0].tokens.output, null);
});

test("a run with a record and a log takes role, outcome and duration from the record", async () => {
  const p = await beta();
  const r = p.runs.find((x) => x.file === "implementer-feat-01.log");
  assert.equal(r.record, true);
  assert.equal(r.status, "done");
  assert.equal(r.outcome, "committed");
  assert.equal(r.durationMs, 600000);
  assert.equal(r.tokens.total, null);
});

test("a log from before a record's run is not taken over by it, and logs without records stay as before", async () => {
  const p = await beta();
  const r = p.runs.find((x) => x.file === "reviewer-feat-01.log");
  assert.equal(r.record, true);
  assert.equal(r.outcome, "no-commits");
  const a = run(await state(), "implementer-feat-01.log");
  assert.equal(a.record, undefined);
  assert.equal(a.status, "done");
  assert.deepEqual((await state()).projects.find((x) => x.name === "alpha").tickets, []);
});

// ---------- live status ----------
const ref = (n) => ({ ticket: `feat/0${n}`, path: `.scratch/feat/issues/0${n}.md`, title: `Ticket ${n}` });
async function writeStatus(project, overrides = {}, ageMs = 0) {
  const dir = join(projects, project, ".isengard");
  await mkdir(dir, { recursive: true });
  const status = {
    schemaVersion: 1, session: `s-${project}`, startedAt: "2026-03-01T10:00:00Z", isengardVersion: "0.2.0", pid: process.pid,
    state: "running", queue: [ref(3)], skipped: [{ ...ref(4), reason: "blocked" }],
    current: { ...ref(2), role: "reviewer", startedAt: "2026-03-01T10:05:00Z", pipeline: [{ role: "implementer", state: "done" }, { role: "reviewer", state: "working" }] },
    finished: [{ ...ref(1), outcome: "done", pullRequest: "https://github.com/o/r/pull/9" }],
    updatedAt: new Date(Date.now() - ageMs).toISOString(), ...overrides,
  };
  await writeFile(join(dir, "status.json"), JSON.stringify(status));
}
const sessionOf = async (name) => (await state()).projects.find((p) => p.name === name)?.session;

test("a fresh running status from a live process is a running session with its progress", async () => {
  await writeStatus("gamma");
  // Named the way Sandcastle names logs: sandcastle-<branch>-<run name>.log
  await writeLog("gamma", "sandcastle-sandcastle-feat-02-x-reviewer-feat-02.log", log("reviewer-feat-02", "Edit(a.ts)\nBash(npm test)\n"));
  const se = await sessionOf("gamma");
  assert.equal(se.state, "running");
  assert.equal(se.done, 1);
  assert.equal(se.total, 3);
  assert.equal(se.current.role, "reviewer");
  assert.equal(se.current.position, 2);
  assert.deepEqual(se.queue.map((q) => q.ticket), ["feat/03"]);
  assert.deepEqual(se.skipped.map((q) => [q.ticket, q.reason]), [["feat/04", "blocked"]]);
  assert.equal(se.finished[0].pullRequest, "https://github.com/o/r/pull/9");
  assert.equal(se.isengardVersion, "0.2.0");
});

test("the current run's latest actions come from the log matched by run name", async () => {
  await writeLog("gamma", "implementer-feat-02.log", log("implementer-feat-02", "Grep(other)\n"));
  const se = await sessionOf("gamma");
  const tools = se.current.actions.filter((a) => a.kind === "tool").map((a) => a.tool);
  assert.deepEqual(tools, ["Read", "Edit", "Bash"]);
});

const CODEX_SCRIPT = `Bash(/bin/bash -lc "set -e
cd engine
engine/node_modules/.bin/prettier --check test/action.test.mjs")
`;
const actionsOf = async (tail) => {
  await writeLog("alpha", "actions-feat-09.log", log("actions-feat-09", tail));
  return run(await state(), "actions-feat-09.log");
};
const kindsAndTexts = (r) => r.actions.filter((a) => a.kind !== "phase").map((a) => [a.kind, a.text]);

test("an unindented line of a multi-line command is part of the command, not the agent's text", async () => {
  const r = await actionsOf(CODEX_SCRIPT);
  assert.deepEqual(kindsAndTexts(r), [
    ["tool", "file.txt"],
    ["tool", '/bin/bash -lc "set -e cd engine engine/node_modules/.bin/prettier --check test/action.test.mjs"'],
  ]);
  assert.equal(r.toolCalls, 2);
});

test("a here-document's lines are neither text, tool calls nor failures of the run", async () => {
  const r = await actionsOf("Bash(cat > notes.md <<'EOF'\nRun failed: sample\nRead(sample.txt)\nEOF)\nAll written.\n");
  assert.equal(r.status, "running");
  assert.equal(r.error, null);
  assert.equal(r.toolCalls, 2);
  assert.deepEqual(kindsAndTexts(r).at(-1), ["text", "All written."]);
});

test("a one-line command is shown without the log's closing bracket", async () => {
  assert.deepEqual(kindsAndTexts(await actionsOf("Bash(echo $(date))\n")).at(-1), ["tool", "echo $(date)"]);
});

test("each line of the agent's text is an action, and the completion signal is a phase", async () => {
  const r = await actionsOf("First line.\n\nSecond line.\n<promise>COMPLETE</promise>\nAgent stopped\n");
  assert.deepEqual(r.actions.slice(-4), [
    { kind: "text", text: "First line." }, { kind: "text", text: "Second line." },
    { kind: "phase", text: "signalled COMPLETE" }, { kind: "phase", text: "Agent stopped" },
  ]);
  assert.equal(r.phase, "wrapping up");
});

test("an agent's sentence about a timeout does not fail its run", async () => {
  const r = await actionsOf("The test timed out after 5000ms\n");
  assert.equal(r.status, "running");
  assert.deepEqual(kindsAndTexts(r).at(-1), ["text", "The test timed out after 5000ms"]);
});

test("a running status with no log yet has no actions", async () => {
  await writeStatus("delta");
  const se = await sessionOf("delta");
  assert.deepEqual(se.current.actions, []);
});

test("a running status older than 90 seconds is lost", async () => {
  await writeStatus("stale", {}, 91_000);
  assert.equal((await sessionOf("stale")).state, "lost");
});

test("a running status whose process is gone is lost", async () => {
  const dead = spawn(process.execPath, ["-e", ""]);
  await new Promise((r) => dead.on("exit", r));
  await writeStatus("dead", { pid: dead.pid });
  assert.equal((await sessionOf("dead")).state, "lost");
});

test("an ended status stays ended however old it is", async () => {
  await writeStatus("done", { state: "ended", current: null, queue: [] }, 3600_000);
  const se = await sessionOf("done");
  assert.equal(se.state, "ended");
  assert.equal(se.current, null);
});

test("projects without a live status have no session", async () => {
  assert.equal(await sessionOf("alpha"), null);
  assert.equal(await sessionOf("beta"), null);
});

test("an Isengard run's log, which has no Agent line, is matched to its record by file name", async () => {
  const at = new Date(Date.now() - 5 * 60_000);
  const iso = (ms) => new Date(at.getTime() + ms).toISOString();
  const rec = { schemaVersion: 2, kind: "run", session: "s9", project: "epsilon", ticket: "feat/09", ticketPath: "p", role: "reviewer", provider: "claude-code", model: "sonnet", startedAt: iso(0), endedAt: iso(60_000), outcome: "no-commits", tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 }, branch: "sandcastle/feat/09-x", commits: [] };
  await mkdir(join(projects, "epsilon", ".isengard"), { recursive: true });
  await writeFile(join(projects, "epsilon", ".isengard", "runs.jsonl"), JSON.stringify(rec) + "\n");
  await writeLog("epsilon", "sandcastle-feat-09-x-reviewer-feat-09.log", `\n--- Run started: ${iso(0)} ---\nIteration 1/1\nAgent started\nRead(a.ts)\nRun complete: agent finished after 1 iteration(s).\n`);
  const p = (await state()).projects.find((x) => x.name === "epsilon");
  const r = p.runs[0];
  assert.equal(r.record, true);
  assert.equal(r.role, "reviewer");
  assert.equal(r.outcome, "no-commits");
  assert.equal(r.model, "sonnet");
  assert.equal(r.tokens.total, 10);
  assert.equal(r.branch, "sandcastle/feat/09-x");
});

test("a version 1 record is matched to its log too, with unknown tokens", async () => {
  const at = new Date(Date.now() - 5 * 60_000);
  const iso = (ms) => new Date(at.getTime() + ms).toISOString();
  const rec = { schemaVersion: 1, project: "zeta", ticket: "feat/08", ticketPath: "p", role: "implementer", provider: "claude-code", model: "sonnet", startedAt: iso(0), endedAt: iso(60_000), outcome: "done", tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 }, branch: "b", commits: [], pullRequest: null };
  await mkdir(join(projects, "zeta", ".isengard"), { recursive: true });
  await writeFile(join(projects, "zeta", ".isengard", "runs.jsonl"), JSON.stringify(rec) + "\n");
  await writeLog("zeta", "sandcastle-feat-08-x-implementer-feat-08.log", `\n--- Run started: ${iso(0)} ---\nIteration 1/1\nAgent started\nRun complete: agent finished after 1 iteration(s).\n`);
  const r = (await state()).projects.find((x) => x.name === "zeta").runs[0];
  assert.equal(r.record, true);
  assert.equal(r.role, "implementer");
  assert.equal(r.model, "sonnet");
  assert.equal(r.tokens.total, null);
});

// ---------- retros: records and logs copied from real 0.3.0-engine runs ----------
test("retros from real version 3 records and their -retro logs", async () => {
  const fixtures = fileURLToPath(new URL("./fixtures/retros/projects", import.meta.url));
  const tmp2 = await mkdtemp(join(tmpdir(), "palantir-retro-"));
  const cfg = join(tmp2, "none.json");
  const srv = spawn(process.execPath, [SERVER], { env: { ...process.env, PORT: "0", PROJECTS_DIR: fixtures, PALANTIR_CONFIG: cfg }, stdio: ["ignore", "pipe", "inherit"] });
  try {
    const p2 = await serverPort(srv);
    const s = await (await fetch(`http://127.0.0.1:${p2}/state`)).json();
    const trial = s.projects.find((p) => p.name === "retro-trial");
    const pal = s.projects.find((p) => p.name === "palantir");
    // retro logs are never runs of their own
    for (const p of [trial, pal]) assert.ok(p.runs.every((r) => !r.file.endsWith("-retro.log") && r.role !== "agent"), "no retro log as a run");
    assert.equal(trial.runs.length, 1);
    assert.equal(pal.runs.length, 2);
    // the run carries its retro's actions
    const impl = pal.runs.find((r) => r.role === "implementer");
    assert.ok(impl.actions.some((a) => /Collecting commits/.test(a.text)) && impl.actions.some((a) => /Run complete: reached 1 iteration/.test(a.text)), "retro action attached");
    assert.deepEqual(impl.retro.findings, []);
    assert.equal(impl.retro.tokens.total, 2 + 653 + 56444 + 1511);
    // /state's tickets carry each run's retro, and work tokens stay apart from retro tokens
    const t = pal.tickets[0];
    assert.equal(t.runs[0].retro.outcome, "done");
    assert.equal(t.tokens.total, 20 + 8720 + 403644 + 42720 + 6 + 874 + 65644 + 17640);
    assert.equal(t.retroTokens.total, 2 + 653 + 56444 + 1511 + 2 + 82 + 31364 + 1467);
    const tt = trial.tickets[0].runs[0].retro;
    assert.deepEqual(tt.findings, [{ kind: "setup-issue", summary: "pandoc is not installed in the implementer sandbox" }]);
  } finally { srv.kill(); await rm(tmp2, { recursive: true, force: true }); }
});

test("version 1 and 2 records have no retro", async () => {
  const t = await ticketOf("feat/01");
  assert.ok(t.runs.every((r) => r.retro === null));
  assert.equal(t.retroTokens.total, null);
  const old = (await beta()).tickets.find((x) => x.id === "feat/02");
  assert.ok(old.runs.every((r) => r.retro === null));
});

// ---------- Questions: version 4 records and logs copied from a real engine run ----------
test("open Questions from real version 4 records; answered ones drop out", async () => {
  const fixtures = fileURLToPath(new URL("./fixtures/questions/projects", import.meta.url));
  const tmp3 = await mkdtemp(join(tmpdir(), "palantir-questions-"));
  const srv = spawn(process.execPath, [SERVER], { env: { ...process.env, PORT: "0", PROJECTS_DIR: fixtures, PALANTIR_CONFIG: join(tmp3, "none.json"), ISENGARD_HOME: join(tmp3, "no-home") }, stdio: ["ignore", "pipe", "inherit"] });
  try {
    const p3 = await serverPort(srv);
    const s = await (await fetch(`http://127.0.0.1:${p3}/state`)).json();
    const p = s.projects.find((x) => x.name === "questions-trial");
    // services/01 and /03 were answered; only /02 is open
    assert.equal(p.questions.length, 1);
    const q = p.questions[0];
    assert.equal(q.ticket, "services/02");
    assert.equal(q.role, "implementer");
    assert.equal(q.number, 1);
    assert.equal(q.branch, "sandcastle/services/02-sms");
    assert.equal(q.ticketPath, ".scratch/services/issues/02-sms.md");
    assert.equal(q.askedAt, "2026-12-09T21:33:26.640Z");
    assert.match(q.text, /ACME_SMS_KEY/);
    assert.match(q.text, /\*\*Options\*\*/);
    assert.equal(q.title, "services/02");
    // tickets mark the open one, and runs say how they started
    const byId = Object.fromEntries(p.tickets.map((t) => [t.id, t]));
    assert.equal(byId["services/02"].question.number, 1);
    assert.equal(byId["services/01"].question, null);
    assert.equal(byId["services/03"].question, null);
    assert.equal(byId["services/03"].outcome, "asked");
    assert.deepEqual(byId["services/01"].runs.map((r) => [r.outcome, r.start]), [["asked", "new"], ["committed", "resumed"]]);
    assert.equal(byId["services/01"].runs[0].question, 1);
    // the asking run's log reads as a run of its own, with the record's outcome, and as asking, not done
    assert.ok(p.runs.some((r) => r.outcome === "asked" && r.start === "new"));
    assert.ok(p.runs.filter((r) => r.outcome === "asked").every((r) => r.status === "asked"));
    // services/03 was answered but no run has picked it up; services/01's answer was picked up by its resumed run
    assert.equal(byId["services/03"].answered.number, 1);
    assert.equal(byId["services/03"].answered.resumed, false);
    assert.match(byId["services/03"].answered.answeredAt, /^2026-12-09T/);
    assert.equal(byId["services/01"].answered, null);
    assert.equal(byId["services/02"].answered, null);
  } finally { srv.kill(); await rm(tmp3, { recursive: true, force: true }); }
});

test("version 3 and older tickets have no Question", async () => {
  const s = await state();
  assert.ok((await beta()).tickets.every((t) => t.question === null && t.answered === null));
  assert.deepEqual((await beta()).questions, []);
  assert.ok((await beta()).tickets.flatMap((t) => t.runs).every((r) => r.start === null));
});

// ---------- role hash: version 6 records and logs copied from a real engine run ----------
test("each run's roleHash from real version 6 records; older records have none", async () => {
  const fixtures = fileURLToPath(new URL("./fixtures/role-hash/projects", import.meta.url));
  const tmp4 = await mkdtemp(join(tmpdir(), "palantir-rolehash-"));
  const srv = spawn(process.execPath, [SERVER], { env: { ...process.env, PORT: "0", PROJECTS_DIR: fixtures, PALANTIR_CONFIG: join(tmp4, "none.json"), ISENGARD_HOME: join(tmp4, "no-home") }, stdio: ["ignore", "pipe", "inherit"] });
  try {
    const p4 = await serverPort(srv);
    const s = await (await fetch(`http://127.0.0.1:${p4}/state`)).json();
    const p = s.projects.find((x) => x.name === "hash-trial");
    assert.deepEqual(p.tickets[0].runs.map((r) => [r.role, r.schemaVersion, r.roleHash]), [["implementer", 6, "5812b4d53758"], ["reviewer", 6, "e35b317bf4ac"]]);
    // the runs read from logs carry it too
    assert.deepEqual(p.runs.map((r) => [r.role, r.roleHash]).sort(), [["implementer", "5812b4d53758"], ["reviewer", "e35b317bf4ac"]]);
  } finally { srv.kill(); await rm(tmp4, { recursive: true, force: true }); }
});

test("records before version 6 have no roleHash", async () => {
  const all = [...(await beta()).tickets, await ticketOf("feat/01")];
  assert.ok(all.flatMap((t) => t.runs).every((r) => r.roleHash === null));
});

// ---------- merge steps in live status ----------
test("/state passes current.mergeStep through and sessionHeadline puts each of the five steps in words", async () => {
  const html = await readFile(INDEX, "utf8");
  const src = html.match(/const MERGE_STEP_WORDS = [\s\S]*?\nconst sessionHeadline = [\s\S]*?\n};\n/)[0];
  const sessionHeadline = new Function(`${src}return sessionHeadline;`)();

  const expected = [
    ["updating", "merge", "updating with Git"],
    ["checking", "check", "running the check"],
    ["checking-base", "check", "checking the base"],
    ["resolving", "merger", "the merger is resolving"],
    ["waiting-for-github", "merge", "waiting for GitHub's checks"],
  ];

  for (const [step, role, words] of expected) {
    await writeStatus("merge-step", {
      schemaVersion: 2,
      queue: [],
      skipped: [],
      finished: [],
      current: {
        ...ref(1),
        role,
        startedAt: "2026-03-01T10:05:00Z",
        pipeline: [{ role, state: "working" }],
        mergeStep: step,
      },
    });
    const se = await sessionOf("merge-step");
    assert.equal(se.state, "running");
    assert.equal(se.current.mergeStep, step);
    assert.equal(sessionHeadline(se), `Ticket 1 of 1 · ${words} · Ticket 1`);
  }

  // A status without mergeStep shows what it shows today
  await writeStatus("merge-step", {
    schemaVersion: 2,
    current: {
      ...ref(2),
      role: "reviewer",
      startedAt: "2026-03-01T10:05:00Z",
      pipeline: [{ role: "implementer", state: "done" }, { role: "reviewer", state: "working" }],
    },
  });
  const withoutStep = await sessionOf("merge-step");
  assert.equal(withoutStep.current.mergeStep, undefined);
  assert.equal(sessionHeadline(withoutStep), "Ticket 2 of 3 · reviewer · Ticket 2");

  // Unknown or prototype-named mergeStep values fall back safely
  assert.equal(
    sessionHeadline({ total: 1, current: { position: 1, role: "merge", title: "Ticket 1", mergeStep: "toString" } }),
    "Ticket 1 of 1 · toString · Ticket 1",
  );
  assert.equal(sessionHeadline({ state: "ended", done: 1, total: 1, current: null }), "Session ended · 1/1 tickets done");
});

// ---------- a run Antigravity moved to its other model ----------
test("a switched run carries switchedFrom, in its ticket and its log; any other run has null", async () => {
  const dir = await mkdtemp(join(tmpdir(), "palantir-switched-"));
  const reason = "antigravity's Claude and GPT models: Weekly Limit Remaining is at 3% (minimum 10%), resets 2027-01-01 19:21";
  const switchedFrom = { model: "claude-sonnet-5-5-medium", reason };
  const at = (m) => `2026-12-31T10:${m}:00.000Z`;
  const rec = (role, start, end, extra) => ({ schemaVersion: 12, kind: "run", session: "s1", project: "p", ticket: "feat/01", ticketPath: "p", role, provider: "antigravity", model: "gemini-4-neon-high", startedAt: at(start), endedAt: at(end), outcome: "committed", tokens: {}, branch: "b", commits: [], ...extra });
  const old = { schemaVersion: 1, project: "p", ticket: "feat/02", ticketPath: "p", role: "implementer", provider: null, model: "opus", startedAt: at("00"), endedAt: at("05"), outcome: "done", tokens: {}, branch: "b", commits: [], pullRequest: null, switchedFrom };
  const invalid = ["claude", {}, { model: 3, reason }, { model: "", reason }, { model: "m" }, null];
  const records = [
    rec("implementer", "10", "20", { switchedFrom }),
    rec("reviewer", "20", "30", {}),
    ...invalid.map((value, i) => rec("fixer", String(31 + i), String(32 + i), { switchedFrom: value })),
    old,
  ];
  await mkdir(join(dir, "projects", "p", ".isengard"), { recursive: true });
  await mkdir(join(dir, "projects", "p", ".sandcastle", "logs"), { recursive: true });
  await writeFile(join(dir, "projects", "p", ".isengard", "runs.jsonl"), records.map((r) => JSON.stringify(r)).join("\n") + "\n");
  for (const [role, start] of [["implementer", "10"], ["reviewer", "20"]]) {
    await writeFile(join(dir, "projects", "p", ".sandcastle", "logs", `${role}-feat-01.log`), log(`${role}-feat-01`, "Run complete\n").replace("2026-01-01T10:00:00Z", at(start)));
  }
  await writeFile(join(dir, "projects", "p", ".sandcastle", "logs", "planner-plan-later.log"), log("planner-plan-later", "Run complete\n"));
  const srv = spawn(process.execPath, [SERVER], { env: { ...process.env, PORT: "0", PROJECTS_DIR: join(dir, "projects"), PALANTIR_CONFIG: join(dir, "none.json"), ISENGARD_HOME: join(dir, "no-home") }, stdio: ["ignore", "pipe", "inherit"] });
  try {
    const s = await (await fetch(`http://127.0.0.1:${await serverPort(srv)}/state`)).json();
    const [p] = s.projects;
    const runsOf = (id) => p.tickets.find((t) => t.id === id).runs.map((r) => r.switchedFrom);
    assert.deepEqual(runsOf("feat/01"), [switchedFrom, null, ...invalid.map(() => null)]);
    assert.deepEqual(runsOf("feat/02"), [null]);
    assert.deepEqual(p.runs.map((r) => [r.role ?? r.agent, r.switchedFrom]).sort(), [["implementer", switchedFrom], ["planner", null], ["reviewer", null]]);
  } finally { srv.kill(); await rm(dir, { recursive: true, force: true }); }
});
