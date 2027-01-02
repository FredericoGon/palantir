import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readLessons } from "../whats-next-lessons.mjs";

const page = await readFile(new URL("../index.html", import.meta.url), "utf8");
const script = page.match(/<script>([\s\S]+)<\/script>/)[1];
const flush = () => new Promise(setImmediate);
const emptyLessons = { count: 0, items: [], kinds: [], mostCommonKind: null, oldestAt: null, error: null, warning: null };
const reading = (overrides = {}) => ({
  scannedAt: "2026-01-02T03:04:05.000Z", waitingOnMainPage: 0, warnings: [], places: {}, projects: [],
  lessons: {
    session: null,
    agent: { ...emptyLessons, command: "/lesson-review", note: "Run this command in a chat in Palantír's own repo." },
  },
  ...overrides,
});
const snapshot = (config, names = []) => ({
  config, projects: names.map((name) => ({ name, runs: [], tickets: [] })),
  scannedAt: "2026-01-02T03:04:05.000Z", root: "projects",
});

function openPage(search = "?variant=D") {
  const elements = new Map(), listeners = new Map(), requests = [], urls = [], timers = [];
  const elementsFor = (id) => {
    if (!elements.has(id)) {
      let html;
      elements.set(id, { classList: { toggle() {} }, hidden: true, writes: 0,
        get innerHTML() { return html; }, set innerHTML(value) { html = value; this.writes++; } });
    }
    return elements.get(id);
  };
  const contexts = { fillRect() {}, drawImage() {} };
  const document = {
    getElementById: elementsFor, querySelectorAll: () => [], body: { classList: { toggle() {} }, append() {} },
    createElement: () => ({ getContext: () => contexts, toDataURL: () => "data:image/png;base64,",
      style: {}, remove() {}, select() {} }),
    execCommand: () => false,
  };
  const clipboard = [];
  const navigator = { clipboard: { async writeText(value) { clipboard.push(value); throw Error("Refused"); } } };
  const fetch = (path) => {
    if (path.startsWith("/tickets?") || path.startsWith("/pulls?")) {
      return Promise.resolve({ ok: true, json: async () => ({ features: [] }) });
    }
    return new Promise((resolve) => requests.push({ path, respond: (body, ok = true) => resolve({ ok, json: async () => body }) }));
  };
  const on = (kind, fn) => listeners.set(kind, [...(listeners.get(kind) ?? []), fn]);
  document.addEventListener = on;
  const { draw, ideasHtml } = new Function(
    "location", "history", "document", "navigator", "fetch", "addEventListener", "setInterval", "setTimeout",
    `${script}\nreturn { draw, ideasHtml };`,
  )({ search }, { replaceState: (_state, _title, url) => urls.push(url) }, document, navigator, fetch, on,
    () => {}, (callback) => timers.push(callback));
  const dispatch = (kind, data = {}) => Promise.all((listeners.get(kind) ?? []).map((fn) => fn({ target: {}, ...data })));
  const respond = async (path, data, ok = true) => {
    const index = requests.findIndex((request) => request.path === path);
    assert.notEqual(index, -1, `Expected a pending request to ${path}`);
    const [request] = requests.splice(index, 1);
    request.respond(data, ok);
    await flush();
  };
  const poll = async (data) => {
    assert.ok(timers.length);
    const pending = timers.shift()();
    await respond("/state", data);
    await pending;
  };
  return { elementsFor, requests, urls, clipboard, dispatch, draw, ideasHtml, respond, poll };
}

const openIdeas = (ui) => ui.dispatch("toggle", { target: { open: true, dataset: { q: "ideas|project-a" } } });
const click = (ui, selector, target = {}) => ui.dispatch("click", {
  target: { closest: (candidate) => candidate === selector ? target : null },
});
const visible = (ui) => ["app", "wn-summary", "wn-status", "wn-content"].map((id) => {
  const el = ui.elementsFor(id);
  return el.innerHTML ?? el.textContent ?? "";
}).join("\n");

