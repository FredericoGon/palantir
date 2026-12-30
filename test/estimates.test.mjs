import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, readFile, rm, chmod, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { serverPort } from "./server-ready.mjs";

const SERVER = fileURLToPath(new URL("../server.mjs", import.meta.url));
const INDEX = fileURLToPath(new URL("../index.html", import.meta.url));
const ENGINE_CLI = fileURLToPath(new URL("../engine/src/cli.ts", import.meta.url));

const VALID_RANGE = { low: 13.2, median: 16.5, high: 19.8 };
const OUT_RANGE = { low: 18_100, median: 22_500, high: 27_400 };
const TOTAL_RANGE = { low: 4_820_000, median: 6_900_000, high: 9_280_000 };
const VALID_ESTIMATE = {
  provider: "codex",
  model: "gpt-6.2-sol",
  method: "curve",
  sampleSize: 40,
  durationMin: VALID_RANGE,
  outputTokens: OUT_RANGE,
  totalTokens: TOTAL_RANGE,
  failureRate: 0.07,
  reworkRate: 0.35,
};
const BASE_TICKET = {
  path: ".scratch/feat/issues/01.md",
  title: "01: Example",
  branch: "sandcastle/feat/01",
  status: "ready-for-agent",
  blockedBy: [],
  ready: true,
  state: "ready",
  reason: null,
  provider: "codex",
  paused: null,
  pullRequest: null,
  commitsAhead: null,
  lastFix: null,
};

let tmp, projects, port, child;

const getJson = async (path) => {
  const res = await fetch(`http://127.0.0.1:${port}${path}`);
  assert.equal(res.status, 200, `${path} status`);
  return res.json();
};
const byId = (body) => Object.fromEntries(body.features.flatMap((f) => f.tickets).map((t) => [t.id, t]));

async function makeStubProject(name, list, { version = "0.28.0", runs = null } = {}) {
  const dir = join(projects, name);
  const pkg = join(dir, "node_modules", "@fredericogon", "isengard");
  await mkdir(join(pkg, "dist"), { recursive: true });
  await mkdir(join(dir, "node_modules", ".bin"), { recursive: true });
  await mkdir(join(dir, ".isengard"), { recursive: true });
  if (runs) await writeFile(join(dir, ".isengard", "runs.jsonl"), runs.map((r) => JSON.stringify(r)).join("\n") + "\n");
  await writeFile(join(pkg, "package.json"), JSON.stringify({ name: "@fredericogon/isengard", version }));
  const cli = join(pkg, "dist", "cli.js");
  await writeFile(cli, `#!/usr/bin/env node\nprocess.stdout.write(${JSON.stringify(JSON.stringify(list))});\n`);
  await chmod(cli, 0o755);
  await symlink("../@fredericogon/isengard/dist/cli.js", join(dir, "node_modules", ".bin", "isengard"));
}

