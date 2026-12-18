import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const INDEX = fileURLToPath(new URL("../index.html", import.meta.url));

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
  ].join("\n");
  const fn = new Function("addEventListener", "ago", "pullHtml", `${src}\nreturn { STATE_WORDS, STATE_CHIP, listedTicketHtml, ticketActionsHtml, confirmText, awaitingReview };`);
  const pulls = [];
  return { ...fn(() => {}, () => "1m ago", (...a) => { pulls.push(a); return "<pull/>"; }), pulls };
}

const kept = (extra = {}) => ({
  id: "demo/09", title: "09: Kept", state: "branch-kept", ready: false, branch: "sandcastle/demo/09-kept", commitsAhead: 3,
  reason: "failed after committing; branch `sandcastle/demo/09-kept` kept with 3 commits, no pull request.", record: null, ...extra,
});
const project = { name: "demo", isengardInstalled: true, isengardVersion: "0.16.0", session: null, watch: null };
const list = (t) => ({ features: [{ slug: "demo", plan: null, tickets: [t] }] });

test("a branch-kept ticket has its own chip in the failed colour", async () => {
  const { STATE_WORDS, STATE_CHIP } = await load();
  assert.equal(STATE_WORDS["branch-kept"], "branch kept");
  assert.equal(STATE_CHIP["branch-kept"], STATE_CHIP.skipped);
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
  assert.equal(confirmText(project, "retry", "demo/09", list(kept({ commitsAhead: null })), null), "Start over: the branch's commits are kept in a failed-branch ref.");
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