test("a disabled or invalid setting sends a D link to Realms and keeps ideas available", async () => {
  const ui = openPage();
  assert.deepEqual(ui.urls, []);
  const config = { whatsNext: false, allowedAddressesError: "Address warning", whatsNextError: "<b>Invalid setting</b>" };
  await ui.respond("/state", snapshot(config, ["project-a"]));
  assert.equal(ui.urls.at(-1), "?variant=C");
  assert.equal(ui.elementsFor("allowed-addresses-warning").textContent, "Address warning");
  assert.equal(ui.elementsFor("whats-next-warning").textContent, "<b>Invalid setting</b>");
  assert.equal(ui.elementsFor("whats-next-warning").hidden, false);
  assert.match(ui.ideasHtml({ name: "project-a" }), /IDEAS/);
  await openIdeas(ui);
  await ui.respond("/ideas?project=project-a", { ideas: [], reason: null });
  ui.elementsFor("next").onclick();
  assert.equal(ui.urls.at(-1), "?variant=A");
  assert.match(visible(ui), /IDEAS/);
  await ui.dispatch("keydown", { key: "ArrowLeft" });
  assert.equal(ui.urls.at(-1), "?variant=C");
  assert.deepEqual(ui.requests, []);
});

test("opening, refreshing and reopening What's next reads on demand and keeps a failed refresh visible", async () => {
  const ui = openPage();
  assert.deepEqual(ui.urls, []);
  const enabled = snapshot({ whatsNext: true });
  await ui.respond("/state", enabled);
  assert.match(visible(ui), /Loading/);
  await ui.respond("/whats-next", reading({ warnings: ["Old reading"] }));
  const before = visible(ui);
  assert.match(before, /Old reading/);
  assert.match(before, /datetime="2026-01-02T03:04:05.000Z"/);
  const rendered = ["app", "wn-summary", "wn-content"].map(ui.elementsFor);
  const writes = rendered.map((el) => el.writes);
  await ui.poll(enabled);
  ui.draw();
  await ui.dispatch("focus");
  await ui.dispatch("visibilitychange");
  assert.equal(visible(ui), before);
  assert.deepEqual(rendered.map((el) => el.writes), writes);
  assert.deepEqual(ui.requests, []);

  await click(ui, "[data-wn-refresh]");
  assert.match(visible(ui), /Old reading/);
  assert.deepEqual(rendered.map((el) => el.writes), writes);
  await ui.respond("/whats-next", { error: "<b>Refresh failed</b>" }, false);
  assert.ok(visible(ui).includes("<b>Refresh failed</b>"));
  assert.equal(ui.elementsFor("wn-status").innerHTML, undefined);
  assert.deepEqual(rendered.map((el) => el.writes), writes);
  assert.match(visible(ui), /datetime="2026-01-02T03:04:05.000Z"/);
  await click(ui, "[data-wn-refresh]");
  await ui.respond("/whats-next", reading({ scannedAt: "2026-01-03T03:04:05.000Z" }));
  assert.doesNotMatch(visible(ui), /Old reading|Refresh failed/);
  assert.match(visible(ui), /datetime="2026-01-03T03:04:05.000Z"/);

  await ui.dispatch("keydown", { key: "ArrowLeft" });
  assert.equal(ui.urls.at(-1), "?variant=C");
  await openIdeas(ui);
  assert.equal(ui.ideasHtml({ name: "project-a" }), "");
  ui.elementsFor("next").onclick();
  assert.equal(ui.urls.at(-1), "?variant=D");
  assert.match(ui.elementsFor("wn-status").textContent, /Loading/);
  await ui.poll(snapshot({ whatsNext: false }));
  assert.equal(ui.urls.at(-1), "?variant=C");
  const realms = ui.elementsFor("app").innerHTML;
  await ui.respond("/whats-next", reading());
  assert.equal(ui.elementsFor("app").innerHTML, realms);
  assert.match(realms, /The stone shows nothing/);
  assert.deepEqual(ui.requests, []);
});

