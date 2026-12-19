import {
  chmodSync,
  cpSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chooseComments } from "../src/core/fix-comments.ts";
import { ghPublisher } from "../src/publisher.ts";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures/review-comments");

/** A `gh` that answers `api graphql` from saved responses, by query and cursor, and logs the page sizes it was asked for. */
const FAKE_GH = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const dir = process.env.FAKE_GH_FIXTURES;
if (process.env.FAKE_GH_FAIL) { process.stderr.write(process.env.FAKE_GH_FAIL + "\\n"); process.exit(1); }
const query = args.find((a) => a.startsWith("query=")).slice(6);
const vars = {};
for (let n = 0; n < args.length; n++) { if (/^\\{(owner|repo)\\}$/.test(args[n].split("=")[1] || "") && args[n - 1] !== "-F") { process.stderr.write("placeholder needs -F\\n"); process.exit(1); } }
for (const a of args) { const i = a.indexOf("="); if (!a.startsWith("query=") && i > 0 && !a.startsWith("api") ) vars[a.slice(0, i)] = a.slice(i + 1); }
fs.appendFileSync(process.env.FAKE_GH_LOG, JSON.stringify(vars) + "\\n");
const kinds = ["thread-comments", "threads", "reviews", "comments"];
const kind = kinds.find((k) => fs.readFileSync(path.join(dir, k + ".graphql"), "utf8") === query);
if (!kind) { process.stderr.write("unknown query\\n"); process.exit(1); }
const files = fs.readdirSync(dir).filter((f) => f.startsWith(kind + "-page-") && f.endsWith(".json")).sort();
const read = (f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
const connection = (j) => j.data.node ? j.data.node.comments : Object.values(j.data.repository.pullRequest)[0];
let chosen = files[0];
if (vars.after) {
  const previous = kind === "thread-comments" ? undefined : files.find((f) => connection(read(f)).pageInfo.endCursor === vars.after);
  const next = previous ? files[files.indexOf(previous) + 1] : files[0];
  chosen = next;
}
process.stdout.write(fs.readFileSync(path.join(dir, chosen), "utf8"));
`;

let work: string;
let fixtures: string;
let log: string;
const saved = { PATH: process.env.PATH };

const calls = (): Record<string, string>[] =>
  readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as Record<string, string>);

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "review-reader-"));
  fixtures = join(work, "fixtures");
  cpSync(FIXTURES, fixtures, { recursive: true });
  // The thread's comments page is saved as `thread-comments-page-2`: the fake serves it for any cursor.
  log = join(work, "calls.log");
  writeFileSync(log, "");
  writeFileSync(join(work, "gh"), FAKE_GH);
  chmodSync(join(work, "gh"), 0o755);
  process.env.PATH = `${work}:${saved.PATH ?? ""}`;
  process.env.FAKE_GH_FIXTURES = fixtures;
  process.env.FAKE_GH_LOG = log;
  delete process.env.FAKE_GH_FAIL;
});

afterEach(() => {
  process.env.PATH = saved.PATH;
  rmSync(work, { recursive: true, force: true });
});

const read = (pageSize?: number) =>
  ghPublisher.readReviewComments({
    cwd: work,
    number: 7,
    ...(pageSize === undefined ? {} : { pageSize }),
  });

function editFixture(name: string, edit: (json: string) => string): void {
  const file = join(fixtures, name);
  writeFileSync(file, edit(readFileSync(file, "utf8")));
}

describe("readReviewComments through gh", () => {
  it("reads every list and every thread's comments to the last page", async () => {
    const result = await read(2);
    expect(result.account).toBe("dev-one");
    expect(result.threads.map((t) => t.id)).toEqual([
      "PRRT_example1",
      "PRRT_example2",
      "PRRT_example3",
      "PRRT_example4",
      "PRRT_example5",
    ]);
    const spanning = result.threads.find((t) => t.id === "PRRT_example2");
    expect(spanning?.comments.map((c) => c.id)).toEqual(["PRRC_example2", "PRRC_example6"]);
    expect(calls().filter((c) => "thread" in c)).toEqual([
      { thread: "PRRT_example2", first: "2", after: "cursor-3" },
    ]);
    expect(result.reviews.map((r) => r.state)).toEqual([
      "PENDING",
      "COMMENTED",
      "COMMENTED",
      "COMMENTED",
      "COMMENTED",
    ]);
    expect(result.comments.map((c) => c.id)).toEqual(["IC_example1", "IC_example2"]);
  });

  it("returns every field", async () => {
    const result = await read(2);
    const thread = result.threads.find((t) => t.id === "PRRT_example2");
    expect(thread).toMatchObject({
      path: "sample/greet.js",
      line: 6,
      originalLine: 6,
      isResolved: false,
      isOutdated: false,
    });
    expect(thread?.comments[0]).toMatchObject({
      id: "PRRC_example2",
      author: "dev-one",
      viewerDidAuthor: true,
      reviewId: "PRR_example1",
      reviewState: "COMMENTED",
    });
    expect(thread?.comments[0]?.diffHunk).toMatch(/^@@ /);
    expect(thread?.comments[0]?.url).toContain("discussion_r1002");
    expect(thread?.comments[0]?.createdAt).toBe("2026-12-19T08:47:28Z");
    const pending = result.reviews.find((r) => r.id === "PRR_example4");
    expect(pending).toMatchObject({ state: "PENDING", submittedAt: null, viewerDidAuthor: true });
    expect(result.threads.find((t) => t.id === "PRRT_example4")).toMatchObject({
      line: null,
      isOutdated: true,
    });
  });

  it("gives a comment on a whole file no line, and sends it with its path", async () => {
    const result = await read(2);
    expect(result.threads[0]).toMatchObject({
      id: "PRRT_example1",
      line: null,
      originalLine: null,
    });
    const sent = chooseComments(result, []).send.find((c) => c.id === "PRRC_example1");
    expect(sent).toMatchObject({ path: "sample/greet.js", line: null });
  });

  it("sends the page size and the repository placeholders", async () => {
    await read(2);
    const first = calls()[0];
    expect(first).toMatchObject({
      first: "2",
      commentsFirst: "2",
      owner: "{owner}",
      name: "{repo}",
      number: "7",
    });
    await read();
    expect(calls().at(-1)?.first).toBe("100");
  });
});

describe("readReviewComments with changed responses", () => {
  it("skips an item by another author", async () => {
    editFixture("comments-page-1.json", (t) =>
      t
        .replace('"viewerDidAuthor": true', '"viewerDidAuthor": false')
        .replace('"login": "dev-one"', '"login": "someone"'),
    );
    const result = await read(2);
    expect(result.comments[0]).toMatchObject({
      id: "IC_example1",
      author: "someone",
      viewerDidAuthor: false,
    });
    const chosen = chooseComments(result, []);
    expect(chosen.skipped.find((s) => s.id === "IC_example1")?.reason).toBe("other-author");
  });

  it("rejects with gh's own message", async () => {
    process.env.FAKE_GH_FAIL = "HTTP 502: Bad Gateway";
    await expect(read()).rejects.toThrow("HTTP 502: Bad Gateway");
  });
});

describe("the saved queries", () => {
  it("are the ones the reader sends", async () => {
    await read(2);
    const saved = readdirSync(FIXTURES).filter((f) => f.endsWith(".graphql"));
    expect(saved.length).toBe(4);
    const mod = await import("../src/adapters/review-queries.ts");
    const sources = [
      mod.THREADS_QUERY,
      mod.THREAD_COMMENTS_QUERY,
      mod.REVIEWS_QUERY,
      mod.COMMENTS_QUERY,
    ].sort();
    const files = saved.map((f) => readFileSync(join(FIXTURES, f), "utf8")).sort();
    expect(sources).toEqual(files);
  });
});
