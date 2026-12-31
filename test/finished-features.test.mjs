import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
const slice = (from, to) => { const a = html.indexOf(from), b = html.indexOf(to, a); assert.ok(a >= 0 && b > a, from); return html.slice(a, b); };
const code = slice("const PLAN_WORDS =", "const planButton =") + slice("// A feature with nothing left to do", "// ---- ideas, from GET /ideas");
const listHtml = (features, { session = null, source = "isengard" } = {}) => new Function("p", "data", `
  const esc = String, openQs = new Set(), ticketLists = new Map([[p.name, { data }]]), pullLists = new Map(), safeUrl = () => null;
  const openFileBtn = () => "", planButton = () => "", planRunHtml = () => "", ticketCard = () => "", listedTicketHtml = (p, t) => "[" + t.id + "]";
  ${code}
  return ticketListHtml(p);`)({ name: "demo", session }, { source, note: null, features });
const feature = (slug, plan, ...states) => ({ slug, plan, tickets: states.map((state, i) => ({ id: `${slug}/0${i + 1}`, state, ready: state === "ready" })) });

test("a feature whose tickets are all done is not listed, planned by an agent or by hand", () => {
  const out = listHtml([feature("shire", "planned", "done", "done"), feature("bree", null, "done"), feature("moria", "planned", "done", "ready")]);
  assert.doesNotMatch(out, /shire|bree|Every ticket is done/);
  assert.match(out, /moria/);
  assert.match(out, /1 of 2 done · 1 ready/);
  assert.doesNotMatch(out, />planned</);
});

test("a feature with any unfinished ticket stays listed", () => {
  for (const state of ["not-for-agent", "awaiting-review", "blocked", "skipped", null]) assert.match(listHtml([feature("shire", "planned", "done", state)]), /shire/, String(state));
});

const withLeftOut = (f, ...nums) => ({ ...f, tickets: f.tickets.map((t, i) => (nums.includes(i + 1) ? { ...t, state: "not-for-agent", status: "wontfix" } : t)) });

test("a wontfix ticket doesn't keep a feature listed when the others are done", () => {
  const out = listHtml([withLeftOut(feature("shire", "planned", "done", null), 2)]);
  assert.doesNotMatch(out, /shire/);
  assert.match(out, /Every ticket is done\./);
});

test("a feature with only wontfix tickets stays listed", () => {
  assert.match(listHtml([withLeftOut(feature("shire", "planned", null, null), 1, 2)]), /shire/);
});

test("a feature's count leaves out its wontfix tickets", () => {
  assert.match(listHtml([withLeftOut(feature("shire", "planned", "done", null, "ready"), 2)]), /1 of 2 done · 1 ready/);
});

test("a project with only finished features says so, and one with none doesn't", () => {
  assert.match(listHtml([feature("shire", "planned", "done")]), /Every ticket is done\./);
  assert.doesNotMatch(listHtml([]), /Every ticket is done/);
});

test("a feature without tickets, being planned, or at work stays listed", () => {
  assert.match(listHtml([feature("shire", "ready")]), /spec<.*ready to plan/);
  assert.match(listHtml([feature("shire", "planned")]), />planned</);
  assert.match(listHtml([feature("shire", "awaiting-review", "done")]), /plan awaiting review/);
  assert.match(listHtml([feature("shire", "planned", "done")], { session: { state: "running", current: { ticket: "shire/01" } } }), /shire/);
});

test("a list made from records alone can't tell what is done, so it hides nothing", () => {
  assert.match(listHtml([feature("shire", null, null, null)], { source: "records" }), /shire.*2 tickets</);
});
