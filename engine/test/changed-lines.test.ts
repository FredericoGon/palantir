import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  batchChangedLines,
  batchChangedLinesDetailed,
  countChangedLinesForCommits,
  isExcludedChangedPath,
  parseNumstat,
  sumNumstatEntries,
} from "../src/adapters/changed-lines.ts";

let dir: string;

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function writeRepoFile(relPath: string, content: string | Buffer): void {
  const full = join(dir, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

function commitAll(message: string): string {
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", message);
  return git(dir, "rev-parse", "HEAD");
}

function commitEmpty(message: string): string {
  git(dir, "commit", "-q", "--allow-empty", "-m", message);
  return git(dir, "rev-parse", "HEAD");
}

const MISSING_SHA = "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef";
const SECOND_MISSING_SHA = "cafebabecafebabecafebabecafebabecafebabe";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-changed-lines-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "t@example.test");
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe("pure numstat parsing and path filtering", () => {
  it("parses normal, binary, renamed, empty, and merge commits from -z output", () => {
    const c1 = "1111111111111111111111111111111111111111";
    const c2 = "2222222222222222222222222222222222222222";
    const c3 = "3333333333333333333333333333333333333333";
    const c4 = "4444444444444444444444444444444444444444";
    const raw = [
      `${c1}\0\n4\t2\tsrc/app.ts\0-\t-\tassets/logo.png\0`,
      `${c2}\0\n3\t1\t\0src/old {a => b}.ts\0src/new {a => b}.ts\0`,
      `${c3}\0`,
      `${c4}\0\x005\t0\tsrc/merged.ts\0`,
    ].join("");

    expect(parseNumstat(raw)).toEqual([
      {
        commit: c1,
        entries: [
          { added: 4, deleted: 2, path: "src/app.ts" },
          { added: null, deleted: null, path: "assets/logo.png" },
        ],
      },
      {
        commit: c2,
        entries: [
          { added: 3, deleted: 1, path: "src/new {a => b}.ts", oldPath: "src/old {a => b}.ts" },
        ],
      },
      { commit: c3, entries: [] },
      { commit: c4, entries: [{ added: 5, deleted: 0, path: "src/merged.ts" }] },
    ]);
  });

  it("excludes configured ticketsDir, .scratch/, and lockfile basenames only at exact boundaries", () => {
    const excluded = [
      ".scratch/f/issues/01-a.md",
      "docs/tickets/f/issues/01-a.md",
      "package-lock.json",
      "engine/package-lock.json",
      "pnpm-lock.yaml",
      "apps/web/pnpm-lock.yaml",
      "yarn.lock",
      "packages/ui/yarn.lock",
      "bun.lockb",
      "nested/bun.lockb",
      "bun.lock",
      "nested/bun.lock",
    ];
    const included = [
      "src/app.ts",
      "test/app.test.ts",
      ".scratchpad/notes.md",
      "docs/tickets-extra/readme.md",
      "my-package-lock.json",
      "src/yarn.lock.bak",
    ];
    for (const path of excluded) expect(isExcludedChangedPath(path, "docs/tickets/")).toBe(true);
    for (const path of included) expect(isExcludedChangedPath(path, "docs/tickets/")).toBe(false);
  });

  it("sums included text lines and skips binary, excluded, and generated entries", () => {
    const entries = [
      { added: 10, deleted: 4, path: "src/app.ts" },
      { added: 6, deleted: 2, path: "test/app.test.ts" },
      { added: 20, deleted: 0, path: ".scratch/f/issues/01-a.md" },
      { added: 100, deleted: 50, path: "engine/package-lock.json" },
      { added: null, deleted: null, path: "img/icon.bin" },
      { added: 80, deleted: 10, path: "src/schema.gen.ts" },
    ];
    const total = sumNumstatEntries(entries, ".scratch", (e) => e.path.endsWith(".gen.ts"));
    expect(total).toBe(22);
  });
});

describe("Git changed-lines measurement", () => {
  it("counts added and deleted text including tests, excludes dirs, lockfiles, and binary", () => {
    writeRepoFile("src/app.ts", "a\nb\nc\nd\n");
    writeRepoFile("test/app.test.ts", "t1\nt2\n");
    writeRepoFile(".scratch/f/issues/01.md", "ticket\nlines\n");
    writeRepoFile("docs/tickets/f/issues/01.md", "custom\nticket\n");
    writeRepoFile("docs/tickets-other/note.md", "kept\n");
    writeRepoFile("package-lock.json", "lock1\nlock2\n");
    writeRepoFile("sub/pnpm-lock.yaml", "lock\n");
    writeRepoFile("yarn.lock", "lock\n");
    writeRepoFile("sub/bun.lockb", "lock\n");
    writeRepoFile("bun.lock", "lock\n");
    writeRepoFile("assets/data.bin", Buffer.from([0, 1, 2, 3, 0, 4, 5]));
    const c1 = commitAll("initial");

    writeRepoFile("src/app.ts", "a\nb2\ne\n");
    git(dir, "rm", "-q", "test/app.test.ts");
    const c2 = commitAll("edit and delete");

    expect(countChangedLinesForCommits(dir, [c1], "docs/tickets")).toBe(7);
    expect(countChangedLinesForCommits(dir, [c2], "docs/tickets")).toBe(7);
    expect(countChangedLinesForCommits(dir, [c1, c2], "docs/tickets")).toBe(14);
  });

  it("handles multiple commits, shared SHAs across tickets, and deduplicates repeated SHAs", () => {
    writeRepoFile("src/a.ts", "1\n2\n3\n");
    const c1 = commitAll("c1");
    writeRepoFile("src/b.ts", "1\n2\n");
    const c2 = commitAll("c2");
    writeRepoFile("src/c.ts", "1\n2\n3\n4\n");
    const c3 = commitAll("c3");

    const lists = new Map<string, readonly string[]>([
      ["t1", [c1, c2, c1, c1.slice(0, 8)]],
      ["t2", [c2, c3]],
      ["t3", [c1, c2, c3]],
    ]);
    const batched = batchChangedLines(dir, lists, ".scratch");

    expect(batched.get("t1")).toBe(5);
    expect(batched.get("t2")).toBe(6);
    expect(batched.get("t3")).toBe(9);
    for (const [key, shas] of lists) {
      expect(batched.get(key) ?? null).toBe(countChangedLinesForCommits(dir, shas, ".scratch"));
    }
  });

  it("handles renamed paths with spaces and braces in a real repo", () => {
    writeRepoFile("src/old {a => b}.ts", "one\ntwo\n");
    const c1 = commitAll("add");
    git(dir, "mv", "src/old {a => b}.ts", "src/new {a => b}.ts");
    writeRepoFile("src/new {a => b}.ts", "one\ntwo\nthree\n");
    const c2 = commitAll("rename and add");

    expect(countChangedLinesForCommits(dir, [c1, c2], ".scratch")).toBe(3);
  });
});

describe("missing SHAs and measured zero", () => {
  it("preserves measured zero and omits unmeasurable commit lists", () => {
    writeRepoFile(".scratch/f/issues/01.md", "only ticket\n");
    writeRepoFile("package-lock.json", "only lock\n");
    writeRepoFile("bin.dat", Buffer.from([0, 255, 0, 1]));
    const onlyExcluded = commitAll("excluded only");
    const empty = commitEmpty("empty commit");

    const lists = new Map<string, readonly string[]>([
      ["excluded", [onlyExcluded]],
      ["empty", [empty]],
      ["none", []],
      ["missing", [MISSING_SHA]],
    ]);
    const batched = batchChangedLines(dir, lists, ".scratch");

    expect(batched.get("excluded")).toBe(0);
    expect(batched.get("empty")).toBe(0);
    expect(batched.has("none")).toBe(false);
    expect(batched.has("missing")).toBe(false);
    expect(countChangedLinesForCommits(dir, [onlyExcluded], ".scratch")).toBe(0);
    expect(countChangedLinesForCommits(dir, [empty], ".scratch")).toBe(0);
    expect(countChangedLinesForCommits(dir, [], ".scratch")).toBeNull();
    expect(countChangedLinesForCommits(dir, [MISSING_SHA], ".scratch")).toBeNull();
  });

  it("skips missing SHAs without failing or discarding valid commits in the same batch", () => {
    writeRepoFile("src/a.ts", "1\n2\n3\n");
    const c1 = commitAll("c1");
    writeRepoFile("src/b.ts", "1\n2\n");
    const c2 = commitAll("c2");

    const lists = new Map<string, readonly string[]>([
      ["mixed", [MISSING_SHA, c1, SECOND_MISSING_SHA]],
      ["valid", [c2]],
      ["all-missing", [MISSING_SHA, SECOND_MISSING_SHA]],
    ]);
    const batched = batchChangedLines(dir, lists, ".scratch");

    expect(batched.get("mixed")).toBe(3);
    expect(batched.get("valid")).toBe(2);
    expect(batched.has("all-missing")).toBe(false);
    expect(countChangedLinesForCommits(dir, [MISSING_SHA, c1], ".scratch")).toBe(3);
  });

  it("returns empty results quietly outside a Git repository", () => {
    const plainDir = mkdtempSync(join(tmpdir(), "isengard-not-git-"));
    try {
      expect(countChangedLinesForCommits(plainDir, [MISSING_SHA], ".scratch")).toBeNull();
      expect(batchChangedLines(plainDir, new Map([["t1", [MISSING_SHA]]]), ".scratch").size).toBe(
        0,
      );
    } finally {
      rmSync(plainDir, { recursive: true, force: true });
    }
  });
});

describe("isolated Git measurement", () => {
  it("counts a root commit even with log.showRoot disabled", () => {
    writeRepoFile("file.ts", "one\ntwo\n");
    const root = commitAll("root");
    git(dir, "config", "log.showRoot", "false");

    expect(countChangedLinesForCommits(dir, [root], ".scratch")).toBe(2);
  });

  it("ignores a global attributes file when classifying text", () => {
    writeRepoFile("file.ts", "one\ntwo\n");
    const root = commitAll("root");
    const attrs = join(dir, "global-attributes");
    writeFileSync(attrs, "file.ts -diff\n");
    const config = join(dir, "global-config");
    writeFileSync(config, "");
    vi.stubEnv("GIT_CONFIG_GLOBAL", config);
    git(dir, "config", "--global", "core.attributesFile", attrs);

    expect(countChangedLinesForCommits(dir, [root], ".scratch")).toBe(2);
  });

  it("loads historical generated attributes in a SHA-256 repository", () => {
    rmSync(join(dir, ".git"), { recursive: true, force: true });
    git(dir, "init", "-q", "-b", "main", "--object-format=sha256");
    git(dir, "config", "user.name", "Test");
    git(dir, "config", "user.email", "t@example.test");
    writeRepoFile(".gitattributes", "*.gen.ts linguist-generated\n");
    writeRepoFile("schema.gen.ts", "generated\n");
    writeRepoFile("file.ts", "one\ntwo\n");
    const root = commitAll("root");

    expect(countChangedLinesForCommits(dir, [root], ".scratch")).toBe(3);
  });

  it("counts a shallow boundary commit with its historical attributes", () => {
    writeRepoFile(".gitattributes", "*.gen.ts linguist-generated\n");
    writeRepoFile("schema.gen.ts", "generated\n");
    writeRepoFile("file.ts", "one\n");
    commitAll("root");
    writeRepoFile("file.ts", "one\ntwo\n");
    const tip = commitAll("tip");
    const clone = join(dir, "shallow");
    git(dir, "clone", "-q", "--depth=1", pathToFileURL(dir).href, clone);

    expect(countChangedLinesForCommits(clone, [tip], ".scratch")).toBe(3);
  });
});

describe("historical linguist-generated Git attributes", () => {
  it("tracks attribute changes between revisions including parent side for deleted paths", () => {
    writeRepoFile(
      ".gitattributes",
      "*.gen.ts linguist-generated\nkeep.gen.ts -linguist-generated\n",
    );
    writeRepoFile("sub/.gitattributes", "*.out linguist-generated=true\n");
    writeRepoFile("api.gen.ts", "g1\ng2\ng3\ng4\n");
    writeRepoFile("keep.gen.ts", "k1\nk2\n");
    writeRepoFile("sub/a.out", "o1\no2\no3\n");
    writeRepoFile("src/main.ts", "m1\n");
    const c1 = commitAll("generated on");

    writeRepoFile(".gitattributes", "*.gen.ts linguist-generated=false\n");
    writeRepoFile("api.gen.ts", "g1\ng2\ng3\ng4\ng5\n");
    const c2 = commitAll("generated off");

    git(dir, "rm", "-q", "sub/a.out", "sub/.gitattributes");
    const c3 = commitAll("delete generated with its attributes");

    git(dir, "rm", "-q", "api.gen.ts");
    writeRepoFile(".gitattributes", "*.gen.ts linguist-generated\n");
    const c4 = commitAll("delete non-generated while adding rule");

    const lists = new Map<string, readonly string[]>([
      ["c1", [c1]],
      ["c2", [c2]],
      ["c3", [c3]],
      ["c4", [c4]],
    ]);
    const batched = batchChangedLines(dir, lists, ".scratch");

    expect(batched.get("c1")).toBe(6);
    expect(batched.get("c2")).toBe(4);
    expect(batched.get("c3")).toBe(1);
    expect(batched.get("c4")).toBe(7);
    for (const [key, shas] of lists) {
      expect(batched.get(key) ?? null).toBe(countChangedLinesForCommits(dir, shas, ".scratch"));
    }
  });

  it("ignores conflicting working-tree, .git/info/attributes, and core.attributesFile overrides", () => {
    writeRepoFile(".gitattributes", "*.gen.ts linguist-generated\n");
    writeRepoFile("api.gen.ts", "g1\ng2\ng3\ng4\n");
    writeRepoFile("src/app.ts", "a1\na2\n");
    const c1 = commitAll("committed attributes");

    writeRepoFile(
      ".gitattributes",
      "src/app.ts linguist-generated -diff\napi.gen.ts -linguist-generated\n",
    );
    expect(countChangedLinesForCommits(dir, [c1], ".scratch")).toBe(3);

    writeRepoFile(
      ".git/info/attributes",
      "src/app.ts linguist-generated -diff\napi.gen.ts -linguist-generated\n",
    );
    const externalAttrs = join(dir, ".external-attrs");
    writeFileSync(externalAttrs, "src/app.ts linguist-generated\napi.gen.ts -linguist-generated\n");
    git(dir, "config", "core.attributesFile", externalAttrs);

    expect(countChangedLinesForCommits(dir, [c1], ".scratch")).toBe(3);
    expect(batchChangedLines(dir, new Map([["c1", [c1]]]), ".scratch").get("c1")).toBe(3);

    const wtDir = mkdtempSync(join(tmpdir(), "isengard-cl-wt-"));
    try {
      git(dir, "worktree", "add", "-q", "-b", "side", wtDir);
      expect(countChangedLinesForCommits(wtDir, [c1], ".scratch")).toBe(3);
    } finally {
      git(dir, "worktree", "remove", "--force", wtDir);
      rmSync(wtDir, { recursive: true, force: true });
    }
  });
});

describe("complete measurements and resilient batch recovery", () => {
  it("marks complete vs partial lists including deduplicated SHAs, zeroes, and invalid refs", () => {
    writeRepoFile("src/a.ts", "1\n2\n3\n");
    const c1 = commitAll("c1");
    writeRepoFile("src/b.ts", "1\n2\n");
    const c2 = commitAll("c2");
    writeRepoFile(".scratch/f/issues/01.md", "ticket\n");
    const excludedOnly = commitAll("excluded");

    const lists = new Map<string, readonly string[]>([
      ["complete-multi", [c1, c2, c1, c1.slice(0, 8)]],
      ["complete-zero", [excludedOnly]],
      ["partial-missing", [c1, MISSING_SHA]],
      ["partial-invalid", [c2, "-not-a-sha"]],
      ["all-missing", [MISSING_SHA]],
      ["empty", []],
    ]);
    const detailed = batchChangedLinesDetailed(dir, lists, ".scratch");

    expect(detailed.get("complete-multi")).toEqual({ lines: 5, complete: true });
    expect(detailed.get("complete-zero")).toEqual({ lines: 0, complete: true });
    expect(detailed.get("partial-missing")).toEqual({ lines: 3, complete: false });
    expect(detailed.get("partial-invalid")).toEqual({ lines: 2, complete: false });
    expect(detailed.has("all-missing")).toBe(false);
    expect(detailed.has("empty")).toBe(false);
  });

  it("isolates a commit that resolves in cat-file but fails during measurement", () => {
    writeRepoFile(".gitattributes", "*.gen.ts linguist-generated\n");
    writeRepoFile("src/a.ts", "1\n2\n3\n");
    writeRepoFile("gen.gen.ts", "ignored\n");
    const good1 = commitAll("good1");
    writeRepoFile("src/b.ts", "1\n2\n");
    const good2 = commitAll("good2");
    writeRepoFile("src/bad.ts", "1\n2\n3\n4\n5\n");
    const bad = commitAll("bad");

    const treeSha = git(dir, "rev-parse", `${bad}^{tree}`);
    const treePath = join(
      dir,
      git(dir, "rev-parse", "--git-path", `objects/${treeSha.slice(0, 2)}/${treeSha.slice(2)}`),
    );
    rmSync(treePath);
    // Commit object itself still resolves; reading its tree during diff fails.
    expect(git(dir, "cat-file", "-t", bad)).toBe("commit");

    const lists = new Map<string, readonly string[]>([
      ["readable-a", [good1]],
      ["readable-b", [good2]],
      ["bad-only", [bad]],
      ["mixed-bad", [good2, bad]],
    ]);
    const detailed = batchChangedLinesDetailed(dir, lists, ".scratch");
    expect(detailed.get("readable-a")).toEqual({ lines: 4, complete: true });
    expect(detailed.get("readable-b")).toEqual({ lines: 2, complete: true });
    expect(detailed.has("bad-only")).toBe(false);
    expect(detailed.get("mixed-bad")).toEqual({ lines: 2, complete: false });

    const partial = batchChangedLines(dir, lists, ".scratch");
    expect(partial.get("readable-a")).toBe(4);
    expect(partial.get("readable-b")).toBe(2);
    expect(partial.has("bad-only")).toBe(false);
    expect(partial.get("mixed-bad")).toBe(2);
  });
});