const project = (name, overrides = {}) => ({ name, isengardInstalled: false, hasGitHubOrigin: true,
  waiting: [], unfinished: [], ideas: [], warnings: [], notes: [], truncated: { prs: false, issues: false }, ...overrides });
const pull = (number) => ({ id: `pr:${number}`, kind: "pr", ref: `PR ${number}`, number, title: "<b>Open PR</b>", tag: "Draft" });

test("the header counts groups and project boxes put waiting work first and quiet projects last", async () => {
  const ui = openPage();
  await ui.respond("/state", snapshot({ whatsNext: true }));
  await ui.respond("/whats-next", reading({
    waitingOnMainPage: 3, warnings: ["Could not sign in <b>to GitHub</b>"],
    projects: [
      project("project-quiet", { notes: ["<quiet note>"] }),
      project("project-warn", { warnings: ["<read failed>"] }),
      project("project-c", { waiting: [pull(1)], notes: ["<not counted>"], truncated: { prs: true, issues: true } }),
      project("project-b", {
        waiting: [pull(1)], unfinished: [{ id: "issue:2", kind: "issue", ref: "#2", title: "Work left" }],
        ideas: [{ id: "idea:3", kind: "idea", ref: "#3", title: "New idea", priority: "normal" }],
      }),
      project("project-a<script>", { waiting: [pull(1), pull(4)] }),
    ],
  }));
  const html = visible(ui);
  assert.match(html, /What's next|What&#39;s next/);
  assert.match(html, /4 waiting/);
  assert.match(html, /1 unfinished/);
  assert.match(html, /1 idea/);
  assert.match(html, /3 more waiting on the main page/);
  assert.match(html, /Could not sign in &lt;b&gt;to GitHub&lt;\/b&gt;/);
  const content = ui.elementsFor("wn-content").innerHTML;
  assert.deepEqual([...content.matchAll(/<h3[^>]*>(Project-[^<]+)<\/h3>/g)].map((m) => m[1]),
    ["Project-A&lt;script&gt;", "Project-B", "Project-C", "Project-Warn", "Project-Quiet"]);
  assert.match(content, /&lt;b&gt;Open PR&lt;\/b&gt;.*Work left[\s\S]*New idea/s);
  assert.match(content, /&lt;read failed&gt;/);
  assert.match(content, /&lt;not counted&gt;/);
  assert.match(content, /&gt;200 pull requests/);
  assert.match(content, /&gt;200 issues/);
  assert.match(content, /<canvas class="wn-map"/);
  assert.doesNotMatch(content, /<canvas class="map"|<script>|<quiet note>/);
  assert.match(content, /wn-quiet-strip[\s\S]*Project-Quiet[\s\S]*&lt;quiet note&gt;/);
  await click(ui, "[data-wn-realms]");
  assert.equal(ui.urls.at(-1), "?variant=C");
});

test("What's next keeps the places that Realms assigned before adding other projects", async () => {
  for (const places of [{}, { "project-z": "bree", "project-y": "rivendell" }]) {
    const ui = openPage("?variant=C");
    const names = ["project-z", "project-y"];
    await ui.respond("/state", snapshot({ whatsNext: true, places }, names));
    const realms = ui.elementsFor("app").innerHTML;
    const realPlaces = [...realms.matchAll(/class="project-title">([^<]+)<\/span>[\s\S]*?class="place">([^<]+)<\/span>/g)]
      .map((match) => [match[1], match[2]]);
    assert.equal(realPlaces.length, 2);
    await ui.dispatch("keydown", { key: "ArrowRight" });
    await ui.respond("/whats-next", reading({ places, projects: [...names, "project-a", "project-b", "project-c", "project-d"]
      .map((name) => project(name, { waiting: [pull(1)] })) }));
    const ws = new Map([...visible(ui).matchAll(/<h3[^>]*>(Project-[^<]+)<\/h3>\s*<div class="wn-place">([^<]+)<\/div>/g)]
      .map((match) => [match[1], match[2]]));
    assert.deepEqual(realPlaces.map(([title]) => [title, ws.get(title)]), realPlaces);
    assert.equal(new Set(ws.values()).size, ws.size);
  }
});

test("the lesson parts show their tellers, scrolls and copy fallback", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "palantir-ui-lessons-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await Promise.all([
    writeFile(join(dir, "a.md"), "---\nkind: review\n---\n# <b>First scroll</b>\n- 2025-01-01 First note"),
    writeFile(join(dir, "b.md"), "---\nkind: review\n---\n# Follow-up"),
    writeFile(join(dir, "c.md"), "---\nkind: <planning>\n---\n# Another scroll"),
  ]);
  const command = '/review "<scrolls>"\r\n/review follow-up';
  const lessons = await readLessons({ folder: dir, command }, { expandHome: (path) => path, isengardHome: () => dir });
  const ui = openPage();
  await ui.respond("/state", snapshot({ whatsNext: true }));
  await ui.respond("/whats-next", reading({ lessons }));
  const html = visible(ui);
  assert.match(html, /THE COUNCIL: LESSONS FROM EVERY REALM/);
  assert.match(html, /Session lessons[\s\S]*Gandalf/);
  assert.match(html, /Agent lessons[\s\S]*Sam/);
  assert.match(html, /3 lessons/);
  assert.equal([...html.matchAll(/class="wn-scroll wn-common"/g)].length, 2);
  assert.equal([...html.matchAll(/class="wn-scroll"/g)].length, 1);
  assert.match(html, /<b>review<\/b>: 2/);
  assert.match(html, /<b>&lt;planning&gt;<\/b>: 1/);
  assert.match(html, /Oldest: \d+d ago/);
  assert.match(html, /<details><summary>Read the scrolls<\/summary>[\s\S]*&lt;b&gt;First scroll&lt;\/b&gt;/);
  assert.match(html, /0 lessons[\s\S]*No scrolls are waiting/);
  assert.match(html, /Run this command in a chat in Palantír's own repo/);
  assert.match(html, /data-wn-copy="\/review &quot;&lt;scrolls&gt;&quot;&#13;\n\/review follow-up"/);
  for (const text of [command, "/lesson-review"]) {
    const input = { focus() { this.focused = true; }, select() { this.selected = true; } };
    const fallback = { hidden: true, querySelector: () => input };
    await click(ui, "[data-wn-copy]", { dataset: { wnCopy: text }, isConnected: true, nextElementSibling: fallback });
    assert.equal(ui.clipboard.at(-1), text);
    assert.match(fallback.innerHTML, text === command ? /<textarea[^>]+readonly/ : /<input[^>]+readonly/);
    assert.equal(fallback.hidden, false);
    assert.equal(input.selected, true);
  }
});

test("an omitted session part stays hidden, while invalid settings and unreadable folders are visible", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "palantir-ui-empty-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const ui = openPage();
  await ui.respond("/state", snapshot({ whatsNext: true }));
  await ui.respond("/whats-next", reading());
  assert.doesNotMatch(visible(ui), /Session lessons|more waiting on the main page/);
  for (const setting of [false, { folder: join(home, "missing"), command: "/review" }]) {
    const lessons = await readLessons(setting, { expandHome: (path) => path, isengardHome: () => home });
    await click(ui, "[data-wn-refresh]");
    await ui.respond("/whats-next", reading({ lessons }));
    assert.match(visible(ui), /Session lessons/);
    assert.ok(visible(ui).includes(lessons.session.error ?? lessons.session.warning));
  }
});
