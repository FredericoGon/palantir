import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, writeFile, readFile, rm, chmod, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { serverPort } from "./server-ready.mjs";

const SERVER = fileURLToPath(new URL("../server.mjs", import.meta.url));
const INDEX = fileURLToPath(new URL("../index.html", import.meta.url));
const ESTIMATES_LISTING = JSON.parse(await readFile(
  new URL("./fixtures/tickets/estimates-schema-10.json", import.meta.url),
  "utf8",
));
const BY_PROVIDER_LISTING = JSON.parse(await readFile(
  new URL("./fixtures/tickets/estimates-by-provider-schema-10.json", import.meta.url),
  "utf8",
));

const VALID_RANGE = { low: 13.2, median: 16.5, high: 19.8 };
const OUT_RANGE = { low: 18_100, median: 22_500, high: 27_400 };
const TOTAL_RANGE = { low: 4_820_000, median: 6_900_000, high: 9_280_000 };
const VALID_FEATURE_ESTIMATE = {
  estimatedCount: 2,
  totalCount: 3,
  durationMin: { low: 25.4, median: 33.0, high: 41.6 },
  outputTokens: { low: 36_200, median: 45_000, high: 54_800 },
  totalTokens: { low: 9_640_000, median: 13_800_000, high: 18_560_000 },
};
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
const CLAUDE_ESTIMATE = {
  provider: "claude-code",
  model: "opus",
  method: "curve",
  sampleSize: 18,
  durationMin: { low: 14.1, median: 18.0, high: 22.2 },
  outputTokens: { low: 39_100, median: 47_500, high: 56_200 },
  totalTokens: { low: 3_200_000, median: 4_700_000, high: 6_200_000 },
  failureRate: 0,
  reworkRate: 0.38,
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
const bySlug = (body) => Object.fromEntries(body.features.map((f) => [f.slug, f]));

async function makeStubProject(name, list, { version = "0.28.0", runs = null, rawJson = null } = {}) {
  const dir = join(projects, name);
  const pkg = join(dir, "node_modules", "@fredericogon", "isengard");
  await mkdir(join(pkg, "dist"), { recursive: true });
  await mkdir(join(dir, "node_modules", ".bin"), { recursive: true });
  await mkdir(join(dir, ".isengard"), { recursive: true });
  if (runs) await writeFile(join(dir, ".isengard", "runs.jsonl"), runs.map((r) => JSON.stringify(r)).join("\n") + "\n");
  await writeFile(join(pkg, "package.json"), JSON.stringify({ name: "@fredericogon/isengard", version }));
  const cli = join(pkg, "dist", "cli.js");
  const payload = rawJson ?? JSON.stringify(list);
  await writeFile(cli, `#!/usr/bin/env node\nprocess.stdout.write(${JSON.stringify(payload)});\n`);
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
      estimate: VALID_FEATURE_ESTIMATE,
      tickets: [
        {
          ...BASE_TICKET,
          id: "feat/01",
          size: { label: "medium", estimatedLines: 250 },
          estimate: VALID_ESTIMATE,
          estimatesByProvider: { codex: VALID_ESTIMATE, copilot: null },
        },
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
          estimatesByProvider: {
            codex: VALID_ESTIMATE,
            copilot: {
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
        },
        { ...BASE_TICKET, id: "feat/03", state: "blocked", ready: false, provider: null, size: { label: "large", estimatedLines: 750 }, estimate: null, estimatesByProvider: null },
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
    }, {
      schemaVersion: 12,
      kind: "ticket",
      session: "s-rec-feat",
      ticket: "recfeat/01",
      startedBy: "run",
      startedAt: "2026-11-01T11:00:00.000Z",
      endedAt: "2026-11-01T11:15:00.000Z",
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
        // Malformed estimatesByProvider field (array, string, number) and mixed valid/malformed entries
        { ...BASE_TICKET, id: "bad/21", size: null, estimate: null, estimatesByProvider: [VALID_ESTIMATE] },
        { ...BASE_TICKET, id: "bad/22", size: null, estimate: null, estimatesByProvider: "codex" },
        { ...BASE_TICKET, id: "bad/23", size: null, estimate: null, estimatesByProvider: 42 },
        {
          ...BASE_TICKET,
          id: "bad/24",
          size: null,
          estimate: null,
          estimatesByProvider: {
            codex: VALID_ESTIMATE,
            broken: { ...VALID_ESTIMATE, sampleSize: 0 },
            empty: null,
          },
        },
      ],
    }],
  });

  await makeStubProject("proto-v10", null, {
    rawJson: JSON.stringify({
      schemaVersion: 10,
      base: "main",
      source: "local",
      providers: ["codex"],
      features: [{
        slug: "proto",
        specPath: null,
        specStatus: null,
        plan: null,
        planPaused: null,
        planBranch: "sandcastle/proto/plan",
        tickets: [
          { ...BASE_TICKET, id: "proto/01", size: null, estimate: null },
          { ...BASE_TICKET, id: "proto/02", size: null, estimate: null },
        ],
      }],
    }).replace(
      `"id":"proto/01","size":null,"estimate":null`,
      `"id":"proto/01","size":null,"estimate":null,"estimatesByProvider":{"__proto__":${JSON.stringify(VALID_ESTIMATE)},"codex":${JSON.stringify(VALID_ESTIMATE)}}`,
    ).replace(
      `"id":"proto/02","size":null,"estimate":null`,
      `"id":"proto/02","size":null,"estimate":null,"estimatesByProvider":{"__proto__":{"polluted":true},"constructor":{"bad":1},"codex":${JSON.stringify(CLAUDE_ESTIMATE)}}`,
    ),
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
      estimate: VALID_FEATURE_ESTIMATE,
      tickets: [
        {
          ...BASE_TICKET,
          id: "old/01",
          size: { label: "medium", estimatedLines: 250 },
          estimate: VALID_ESTIMATE,
          estimatesByProvider: { codex: VALID_ESTIMATE },
        },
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

  await makeStubProject("schema-10-estimates", ESTIMATES_LISTING);
  await makeStubProject("schema-10-by-provider", BY_PROVIDER_LISTING);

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
  assert.deepEqual(t["feat/01"].estimatesByProvider, { codex: VALID_ESTIMATE, copilot: null });

  assert.deepEqual(t["feat/02"].size, { label: "small", estimatedLines: null });
  const copilotEst = {
    provider: "copilot",
    model: null,
    method: "model",
    sampleSize: 6,
    durationMin: { low: 5, median: 8, high: 12 },
    outputTokens: null,
    totalTokens: null,
    failureRate: 0,
    reworkRate: 0,
  };
  assert.deepEqual(t["feat/02"].estimate, copilotEst);
  assert.deepEqual(t["feat/02"].estimatesByProvider, { codex: VALID_ESTIMATE, copilot: copilotEst });

  assert.deepEqual(t["feat/03"].size, { label: "large", estimatedLines: 750 });
  assert.equal(t["feat/03"].estimate, null);
  assert.equal(t["feat/03"].estimatesByProvider, null);

  assert.equal(t["feat/04"].size, null);
  assert.equal(t["feat/04"].estimate, null);
  assert.equal(t["feat/04"].estimatesByProvider, null);

  // Record-only ticket appended to a schema 10 list gets null for all estimate fields
  assert.equal(t["feat/99"].size, null);
  assert.equal(t["feat/99"].estimate, null);
  assert.equal(t["feat/99"].estimatesByProvider, null);

  // GET /tickets does not pass feature estimates through
  const f = bySlug(body);
  assert.equal(Object.hasOwn(f.feat, "estimate"), false);
  assert.equal(Object.hasOwn(f.recfeat, "estimate"), false);
});

test("GET /tickets returns null for malformed size or estimate items without dropping valid sibling items", async () => {
  const body = await getJson("/tickets?project=malformed-v10");
  const t = byId(body);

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

  for (const id of ["bad/21", "bad/22", "bad/23"]) {
    assert.equal(t[id].estimatesByProvider, null, `${id} malformed estimatesByProvider should be null`);
  }
  assert.deepEqual(t["bad/24"].estimatesByProvider, {
    codex: VALID_ESTIMATE,
    broken: null,
    empty: null,
  });
});

test("GET /tickets keeps __proto__ and constructor provider keys harmless in estimatesByProvider", async () => {
  const body = await getJson("/tickets?project=proto-v10");
  const t = byId(body);

  assert.equal(({}).polluted, undefined);
  assert.equal(Object.getPrototypeOf(t["proto/01"].estimatesByProvider), Object.prototype);
  assert.deepEqual(t["proto/01"].estimatesByProvider.codex, VALID_ESTIMATE);
  assert.equal(t["proto/01"].estimatesByProvider.durationMin, undefined);

  assert.equal(Object.getPrototypeOf(t["proto/02"].estimatesByProvider), Object.prototype);
  assert.deepEqual(t["proto/02"].estimatesByProvider.codex, CLAUDE_ESTIMATE);
  assert.equal(Object.getOwnPropertyDescriptor(t["proto/02"].estimatesByProvider, "__proto__")?.value ?? null, null);
  assert.equal(t["proto/02"].estimatesByProvider.constructor, null);
});

test("GET /tickets returns null size and estimate for schema 9 and records-only fallback", async () => {
  const v9Body = await getJson("/tickets?project=schema-v9");
  const v9 = byId(v9Body);
  assert.equal(v9["old/01"].size, null);
  assert.equal(v9["old/01"].estimate, null);
  assert.equal(v9["old/01"].estimatesByProvider, null);
  assert.equal(Object.hasOwn(bySlug(v9Body).old, "estimate"), false);

  const rec = await getJson("/tickets?project=records-only");
  assert.equal(rec.source, "records");
  const rt = byId(rec);
  assert.equal(rt["rec/01"].size, null);
  assert.equal(rt["rec/01"].estimate, null);
  assert.equal(rt["rec/01"].estimatesByProvider, null);
  assert.equal(Object.hasOwn(bySlug(rec).rec, "estimate"), false);
});

async function loadPageHelpers(ticketData = null) {
  const html = await readFile(INDEX, "utf8");
  const slice = (from, to) => {
    const a = html.indexOf(from), b = html.indexOf(to, a);
    assert.ok(a >= 0 && b > a, from);
    return html.slice(a, b);
  };
  const src = [
    html.match(/const esc = .*\n/)[0],
    html.match(/const fmtNum = [\s\S]*?\nconst ticketCard = [\s\S]*?\n};\n/)[0],
    html.match(/const STATE_WORDS = [\s\S]*?\nconst listedTicketHtml = [\s\S]*?\n};\n/)[0],
    html.match(/const ACTION_NEEDS = [\s\S]*?\nconst limitsOf = .*\n/)[0],
    html.match(/function confirmText\([\s\S]*?\n}\n/)[0],
    html.match(/const providersOfList = .*\n/)[0],
    html.match(/const keepsProvider = .*\n/)[0],
    slice("// A feature with nothing left to do", "// ---- ideas, from GET /ideas"),
  ].join("\n");
  const ticketLists = new Map(ticketData ? [[PROJECT.name, { data: ticketData }]] : []);
  const fn = new Function(
    "addEventListener", "ago", "pullHtml", "pullLists", "ticketLists",
    `${src}\nreturn { listedTicketHtml, ticketListHtml, ticketSizeHtml, ticketEstimateHtml, fmtEstimateDuration, fmtEstimateTokens, confirmText, openQs };`,
  );
  return { html, ...fn(() => {}, () => "1m ago", () => "", new Map(), ticketLists) };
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

