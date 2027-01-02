import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { compareCreatedAtAsc, parseUntickedSteps } from "../whats-next.mjs";
import { serverPort } from "./server-ready.mjs";

const file = (name) => fileURLToPath(new URL(`../${name}`, import.meta.url));
const page = await readFile(file("index.html"), "utf8");
const script = page.match(/<script>([\s\S]+)<\/script>/)[1];
const flush = () => new Promise(setImmediate);
const GROUPS = ["waiting", "unfinished", "ideas"];
const snapshot = (whatsNext) => ({
  config: { whatsNext }, projects: [{ name: "real-project", runs: [], tickets: [] }],
  scannedAt: "2026-01-02T03:04:05.000Z", root: "projects",
});
const realReading = {
  scannedAt: "2026-01-02T03:04:05.000Z", waitingOnMainPage: 0, warnings: ["A real reading"], places: {}, projects: [],
  lessons: { session: null, agent: { count: 0, items: [], kinds: [], command: "/lesson-review" } },
};

function openPage(search) {
  const elements = new Map(), listeners = new Map(), requests = [], paths = [], urls = [], timers = [];
  const clock = { now: Date.parse("2026-03-04T05:06:07.000Z") };
  class FakeDate extends Date {
    constructor(...args) { super(...(args.length ? args : [clock.now])); }
    static now() { return clock.now; }
  }
  const elementsFor = (id) => {
    if (!elements.has(id)) elements.set(id, { classList: { toggle() {} }, hidden: true });
    return elements.get(id);
  };
  const context = { fillRect() {}, drawImage() {} };
  const document = {
    getElementById: elementsFor, querySelectorAll: () => [], body: { classList: { toggle() {} }, append() {} },
    createElement: () => ({ getContext: () => context, toDataURL: () => "data:image/png;base64,", style: {} }),
  };
  const fetch = (path) => {
    paths.push(path);
    if (path.startsWith("/tickets?") || path.startsWith("/pulls?")) {
      return Promise.resolve({ ok: true, json: async () => ({ features: [] }) });
    }
    return new Promise((resolve) => requests.push({ path, respond: (body) => resolve({ ok: true, json: async () => body }) }));
  };
  const on = (kind, fn) => listeners.set(kind, [...(listeners.get(kind) ?? []), fn]);
  document.addEventListener = on;
  const api = new Function(
    "location", "history", "document", "navigator", "fetch", "addEventListener", "setInterval", "setTimeout", "Date",
    `${script}\nreturn { demoWhatsNext, wnProjectQuests, wnQuestDetail, wnModalHtml };`,
  )({ search }, { replaceState: (_state, _title, url) => urls.push(url) }, document, {}, fetch, on,
    () => {}, (callback) => timers.push(callback), FakeDate);
  const respond = async (path, data) => {
    const index = requests.findIndex((request) => request.path === path);
    assert.notEqual(index, -1, `Expected a pending request to ${path}`);
    requests.splice(index, 1)[0].respond(data);
    await flush();
  };
  return {
    ...api, clock, urls, elementsFor, respond,
    readings: () => paths.filter((path) => path.startsWith("/whats-next")).length,
    async poll(data) {
      const pending = timers.shift()();
      await respond("/state", data);
      await pending;
    },
    async click(attribute, target = {}) {
      const event = { target: { closest: (selector) => selector === `[${attribute}]` ? target : null } };
      await Promise.all(listeners.get("click").map((fn) => fn(event)));
    },
    async setDemo(checked) {
      elementsFor("demo").onchange({ target: { checked } });
      await flush();
    },
    summary: () => elementsFor("wn-summary").innerHTML ?? "",
    content: () => {
      assert.equal(elementsFor("wn-status").textContent, "");
      return elementsFor("wn-content").innerHTML;
    },
  };
}

async function openDemo(whatsNext = false) {
  const ui = openPage("?variant=D&demo=1");
  await ui.respond("/state", snapshot(whatsNext));
  return ui;
}

const count = (html, pattern) => [...html.matchAll(pattern)].length;
const boxes = (html) => html.split(/(?=<section class="win")/).filter((part) => part.startsWith('<section class="win"'));
const readTime = (ui) => /datetime="([^"]+)"/.exec(ui.summary())[1];

