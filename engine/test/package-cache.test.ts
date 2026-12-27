import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readPackageCacheState, selectPackageCacheInputs } from "../src/adapters/package-cache.ts";
import { CONFIG_PATH, LOCAL_CONFIG_PATH } from "../src/config.ts";
import { decidePackageCacheFill, type PackageCacheFill } from "../src/core/package-cache.ts";
import { git } from "../src/git.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "package-cache-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function commit(cwd: string): string {
  git(cwd, "add", "-A");
  return commitIndex(cwd);
}

function commitIndex(cwd: string): string {
  git(cwd, "-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-m", "inputs");
  return git(cwd, "rev-parse", "HEAD");
}

const config = { setup: ["npm ci"], check: ["npm test"] };
const settings = { baseBranch: "main", packageCache: true, sandbox: "bwrap" };

function initProject(project: string): string {
  mkdirSync(project);
  git(project, "init", "-b", "main");
  write(join(project, CONFIG_PATH), JSON.stringify(config));
  write(join(project, "sub/package-lock.json"), "{}");
  return commit(project);
}

function selected(projectDir: string, gitDir = projectDir) {
  const result = selectPackageCacheInputs({ projectDir, gitDir, ...settings });
  if (result.kind !== "eligible") throw new Error(`Unexpected result: ${result.kind}`);
  return result;
}

describe("package cache base inputs", () => {
  it("uses the last fetched origin base in a watch checkout", () => {
    const remote = join(dir, "remote");
    const baseCommit = initProject(remote);
    const project = join(dir, "project");
    git(dir, "clone", remote, project);
    const checkout = join(dir, "watch");
    git(project, "worktree", "add", "--detach", checkout, "origin/main");
    const before = selected(project, checkout);
    expect(before).toMatchObject({ baseCommit, ...config });
    write(join(project, "sub/package-lock.json"), '{"local":true}');
    commit(project);
    write(join(remote, CONFIG_PATH), JSON.stringify({ check: ["npm run remote"] }));
    const fetchedCommit = commit(remote);
    expect(selected(project, checkout)).toEqual(before);
    git(checkout, "fetch", "origin");
    const after = selected(project, checkout);
    expect(after).toMatchObject({
      baseCommit: fetchedCommit,
      setup: [],
      check: ["npm run remote"],
    });
    expect(after.fingerprint).not.toBe(before.fingerprint);
  });

  it("uses the local base and ignores commits on feature and ticket branches", () => {
    const project = join(dir, "project");
    const baseCommit = initProject(project);
    const before = selected(project);
    expect(before).toMatchObject({ baseCommit, ...config });
    git(project, "switch", "-c", "feature/example");
    write(
      join(project, CONFIG_PATH),
      '{"setup":["npm run feature"],"check":["npm run test:feature"]}',
    );
    write(join(project, "sub/package-lock.json"), '{"feature":true}');
    commit(project);
    expect(selected(project)).toEqual(before);
    git(project, "switch", "-c", "ticket/example");
    write(join(project, CONFIG_PATH), '{"check":["npm run test:ticket"]}');
    write(join(project, "sub/package-lock.json"), '{"ticket":true}');
    commit(project);
    expect(selected(project)).toEqual(before);
    git(project, "switch", "main");
    write(join(project, "sub/package-lock.json"), '{"base":true}');
    commit(project);
    expect(selected(project).fingerprint).not.toBe(before.fingerprint);
  });

  it("applies local overrides from the project and uses the effective sandbox", () => {
    const project = join(dir, "project");
    initProject(project);
    write(join(project, CONFIG_PATH), JSON.stringify({ ...config, sandbox: "no-sandbox" }));
    commit(project);
    const checkout = join(dir, "watch");
    git(project, "worktree", "add", "--detach", checkout, "main");
    const before = selected(project, checkout);
    write(join(checkout, LOCAL_CONFIG_PATH), '{"setup":["from watch"]}');
    write(join(project, LOCAL_CONFIG_PATH), '{"setup":[],"check":["npm run local"]}');
    const after = selected(project, checkout);
    expect(after).toMatchObject({ setup: [], check: ["npm run local"] });
    expect(after.fingerprint).not.toBe(before.fingerprint);
    const docker = selectPackageCacheInputs({
      ...settings,
      gitDir: checkout,
      projectDir: project,
      sandbox: "docker",
    });
    expect(docker).toMatchObject({ kind: "eligible", setup: [], check: ["npm run local"] });
    expect(docker).not.toHaveProperty("fingerprint", after.fingerprint);
  });
});

it("fingerprints a rename between distinct paths with non-UTF-8 bytes", () => {
  const project = join(dir, "project");
  initProject(project);
  const blobId = git(project, "rev-parse", "HEAD:sub/package-lock.json");
  // Use the Git index so the fixture works even on filesystems that require UTF-8 filenames.
  const stage = (entries: string) => {
    execFileSync("git", ["update-index", "-z", "--index-info"], {
      cwd: project,
      input: Buffer.from(entries, "latin1"),
    });
    commitIndex(project);
  };
  stage(`100644 ${blobId}\t\xff/package.json\0`);
  const before = selected(project);
  stage(
    `0 ${"0".repeat(blobId.length)}\t\xff/package.json\0` + `100644 ${blobId}\t\xfe/package.json\0`,
  );
  expect(selected(project).fingerprint).not.toBe(before.fingerprint);
});