test("GET /tickets passes through estimates from captured schema 10 CLI output", async () => {
  const body = await getJson("/tickets?project=schema-10-estimates");
  assert.equal(body.source, "isengard");
  assert.equal(body.listVersion, 10);
  const t = byId(body);

  assert.deepEqual(t["est/01"].size, { label: "medium", estimatedLines: 250 });
  assert.deepEqual(t["est/01"].estimate, ESTIMATES_LISTING.features[0].tickets[0].estimate);
  assert.equal(t["est/01"].estimatesByProvider, null);

  assert.deepEqual(t["est/02"].size, { label: "large", estimatedLines: 750 });
  assert.equal(t["est/02"].estimate, null);
  assert.equal(t["est/02"].estimatesByProvider, null);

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

  assert.ok(ESTIMATES_LISTING.features[0].estimate, "captured fixture includes a feature estimate");
  assert.equal(Object.hasOwn(bySlug(body).est, "estimate"), false);

  const { ticketListHtml } = await loadPageHelpers(body);
  const summary = ticketListHtml(PROJECT).match(/<summary>[\s\S]*?<\/summary>/)?.[0] ?? "";
  assert.match(summary, /<b>est<\/b>/);
  assert.doesNotMatch(summary, /feature-estimate|\bmin\b|\bout\b|\btotal\b|of \d+ tickets/);
});