async function makeRealCliProject(name) {
  const dir = join(projects, name);
  const pkg = join(dir, "node_modules", "@fredericogon", "isengard");
  await mkdir(join(dir, ".scratch", "est", "issues"), { recursive: true });
  await mkdir(join(dir, ".isengard"), { recursive: true });
  await mkdir(join(pkg, "dist"), { recursive: true });
  await mkdir(join(dir, "node_modules", ".bin"), { recursive: true });

  await writeFile(join(dir, ".gitignore"), "node_modules/\n.isengard/runs.jsonl\n");
  await writeFile(join(dir, "README.md"), "# Demo\n");
  await writeFile(join(dir, ".isengard", "config.json"), JSON.stringify({
    baseBranch: "main",
    sandbox: "no-sandbox",
    providers: [{ name: "claude-code" }],
    check: ["npm test"],
  }));
  await writeFile(join(dir, ".scratch", "est", "spec.md"), "# Est\n\n**Status:** planned\n");
  await writeFile(
    join(dir, ".scratch", "est", "issues", "01-ready.md"),
    "# 01: Ready ticket\n\n**Blocked by:** None\n\n**Status:** ready-for-agent\n\n**Size:** medium (~250 lines)\n",
  );
  await writeFile(
    join(dir, ".scratch", "est", "issues", "02-blocked.md"),
    "# 02: Blocked ticket\n\n**Blocked by:** 01\n\n**Status:** ready-for-agent\n\n**Size:** large (~750 lines)\n",
  );

  const git = (...args) => execFileSync("git", args, { cwd: dir, stdio: "ignore" });
  git("init", "-b", "main");
  git("config", "user.email", "dev@example.test");
  git("config", "user.name", "Developer");
  git("add", "-A");
  git("commit", "-qm", "init");

  // Seed 6 comparable schema-12 finished tickets with check so real `isengard tickets --json` computes an estimate.
  const lines = [];
  const baseMs = Date.parse("2026-11-01T10:00:00.000Z");
  for (let i = 1; i <= 6; i++) {
    const session = `s${i}`;
    const ticket = `old/0${i}`;
    const start = new Date(baseMs + i * 3_600_000).toISOString();
    const end = new Date(baseMs + i * 3_600_000 + (10 + i * 2) * 60_000).toISOString();
    lines.push(JSON.stringify({
      schemaVersion: 12,
      kind: "run",
      session,
      ticket,
      role: "implementer",
      provider: "claude-code",
      model: "opus",
      startedAt: start,
      endedAt: end,
      durationMs: (10 + i * 2) * 60_000,
      outcome: "committed",
      tokens: { input: 20_000, output: 15_000 + i * 2_000, cacheRead: 4_000_000 + i * 500_000, cacheWrite: 100_000 },
    }));
    lines.push(JSON.stringify({
      schemaVersion: 12,
      kind: "run",
      session,
      ticket,
      role: "reviewer",
      provider: "claude-code",
      model: "opus",
      startedAt: start,
      endedAt: end,
      durationMs: 60_000,
      outcome: i <= 2 ? "committed" : "no-commits",
      tokens: { input: 5_000, output: 3_000, cacheRead: 500_000, cacheWrite: 10_000 },
    }));
    lines.push(JSON.stringify({
      schemaVersion: 12,
      kind: "ticket",
      session,
      ticket,
      startedBy: "run",
      startedAt: start,
      endedAt: end,
      outcome: "done",
      changedLines: 180 + i * 40,
      check: { outcome: "passed", attempts: [{ commands: [{ command: "npm test", exitCode: 0, timedOut: false, durationMs: 100 }] }] },
    }));
  }
  await writeFile(join(dir, ".isengard", "runs.jsonl"), lines.join("\n") + "\n");

  await writeFile(join(pkg, "package.json"), JSON.stringify({ name: "@fredericogon/isengard", version: "0.28.0" }));
  const cli = join(pkg, "dist", "cli.js");
  await writeFile(cli, `#!/usr/bin/env bash\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(ENGINE_CLI)} "$@"\n`);
  await chmod(cli, 0o755);
  await symlink("../@fredericogon/isengard/dist/cli.js", join(dir, "node_modules", ".bin", "isengard"));
}