describe("package cache base input errors and eligibility", () => {
  it("reports no commands based on the base, even when the ticket has commands", () => {
    const project = join(dir, "project");
    initProject(project);
    rmSync(join(project, CONFIG_PATH));
    commit(project);
    git(project, "switch", "-c", "ticket/example");
    write(join(project, CONFIG_PATH), JSON.stringify(config));
    commit(project);
    const params = { gitDir: project, projectDir: project, ...settings };
    expect(selectPackageCacheInputs(params).kind).toBe("no-commands");
    write(join(project, LOCAL_CONFIG_PATH), '{"check":["npm run local"]}');
    expect(selectPackageCacheInputs(params).kind).toBe("eligible");
  });

  it("skips reading base inputs when disabled or using an unsupported sandbox", () => {
    const params = { gitDir: dir, projectDir: dir, ...settings };
    expect(selectPackageCacheInputs({ ...params, packageCache: false }).kind).toBe("disabled");
    expect(selectPackageCacheInputs({ ...params, sandbox: "no-sandbox" }).kind).toBe(
      "unsupported-sandbox",
    );
  });

  it("surfaces a missing remote-tracking base for the fill warning", () => {
    const project = join(dir, "project");
    initProject(project);
    git(project, "remote", "add", "origin", join(dir, "absent"));
    expect(() => selected(project)).toThrow("refs/remotes/origin/main");
  });

  it.each([
    ["{", "not valid JSON"],
    ['{"setup":"npm ci"}', '"setup" must be a list'],
    ['{"check":[]}', '"check" must be a non-empty list'],
  ])("surfaces invalid base config %s for the fill warning", (input, message) => {
    const project = join(dir, "project");
    initProject(project);
    write(join(project, CONFIG_PATH), input);
    commit(project);
    expect(() => selected(project)).toThrow(message);
  });

  it("surfaces an unreadable local config for the fill warning", () => {
    const project = join(dir, "project");
    initProject(project);
    mkdirSync(join(project, LOCAL_CONFIG_PATH));
    expect(() => selected(project)).toThrow(LOCAL_CONFIG_PATH);
  });
});

const active: PackageCacheFill = {
  directory: "fill-1",
  fingerprint: "old",
  baseCommit: "base",
  date: "2026-01-01T00:00:00.000Z",
  size: 12,
  archives: ["npm.tar"],
};
const failed = { fingerprint: "new", reason: "setup failed", date: active.date };
const statePath = ".isengard/package-cache/state.json";
const fillPath = ".isengard/package-cache/fill-1";

function writeState(value: unknown): void {
  write(join(dir, statePath), JSON.stringify(value));
}

describe("package cache state", () => {
  it("leaves a missing package cache absent", () => {
    expect(readPackageCacheState(dir)).toEqual({});
    expect(existsSync(join(dir, ".isengard"))).toBe(false);
  });

  it("treats a state path that cannot be read as no state", () => {
    mkdirSync(join(dir, statePath), { recursive: true });
    expect(readPackageCacheState(dir)).toEqual({});
  });

  it.each(["{", "null", '{"active":{}}', '{"failed":{"fingerprint":"new"}}'])(
    "ignores invalid state %s",
    (json) => {
      write(join(dir, statePath), json);
      expect(readPackageCacheState(dir)).toEqual({});
    },
  );

  it("keeps a failed fingerprint when an expected archive is missing", () => {
    writeState({ active, failed });
    mkdirSync(join(dir, fillPath));
    const state = readPackageCacheState(dir);
    expect(state).toEqual({ failed });
    expect(decidePackageCacheFill(state, failed.fingerprint).kind).toBe("previously-failed");
  });

  it("reads a complete fill, including one that archived nothing", () => {
    const empty = { ...active, archives: [], size: 0 };
    writeState({ active: empty });
    mkdirSync(join(dir, fillPath));
    expect(readPackageCacheState(dir)).toEqual({ active: empty });
    expect(decidePackageCacheFill(readPackageCacheState(dir), empty.fingerprint).kind).toBe(
      "current",
    );
    writeState({ active, failed });
    write(join(dir, fillPath, "npm.tar"), "archive");
    expect(readPackageCacheState(dir)).toEqual({ active, failed });
  });
});

describe("package cache state paths", () => {
  it.each(["..", "../outside", "/outside", "nested/fill", "..\\outside", "C:outside"])(
    "rejects the directory name %s",
    (directory) => {
      write(join(dir, ".isengard", "npm.tar"), "archive");
      write(join(dir, ".isengard", "outside", "npm.tar"), "archive");
      writeState({ active: { ...active, directory } });
      expect(readPackageCacheState(dir)).toEqual({});
    },
  );

  it.each(["../outside.tar", "/outside.tar", "nested/npm.tar", "..\\outside.tar", "C:outside.tar"])(
    "rejects the archive name %s",
    (name) => {
      mkdirSync(join(dir, fillPath), { recursive: true });
      write(join(dir, dirname(fillPath), "outside.tar"), "archive");
      writeState({ active: { ...active, archives: [name] } });
      expect(readPackageCacheState(dir)).toEqual({});
    },
  );

  it("rejects a fill directory that is a symbolic link", () => {
    writeState({ active, failed });
    const outside = join(dir, "outside");
    write(join(outside, "npm.tar"), "archive");
    symlinkSync(outside, join(dir, fillPath));
    expect(readPackageCacheState(dir)).toEqual({ failed });
  });

  it("rejects an archive that is a symbolic link", () => {
    writeState({ active, failed });
    mkdirSync(join(dir, fillPath));
    const outside = join(dir, "outside.tar");
    write(outside, "archive");
    symlinkSync(outside, join(dir, fillPath, "npm.tar"));
    expect(readPackageCacheState(dir)).toEqual({ failed });
  });
});
