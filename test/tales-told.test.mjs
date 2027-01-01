// The list of older runs ("TALES TOLD") keeps the developer's choice, open or closed, across the page's redraws.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const html = await readFile(new URL("../index.html", import.meta.url), "utf8");

// The page's own memory of open sections, with its toggle listener, and the list's opening tag.
function loadPage() {
  const src = html.match(/const openQs = new Set\(\);[\s\S]*?\naddEventListener\("toggle"[^\n]*\n/)[0];
  const tag = html.match(/const talesTag = [\s\S]*?\n};\n/)?.[0];
  assert.ok(tag, "the list needs a tag the page can remember");
  assert.match(html, /\$\{talesTag\(p, live\.length > 0\)\}<summary>\$\{rest\.length\} TALES TOLD/);
  let onToggle;
  const talesTag = new Function("addEventListener", "esc", `${src}\n${tag}\nreturn talesTag;`)((_, fn) => { onToggle = fn; }, String);
  const isOpen = (project, live) => talesTag({ name: project }, live).endsWith(" open>");
  // What the browser does when the list on the page is opened or closed.
  const toggle = (project, live, open) => {
    const dataset = {};
    for (const [, name, value] of talesTag({ name: project }, live).matchAll(/data-([a-z-]+)="([^"]*)"/g)) {
      dataset[name.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = value;
    }
    onToggle({ target: { dataset, open } });
  };
  return { isOpen, toggle };
}

test("the list starts closed while something runs and open when nothing does", () => {
  const { isOpen } = loadPage();
  assert.equal(isOpen("demo", true), false);
  assert.equal(isOpen("demo", false), true);
});

test("a list opened during a run stays open, and can be closed again", () => {
  const { isOpen, toggle } = loadPage();
  toggle("demo", true, true);
  assert.equal(isOpen("demo", true), true);
  assert.equal(isOpen("other", true), false);
  toggle("demo", true, false);
  assert.equal(isOpen("demo", true), false);
});

test("a list closed while nothing runs stays closed, and can be opened again", () => {
  const { isOpen, toggle } = loadPage();
  toggle("demo", false, false);
  assert.equal(isOpen("demo", false), false);
  assert.equal(isOpen("other", false), true);
  toggle("demo", false, true);
  assert.equal(isOpen("demo", false), true);
});

test("the browser's own toggle for a list drawn open does not open it during the next run", () => {
  const { isOpen, toggle } = loadPage();
  toggle("demo", false, true);
  assert.equal(isOpen("demo", true), false);
});