before(async () => {
  tmp = await mkdtemp(join(tmpdir(), "palantir-estimates-"));
  projects = join(tmp, "projects");
  await mkdir(projects);

  await makeStubProject("valid-v10", {
    schemaVersion: 10,
    base: "main",
    source: "local",
    providers: ["codex", "copilot"],
    features: [{
      slug: "feat",
      specPath: ".scratch/feat/spec.md",
      specStatus: "planned",
      plan: "planned",
      planPaused: null,
      planBranch: "sandcastle/feat/plan",
      estimate: null,
      tickets: [
        { ...BASE_TICKET, id: "feat/01", size: { label: "medium", estimatedLines: 250 }, estimate: VALID_ESTIMATE },
        {
          ...BASE_TICKET,
          id: "feat/02",
          size: { label: "small", estimatedLines: null },
          estimate: {
            provider: "copilot",
            model: null,
            method: "model",
            sampleSize: 6,
            durationMin: { low: 5, median: 8, high: 12 },
            outputTokens: null,
            totalTokens: null,
            failureRate: 0,
            reworkRate: 0,
          },
        },
        { ...BASE_TICKET, id: "feat/03", state: "blocked", ready: false, provider: null, size: { label: "large", estimatedLines: 750 }, estimate: null },
        { ...BASE_TICKET, id: "feat/04", size: null, estimate: null },
      ],
    }],
  }, {
    runs: [{
      schemaVersion: 12,
      kind: "ticket",
      session: "s-only",
      ticket: "feat/99",
      startedBy: "run",
      startedAt: "2026-11-01T10:00:00.000Z",
      endedAt: "2026-11-01T10:15:00.000Z",
      outcome: "done",
    }],
  });

  await makeStubProject("malformed-v10", {
    schemaVersion: 10,
    base: "main",
    source: "local",
    providers: ["codex"],
    features: [{
      slug: "bad",
      specPath: null,
      specStatus: null,
      plan: null,
      planPaused: null,
      planBranch: "sandcastle/bad/plan",
      estimate: null,
      tickets: [
        // Bad size label, valid estimate
        { ...BASE_TICKET, id: "bad/01", size: { label: "xl", estimatedLines: 200 }, estimate: VALID_ESTIMATE },
        // Bad size estimatedLines (0, negative, float, string, missing)
        { ...BASE_TICKET, id: "bad/02", size: { label: "small", estimatedLines: 0 }, estimate: null },
        { ...BASE_TICKET, id: "bad/03", size: { label: "small", estimatedLines: -5 }, estimate: null },
        { ...BASE_TICKET, id: "bad/04", size: { label: "small", estimatedLines: 12.5 }, estimate: null },
        { ...BASE_TICKET, id: "bad/05", size: { label: "small", estimatedLines: "100" }, estimate: null },
        { ...BASE_TICKET, id: "bad/06", size: { label: "small" }, estimate: null },
        // Valid size, bad estimate fields
        { ...BASE_TICKET, id: "bad/07", size: { label: "medium", estimatedLines: 200 }, estimate: { ...VALID_ESTIMATE, provider: "" } },
        { ...BASE_TICKET, id: "bad/08", size: { label: "medium", estimatedLines: 200 }, estimate: { ...VALID_ESTIMATE, model: 123 } },
        { ...BASE_TICKET, id: "bad/09", size: { label: "medium", estimatedLines: 200 }, estimate: { ...VALID_ESTIMATE, method: "linear" } },
        { ...BASE_TICKET, id: "bad/10", size: { label: "medium", estimatedLines: 200 }, estimate: { ...VALID_ESTIMATE, sampleSize: 0 } },
        { ...BASE_TICKET, id: "bad/11", size: { label: "medium", estimatedLines: 200 }, estimate: { ...VALID_ESTIMATE, sampleSize: 4.5 } },
        { ...BASE_TICKET, id: "bad/12", size: { label: "medium", estimatedLines: 200 }, estimate: { ...VALID_ESTIMATE, durationMin: { low: 20, median: 15, high: 25 } } },
        { ...BASE_TICKET, id: "bad/13", size: { label: "medium", estimatedLines: 200 }, estimate: { ...VALID_ESTIMATE, durationMin: { low: -1, median: 5, high: 10 } } },
        { ...BASE_TICKET, id: "bad/14", size: { label: "medium", estimatedLines: 200 }, estimate: { ...VALID_ESTIMATE, outputTokens: { low: 100, median: 200, high: 150 } } },
        { ...BASE_TICKET, id: "bad/15", size: { label: "medium", estimatedLines: 200 }, estimate: { ...VALID_ESTIMATE, totalTokens: "many" } },
        { ...BASE_TICKET, id: "bad/16", size: { label: "medium", estimatedLines: 200 }, estimate: { ...VALID_ESTIMATE, failureRate: 1.2 } },
        { ...BASE_TICKET, id: "bad/17", size: { label: "medium", estimatedLines: 200 }, estimate: { ...VALID_ESTIMATE, failureRate: -0.05 } },
        { ...BASE_TICKET, id: "bad/18", size: { label: "medium", estimatedLines: 200 }, estimate: { ...VALID_ESTIMATE, reworkRate: 1.01 } },
        { ...BASE_TICKET, id: "bad/19", size: { label: "medium", estimatedLines: 200 }, estimate: { ...VALID_ESTIMATE, reworkRate: "0.2" } },
        { ...BASE_TICKET, id: "bad/20", size: { label: "medium", estimatedLines: 200 }, estimate: { ...VALID_ESTIMATE, model: "" } },
      ],
    }],
  });

  await makeStubProject("schema-v9", {
    schemaVersion: 9,
    base: "main",
    source: "local",
    providers: ["codex"],
    features: [{
      slug: "old",
      specPath: null,
      specStatus: null,
      plan: null,
      planPaused: null,
      planBranch: "sandcastle/old/plan",
      tickets: [
        { ...BASE_TICKET, id: "old/01", size: { label: "medium", estimatedLines: 250 }, estimate: VALID_ESTIMATE },
      ],
    }],
  }, { version: "0.27.0" });

  await makeStubProject("records-only", {}, {
    version: "0.5.0",
    runs: [{
      schemaVersion: 12,
      kind: "ticket",
      session: "s1",
      ticket: "rec/01",
      startedBy: "run",
      startedAt: "2026-11-01T10:00:00.000Z",
      endedAt: "2026-11-01T10:15:00.000Z",
      outcome: "done",
    }],
  });

  await makeRealCliProject("real-cli");

  child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, PORT: "0", PROJECTS_DIR: projects, PALANTIR_CONFIG: join(tmp, "none.json"), ISENGARD_HOME: join(tmp, "no-home") },
    stdio: ["ignore", "pipe", "inherit"],
  });
  port = await serverPort(child);
});

