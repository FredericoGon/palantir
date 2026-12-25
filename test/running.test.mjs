// A ticket or plan the session is working on: the page says it is running, whatever Isengard's list makes of its branch.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const INDEX = join(import.meta.dirname, "..", "index.html");
const PULL = { number: 7, url: "https://example.test/pull/7", branch: "sandcastle/shire/01-party", draft: false, mergeable: "MERGEABLE", head: "abc" };

async function page(pulls = []) {
  const html = await readFile(INDEX, "utf8");
  const src = [
    html.match(/const esc = .*\n/)[0],
    html.match(/const fmtNum = [\s\S]*?\nconst ticketCard = [\s\S]*?\n};\n/)[0],
    html.match(/const pullHtml = [\s\S]*?\n};\n/)[0],
    html.match(/const mergeBtn = .*\n/)[0],
    html.match(/const STATE_WORDS = [\s\S]*?\nconst listedTicketHtml = [\s\S]*?\n};\n/)[0],
    html.match(/const ACTION_NEEDS = [\s\S]*?\nconst limitsOf = .*\n/)[0],
  ].join("\n");
  const pullLists = new Map([["demo", { data: { pulls } }]]);
  return new Function("addEventListener", "ago", "pullLists", `${src}\nreturn { listedTicketHtml, planChip, planRunHtml };`)(() => {}, () => "1m ago", pullLists);
}

// What `isengard tickets --json` says of a ticket on its first run: its branch exists, so it looks finished.
const TICKET = { id: "shire/01", title: "01: Plan the party", state: "awaiting-review", ready: false, reason: "its branch is waiting for review", status: "ready-for-agent", branch: PULL.branch, path: ".scratch/shire/issues/01-party.md", record: null };
const working = (ticket, role = "implementer", state = "running") => ({ name: "demo", session: { state, current: { ticket, role } } });

test("a ticket on its first run is running, not awaiting review", async () => {
  const { listedTicketHtml } = await page();
  const html = listedTicketHtml(working("shire/01"), TICKET);
  assert.match(html, /class="chip c-running">running · implementer</);
  assert.doesNotMatch(html, /awaiting review|waiting for review|has not run|no open pull request/);
});

test("between roles the ticket is running, with no role", async () => {
  const { listedTicketHtml } = await page();
  assert.match(listedTicketHtml(working("shire/01", null), TICKET), /class="chip c-running">running</);
});

test("another ticket, and a session that ended or was lost, leave the listed state", async () => {
  const { listedTicketHtml } = await page();
  for (const p of [working("shire/02"), working("shire/01", "reviewer", "lost"), working("shire/01", "reviewer", "ended"), { name: "demo" }]) {
    const html = listedTicketHtml(p, TICKET);
    assert.match(html, /awaiting review/);
    assert.match(html, /no open pull request/);
    assert.doesNotMatch(html, /c-running/);
  }
});

test("a merge or a fix at work keeps the pull request in sight", async () => {
  const { listedTicketHtml } = await page([PULL]);
  const html = listedTicketHtml(working("shire/01", "merger"), TICKET);
  assert.match(html, /running · merger/);
  assert.match(html, /href="https:\/\/example\.test\/pull\/7"/);
});

test("a paused ticket that continues no longer says paused", async () => {
  const { listedTicketHtml } = await page();
  const paused = { ...TICKET, state: "paused", reason: "paused", paused: { role: "reviewer", limit: "5-hour window", resetsAt: null } };
  assert.match(listedTicketHtml({ name: "demo" }, paused), /c-paused/);
  assert.doesNotMatch(listedTicketHtml(working("shire/01"), paused), /paused/);
});

test("a plan at work is running, not awaiting review", async () => {
  const { planChip, planRunHtml } = await page();
  const f = { slug: "shire", plan: "awaiting-review", planBranch: "sandcastle/shire/plan", planRun: null };
  const p = working("shire/plan", "planner");
  assert.match(planChip(f, p), /class="chip c-running">plan running · planner</);
  assert.equal(planRunHtml(p, f), "");
  assert.match(planChip(f, working("shire/01")), /plan awaiting review/);
  assert.match(planRunHtml(working("shire/01"), f), /no open pull request/);
});
