import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";

const page = await readFile(new URL("../index.html", import.meta.url), "utf8");
const slice = (from, to) => {
  const start = page.indexOf(from);
  const end = page.indexOf(to, start + from.length);
  assert.ok(start >= 0 && end > start, from);
  return page.slice(start, end);
};
const escSource = slice("const esc =", "\n");
const markdownSource = slice("const mdEmphasis =", "const DEMO_SPEC");
const script = [
  "const demo = false;",
  escSource,
  slice("const COLS =", "\n"),
  slice("const ago =", "\n"),
  slice("const ideaPrompt =", "\n"),
  markdownSource,
  slice("// ---- What's next ----", "// ---- shared view switcher and polling ----"),
].join("\n");
const md = new Function(`${escSource}\n${markdownSource}\nreturn renderMarkdown;`)();

test("renders headings, lists, task lists, quotes and code", () => {
  assert.equal(md("# One\n###### Six"), "<h1>One</h1><h6>Six</h6>");
  assert.equal(md("- a\n* b\n\n1. c\n2) d"), "<ul><li>a</li><li>b</li></ul><ol><li>c</li><li>d</li></ol>");
  assert.equal(md("- [ ] todo\n- [x] done\n- [X] also"),
    '<ul><li><input type="checkbox" disabled> todo</li><li><input type="checkbox" disabled checked> done</li>'
    + '<li><input type="checkbox" disabled checked> also</li></ul>');
  assert.equal(md("> quoted **bold**\n> more\n\nafter"), "<blockquote><p>quoted <b>bold</b> more</p></blockquote><p>after</p>");
  assert.equal(md("```js\nlet a = <b>;\n```\nuse `x<y`"), "<pre><code>let a = &lt;b&gt;;</code></pre><p>use <code>x&lt;y</code></p>");
});

test("renders bold, italics and links, and keeps snake_case and arithmetic", () => {
  assert.equal(md("**b** *i* _j_"), "<p><b>b</b> <i>i</i> <i>j</i></p>");
  assert.equal(md("snake_case_name and 2 * 3 * 4"), "<p>snake_case_name and 2 * 3 * 4</p>");
  assert.equal(md("[*go*](https://example.test/a_b_c?x=1&y=2)"),
    '<p><a href="https://example.test/a_b_c?x=1&amp;y=2" target="_blank" rel="noopener noreferrer"><i>go</i></a></p>');
});

test("bold and italics span code and links, and never touch code or a link's URL", () => {
  const link = (label, url = "https://x.test") => `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  assert.equal(md("**Run `npm test` first**"), "<p><b>Run <code>npm test</code> first</b></p>");
  assert.equal(md("**[docs](https://x.test)** and *`a*b`*"), `<p><b>${link("docs")}</b> and <i><code>a*b</code></i></p>`);
  assert.equal(md("[`foo`](https://x.test)"), `<p>${link("<code>foo</code>")}</p>`);
  assert.equal(md("*a [b](https://x.test/*c*) d*"), `<p><i>a ${link("b", "https://x.test/*c*")} d</i></p>`);
  assert.equal(md("**[`<b>`](javascript:x)**"), "<p><b><code>&lt;b&gt;</code></b></p>");
  assert.equal(md("\u000000\u0000 `x`"), "<p>\uFFFD00\uFFFD <code>x</code></p>");
});

test("bold can contain italics and italics can contain bold", () => {
  assert.equal(md("**Fix *foo* now** and *a **b** c*"), "<p><b>Fix <i>foo</i> now</b> and <i>a <b>b</b> c</i></p>");
  assert.equal(md("***both***"), "<p><i><b>both</b></i></p>");
});

test("ordered lists keep their numbers across blank lines and nested lists", () => {
  assert.equal(md("1. a\n\n2. b"), '<ol><li>a</li></ol><ol start="2"><li>b</li></ol>');
  assert.equal(md("1. a\n   - sub\n2. b"), '<ol><li>a</li></ol><ul><li>sub</li></ul><ol start="2"><li>b</li></ol>');
});

test("a fence indented under a list item is a code block", () => {
  assert.equal(md("1. Run:\n   ```sh\n   npm test\n     more\n   ```\n2. Done"),
    '<ol><li>Run:</li></ol><pre><code>npm test\n  more</code></pre><ol start="2"><li>Done</li></ol>');
  assert.equal(md("```\n        ```\nx\n```"), "<pre><code>        ```\nx</code></pre>");
});

test("a longer fence holds a shorter one and closes only on its own length", () => {
  assert.equal(md("````md\n```js\nx\n```\n````\n\n## Next"), "<pre><code>```js\nx\n```</code></pre><h2>Next</h2>");
  assert.equal(md("```\nx\n````\nafter"), "<pre><code>x</code></pre><p>after</p>");
  assert.match(md("```one line```\n\n## Next"), /<h2>Next<\/h2>$/);
});