after(async () => {
  child?.removeAllListeners("exit");
  child?.kill();
  await rm(tmp, { recursive: true, force: true });
});

test("GET /tickets passes valid schema 10 size and estimate fields through mergeTicket", async () => {
  const body = await getJson("/tickets?project=valid-v10");
  assert.equal(body.listVersion, 10);
  const t = byId(body);

  assert.deepEqual(t["feat/01"].size, { label: "medium", estimatedLines: 250 });
  assert.deepEqual(t["feat/01"].estimate, VALID_ESTIMATE);

  assert.deepEqual(t["feat/02"].size, { label: "small", estimatedLines: null });
  assert.deepEqual(t["feat/02"].estimate, {
    provider: "copilot",
    model: null,
    method: "model",
    sampleSize: 6,
    durationMin: { low: 5, median: 8, high: 12 },
    outputTokens: null,
    totalTokens: null,
    failureRate: 0,
    reworkRate: 0,
  });

  assert.deepEqual(t["feat/03"].size, { label: "large", estimatedLines: 750 });
  assert.equal(t["feat/03"].estimate, null);

  assert.equal(t["feat/04"].size, null);
  assert.equal(t["feat/04"].estimate, null);

  // Record-only ticket appended to a schema 10 list gets null for both
  assert.equal(t["feat/99"].size, null);
  assert.equal(t["feat/99"].estimate, null);
});

test("GET /tickets returns null for malformed size or estimate items without dropping valid sibling items", async () => {
  const t = byId(await getJson("/tickets?project=malformed-v10"));

  assert.equal(t["bad/01"].size, null);
  assert.deepEqual(t["bad/01"].estimate, VALID_ESTIMATE);

  for (const id of ["bad/02", "bad/03", "bad/04", "bad/05", "bad/06"]) {
    assert.equal(t[id].size, null, `${id} size should be null`);
  }

  for (let i = 7; i <= 20; i++) {
    const id = `bad/${String(i).padStart(2, "0")}`;
    assert.deepEqual(t[id].size, { label: "medium", estimatedLines: 200 }, `${id} should keep valid size`);
    assert.equal(t[id].estimate, null, `${id} malformed estimate should be null`);
  }
});

test("GET /tickets returns null size and estimate for schema 9 and records-only fallback", async () => {
  const v9 = byId(await getJson("/tickets?project=schema-v9"));
  assert.equal(v9["old/01"].size, null);
  assert.equal(v9["old/01"].estimate, null);

  const rec = await getJson("/tickets?project=records-only");
  assert.equal(rec.source, "records");
  const rt = byId(rec);
  assert.equal(rt["rec/01"].size, null);
  assert.equal(rt["rec/01"].estimate, null);
});

async function loadPageHelpers() {
  const html = await readFile(INDEX, "utf8");
  const src = [
    html.match(/const esc = .*\n/)[0],
    html.match(/const fmtNum = [\s\S]*?\nconst ticketCard = [\s\S]*?\n};\n/)[0],
    html.match(/const STATE_WORDS = [\s\S]*?\nconst listedTicketHtml = [\s\S]*?\n};\n/)[0],
    html.match(/const ACTION_NEEDS = [\s\S]*?\nconst limitsOf = .*\n/)[0],
  ].join("\n");
  const fn = new Function(
    "addEventListener", "ago", "pullHtml", "pullLists",
    `${src}\nreturn { listedTicketHtml, ticketSizeHtml, ticketEstimateHtml, fmtEstimateDuration, fmtEstimateTokens };`,
  );
  return { html, ...fn(() => {}, () => "1m ago", () => "", new Map()) };
}

