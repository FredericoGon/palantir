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

async function makeProject(name, { version, tickets, records = [] }) {
  const dir = join(projects, name);
  await mkdir(join(dir, ".isengard"), { recursive: true });
  if (records.length) {
    await writeFile(join(dir, ".isengard", "runs.jsonl"), records.map((r) => JSON.stringify(r)).join("\n") + "\n");
  }
  const pkg = join(dir, "node_modules", "@fredericogon", "isengard");
  await mkdir(join(pkg, "dist"), { recursive: true });
  await mkdir(join(dir, "node_modules", ".bin"), { recursive: true });
  await writeFile(join(pkg, "package.json"), JSON.stringify({ name: "@fredericogon/isengard", version }));
  const cli = join(pkg, "dist", "cli.js");
  await writeFile(cli, `#!/usr/bin/env node
if (process.argv.slice(2).join(" ") !== "tickets --json") { console.error("unexpected args"); process.exit(2); }
process.stdout.write(${JSON.stringify(JSON.stringify(tickets))});
`);
  await symlink("../@fredericogon/isengard/dist/cli.js", join(dir, "node_modules", ".bin", "isengard"));
  await chmod(cli, 0o755);
  return dir;
}

const get = async (path) => (await fetch(`http://127.0.0.1:${port}${path}`)).json();

before(async () => {
  tmp = await mkdtemp(join(tmpdir(), "palantir-kept-"));
  projects = join(tmp, "projects");
  await mkdir(projects);
  await makeProject("kept", {
    version: "0.16.0",
    records: [
      {
        schemaVersion: 8, kind: "ticket", session: "s1", project: "kept", ticket: "demo/09",
        ticketPath: ".scratch/demo/issues/09-kept.md", branch: "sandcastle/demo/09-kept",
        startedAt: "2026-12-18T10:00:00.000Z", endedAt: "2026-12-18T10:05:00.000Z",
        outcome: "failed", pullRequest: null, failure: { kind: "went-silent", message: "Agent idle for 600s" },
      },
    ],
    tickets: {
      schemaVersion: 6, base: "main", source: "local", providers: ["claude-code"],
      features: [{
        slug: "demo", specPath: ".scratch/demo/spec.md", specStatus: "planned", plan: "planned", planPaused: null, planBranch: "sandcastle/demo/plan",
        tickets: [
          {
            id: "demo/09", path: ".scratch/demo/issues/09-kept.md", title: "09: Kept", branch: "sandcastle/demo/09-kept",
            status: "ready-for-agent", blockedBy: [], ready: false, state: "branch-kept", commitsAhead: 3,
            reason: "failed after committing; branch sandcastle/demo/09-kept kept with 3 commits, no pull request. Run `isengard retry demo/09` to start over.",
            provider: null, paused: null, pullRequest: null,
          },
          {
            id: "demo/10", path: ".scratch/demo/issues/10-unknown.md", title: "10: Unknown count", branch: "sandcastle/demo/10-unknown",
            status: "ready-for-agent", blockedBy: [], ready: false, state: "branch-kept", commitsAhead: null,
            reason: "stopped without finishing or asking (status in-progress); branch sandcastle/demo/10-unknown kept, no pull request. Run `isengard retry demo/10` to start over.",
            provider: null, paused: null, pullRequest: null,
          },
        ],
      }],
    },
  });
  await makeProject("older", {
    version: "0.15.0",
    tickets: {
      schemaVersion: 5, base: "main", source: "local", providers: ["claude-code"],
      features: [{
        slug: "demo", specPath: ".scratch/demo/spec.md", specStatus: "planned", plan: "planned", planPaused: null, planBranch: "sandcastle/demo/plan",
        tickets: [
          {
            id: "demo/03", path: ".scratch/demo/issues/03-old.md", title: "03: Old", branch: "sandcastle/demo/03-old",
            status: "ready-for-agent", blockedBy: [], ready: false, state: "skipped",
            reason: "needs a human", provider: null, paused: null, pullRequest: null,
          },
        ],
      }],
    },
  });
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

after(async () => {
  child?.removeAllListeners("exit");
  child?.kill();
  await rm(tmp, { recursive: true, force: true });
});

async function load() {
  const html = await readFile(INDEX, "utf8");
  const src = [
    html.match(/const esc = .*\n/)[0],
    html.match(/const fmtNum = [\s\S]*?\nconst ticketCard = [\s\S]*?\n};\n/)[0],
    html.match(/const STATE_WORDS = [\s\S]*?\nconst listedTicketHtml = [\s\S]*?\n};\n/)[0],
    html.match(/const ACTION_NEEDS = [\s\S]*?\nconst limitsOf = .*\n/)[0],
    html.match(/function confirmText\([\s\S]*?\n}\n/)[0],
    html.match(/const providersOfList = .*\n/)[0],
    html.match(/const keepsProvider = .*\n/)[0],
    html.match(/const awaitingReview = .*\n/)[0],
    html.match(/function demoTickets\(feat\) \{[\s\S]*?\n}\n/)[0],
    html.match(/function demoTicketList\(p\) \{[\s\S]*?\n}\n/)[0],
  ].join("\n");
  const fn = new Function("addEventListener", "ago", "pullHtml", `${src}\nreturn { STATE_WORDS, STATE_CHIP, listedTicketHtml, ticketActionsHtml, confirmText, awaitingReview, demoTickets, demoTicketList };`);
  const pulls = [];
  return { ...fn(() => {}, () => "1m ago", (...a) => { pulls.push(a); return "<pull/>"; }), pulls };
}