test("demo mode offers What's next whatever the setting says, and never asks for real data", async () => {
  for (const setting of [undefined, false, true]) {
    const ui = await openDemo(setting);
    assert.equal(ui.urls.at(-1), "?variant=D&demo=1");
    assert.match(ui.content(), /data-wn-project="demo-/);
    await ui.poll(snapshot(setting));
    assert.equal(ui.urls.at(-1), "?variant=D&demo=1");
    await ui.click("data-wn-refresh");
    ui.elementsFor("prev").onclick();
    assert.equal(ui.urls.at(-1), "?variant=C&demo=1");
    ui.elementsFor("next").onclick();
    assert.equal(ui.urls.at(-1), "?variant=D&demo=1");
    assert.match(ui.content(), /data-wn-project="demo-/);
    await ui.click("data-wn-realms");
    assert.equal(ui.urls.at(-1), "?variant=C&demo=1");
    assert.equal(ui.readings(), 0);
  }
});

test("ticking demo adds the view, and unticking it there falls back to Realms while the setting is off", async () => {
  const ui = openPage("?variant=C");
  await ui.respond("/state", snapshot(false));
  ui.elementsFor("next").onclick();
  assert.equal(ui.urls.at(-1), "?variant=A");
  ui.elementsFor("prev").onclick();
  await ui.setDemo(true);
  ui.elementsFor("next").onclick();
  assert.equal(ui.urls.at(-1), "?variant=D&demo=1");
  await ui.setDemo(false);
  assert.equal(ui.urls.at(-1), "?variant=C");
  assert.doesNotMatch(ui.elementsFor("app").innerHTML, /class="wn"/);
  assert.equal(ui.readings(), 0);
});

test("with the setting on, unticking demo reads real data and ticking it discards a pending real reading", async () => {
  const ui = await openDemo(true);
  await ui.setDemo(false);
  assert.equal(ui.urls.at(-1), "?variant=D");
  assert.equal(ui.readings(), 1);
  await ui.respond("/whats-next", realReading);
  assert.match(ui.summary(), /A real reading/);
  assert.doesNotMatch(ui.content(), /demo-/);
  await ui.click("data-wn-refresh");
  assert.equal(ui.readings(), 2);
  await ui.setDemo(true);
  const demo = ui.content();
  assert.match(demo, /data-wn-project="demo-/);
  await ui.respond("/whats-next", realReading);
  assert.equal(ui.content(), demo);
  assert.doesNotMatch(ui.summary(), /A real reading/);
  assert.equal(ui.readings(), 2);
});

test("refreshing the demo updates its reading time and keeps the open quests", async () => {
  const ui = await openDemo();
  const before = ui.content(), firstRead = readTime(ui);
  const name = /data-wn-project="([^"]+)"/.exec(before)[1];
  const element = () => ({ setAttribute() {}, getBoundingClientRect: () => ({ top: 0 }), nextElementSibling: {} });
  const box = { dataset: { wnProject: name }, querySelector: element };
  await ui.click("data-wn-row", { ...element(), dataset: { wnRow: "1" }, closest: () => box });
  ui.clock.now += 5000;
  await ui.click("data-wn-refresh");
  assert.equal(Date.parse(readTime(ui)) - Date.parse(firstRead), 5000);
  const openRows = (html) => [...boxes(html)[0].matchAll(/data-wn-row="(\d+)"[^>]*aria-expanded="true"/g)].map((m) => m[1]);
  assert.deepEqual(openRows(before), ["0"]);
  assert.deepEqual(openRows(ui.content()), ["1"]);
  assert.equal(ui.readings(), 0);
});

test("the demo header has totals and sends what waits elsewhere to the main page", async () => {
  const ui = await openDemo();
  const { projects } = ui.demoWhatsNext();
  for (const key of GROUPS) {
    const total = projects.reduce((sum, p) => sum + p[key].length, 0);
    assert.ok(total > 0);
    assert.ok(ui.summary().includes(`</b> ${total} ${key}<`));
  }
  assert.match(ui.summary(), /data-wn-realms>[1-9]\d* more waiting on the main page</);
});

test("both demo lesson parts show a pile, several kinds, an age, titles and a command", async () => {
  const ui = await openDemo();
  const { session, agent } = ui.demoWhatsNext().lessons;
  const html = ui.content();
  assert.match(html, /THE COUNCIL: LESSONS FROM EVERY REALM/);
  const [, first, second] = html.slice(0, html.indexOf('class="wn-projects"')).split('<section class="wn-lesson">');
  for (const [part, shown, teller] of [[session, first, "Gandalf"], [agent, second, "Sam"]]) {
    assert.ok(shown.includes(`<span>${teller}</span>`));
    assert.ok(part.kinds.length > 1);
    assert.equal(part.count, part.items.length);
    for (const { kind, count: expected } of part.kinds) {
      assert.equal(part.items.filter((item) => item.kind === kind).length, expected);
      assert.ok(shown.includes(`<b>${kind}</b>: ${expected}`));
    }
    const common = part.items.filter(({ kind }) => kind === part.mostCommonKind).length;
    assert.equal(common, Math.max(...part.kinds.map((kind) => kind.count)));
    assert.equal(count(shown, /class="wn-scroll wn-common"/g), common);
    assert.equal(count(shown, /class="wn-scroll"/g), part.count - common);
    assert.equal(part.oldestAt, part.items.map(({ date }) => date).sort()[0]);
    assert.match(shown, /Oldest: \d+d ago[\s\S]*Read the scrolls/);
    assert.equal(count(shown, /<li>/g), part.count);
    assert.ok(shown.includes(`data-wn-copy="${part.command}"`));
  }
  assert.equal(agent.command, "/lesson-review");
  assert.match(second, /Run this command in a chat in Palantír's own repo\./);
});

test("demo pull requests cover each check state, and their text shows every Markdown form safely", async () => {
  const ui = await openDemo();
  const { projects } = ui.demoWhatsNext();
  const pulls = projects.flatMap((p) => p.waiting).filter(({ kind }) => kind === "pr");
  const tags = ["Checks failed", "Checks running", "Draft", "No checks", "Ready to review"];
  assert.deepEqual([...new Set(pulls.map(({ tag }) => tag))].sort(), tags);
  for (const tag of tags) assert.ok(ui.content().includes(`<b>${tag}</b>`), tag);
  const modals = projects.flatMap((p) => ui.wnProjectQuests(p).quests.map((quest) => ui.wnModalHtml(p.name, quest)));
  const all = modals.join("\n");
  for (const part of [/<h2>/, /<ul><li>/, /<ol>/, /type="checkbox" disabled>/, /type="checkbox" disabled checked>/, /<table>/,
    /<blockquote>/, /<pre><code>/, /<p>[^\n]*<code>/, /<b>/, /<i>/, /<a href="https:\/\/example\.com\/[^"]+"/,
    /<a href="https:\/\/example\.com\/[^"]+\.png"/, /&lt;b&gt;/, /&lt;img /, /class="wn-comment"/]) {
    assert.match(all, part);
  }
  assert.doesNotMatch(all + ui.content(), /<img|href="(?!https:)/);
});

test("demo projects cover local tickets, a spec, an issue, files, commits and every idea priority", async () => {
  const ui = await openDemo();
  const { projects } = ui.demoWhatsNext();
  const html = ui.content();
  const local = projects.find((p) => p.waiting.some(({ kind }) => kind === "ticket"));
  assert.equal(local.isengardInstalled, false);
  for (const ticket of local.waiting.filter(({ kind }) => kind === "ticket")) {
    assert.deepEqual(ticket.steps, parseUntickedSteps(ticket.body));
  }
  const stepped = local.waiting[0];
  assert.ok(stepped.steps.length > 0);
  const box = boxes(html).find((part) => part.includes(`data-wn-project="${local.name}"`));
  for (const step of stepped.steps) assert.ok(box.includes(`<li>${step}</li>`));
  assert.match(box, /<b>Ready for human<\/b>/);
  assert.match(box, /<b>Needs info<\/b>/);
  assert.match(box, /<b>Blocked by [^<]+<\/b>/);
  assert.match(box, /<b>Spec<\/b>/);
  const reporter = projects.find((p) => p.unfinished.some(({ kind }) => kind === "issue"));
  const issue = reporter.unfinished.find(({ kind }) => kind === "issue");
  const unfinished = boxes(html).find((part) => part.includes(`data-wn-project="${reporter.name}"`))
    .split('<section class="wn-group"').find((part) => part.startsWith(' data-group="unfinished"'));
  assert.ok(unfinished.includes(`<span class="wn-ref">${issue.ref}</span> <span class="wn-item-title">${issue.title}</span>`));
  assert.match(html, /<b>Unpushed<\/b>/);
  assert.match(html, /wn-ideas"[^>]+High priority/);
  assert.match(html, /wn-ideas"[^>]+Normal priority/);
  assert.match(html, /wn-ideas wn-low"[^>]+Low priority/);

  const owner = projects.find((p) => p.unfinished.some(({ kind }) => kind === "uncommitted"));
  const changes = ui.wnProjectQuests(owner).quests.find(({ item }) => item.kind === "uncommitted");
  const { allFiles } = changes.item;
  assert.ok(allFiles.length > 6);
  assert.equal(changes.item.title, `${allFiles.length} uncommitted files`);
  assert.deepEqual([...ui.wnQuestDetail(owner.name, changes).matchAll(/<li>([^<]+)<\/li>/g)].map((m) => m[1]), allFiles.slice(0, 6));
  assert.equal(count(ui.wnModalHtml(owner.name, changes), /<li>/g), allFiles.length);
});

test("demo projects cover a warning, notes, a quiet project and a crowded map", async () => {
  const ui = await openDemo();
  const html = ui.content();
  const [active, quiet] = html.split('<div class="wn-quiet">');
  assert.match(active, /<p class="wn-warning">[^<]+<\/p>/);
  assert.match(active, /<p class="muted">Isengard tickets were not counted: [^<]+<\/p>/);
  assert.match(active, /There may be &gt;200 issues\./);
  assert.equal(boxes(quiet).length, 1);
  assert.match(quiet, /class="wn-quiet-strip"[\s\S]*<p>The Golden Wood is still\. Time passes strangely here\.<\/p>/);
  const crowded = boxes(active).filter((box) => count(box, /data-wn-marker=/g) < count(box, /data-wn-row=/g));
  assert.equal(crowded.length, 1);
  assert.ok(count(crowded[0], /data-wn-marker=/g) > 0);
});

test("demo items are in the order the server sends, with unique ids, and keep their place in Realms", async () => {
  const ui = await openDemo();
  const { projects } = ui.demoWhatsNext();
  const rank = { high: 0, normal: 1, low: 2 };
  for (const p of projects) {
    for (const key of GROUPS) {
      const sorted = p[key].toSorted((a, b) => (rank[a.priority] ?? 0) - (rank[b.priority] ?? 0) || compareCreatedAtAsc(a, b));
      assert.deepEqual(p[key].map(({ id }) => id), sorted.map(({ id }) => id), `${p.name} ${key}`);
    }
    const ids = GROUPS.flatMap((key) => p[key].map(({ id }) => id));
    assert.equal(new Set(ids).size, ids.length);
  }
  const places = [...ui.content().matchAll(/<h3>(Demo-[^<]+) \(fake\)<\/h3>\s*<div class="wn-place">([^<]+)</g)];
  assert.equal(places.length, projects.length);
  assert.equal(places.find(([, name]) => name === "Demo-Shire")[2], "The Shire");
});

test("the example configuration still loads, with What's next off", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "palantir-demo-config-"));
  const config = join(dir, "palantir.config.json");
  await copyFile(file("palantir.config.example.json"), config);
  await mkdir(join(dir, "projects"));
  const server = spawn(process.execPath, [file("server.mjs")], {
    env: { ...process.env, PORT: "0", PROJECTS_DIR: join(dir, "projects"), ISENGARD_HOME: join(dir, "isengard"), PALANTIR_CONFIG: config },
    stdio: ["ignore", "pipe", "inherit"],
  });
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) {
      const exited = once(server, "exit");
      server.kill();
      await exited;
    }
    await rm(dir, { recursive: true, force: true });
  });
  const origin = `http://localhost:${await serverPort(server)}`;
  const state = await (await fetch(`${origin}/state`)).json();
  assert.equal(state.config.whatsNext, false);
  assert.equal(state.config.whatsNextError, null);
  assert.equal(state.config.places["my-web-app"], "shire");
  assert.equal((await fetch(`${origin}/whats-next`)).status, 404);
});