const PROJECT = { name: "demo", isengardInstalled: true, isengardVersion: "0.28.0", session: null, watch: null };
const PRIOR_RECORD = {
  id: "feat/01",
  outcome: "failed",
  startedBy: "run",
  attempts: 1,
  pullRequest: null,
  tokens: { input: 1000, output: 500, cacheRead: 0, cacheWrite: 0, total: 1500 },
  retroTokens: null,
  question: null,
  answered: null,
  failure: null,
  lowLimit: null,
  check: null,
  review: null,
  runs: [],
};

test("GET /tickets works end-to-end against real schema 10 output from isengard tickets --json", async () => {
  const body = await getJson("/tickets?project=real-cli");
  assert.equal(body.source, "isengard");
  assert.equal(body.listVersion, 10);
  const t = byId(body);

  assert.deepEqual(t["est/01"].size, { label: "medium", estimatedLines: 250 });
  assert.ok(t["est/01"].estimate, "ready ticket with 6 comparable runs gets a real estimate");
  assert.equal(t["est/01"].estimate.provider, "claude-code");
  assert.equal(t["est/01"].estimate.model, "opus");
  assert.equal(t["est/01"].estimate.sampleSize, 6);

  assert.deepEqual(t["est/02"].size, { label: "large", estimatedLines: 750 });
  assert.equal(t["est/02"].estimate, null);

  const { listedTicketHtml } = await loadPageHelpers();
  const readyHtml = listedTicketHtml(PROJECT, t["est/01"]);
  assert.match(readyHtml, /Medium ~250 lines/);
  assert.match(readyHtml, /min/);
  assert.match(readyHtml, /out/);
  assert.match(readyHtml, /total/);
  assert.match(readyHtml, /~33% rework/);
  assert.doesNotMatch(readyHtml, /% fail/);
  assert.match(readyHtml, /title="based on 6 runs on claude-code \/ opus"/);

  const blockedHtml = listedTicketHtml(PROJECT, t["est/02"]);
  assert.match(blockedHtml, /Large ~750 lines/);
  assert.doesNotMatch(blockedHtml, /estimate-line/);
});

test("listedTicketHtml renders size badge, ranges, rework, positive failure rate and escaped tooltip", async () => {
  const { listedTicketHtml } = await loadPageHelpers();
  const ticket = {
    ...BASE_TICKET,
    id: "feat/01",
    size: { label: "medium", estimatedLines: 250 },
    estimate: VALID_ESTIMATE,
    record: null,
  };

  const noRec = listedTicketHtml(PROJECT, ticket);
  assert.match(noRec, /class="size-badge sz-medium">Medium ~250 lines<\/span>/);
  assert.match(noRec, /13–20 min · 18–27k out · 4\.8–9\.3M total · ~35% rework · ~7% fail/);
  assert.match(noRec, /title="based on 40 runs on codex \/ gpt-6\.2-sol"/);

  // Same display on open tickets with a prior record
  const withRec = listedTicketHtml(PROJECT, { ...ticket, state: "skipped", record: PRIOR_RECORD });
  assert.match(withRec, /class="size-badge sz-medium">Medium ~250 lines<\/span>/);
  assert.match(withRec, /13–20 min · 18–27k out · 4\.8–9\.3M total · ~35% rework · ~7% fail/);
  assert.match(withRec, /title="based on 40 runs on codex \/ gpt-6\.2-sol"/);

  // Hostile provider / model text is escaped in title
  const hostile = listedTicketHtml(PROJECT, {
    ...ticket,
    estimate: { ...VALID_ESTIMATE, provider: 'codex "x"', model: "<img src=x>&1" },
  });
  assert.match(hostile, /title="based on 40 runs on codex &quot;x&quot; \/ &lt;img src=x&gt;&amp;1"/);
  assert.doesNotMatch(hostile, /<img/);
});

