import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { URL } from "node:url";

const page = await readFile(new URL("../index.html", import.meta.url), "utf8");
const slice = (from, to) => {
  const start = page.indexOf(from);
  const end = page.indexOf(to, start + from.length);
  assert.ok(start >= 0 && end > start);
  return page.slice(start, end);
};
const script = [
  "const demo = false;",
  slice("const esc =", "\n"),
  slice("const COLS =", "\n"),
  slice("const ago =", "\n"),
  slice("const ideaPrompt =", "\n"),
  slice("// ---- What's next ----", "// ---- shared view switcher and polling ----"),
].join("\n");

const date = "2026-01-02T03:04:05.000Z";
const pull = (number, fields = {}) => ({
  id: `pr:${number}`, kind: "pr", ref: `PR ${number}`, number, title: `Pull ${number}`, tag: "Draft",
  createdAt: date, updatedAt: date, url: `https://github.com/example/project/pull/${number}`,
  body: "", comments: [], ...fields,
});
const idea = (number, priority, fields = {}) => ({
  id: `idea:${number}`, kind: "idea", ref: `#${number}`, number, title: `Idea ${number}`,
  priority, createdAt: date, updatedAt: date, url: null, body: "", comments: [], ...fields,
});
const project = (fields = {}) => ({
  name: "project-a", waiting: [], unfinished: [], ideas: [], warnings: [], notes: [],
  truncated: { prs: false, issues: false }, ...fields,
});
const place = { id: "bree", name: "Bree", walk: [[1, 2], [4, 2], [10, 2], [19, 2]] };
const reading = (...projects) => ({
  projects, places: {}, warnings: [], waitingOnMainPage: 0, scannedAt: date,
  lessons: { session: null, agent: { items: [], kinds: [], count: 0, command: "/lesson-review" } },
});

function openPage() {
  const elements = new Map(), scrolls = [], copied = [], callbacks = [];
  let respond;
  const elementsFor = (id) => {
    if (!elements.has(id)) elements.set(id, {});
    return elements.get(id);
  };
  const document = { getElementById: elementsFor, querySelectorAll: () => [] };
  const viewport = { innerWidth: 375, innerHeight: 700, scrollBy: (options) => scrolls.push(options) };
  const fetch = () => new Promise((resolve) => { respond = resolve; });
  const render = new Function(
    "document", "window", "fetch", "addEventListener", "places", "assignPlaces", "projectTitle", "copyText", "spriteSheet",
    `${script}\nopenWhatsNext();`,
  );
  render(document, viewport, fetch, (_event, callback) => callbacks.push(callback), {},
    (names) => Object.fromEntries(names.map((name) => [name, place])), (name) => name,
    async (value) => { copied.push(value); return false; }, () => "data:image/png;base64,");
  return {
    html: () => {
      const { innerHTML } = elementsFor("wn-content");
      assert.equal(typeof innerHTML, "string", elementsFor("wn-status").textContent);
      return innerHTML;
    },
    status: () => elementsFor("wn-status").textContent,
    scrolls, copied,
    async read(data, ok = true) {
      respond({ ok, json: async () => data });
      await setImmediate();
    },
    async click(attribute, element = {}) {
      await callbacks[0]({ target: { closest: (selector) => selector === `[${attribute}]` ? element : null } });
    },
  };
}

const buttons = (html, attribute) => [...html.matchAll(/<button\b[^>]*>/g)]
  .map(([tag]) => tag).filter((tag) => tag.includes(` ${attribute}=`));
const expanded = (html, attribute) => buttons(html, attribute).filter((tag) => tag.includes('aria-expanded="true"'));

test("crowded maps place the first items on maximally separated walkable tiles and keep all quest rows", async () => {
  const ui = openPage();
  await ui.read(reading(project({ waiting: [pull(1)], ideas: [
    idea(2, "high"), idea(3, "normal"), idea(4, "low"),
  ] })));
  assert.equal(ui.status(), "");
  const html = ui.html();
  const markers = buttons(html, "data-wn-marker");
  assert.equal(markers.length, 3);
  assert.deepEqual(markers.map((tag) => /left:([\d.]+)%;top:([\d.]+)%/.exec(tag).slice(1).map(Number)),
    [[7.5, 100 * 2.5 / 12], [97.5, 100 * 2.5 / 12], [52.5, 100 * 2.5 / 12]]);
  assert.match(markers[0], /Waiting.*Pull 1.*Draft/);
  assert.match(markers[1], /Ideas.*Idea 2.*High priority/);
  assert.match(markers[2], /Ideas.*Idea 3.*Normal priority/);
  assert.equal(buttons(html, "data-wn-row").length, 4);
  assert.match(html, /Low priority/);
  assert.equal(expanded(html, "data-wn-marker").length, 1);
});