test("escaped pipes stay inside their table cell, and a huge separator line is quick", () => {
  assert.match(md("| a | b |\n|---|---|\n| `x \\| y` | z |"), /<td><code>x \| y<\/code><\/td><td>z<\/td><\/tr>/);
  const started = performance.now();
  md(`a|b\n${" ".repeat(60000)}x|`);
  assert.ok(performance.now() - started < 1000);
});

test("a marker after a space does not close italics", () => {
  assert.equal(md("Match *.js and *.ts"), "<p>Match *.js and *.ts</p>");
  assert.equal(md("Match _a and _b"), "<p>Match _a and _b</p>");
});

test("a linked image becomes one link to the outer address", () => {
  assert.equal(md("[![badge](https://x.test/i.svg)](https://y.test)"),
    '<p><a href="https://y.test" target="_blank" rel="noopener noreferrer">badge</a></p>');
  assert.equal(md("[![badge](https://x.test/i.svg)](javascript:alert(1))"), "<p>badge</p>");
});

test("very deep quotes stop nesting and stay escaped text", () => {
  const html = md(`${">".repeat(60000)}<img src=x>`);
  assert.ok(html.match(/<blockquote>/g).length <= 21);
  assert.match(html, /&gt;&lt;img src=x&gt;<\/blockquote>/);
});

