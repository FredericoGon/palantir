import { execFileSync, spawn } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createBindMountSandboxProvider,
  type ExecResult,
  type SandboxExecOptions,
} from "@ai-hero/sandcastle";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fillPackageCache } from "../src/adapters/package-cache-fill.ts";
import { readPackageCacheState } from "../src/adapters/package-cache.ts";
import { CONFIG_PATH, LOCAL_CONFIG_PATH } from "../src/config.ts";
import { PACKAGE_CACHE_PATH, PACKAGE_CACHE_STATE_FILE } from "../src/core/package-cache.ts";
import { git } from "../src/git.ts";

let dir: string;
let project: string;
let logs: string[];
let commands: string[];
let runningAtClose: number[];

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return {
    ...fs,
    mkdtempSync: vi.fn(fs.mkdtempSync),
    renameSync: vi.fn(fs.renameSync),
    rmSync: vi.fn(fs.rmSync),
    writeFileSync: vi.fn(fs.writeFileSync),
  };
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, rename: vi.fn(fs.rename) };
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "package-cache-fill-"));
  project = join(dir, "project");
  logs = [];
  commands = [];
  runningAtClose = [];
  mkdirSync(join(project, ".isengard"), { recursive: true });
  git(project, "init", "-b", "main");
  writeFileSync(
    join(project, CONFIG_PATH),
    JSON.stringify({
      setup: [
        "mkdir -p ~/.npm/_cacache; echo package > ~/.npm/_cacache/first; echo settings > ~/.npmrc",
      ],
      check: ["test -f ~/.npm/_cacache/first && echo checked > ~/.npm/_cacache/second"],
    }),
  );
  writeFileSync(join(project, "package-lock.json"), "{}");
  commit();
});