test("listedTicketHtml omits zero failure rate, unavailable metrics, missing lines and handles null model", async () => {
  const { listedTicketHtml } = await loadPageHelpers();
  const html = listedTicketHtml(PROJECT, {
    ...BASE_TICKET,
    id: "feat/02",
    size: { label: "small", estimatedLines: null },
    estimate: {
      provider: "copilot",
      model: null,
      method: "model",
      sampleSize: 6,
      durationMin: { low: 8.2, median: 8.3, high: 8.4 },
      outputTokens: null,
      totalTokens: null,
      failureRate: 0,
      reworkRate: 0,
    },
    record: null,
  });

  assert.match(html, /class="size-badge sz-small">Small<\/span>/);
  assert.doesNotMatch(html, /lines/);
  assert.match(html, />8 min · ~0% rework<\/div>/);
  assert.doesNotMatch(html, /out|total|fail/);
  assert.match(html, /title="based on 6 runs on copilot"/);

  // Null reworkRate is also omitted
  const noRates = listedTicketHtml(PROJECT, {
    ...BASE_TICKET,
    id: "feat/03",
    size: null,
    estimate: {
      ...VALID_ESTIMATE,
      outputTokens: null,
      totalTokens: null,
      failureRate: null,
      reworkRate: null,
    },
    record: null,
  });
  assert.doesNotMatch(noRates, /size-badge/);
  assert.match(noRates, />13–20 min<\/div>/);
  assert.doesNotMatch(noRates, /rework|fail|out|total/);

  // Tiny positive failure rate rounds up to ~1% fail rather than ~0% fail, and sub-minute / sub-1k ranges format cleanly
  const tinyFail = listedTicketHtml(PROJECT, {
    ...BASE_TICKET,
    id: "feat/04",
    size: null,
    estimate: {
      ...VALID_ESTIMATE,
      sampleSize: 1,
      durationMin: { low: 0.1, median: 0.2, high: 0.4 },
      outputTokens: { low: 500, median: 650, high: 800 },
      totalTokens: null,
      failureRate: 0.004,
      reworkRate: null,
    },
    record: null,
  });
  assert.match(tinyFail, /&lt;1 min · 500–800 out · ~1% fail/);
  assert.match(tinyFail, /title="based on 1 run on codex \/ gpt-6\.2-sol"/);
});

test("blocked tickets show size badge without estimate; running, excluded states and older schemas show neither", async () => {
  const { listedTicketHtml } = await loadPageHelpers();
  const base = {
    ...BASE_TICKET,
    id: "feat/01",
    size: { label: "large", estimatedLines: 750 },
    estimate: VALID_ESTIMATE,
    record: null,
  };

  // Every other open eligible state shows both size badge and estimate
  for (const state of ["ready", "paused", "waiting-for-answer", "answered", "branch-kept", "skipped"]) {
    const out = listedTicketHtml(PROJECT, { ...base, state });
    assert.match(out, /class="size-badge sz-large">Large ~750 lines<\/span>/, `${state} size badge`);
    assert.match(out, /class="muted estimate-line"/, `${state} estimate line`);
  }

  // Blocked: size badge yes, estimate no (even if an estimate object were present)
  const blocked = listedTicketHtml(PROJECT, { ...base, state: "blocked", ready: false, provider: null });
  assert.match(blocked, /class="size-badge sz-large">Large ~750 lines<\/span>/);
  assert.doesNotMatch(blocked, /estimate-line|min ·|rework|fail/);

  // Currently running: neither size badge nor estimate
  const runningProject = { ...PROJECT, session: { state: "running", current: { ticket: "feat/01", role: "implementer" } } };
  const running = listedTicketHtml(runningProject, base);
  assert.doesNotMatch(running, /size-badge|estimate-line|Large ~750/);

  // Excluded states: neither size badge nor estimate (with and without prior record)
  for (const state of ["done", "awaiting-review", "check-failed", "not-for-agent"]) {
    for (const record of [null, PRIOR_RECORD]) {
      const out = listedTicketHtml(PROJECT, { ...base, state, record });
      assert.doesNotMatch(out, /size-badge|estimate-line/, `${state} (record=${Boolean(record)}) should omit size and estimate`);
    }
  }

  // Older schema / records-only (no state, no size, no estimate): renders cleanly without badge or estimate
  const old = listedTicketHtml(PROJECT, {
    id: "old/01",
    title: "01: Old",
    state: null,
    status: null,
    path: null,
    record: PRIOR_RECORD,
  });
  assert.doesNotMatch(old, /size-badge|estimate-line/);
  assert.match(old, /01: Old/);
});