test("the first waiting quest opens and a project with only ideas starts closed", async () => {
  const ui = openPage();
  await ui.read(reading(project({ waiting: [pull(1), pull(2)] }),
    project({ name: "project-b", ideas: [idea(7, "low")] })));
  assert.equal(ui.status(), "");
  assert.deepEqual(expanded(ui.html(), "data-wn-row").map((tag) => tag.match(/aria-label="([^"]+)"/)[1]),
    ["Waiting: Pull 1 (Draft, PR 1)"]);
  assert.match(buttons(ui.html(), "data-wn-marker").at(-1), /wn-low[\s\S]*Low priority/);
  assert.match(buttons(ui.html(), "data-wn-row").at(-1), /wn-low[\s\S]*Low priority/);
});

test("quest controls use the reference to distinguish ideas with the same title", async () => {
  const ui = openPage();
  await ui.read(reading(project({ ideas: [
    idea(7, "normal", { title: "Shared title" }), idea(8, "normal", { title: "Shared title" }),
  ] })));
  const labels = ["Ideas: Shared title (Normal priority, #7)", "Ideas: Shared title (Normal priority, #8)"];
  for (const control of ["data-wn-marker", "data-wn-row"]) {
    assert.deepEqual(buttons(ui.html(), control).map((tag) => tag.match(/aria-label="([^"]+)"/)[1]), labels);
  }
});

test("an open quest renders four ordered parts and escapes text even inside action attributes", async () => {
  const ui = openPage();
  const unsafe = '<img src=x onerror="bad">';
  await ui.read(reading(project({ waiting: [pull(1, {
    title: unsafe, tag: "<draft>", ref: "<ref>", body: `  The\n\nexcerpt ${unsafe} ${"a".repeat(300)} HIDDEN`,
    url: 'https://example.test/?q=" onclick="bad',
  })] })));
  const html = ui.html();
  const parts = ["wn-title", "wn-number", "wn-excerpt", "wn-actions"].map((part) => html.indexOf(part));
  assert.ok(parts[0] >= 0 && parts.every((part, i) => i === 0 || part > parts[i - 1]));
  assert.match(html, /&lt;draft&gt;/);
  assert.match(html, /&lt;ref&gt;/);
  assert.match(html, /The excerpt &lt;img src=x onerror=&quot;bad&quot;&gt;/);
  assert.doesNotMatch(html, /<img|HIDDEN|a{261}|\sonclick="bad|Copy grill command|>Merge<|>Answer<|>Plan<|>Run</);
  assert.match(html, /href="https:\/\/example.test\/\?q=&quot; onclick=&quot;bad" target="_blank" rel="noopener noreferrer">Open</);
  assert.match(html, /data-wn-expand="pr:1"[^>]+aria-label="[^"]+"/);
});

async function questWithBody(body) {
  const ui = openPage();
  await ui.read(reading(project({ waiting: [pull(1, { body })] })));
  return ui.html();
}

const questExcerpt = (html) => /<div class="wn-excerpt">([^<]*)<\/div>/.exec(html)?.[1];

test("quest excerpts remove Markdown block markers and retain fenced code and list numbers", async () => {
  const html = await questWithBody([
    "### Overview ###", "<!-- hidden", "metadata -->", "> > A quote", "- [ ] First",
    "+ [X] Second", "* Third", "12. [x] Twelfth", "13) Thirteenth", "[ ] Next",
    "```sh", "# A shell comment", "echo 2 * 3 * 4", "```",
    "~~~text", "- literal code", "~~~",
  ].join("\r\n"));
  assert.equal(questExcerpt(html),
    "Overview A quote First Second Third 12. Twelfth 13) Thirteenth Next # A shell comment echo 2 * 3 * 4 - literal code");
});

test("quest excerpts show inline Markdown as escaped text and preserve ordinary punctuation", async () => {
  const html = await questWithBody([
    "**Strong** __also strong__ *emphasis* _also emphasis_ ~~removed~~ `<code>`.",
    "[Read **more**](https://example.test/guide_(draft)) ![A <diagram>](diagram.png).",
    "snake_case_name, 2 * 3 * 4, #12 and a_b. Also a*b*c and a__b__c.",
  ].join("\n"));
  assert.equal(questExcerpt(html),
    "Strong also strong emphasis also emphasis removed &lt;code&gt;. Read more A &lt;diagram&gt;. "
    + "snake_case_name, 2 * 3 * 4, #12 and a_b. Also a*b*c and a__b__c.");
});

test("a comment-only quest body has an expand button and no excerpt", async () => {
  const html = await questWithBody(" \n<!-- private\n metadata -->\n<!-- more --> ");
  assert.doesNotMatch(html, /wn-excerpt|metadata/);
  assert.match(html, /data-wn-expand="pr:1"/);
});

test("quest excerpts trim at the last complete word, or at the limit for an unbroken word", async () => {
  const words = "word ".repeat(50) + "end";
  assert.equal(questExcerpt(await questWithBody(`**${words}** unfinished`)), `${words}…`);
  assert.equal(questExcerpt(await questWithBody(`${words} second remaining`)), `${words} second…`);
  const word = "a".repeat(260);
  assert.equal(questExcerpt(await questWithBody(`**${word}**`)), word);
  assert.equal(questExcerpt(await questWithBody(`${word}extra`)), `${word}…`);
});

function questControls(ui, openIndex = 0) {
  const controls = new Map();
  const box = { dataset: { wnProject: "project-a" }, querySelector: (selector) => controls.get(selector) };
  const build = (attribute, index) => {
    const active = index === openIndex;
    const element = {
      dataset: { [attribute === "row" ? "wnRow" : "wnMarker"]: String(index) },
      attributes: { "aria-expanded": String(active) },
      setAttribute(name, value) { this.attributes[name] = String(value); },
      closest: (selector) => selector === "[data-wn-project]" ? box : null,
    };
    controls.set(`[data-wn-${attribute}="${index}"]`, element);
    return element;
  };
  return [0, 1].map((index) => {
    const row = build("row", index), marker = build("marker", index);
    const detail = { hidden: index !== openIndex, innerHTML: "" };
    row.nextElementSibling = detail;
    const scrolls = [];
    const bounds = { top: 100, bottom: 140, left: 20, right: 350 };
    row.getBoundingClientRect = () => ({ ...bounds });
    row.scrollIntoView = (options) => scrolls.push(options);
    return {
      row, marker, detail, bounds, scrolls,
      clickRow: () => ui.click("data-wn-row", row),
      clickMarker: () => ui.click("data-wn-marker", marker),
      expanded: () => [row, marker].map((el) => el.attributes["aria-expanded"]),
    };
  });
}

test("row and marker toggles stay in sync and use only their respective scroll rules", async () => {
  const ui = openPage();
  await ui.read(reading(project({ waiting: [pull(1), pull(2)] })));
  const [first, second] = questControls(ui);
  second.row.getBoundingClientRect = () => {
    const shift = first.detail.hidden ? 0 : 180;
    return { ...second.bounds, top: second.bounds.top + shift, bottom: second.bounds.bottom + shift };
  };
  await second.clickRow();
  assert.deepEqual(first.expanded(), ["false", "false"]);
  assert.deepEqual(second.expanded(), ["true", "true"]);
  assert.deepEqual(ui.scrolls, [{ top: -180, behavior: "instant" }]);
  assert.deepEqual(second.scrolls, []);
  Object.assign(second.bounds, { top: -20, bottom: 20 });
  await second.clickMarker();
  assert.deepEqual(second.expanded(), ["false", "false"]);
  assert.deepEqual(second.scrolls, []);
  Object.assign(second.bounds, { top: -40, bottom: 0 });
  await second.clickMarker();
  assert.deepEqual(second.expanded(), ["true", "true"]);
  assert.deepEqual(second.scrolls, [{ block: "nearest", behavior: "instant" }]);
  await second.clickRow();
  assert.deepEqual(second.expanded(), ["false", "false"]);
  assert.equal(ui.scrolls.length, 1);
});

test("quest previews use unticked steps or six file names and omit empty parts", async () => {
  const ui = openPage();
  const ticket = { id: "ticket:feature/01", kind: "ticket", title: "Ticket", status: "needs-info", ref: "feature/01",
    body: "Ticket body", steps: ["<first step>", "Second step"] };
  const files = Array.from({ length: 7 }, (_, i) => `<file-${i + 1}>`);
  const changes = { id: "uncommitted", kind: "uncommitted", title: "7 uncommitted files", files };
  await ui.read(reading(project({ waiting: [ticket], unfinished: [changes] })));
  assert.match(ui.html(), /Needs info[\s\S]*feature\/01[\s\S]*&lt;first step&gt;[\s\S]*Second step/);
  assert.doesNotMatch(ui.html(), /Ticket body|<first step>/);
  const [, second] = questControls(ui);
  await second.clickRow();
  assert.match(second.detail.innerHTML, /&lt;file-1&gt;[\s\S]*&lt;file-6&gt;/);
  assert.doesNotMatch(second.detail.innerHTML, /wn-number|file-7|<file/);

  await ui.click("data-wn-refresh");
  await ui.read(reading(project({ waiting: [pull(1)], unfinished: [{ id: "unpushed", kind: "unpushed", title: "1 unpushed commit" }] })));
  const [, commits] = questControls(ui, -1);
  await commits.clickRow();
  assert.equal(commits.detail.innerHTML, "");
});

test("a waiting ticket without steps previews its body", async () => {
  const ui = openPage();
  await ui.read(reading(project({ waiting: [{ id: "ticket:feature/01", kind: "ticket", title: "Ticket", status: "needs-info",
    ref: "feature/01", body: "Which **one**?", steps: [] }] })));
  assert.match(ui.html(), /<div class="wn-excerpt">Which one\?<\/div>/);
});

test("only HTTP(S) GitHub links open and the idea command matches the existing clipboard prompt", async () => {
  const title = 'Idea "<try>"';
  for (const url of ["http://example.test/7", "javascript:alert(7)", "data:text/html,hi", "//example.test/7", " https://example.test/7"]) {
    const ui = openPage();
    await ui.read(reading(project({ waiting: [pull(1)], ideas: [
      idea(7, "low", { title, url, comments: [{ body: "A comment" }] }),
    ] })));
    const [, quest] = questControls(ui);
    await quest.clickMarker();
    const html = quest.detail.innerHTML;
    assert.match(html, /data-wn-expand="idea:7"/);
    assert.equal(html.includes(">Open</a>"), url.startsWith("http://"));
    assert.doesNotMatch(html, /A comment|wn-excerpt/);
    const attr = html.match(/data-wn-copy="([^"]+)"/)[1];
    assert.equal(attr, "/grill-with-docs idea #7 in project-a: Idea &quot;&lt;try&gt;&quot; (gh issue view 7)");
    const text = attr.replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&gt;", ">");
    const input = { focus() { this.focused = true; }, select() { this.selected = true; } };
    const fallback = { hidden: true, querySelector: () => input };
    await ui.click("data-wn-copy", { dataset: { wnCopy: text }, isConnected: true, nextElementSibling: fallback });
    assert.deepEqual(ui.copied, ['/grill-with-docs idea #7 in project-a: Idea "<try>" (gh issue view 7)']);
    assert.equal(input.selected, true);
    assert.equal(fallback.hidden, false);
  }
});

test("refresh preserves selections by id, respects explicit closure and clears missing items", async () => {
  const ui = openPage();
  const secondProject = project({ name: "project-b", waiting: [pull(1)] });
  await ui.read(reading(project({ waiting: [pull(1), pull(2)] }), secondProject));
  const [first, second] = questControls(ui);
  await second.clickRow();
  const before = ui.html();
  await ui.click("data-wn-refresh");
  assert.equal(ui.html(), before);
  await ui.read({ error: "Try again" }, false);
  assert.equal(ui.html(), before);
  await ui.click("data-wn-refresh");
  await ui.read(reading(project({ waiting: [pull(2, { title: "Refreshed" }), pull(1)] }), secondProject));
  assert.deepEqual(expanded(ui.html(), "data-wn-row").map((tag) => tag.match(/aria-label="([^"]+)"/)[1]),
    ["Waiting: Refreshed (Draft, PR 2)", "Waiting: Pull 1 (Draft, PR 1)"]);
  assert.deepEqual(ui.scrolls, []);
  const [refreshed] = questControls(ui);
  await refreshed.clickRow();
  await ui.click("data-wn-refresh");
  await ui.read(reading(project({ waiting: [pull(2, { title: "Refreshed" }), pull(1)] }), secondProject));
  assert.equal(expanded(ui.html(), "data-wn-row").length, 1);
  assert.match(expanded(ui.html(), "data-wn-row")[0], /Pull 1/);
  const [closed] = questControls(ui, -1);
  await closed.clickRow();
  await ui.click("data-wn-refresh");
  await ui.read(reading(project({ waiting: [pull(1)] }), secondProject));
  assert.equal(expanded(ui.html(), "data-wn-row").length, 1);
  assert.match(expanded(ui.html(), "data-wn-row")[0], /Pull 1/);
  await ui.click("data-wn-refresh");
  await ui.read(reading(project({ waiting: [pull(2), pull(1)] }),
    project({ name: "project-b", waiting: [pull(1, { title: "Other project" })] })));
  assert.equal(expanded(ui.html(), "data-wn-row").length, 1);
  assert.match(expanded(ui.html(), "data-wn-row")[0], /Other project/);
  assert.deepEqual(first.scrolls.concat(second.scrolls, ui.scrolls), []);
});