const kept = (extra = {}) => ({
  id: "demo/09", title: "09: Kept", state: "branch-kept", ready: false, branch: "sandcastle/demo/09-kept", commitsAhead: 3,
  reason: "failed after committing; branch sandcastle/demo/09-kept kept with 3 commits, no pull request.", record: null, ...extra,
});
const project = { name: "demo", isengardInstalled: true, isengardVersion: "0.16.0", session: null, watch: null };
const list = (t) => ({ features: [{ slug: "demo", plan: null, tickets: [t] }] });

test("a branch-kept ticket has its own chip in the failed colour", async () => {
  const { STATE_WORDS, STATE_CHIP } = await load();
  assert.equal(STATE_WORDS["branch-kept"], "branch kept");
  assert.equal(STATE_CHIP["branch-kept"], STATE_CHIP.skipped);
});

test("/tickets passes through commitsAhead and the page renders a real branch-kept ticket with its record", async () => {
  const { listedTicketHtml, confirmText, awaitingReview, pulls } = await load();
  const data = await get("/tickets?project=kept");
  const by = Object.fromEntries(data.features.flatMap((f) => f.tickets).map((t) => [t.id, t]));
  assert.equal(by["demo/09"].state, "branch-kept");
  assert.equal(by["demo/09"].commitsAhead, 3);
  assert.equal(by["demo/10"].commitsAhead, null);
  assert.equal(awaitingReview(data), false);

  const p = { name: "kept", isengardInstalled: true, isengardVersion: "0.16.0", session: null, watch: null };
  const html = listedTicketHtml(p, by["demo/09"]);
  assert.match(html, /c-failed">branch kept</);
  assert.match(html, /failed after committing/);
  assert.match(html, /<code>sandcastle\/demo\/09-kept<\/code> · 3 commits/);
  assert.match(html, /data-act="retry"/);
  assert.match(html, /Went silent/);
  assert.doesNotMatch(html, /has not run/);
  assert.equal(pulls.length, 0);

  assert.equal(confirmText(p, "retry", "demo/09", data, null), "Start over: the branch's 3 commits are kept in a failed-branch ref.");
  assert.equal(confirmText(p, "retry", "demo/10", data, null), "Start over: the branch's commits are kept in a failed-branch ref.");

  const older = await get("/tickets?project=older");
  const oldTicket = older.features[0].tickets[0];
  assert.equal(oldTicket.commitsAhead, null);
  assert.match(listedTicketHtml(p, oldTicket), /c-failed">skipped</);
  assert.equal(confirmText(p, "retry", "demo/03", older, null), null);
});

test("a branch-kept row shows the reason, the branch and the commit count, and looks up no pull request", async () => {
  const { listedTicketHtml, pulls } = await load();
  const html = listedTicketHtml(project, kept());
  assert.match(html, /c-failed">branch kept</);
  assert.match(html, /failed after committing/);
  assert.match(html, /<code>sandcastle\/demo\/09-kept<\/code> · 3 commits/);
  assert.match(html, /data-act="retry"/);
  assert.equal(pulls.length, 0);
  assert.match(listedTicketHtml(project, kept({ commitsAhead: 1 })), /1 commit</);
});

test("with no commit count, the row leaves it out", async () => {
  const { listedTicketHtml } = await load();
  for (const extra of [{ commitsAhead: null }, { commitsAhead: undefined }]) {
    const html = listedTicketHtml(project, kept(extra));
    assert.match(html, /<code>sandcastle\/demo\/09-kept<\/code><\/div>/);
    assert.doesNotMatch(html, /commits?</);
  }
});

test("Retry on a branch-kept ticket confirms where the commits go; on a skipped ticket it does not", async () => {
  const { confirmText } = await load();
  assert.equal(confirmText(project, "retry", "demo/09", list(kept()), null), "Start over: the branch's 3 commits are kept in a failed-branch ref.");
  assert.equal(confirmText(project, "retry", "demo/09", list(kept({ commitsAhead: 1 })), null), "Start over: the branch's 1 commit is kept in a failed-branch ref.");
  assert.equal(confirmText(project, "retry", "demo/09", list(kept({ commitsAhead: null })), null), "Start over: the branch's commits are kept in a failed-branch ref.");
  assert.equal(confirmText(project, "retry", "demo/09", list(kept({ commitsAhead: undefined })), null), "Start over: the branch's commits are kept in a failed-branch ref.");
  assert.equal(confirmText(project, "retry", "demo/03", list({ id: "demo/03", state: "skipped" }), null), null);
});

test("awaitingReview ignores branch-kept tickets", async () => {
  const { awaitingReview } = await load();
  assert.equal(awaitingReview(list(kept())), false);
  assert.equal(awaitingReview(list({ id: "demo/02", state: "awaiting-review" })), true);
});

test("a ticket list from an older Isengard shows as before", async () => {
  const { listedTicketHtml, ticketActionsHtml } = await load();
  const html = listedTicketHtml(project, { id: "demo/03", title: "03", state: "skipped", ready: false, reason: "needs a human", record: null });
  assert.match(html, /c-failed">skipped</);
  assert.doesNotMatch(html, /commit/);
  assert.match(ticketActionsHtml(project, { id: "demo/03", state: "skipped" }), /data-act="retry"/);
  assert.equal(ticketActionsHtml(project, { id: "demo/02", state: "awaiting-review" }), "");
});

test("demo data includes a branch-kept ticket with its record", async () => {
  const { demoTickets, demoTicketList, listedTicketHtml, confirmText } = await load();
  const p = { name: "demo-shire (fake)", demoPlace: "shire", tickets: demoTickets("shire") };
  const d = demoTicketList(p);
  const t = d.features.flatMap((f) => f.tickets).find((x) => x.state === "branch-kept");
  assert.ok(t, "demoTicketList should include a branch-kept ticket");
  assert.ok(t.record, "demo branch-kept ticket should have a record");
  assert.equal(t.commitsAhead, 3);
  const html = listedTicketHtml(p, t);
  assert.match(html, /c-failed">branch kept</);
  assert.match(html, /3 commits/);
  assert.doesNotMatch(html, /has not run/);
  assert.equal(confirmText(p, "retry", t.id, d, null), "Start over: the branch's 3 commits are kept in a failed-branch ref.");
});