test("GET /tickets and ticket cards keep usable reviewer correction sizes", async () => {
  const [feature] = BY_PROVIDER_LISTING.features;
  const [ready] = feature.tickets;
  const cases = [
    { name: "fractional", size: 11.5, lines: "12 lines" },
    { name: "singular", size: 0.5, lines: "1 line" },
    { name: "zero", size: 0, lines: "0 lines" },
    { name: "null", size: null },
    { name: "negative", size: -1 },
    { name: "nonfinite", size: "1e400" },
    { name: "nonnumeric", size: "12" },
    { name: "absent" },
  ];
  const tickets = cases.map(({ name, size }) => {
    const estimate = { ...ready.estimate, reviewerCorrectionSize: size };
    return {
      ...ready,
      id: `est/${name}`,
      estimate,
      estimatesByProvider: { ...ready.estimatesByProvider, [ready.provider]: estimate },
    };
  });
  const listing = { ...BY_PROVIDER_LISTING, features: [{ ...feature, tickets }] };
  // A JSON exponent can overflow to Infinity on parse. Stringifying Infinity would yield null.
  const rawJson = JSON.stringify(listing).replaceAll('"1e400"', "1e400");
  await makeStubProject("correction-sizes", null, { rawJson });

  const t = byId(await getJson("/tickets?project=correction-sizes"));
  const { listedTicketHtml } = await loadPageHelpers();
  for (const { name, size, lines } of cases) {
    const ticket = t[`est/${name}`];
    const expected = lines ? { ...ready.estimate, reviewerCorrectionSize: size } : ready.estimate;
    assert.deepEqual(ticket.estimate, expected, name);
    assert.deepEqual(ticket.estimatesByProvider[ready.provider], expected, name);
    const card = listedTicketHtml(PROJECT, ticket);
    assert.match(card, /~33% rework/, name);
    if (lines) assert.ok(card.includes(`~33% rework · typically ${lines} when changed`), name);
    else assert.doesNotMatch(card, /typically|when changed/, name);
  }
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

test("ticketListHtml shows no estimate in the feature title, open or closed, even when a feature carries an estimate", async () => {
  const makeData = (estimate) => ({
    source: "isengard",
    listVersion: 10,
    note: null,
    features: [{
      slug: "feat",
      specPath: ".scratch/feat/spec.md",
      specStatus: "planned",
      plan: "planned",
      planPaused: null,
      planRun: null,
      ...(estimate !== undefined ? { estimate } : {}),
      tickets: [
        { ...BASE_TICKET, id: "feat/01", state: "done", ready: false, size: null, estimate: null, record: null },
        { ...BASE_TICKET, id: "feat/02", state: "ready", ready: true, size: { label: "medium", estimatedLines: 250 }, estimate: VALID_ESTIMATE, record: null },
      ],
    }],
  });

  const baselineHelper = await loadPageHelpers(makeData(undefined));
  const withEstHelper = await loadPageHelpers(makeData(VALID_FEATURE_ESTIMATE));

  for (const isOpen of [false, true]) {
    if (isOpen) {
      baselineHelper.openQs.add("feat|demo|feat");
      withEstHelper.openQs.add("feat|demo|feat");
    }
    const baseline = baselineHelper.ticketListHtml(PROJECT);
    const out = withEstHelper.ticketListHtml(PROJECT);
    assert.equal(out, baseline, `feature HTML (open=${isOpen}) should ignore feature.estimate`);
    const summary = out.match(/<summary>[\s\S]*?<\/summary>/)?.[0] ?? "";
    assert.match(summary, /<b>feat<\/b>/);
    assert.match(summary, /1 of 2 done · 1 ready/);
    assert.doesNotMatch(summary, /feature-estimate|\bmin\b|\bout\b|\btotal\b|of \d+ tickets/);
    // Ticket card inside the feature still keeps its size badge and estimate line
    assert.match(out, /class="size-badge sz-medium">Medium ~250 lines<\/span>/);
    assert.match(out, /13–20 min · 18–27k out · 4\.8–9\.3M total · ~35% rework · ~7% fail/);
  }
});

test("GET /tickets passes through estimatesByProvider from captured schema 10 CLI output", async () => {
  const body = await getJson("/tickets?project=schema-10-by-provider");
  assert.equal(body.source, "isengard");
  assert.equal(body.listVersion, 10);
  const t = byId(body);

  assert.deepEqual(t["est/01"].estimatesByProvider, BY_PROVIDER_LISTING.features[0].tickets[0].estimatesByProvider);
  assert.equal(t["est/02"].estimatesByProvider, null);
});

test("confirmText includes plain-text estimates for run-ticket and run, and stays unchanged without estimatesByProvider or for other actions", async () => {
  const { confirmText } = await loadPageHelpers();
  const p = { name: "demo", limits: { maxTickets: null, intervalMinutes: 5, maxTicketsPerDay: 10 } };
  const singleList = {
    listVersion: 10,
    providers: ["claude-code"],
    features: [{
      slug: "feat",
      plan: "ready",
      tickets: [
        { ...BASE_TICKET, id: "feat/01", provider: "claude-code", estimate: CLAUDE_ESTIMATE, estimatesByProvider: { "claude-code": CLAUDE_ESTIMATE } },
        { ...BASE_TICKET, id: "feat/02", provider: "claude-code", estimate: null, estimatesByProvider: { "claude-code": null } },
        { ...BASE_TICKET, id: "feat/09", ready: false, state: "branch-kept", commitsAhead: 2, provider: "claude-code", estimate: CLAUDE_ESTIMATE, estimatesByProvider: { "claude-code": CLAUDE_ESTIMATE } },
      ],
    }],
  };

  assert.equal(
    confirmText(p, "run-ticket", "feat/01", singleList, null),
    "Run feat/01 in demo?\n\nEstimate: 14–22 min · 39–56k out · 3.2–6.2M total · ~38% rework\n\nAn agent will start work on it and spend tokens.",
  );
  assert.equal(
    confirmText(p, "run-ticket", "feat/02", singleList, null),
    "Run feat/02 in demo? An agent will start work on it and spend tokens.",
  );
  assert.equal(
    confirmText(p, "run", null, singleList, null),
    "Run the ready tickets in demo?\n\nfeat/01\n  14–22 min · 39–56k out · 3.2–6.2M total · ~38% rework\nfeat/02\n\nAgents will start and spend tokens.",
  );

  // Two providers where every ticket keeps its provider (paused / answered)
  const keepingList = {
    listVersion: 10,
    providers: ["claude-code", "codex"],
    features: [{
      slug: "feat",
      tickets: [
        {
          ...BASE_TICKET,
          id: "feat/01",
          state: "paused",
          provider: "codex",
          estimate: VALID_ESTIMATE,
          estimatesByProvider: { "claude-code": CLAUDE_ESTIMATE, codex: VALID_ESTIMATE },
        },
        {
          ...BASE_TICKET,
          id: "feat/02",
          state: "answered",
          provider: "claude-code",
          estimate: CLAUDE_ESTIMATE,
          estimatesByProvider: { "claude-code": CLAUDE_ESTIMATE, codex: null },
        },
        {
          ...BASE_TICKET,
          id: "feat/03",
          state: "paused",
          provider: "codex",
          estimate: null,
          estimatesByProvider: { "claude-code": CLAUDE_ESTIMATE, codex: null },
        },
      ],
    }],
  };
  assert.equal(
    confirmText(p, "run-ticket", "feat/01", keepingList, null),
    "Run feat/01 in demo (continues on codex)?\n\nEstimate: 13–20 min · 18–27k out · 4.8–9.3M total · ~35% rework · ~7% fail\n\nAn agent will start work on it and spend tokens.",
  );
  assert.equal(
    confirmText(p, "run-ticket", "feat/03", keepingList, null),
    "Run feat/03 in demo (continues on codex)? An agent will start work on it and spend tokens.",
  );
  assert.equal(
    confirmText(p, "run", null, keepingList, null),
    "Run the ready tickets in demo?\n\nfeat/01 (codex)\n  13–20 min · 18–27k out · 4.8–9.3M total · ~35% rework · ~7% fail\nfeat/02 (claude-code)\n  14–22 min · 39–56k out · 3.2–6.2M total · ~38% rework\nfeat/03 (codex)\n\nAgents will start and spend tokens.",
  );

  // Without estimatesByProvider (even if legacy estimate is present), confirmation is unchanged
  const withoutField = {
    listVersion: 10,
    providers: ["claude-code"],
    features: [{
      slug: "feat",
      tickets: [{ ...BASE_TICKET, id: "feat/01", provider: "claude-code", estimate: CLAUDE_ESTIMATE }],
    }],
  };
  assert.equal(
    confirmText(p, "run-ticket", "feat/01", withoutField, null),
    "Run feat/01 in demo? An agent will start work on it and spend tokens.",
  );
  assert.equal(
    confirmText(p, "run", null, withoutField, null),
    "Run the ready tickets in demo?\n\nfeat/01\n\nAgents will start and spend tokens.",
  );

  // Other actions do not change
  assert.doesNotMatch(confirmText(p, "plan", null, singleList, "feat"), /Estimate|min ·/);
  assert.doesNotMatch(confirmText(p, "merge", "feat/01", singleList, null), /Estimate|min ·/);
  assert.doesNotMatch(confirmText(p, "retry", "feat/09", singleList, null), /Estimate|min ·/);
  assert.doesNotMatch(confirmText(p, "watch", null, singleList, null), /Estimate|min ·/);
});