afterEach(() => {
  vi.resetAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

function commit(): void {
  git(project, "add", "-A");
  git(
    project,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.test",
    "commit",
    "-m",
    "inputs",
  );
}

function runShell(
  command: string,
  cwd: string,
  home: string,
  options?: SandboxExecOptions,
): Promise<ExecResult> {
  const signal = options?.signal;
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn("sh", ["-c", command], {
      cwd,
      env: { ...process.env, HOME: home },
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stop = () => {
      if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
    };
    signal?.addEventListener("abort", stop, { once: true });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
      options?.onLine?.(chunk);
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => {
      signal?.removeEventListener("abort", stop);
      if (signal?.aborted === true) reject(new Error("Sandbox command stopped"));
      else resolve({ stdout, stderr, exitCode: code ?? 1 });
    });
  });
}

interface SandboxHooks {
  readonly start?: () => void;
  readonly end?: () => void;
  readonly script?: (command: string) => string;
  readonly output?: (line: string) => void;
}

function isolatedSandbox(hooks: SandboxHooks = {}) {
  return createBindMountSandboxProvider({
    name: "bwrap",
    create({ worktreePath }) {
      hooks.start?.();
      const home = mkdtempSync(join(dir, "home-"));
      let running = 0;
      return Promise.resolve({
        worktreePath,
        async exec(command, options) {
          commands.push(command);
          running += 1;
          try {
            return await runShell(
              hooks.script?.(command) ?? command,
              options?.cwd ?? worktreePath,
              home,
              {
                ...options,
                onLine(line) {
                  options?.onLine?.(line);
                  hooks.output?.(line);
                },
              },
            );
          } finally {
            running -= 1;
          }
        },
        copyFileIn: () => Promise.reject(new Error("Unexpected copy in")),
        copyFileOut: () => Promise.reject(new Error("Unexpected copy out")),
        close() {
          runningAtClose.push(running);
          rmSync(home, { recursive: true, force: true });
          hooks.end?.();
          return Promise.resolve();
        },
      });
    },
  });
}

function fill(options: Partial<Parameters<typeof fillPackageCache>[0]> = {}) {
  return fillPackageCache({
    cwd: project,
    projectDir: project,
    baseBranch: "main",
    config: { sandbox: "bwrap", packageCache: true, copyToWorktree: [] },
    sandbox: isolatedSandbox(),
    log: (line) => logs.push(line),
    ...options,
  });
}

it("publishes a home-relative npm archive on the first fill and reuses it", async () => {
  const first = await fill();
  const active = readPackageCacheState(project).active;
  expect(active).toMatchObject({
    baseCommit: git(project, "rev-parse", "HEAD"),
    archives: ["npm.tar"],
  });
  expect(first.kind).toBe("ready");
  if (first.kind !== "ready") throw new Error("Expected an available fill");
  const archive = first.archives.at(0);
  if (archive === undefined) throw new Error("Expected an npm archive");
  const members = execFileSync("tar", ["-tf", archive], { encoding: "utf8" }).trim().split("\n");
  expect(members.sort()).toEqual([".npm/_cacache/", ".npm/_cacache/first", ".npm/_cacache/second"]);
  expect(git(project, "check-ignore", archive)).toContain("npm.tar");
  expect(logs.join("\n")).toMatch(/Filling.*main.*minutes/);
  expect(logs.join("\n")).toMatch(/Filled.*npm/);
  logs = [];
  expect(await fill()).toEqual(first);
  expect(logs).toEqual([]);
});

it("keeps the normal worktree copy and sandbox home preparation", async () => {
  writeFileSync(join(project, "local-input"), "copied\n");
  localCommands(
    ["test -f ~/.mavenrc && mkdir -p ~/.npm/_cacache && cp local-input ~/.npm/_cacache/input"],
    ["true"],
  );
  const result = await fill({
    config: { sandbox: "bwrap", packageCache: true, copyToWorktree: ["local-input"] },
  });
  expect(result.kind).toBe("ready");
  const archive = join(root(), activeDirectory(), "npm.tar");
  expect(execFileSync("tar", ["-xOf", archive, ".npm/_cacache/input"], { encoding: "utf8" })).toBe(
    "copied\n",
  );
  expectClean([activeDirectory()]);
});

it("retains npm's actual offline content and index files", async () => {
  localCommands(
    [
      `mkdir sample
printf '%s\n' '{"name":"example-cache-fixture","version":"1.0.0"}' > sample/package.json
npm --cache "$HOME/.npm" pack --offline --ignore-scripts --pack-destination . ./sample
npm --cache "$HOME/.npm" cache add --offline ./example-cache-fixture-1.0.0.tgz`,
    ],
    ["true"],
  );
  expect((await fill()).kind).toBe("ready");
  const archive = join(root(), activeDirectory(), "npm.tar");
  const extracted = mkdtempSync(join(dir, "restored-"));
  execFileSync("tar", ["-xf", archive, "-C", extracted]);
  const cached = execFileSync(
    "npm",
    ["--cache", join(extracted, ".npm"), "cache", "ls", "--offline"],
    {
      cwd: project,
      encoding: "utf8",
    },
  );
  expect(cached).toContain("example-cache-fixture-1.0.0.tgz");
  expect(
    archiveMembers(archive).some((member) => member.startsWith(".npm/_cacache/content-v2/sha512/")),
  ).toBe(true);
  expectClean([activeDirectory()]);
});

const root = () => join(project, PACKAGE_CACHE_PATH);
const stateFile = () => join(root(), PACKAGE_CACHE_STATE_FILE);
const state = () => readPackageCacheState(project);

function activeDirectory(): string {
  const active = state().active;
  if (active === undefined) throw new Error("Expected a published package cache");
  return active.directory;
}

function archiveMembers(archive: string): string[] {
  return execFileSync("tar", ["-tf", archive], { encoding: "utf8" }).trim().split("\n").sort();
}

function localCommands(setup: readonly string[], check?: readonly string[]): void {
  writeFileSync(join(project, LOCAL_CONFIG_PATH), JSON.stringify({ setup, check }));
}

function expectClean(directories: readonly string[]): void {
  const entries = readdirSync(root()).sort();
  expect(entries).toEqual(
    [
      ...directories,
      ...(entries.includes(PACKAGE_CACHE_STATE_FILE) ? [PACKAGE_CACHE_STATE_FILE] : []),
    ].sort(),
  );
  expect(git(project, "branch", "--list")).toBe("* main");
  expect(
    git(project, "worktree", "list", "--porcelain")
      .split("\n")
      .filter((line) => line.startsWith("worktree ")),
  ).toHaveLength(1);
  expect(readdirSync(dir).filter((entry) => entry.startsWith("home-"))).toEqual([]);
  expect(runningAtClose.every((running) => running === 0)).toBe(true);
}

it("refills from the changed base lockfile and removes the package from the previous fill", async () => {
  const setup =
    "mkdir -p ~/.npm/_cacache; cp package-lock.json ~/.npm/_cacache/$(cat package-lock.json)";
  writeFileSync(join(project, CONFIG_PATH), JSON.stringify({ setup: [setup] }));
  writeFileSync(join(project, "package-lock.json"), "old");
  commit();
  await fill();
  const previous = activeDirectory();
  writeFileSync(join(project, "package-lock.json"), "new");
  commit();
  const expectedCommit = git(project, "rev-parse", "HEAD");
  git(project, "switch", "-c", "unrelated");
  writeFileSync(join(project, "package-lock.json"), "unrelated");
  commit();
  await fill();
  const current = activeDirectory();
  expect(current).not.toBe(previous);
  expect(state().active?.baseCommit).toBe(expectedCommit);
  expect(readdirSync(root()).sort()).toEqual([current, PACKAGE_CACHE_STATE_FILE]);
  expect(archiveMembers(join(root(), current, "npm.tar"))).toEqual([
    ".npm/_cacache/",
    ".npm/_cacache/new",
  ]);
});

it.each(["missing", "linked folder", "linked parent"])(
  "reuses an empty fill with a %s npm cache",
  async (kind) => {
    const setup = new Map([
      ["missing", "true"],
      ["linked folder", "mkdir -p ~/.npm ~/downloads; ln -s ~/downloads ~/.npm/_cacache"],
      ["linked parent", "mkdir -p ~/downloads/_cacache; ln -s ~/downloads ~/.npm"],
    ]).get(kind);
    if (setup === undefined) throw new Error("Unknown npm test case");
    localCommands([setup], ["true"]);
    const result = await fill();
    expect(result).toEqual({
      kind: "ready",
      directory: join(root(), activeDirectory()),
      archives: [],
    });
    expect(state().active).toMatchObject({ archives: [], size: 0 });
    commands = [];
    expect(await fill()).toEqual(result);
    expect(commands).toEqual([]);
    expectClean([activeDirectory()]);
  },
);

it.each(["missing state", "invalid state", "missing archive"])("refills with %s", async (kind) => {
  await fill();
  const previous = activeDirectory();
  if (kind === "missing state") rmSync(stateFile());
  if (kind === "invalid state") writeFileSync(stateFile(), "{");
  if (kind === "missing archive") rmSync(join(root(), previous, "npm.tar"));
  await fill();
  expect(activeDirectory()).not.toBe(previous);
  expect(state().active?.archives).toEqual(["npm.tar"]);
  expectClean([activeDirectory()]);
});

it("preserves the previous fill when replacing state fails", async () => {
  const first = await fill();
  const previous = activeDirectory();
  localCommands(["true"], ["true"]);
  vi.mocked(renameSync).mockImplementationOnce(() => {
    throw new Error("State replacement failed");
  });
  expect(await fill()).toEqual(first);
  expect(state().failed?.reason).toBe("State replacement failed");
  expectClean([previous]);
});

it("leaves the previous state byte-for-byte intact when stopped just before replacing it", async () => {
  const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
  await fill();
  const previous = activeDirectory();
  const published = readFileSync(stateFile(), "utf8");
  localCommands(["true"], ["true"]);
  const controller = new AbortController();
  vi.mocked(writeFileSync).mockImplementationOnce((path, data, options) => {
    fs.writeFileSync(path, data, options);
    controller.abort();
  });
  expect(await fill({ signal: controller.signal })).toEqual({ kind: "stopped" });
  expect(readFileSync(stateFile(), "utf8")).toBe(published);
  expectClean([previous]);
});

it("keeps the published archives after obsolete directory cleanup fails", async () => {
  await fill();
  const previous = activeDirectory();
  localCommands(["true"], ["mkdir -p ~/.npm/_cacache; echo new > ~/.npm/_cacache/new"]);
  const sandbox = isolatedSandbox({
    end() {
      vi.mocked(rmSync).mockImplementationOnce(() => {
        throw new Error("Obsolete directory could not be removed");
      });
    },
  });
  const result = await fill({ sandbox });
  const current = activeDirectory();
  expect(current).not.toBe(previous);
  expect(await fill()).toEqual(result);
  expect(state().failed).toBeUndefined();
  expect(archiveMembers(join(root(), current, "npm.tar"))).toContain(".npm/_cacache/new");
  expect(logs.join("\n")).toMatch(/Warning: .*Obsolete directory could not be removed/);
  expectClean([previous, current]);
});

it.each([
  { command: "exit 42", reason: "Setup failed" },
  { command: "sleep 30 & wait", reason: "Setup timed out" },
])("ends setup after $command and records the failed fingerprint", async ({ command, reason }) => {
  const first = await fill();
  const previous = activeDirectory();
  localCommands([command, "echo should-not-run"], ["echo check-should-not-run"]);
  commands = [];
  expect(await fill({ timeoutMs: 200 })).toEqual(first);
  expect(state().failed?.reason).toContain(reason);
  expect(commands.join("\n")).not.toContain("should-not-run");
  expect(logs.join("\n")).toMatch(
    /using the previous package cache.*A change to package files, setup or check.*Delete/,
  );
  expectClean([previous]);

  commands = [];
  logs = [];
  expect(await fill()).toEqual(first);
  expect(commands).toEqual([]);
  expect(logs).toHaveLength(1);
  expect(logs.at(0)).toMatch(/Skipping.*using the previous package cache/);

  localCommands(["true"], ["true"]);
  expect(await fill()).not.toEqual(first);
  expect(state().failed).toBeUndefined();
  expectClean([activeDirectory()]);
});

it("retries a failed fingerprint after the package cache is deleted", async () => {
  localCommands(["exit 42"], ["true"]);
  expect(await fill()).toEqual({ kind: "unavailable" });
  const failure = state().failed;
  expect(failure?.reason).toContain("Setup failed");
  logs = [];
  expect(await fill()).toEqual({ kind: "unavailable" });
  expect(logs).toHaveLength(1);
  expect(logs.at(0)).toMatch(/Skipping.*going on without a package cache/);
  rmSync(root(), { recursive: true });
  commands = [];
  await fill();
  expect(commands.join("\n")).toContain("exit 42");
  expect(state().failed?.fingerprint).toBe(failure?.fingerprint);
  expectClean([]);
});

it("continues after both a failed and timed-out check and publishes later downloads", async () => {
  localCommands(
    ["mkdir -p ~/.npm/_cacache"],
    ["exit 42", "sleep 30 & wait", "echo late > ~/.npm/_cacache/later"],
  );
  expect((await fill({ timeoutMs: 200 })).kind).toBe("ready");
  expect(archiveMembers(join(root(), activeDirectory(), "npm.tar"))).toContain(
    ".npm/_cacache/later",
  );
  expect(logs.join("\n")).toMatch(/check failed: exit 42.*may be incomplete.*Delete/);
  expect(logs.join("\n")).toMatch(/check timed out: sleep 30.*may be incomplete.*Delete/);
  expect(state().failed).toBeUndefined();
  expectClean([activeDirectory()]);
});

it("preserves the previous fill when sandbox startup fails", async () => {
  const first = await fill();
  const previous = activeDirectory();
  localCommands(["true"], ["true"]);
  const sandbox = isolatedSandbox({
    start() {
      throw new Error("Sandbox startup failed");
    },
  });
  expect(await fill({ sandbox })).toEqual(first);
  expect(state().failed?.reason).toContain("Sandbox startup failed");
  expectClean([previous]);
});

it("records a host staging failure without opening a sandbox or replacing the active fill", async () => {
  const first = await fill();
  const previous = activeDirectory();
  localCommands(["true"], ["true"]);
  commands = [];
  const sandbox = isolatedSandbox({
    start() {
      throw new Error("Sandbox opened");
    },
  });
  // The host cache already exists, so the first directory allocation is the new fill.
  vi.mocked(mkdtempSync).mockImplementationOnce(() => {
    throw new Error("Cannot allocate the fill directory");
  });
  expect(await fill({ sandbox })).toEqual(first);
  expect(state().failed?.reason).toBe("Cannot allocate the fill directory");
  expect(commands).toEqual([]);
  expectClean([previous]);
});

it("removes a detached worktree after sandbox close fails and keeps the fill", async () => {
  localCommands(["git switch --detach && mkdir -p ~/.npm/_cacache"], ["true"]);
  const sandbox = isolatedSandbox({
    end() {
      throw new Error("Sandbox close failed");
    },
  });
  expect((await fill({ sandbox })).kind).toBe("ready");
  expect(state().failed).toBeUndefined();
  expect(logs.join("\n")).toMatch(/Warning: could not close.*Sandbox close failed/);
  expectClean([activeDirectory()]);
});

it("measures a sparse download before packing and rejects it above the limit", async () => {
  const first = await fill();
  localCommands(
    ["mkdir -p ~/.npm/_cacache; truncate -s 2000000001 ~/.npm/_cacache/large"],
    ["true"],
  );
  commands = [];
  expect(await fill()).toEqual(first);
  expect(state().failed?.reason).toMatch(/measured 2000\d+ bytes and exceeds the 2 GB limit/);
  expect(commands.join("\n")).not.toContain("tar -cf");
  expectClean([activeDirectory()]);
});

const putDownload = "mkdir -p ~/.npm/_cacache; echo new > ~/.npm/_cacache/new";

it("preserves the previous fill when tar fails", async () => {
  const first = await fill();
  localCommands([putDownload], ["true"]);
  const sandbox = isolatedSandbox({
    script: (command) => (command.startsWith("tar -cf") ? "echo tar-error >&2; exit 1" : command),
  });
  expect(await fill({ sandbox })).toEqual(first);
  expect(state().failed?.reason).toContain("Could not pack the npm package cache: tar-error");
  expectClean([activeDirectory()]);
});

it("discards a staged archive that is a symbolic link", async () => {
  const first = await fill();
  localCommands([putDownload], ["true"]);
  const sandbox = isolatedSandbox({
    script: (command) =>
      command.startsWith("tar -cf")
        ? `${command.replace("tar -cf ", "set -- ")}; ln -s package-lock.json "$1"`
        : command,
  });
  expect(await fill({ sandbox })).toEqual(first);
  expect(state().failed?.reason).toBe("The staged npm archive is not a regular file");
  expectClean([activeDirectory()]);
});

it("preserves the previous fill when moving an archive fails", async () => {
  const first = await fill();
  localCommands([putDownload], ["true"]);
  vi.mocked(rename).mockRejectedValueOnce(new Error("Archive move failed"));
  expect(await fill()).toEqual(first);
  expect(state().failed?.reason).toBe("Archive move failed");
  expectClean([activeDirectory()]);
});

it("transfers a regular archive across filesystems", async () => {
  vi.mocked(rename).mockRejectedValueOnce(
    Object.assign(new Error("Cross-device move"), { code: "EXDEV" }),
  );
  expect((await fill()).kind).toBe("ready");
  expect(archiveMembers(join(root(), activeDirectory(), "npm.tar"))).toContain(
    ".npm/_cacache/first",
  );
  expectClean([activeDirectory()]);
});

it.each(["startup", "setup", "check", "packing", "transfer"])(
  "discards only the unfinished fill on a stop during %s",
  async (phase) => {
    await fill();
    const previous = activeDirectory();
    const published = readFileSync(stateFile(), "utf8");
    const controller = new AbortController();
    const stopCommand = "sleep 30 & echo stop-ready; wait";
    localCommands(
      phase === "setup" ? [stopCommand, "echo should-not-run"] : [putDownload],
      phase === "check" ? [stopCommand, "echo should-not-run"] : ["true"],
    );
    const sandbox = isolatedSandbox({
      start() {
        if (phase === "startup") controller.abort();
      },
      script: (command) =>
        phase === "packing" && command.startsWith("tar -cf") ? stopCommand : command,
      output(line) {
        if (line.includes("stop-ready")) controller.abort();
      },
    });
    if (phase === "transfer") {
      const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
      vi.mocked(rename).mockImplementationOnce(async (from, to) => {
        await fs.rename(from, to);
        controller.abort();
      });
    }
    commands = [];
    expect(await fill({ signal: controller.signal, sandbox })).toEqual({ kind: "stopped" });
    expect(readFileSync(stateFile(), "utf8")).toBe(published);
    expect(commands.join("\n")).not.toContain("should-not-run");
    expect(runningAtClose).toHaveLength(2);
    expectClean([previous]);
  },
);