test("renders pipe tables inside a scrollable container", () => {
  const html = md("| Name | <b>Age</b> |\n| --- | :-: |\n| Ann | 3 |\n| Bob | `4` |\n\nafter");
  assert.equal(html, '<div class="md-table"><table><thead><tr><th>Name</th><th>&lt;b&gt;Age&lt;/b&gt;</th></tr></thead>'
    + "<tbody><tr><td>Ann</td><td>3</td></tr><tr><td>Bob</td><td><code>4</code></td></tr></tbody></table></div><p>after</p>");
  assert.equal(md("a | b\nplain"), "<p>a | b plain</p>");
  assert.match(page, /\.md-table \{ overflow-x: auto; max-width: 100%;/);
  assert.match(page, /\.md-table td \{[^}]*overflow-wrap: normal;/);
});

test("raw HTML always shows as text", () => {
  const html = md("<script>alert(1)</script>\n<img src=x onerror=alert(1)>\n<svg onload=alert(1)>\n# <b>h</b>\n- <i>l</i>\n> <u>q</u>");
  assert.doesNotMatch(html, /<(script|img|svg|b|i|u)[ >]/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(html, /&lt;svg onload=alert\(1\)&gt;/);
});

test("only http and https links get an href", () => {
  for (const scheme of ["javascript:alert(1)", "data:text/html,x", "vbscript:x", "JaVaScRiPt:x", "ftp://host/a", "//host/a"]) {
    const html = md(`[click](${scheme})`);
    assert.equal(html, "<p>click</p>", scheme);
  }
  assert.match(md("[a](HTTP://example.test)"), /<a href="HTTP:\/\/example.test" target="_blank" rel="noopener noreferrer">a<\/a>/);
  const quoted = md('[a](https://example.test/"onmouseover="x)');
  assert.match(quoted, /href="https:\/\/example.test\/&quot;onmouseover=&quot;x"/);
  assert.doesNotMatch(quoted, /"onmouseover=/);
});

test("images never become img elements", () => {
  assert.equal(md("![logo](https://example.test/a.png)"),
    '<p><a href="https://example.test/a.png" target="_blank" rel="noopener noreferrer">logo</a></p>');
  assert.equal(md("![](https://example.test/a.png)"),
    '<p><a href="https://example.test/a.png" target="_blank" rel="noopener noreferrer">https://example.test/a.png</a></p>');
  assert.equal(md("![a <b>](javascript:alert(1))"), "<p>a &lt;b&gt;</p>");
  assert.equal(md("![x](data:image/png;base64,AAAA)"), "<p>x</p>");
  assert.equal(md("![x](relative.png)"), "<p>x</p>");
  assert.doesNotMatch(md("![a](https://x.test/y.png) ![b](data:x) <img src=z>"), /<img/);
});

const date = "2026-01-02T03:04:05.000Z";
const payload = '<img src=x onerror=alert(1)> <script>alert(2)</script> [bad](javascript:alert(3)) ![i](data:x)';
const pull = (fields = {}) => ({
  id: "pr:1", kind: "pr", ref: "PR 1", number: 1, title: "Pull", tag: "Draft", createdAt: date, updatedAt: date,
  url: "https://github.com/example/project/pull/1", body: "# Heading\n\n- [x] done", comments: [], ...fields,
});
const idea = (fields = {}) => ({
  id: "idea:7", kind: "idea", ref: "#7", number: 7, title: "Idea", priority: "high", createdAt: date, updatedAt: date,
  url: "https://github.com/example/project/issues/7", body: "Body", comments: [], ...fields,
});
const project = (fields = {}) => ({
  name: "project-a", waiting: [], unfinished: [], ideas: [], warnings: [], notes: [], truncated: { prs: false, issues: false }, ...fields,
});
const reading = (...projects) => ({
  projects, places: {}, warnings: [], waitingOnMainPage: 0, scannedAt: date,
  lessons: { session: null, agent: { items: [], kinds: [], count: 0, command: "/lesson-review" } },
});

function openPage() {
  const elements = new Map(), listeners = {}, order = [];
  let respond;
  const modal = {
    id: "wn-modal", hidden: true, innerHTML: "",
    closeButton: { focus: () => order.push("close focused") },
    querySelector: (selector) => (selector === "[data-wn-modal-close]" ? modal.closeButton : null),
    querySelectorAll: () => [], contains: () => false,
  };
  elements.set("wn-modal", modal);
  const document = {
    getElementById: (id) => { if (!elements.has(id)) elements.set(id, {}); return elements.get(id); },
    querySelectorAll: () => [], activeElement: null,
  };
  const on = (kind, fn) => { (listeners[kind] ??= []).push(fn); };
  new Function("document", "window", "fetch", "addEventListener", "places", "assignPlaces", "projectTitle", "copyText", "spriteSheet",
    `${script}\nopenWhatsNext();`)(document, { innerWidth: 375, innerHeight: 700, scrollBy() {} },
    () => new Promise((resolve) => { respond = resolve; }), on, {},
    (names) => Object.fromEntries(names.map((name) => [name, { id: "bree", name: "Bree", walk: [[1, 2], [4, 2], [10, 2], [19, 2]] }])),
    (name) => name, async () => false, () => "data:image/png;base64,");
  const dispatch = async (kind, event) => { for (const fn of listeners[kind]) await fn(event); };
  const expandButton = (id) => ({
    dataset: { wnExpand: id }, isConnected: true, focus: () => order.push(`expand ${id} focused`),
    closest: (selector) => (selector === "[data-wn-project]" ? { dataset: { wnProject: "project-a" } } : null),
  });
  return {
    modal, order, expandButton, document,
    async read(data) { respond({ ok: true, json: async () => data }); await setImmediate(); },
    click: (target) => dispatch("click", { target }),
    press: (target) => dispatch("pointerdown", { target }),
    key: (key, extra = {}) => {
      const event = { key, ...extra, stopped: false, stopImmediatePropagation() { event.stopped = true; } };
      return dispatch("keydown", event).then(() => event);
    },
    expand: (button) => dispatch("click", { target: { closest: (selector) => (selector === "[data-wn-expand]" ? button : null) } }),
  };
}

async function opened(quest, comments = []) {
  const ui = openPage();
  await ui.read(reading(project(quest.kind === "idea" ? { ideas: [{ ...quest, comments }] } : { waiting: [{ ...quest, comments }] })));
  const button = ui.expandButton(quest.id);
  await ui.expand(button);
  return { ui, button };
}

test("the expand button opens a dialog with the rendered body, comments and only the card's buttons", async () => {
  const comments = [{ author: "<b>Ann</b>", body: `**hi** ${payload}`, createdAt: date }, { author: null, body: "second", createdAt: null }];
  const { ui } = await opened(pull({ body: `# Heading\n\n- [x] done\n\n${payload}`, title: "T <i>x</i>" }), comments);
  const html = ui.modal.innerHTML;
  assert.equal(ui.modal.hidden, false);
  assert.match(html, /role="dialog" aria-modal="true" aria-labelledby="wn-modal-title"/);
  assert.match(html, /<h1>Heading<\/h1><ul><li><input type="checkbox" disabled checked> done<\/li><\/ul>/);
  assert.match(html, /id="wn-modal-title"[^>]*>[\s\S]*T &lt;i&gt;x&lt;\/i&gt;/);
  assert.match(html, /<b>Draft<\/b>/);
  assert.match(html, /PR 1/);
  assert.match(html, /data-wn-modal-close>Close</);
  assert.match(html, /<h3>&lt;b&gt;Ann&lt;\/b&gt;[\s\S]*<b>hi<\/b>/);
  assert.match(html, /<h3>unknown<\/h3>[\s\S]*second/);
  assert.doesNotMatch(html, /<(img|script)|href="javascript|href="data/);
  assert.match(html, /<a href="https:\/\/github.com\/example\/project\/pull\/1"[^>]*>Open<\/a>/);
  assert.doesNotMatch(html, /Copy grill command|data-wn-expand|Merge|Answer|Plan|Run/);
  assert.deepEqual(ui.order, ["close focused"]);
});

test("an idea's modal has Open and Copy grill command, and Open needs a safe URL", async () => {
  const { ui } = await opened(idea());
  assert.match(ui.modal.innerHTML, />Open<\/a>[\s\S]*data-wn-copy="[^"]*"[^>]*>Copy grill command</);
  const unsafe = await opened(idea({ url: "javascript:alert(1)" }));
  assert.doesNotMatch(unsafe.ui.modal.innerHTML, />Open<|href=/);
  assert.match(unsafe.ui.modal.innerHTML, /Copy grill command/);
});

test("the modal shows full steps and full file lists", async () => {
  const steps = Array.from({ length: 9 }, (_, i) => `<step ${i}>`);
  const ticket = { id: "ticket:f/1", kind: "ticket", ref: "f/1", title: "Ticket", status: "needs-info", steps };
  assert.match((await opened(ticket)).ui.modal.innerHTML, /&lt;step 0&gt;[\s\S]*&lt;step 8&gt;/);
  const files = Array.from({ length: 9 }, (_, i) => `file-${i}`);
  const changes = { id: "uncommitted", kind: "uncommitted", title: "9 files", files: files.slice(0, 6), allFiles: files };
  const html = (await opened(changes)).ui.modal.innerHTML;
  assert.match(html, /file-0[\s\S]*file-8/);
  assert.doesNotMatch(html, /data-wn-copy|>Open</);
});

test("a waiting ticket without steps shows its body in the modal", async () => {
  const ticket = { id: "ticket:f/1", kind: "ticket", ref: "f/1", title: "Ticket", status: "needs-info", steps: [], body: "Which **one**?" };
  assert.match((await opened(ticket)).ui.modal.innerHTML, /<p>Which <b>one<\/b>\?<\/p>/);
});

test("a waiting ticket with steps and a body shows the whole body", async () => {
  const ticket = { id: "ticket:f/1", kind: "ticket", ref: "f/1", title: "Ticket", status: "needs-info", steps: ["do"], body: "Why?\n\n- [ ] do" };
  assert.match((await opened(ticket)).ui.modal.innerHTML, /<p>Why\?<\/p><ul><li><input type="checkbox" disabled> do<\/li>/);
});

test("after a refresh, closing focuses the same quest's new button, or its row", async () => {
  const { ui, button } = await opened(pull());
  const focused = [];
  let expand = { focus: () => focused.push("new button") };
  const row = { focus: () => focused.push("row"), nextElementSibling: { querySelector: () => expand } };
  const box = { dataset: { wnProject: "project-a" }, querySelector: (selector) => (selector === '[data-wn-row="0"]' ? row : null) };
  ui.document.querySelectorAll = (selector) => (selector === "[data-wn-project]" ? [box] : []);
  button.isConnected = false;
  await ui.key("Escape");
  await ui.expand(button);
  expand = null;
  await ui.key("Escape");
  assert.deepEqual(focused, ["new button", "row"]);
});

test("leaving What's next closes an open modal", () => {
  const source = slice("function showVariant(next) {", "function go(d)");
  const run = (next, hidden) => {
    let closed = 0;
    new Function("document", "wnCloseModal", "setUrl", "draw", "clearHover", "openWhatsNext", "next",
      `let variant = "D", layoutKey = "", whatsNextVisit = {};\n${source}\nshowVariant(next);`)(
      { getElementById: () => ({ hidden }) }, () => { closed += 1; }, () => {}, () => {}, () => {}, () => {}, next);
    return closed;
  };
  assert.deepEqual([run("C", false), run("C", true), run("D", false)], [1, 0, 0]);
});

test("Escape, Close and the backdrop close the modal and return focus to the expand button", async () => {
  const { ui, button } = await opened(pull());
  const escape = await ui.key("Escape");
  assert.equal(ui.modal.hidden, true);
  assert.equal(ui.modal.innerHTML, "");
  assert.equal(escape.stopped, true);
  assert.deepEqual(ui.order, ["close focused", "expand pr:1 focused"]);

  await ui.expand(button);
  await ui.click({ closest: () => null });
  assert.equal(ui.modal.hidden, false, "a click inside the window keeps it open");
  await ui.click({ closest: (selector) => (selector === "[data-wn-modal-close]" ? {} : null) });
  assert.equal(ui.modal.hidden, true);
  assert.equal(ui.order.at(-1), "expand pr:1 focused");

  await ui.expand(button);
  await ui.press({ id: "" });
  await ui.click(ui.modal);
  assert.equal(ui.modal.hidden, false, "a text selection that ends on the backdrop keeps it open");
  await ui.press(ui.modal);
  await ui.click(ui.modal);
  assert.equal(ui.modal.hidden, true);
  assert.deepEqual(ui.order.slice(-2), ["close focused", "expand pr:1 focused"]);
  assert.equal((await ui.key("Escape")).stopped, false, "Escape with no modal is left to other handlers");
});

test("Tab wraps focus inside the open modal", async () => {
  const { ui } = await opened(pull());
  const first = { focus: () => ui.order.push("first") }, last = { focus: () => ui.order.push("last") };
  ui.modal.querySelectorAll = () => [first, last];
  ui.modal.contains = () => true;
  const tab = (shiftKey, active) => {
    ui.document.activeElement = active;
    return ui.key("Tab", { shiftKey, preventDefault() { ui.order.push("prevented"); } });
  };
  assert.equal(ui.modal.hidden, false);
  await tab(false, first);
  assert.equal(ui.order.at(-1), "close focused", "Tab from the first element is left to the browser");
  await tab(false, last);
  assert.deepEqual(ui.order.slice(-2), ["prevented", "first"]);
  await tab(true, first);
  assert.deepEqual(ui.order.slice(-2), ["prevented", "last"]);
  ui.order.length = 0;
  await tab(true, { matches: (selector) => selector === "[role=dialog]" });
  assert.deepEqual(ui.order, ["prevented", "last"]);
});

test("Escape and arrow keys in the page handlers yield to an open modal", () => {
  const escape = slice('addEventListener("keydown", (e) => {\n  if (e.key !== "Escape") return;', "\n});");
  const arrows = slice('addEventListener("keydown", (e) => {\n  if (e.target.closest?.("input, textarea', "\n});");
  const run = (source, modalHidden, event) => {
    const calls = [];
    const document = {
      querySelector: () => null, getElementById: (id) => (id === "wn-modal" ? { hidden: modalHidden } : { hidden: true }),
    };
    new Function("addEventListener", "document", "go", "actState", "closeActivityPanel",
      `${source}\n});`.replace(/\n\}\);\n\}\);$/, "\n});"))((_kind, fn) => fn({ ...event, target: { closest: () => null } }),
      document, (d) => calls.push(`go ${d}`), {}, () => calls.push("activity closed"));
    return calls;
  };
  const pane = slice('addEventListener("keydown", (e) => {\n  if (e.key !== "Escape" || paneEl.hidden', "\n});");
  for (const [modalHidden, expected] of [[true, 1], [false, 0]]) {
    let closed = 0;
    new Function("addEventListener", "document", "paneEl", "closePane", `${pane}\n});`)((_kind, fn) => fn({ key: "Escape" }),
      { getElementById: () => ({ hidden: modalHidden }) }, { hidden: false }, () => { closed += 1; });
    assert.equal(closed, expected);
  }
  assert.deepEqual(run(escape, true, { key: "Escape" }), ["activity closed"]);
  assert.deepEqual(run(escape, false, { key: "Escape" }), []);
  assert.deepEqual(run(arrows, true, { key: "ArrowRight" }), ["go 1"]);
  assert.deepEqual(run(arrows, false, { key: "ArrowRight" }), []);
  assert.deepEqual(run(arrows, false, { key: "ArrowLeft" }), []);
});

test("the modal container sits after the existing anchors and the window fits a narrow screen", () => {
  assert.match(page, /<main id="app"><\/main>\s*<div id="hover-label"[\s\S]*<div id="pane"[\s\S]*<aside id="activity-panel"[\s\S]*<div id="wn-modal" class="wn wn-backdrop" hidden><\/div>/);
  assert.match(page, /\.wn-modal-head button \{ flex: none; white-space: nowrap;/);
  assert.match(page, /\.wn-modal-window \{ width: min\(760px, 100%\); max-height: 100%; overflow: auto;/);
});
