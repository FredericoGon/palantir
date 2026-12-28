import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { SandboxProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAnalysis } from "../src/adapters/analysis.ts";
import { createReadySandbox, packageCacheWarningScope } from "../src/adapters/ready-sandbox.ts";
import { buildSandbox, buildSandboxWithoutAgent, type SandboxOptions } from "../src/agents.ts";
import { PACKAGE_CACHE_PATH } from "../src/core/package-cache.ts";

const hasBwrap = spawnSync("bwrap", ["--version"], { stdio: "ignore" }).status === 0;
const warm = 'test "$(cat "$HOME/.npm/_cacache/marker")" = downloaded';
const cold = 'test ! -e "$HOME/.npm/_cacache"';
const setup = (check: string) => [`${check} && echo ready > seen`];

let dir: string;
let repo: string;
let directory: string;
let npmArchive: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });

beforeEach(() => {
  const scratch = join(import.meta.dirname, "..", "node_modules", ".cache");
  mkdirSync(scratch, { recursive: true });
  dir = mkdtempSync(join(scratch, "isengard-package-copy-"));
  repo = join(dir, "repo");
  directory = join(repo, PACKAGE_CACHE_PATH, "fill-1");
  mkdirSync(directory, { recursive: true });
  npmArchive = join(directory, "npm.tar");
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "Test");
  writeFileSync(join(repo, ".gitignore"), ".isengard/\n");
  git("add", ".gitignore");
  git("commit", "-qm", "init");
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

function pack(archive: string, folders: readonly string[]): void {
  const source = join(dir, "downloads");
  for (const folder of folders) {
    mkdirSync(join(source, folder), { recursive: true });
    writeFileSync(join(source, folder, "marker"), "downloaded\n");
  }
  execFileSync("tar", ["-cf", archive, "-C", source, ...folders]);
}

function input(archives = [npmArchive]) {
  return { directory, archives };
}

async function open(
  sandbox: SandboxProvider,
  check: string,
  branch: string,
  warn?: (message: string) => void,
  command = "cat seen",
): Promise<string> {
  const ready = await createReadySandbox(
    { sandbox, cwd: repo, branch, baseBranch: "main" },
    setup(check),
    warn,
  );
  try {
    const result = await ready.exec(command);
    expect(result.exitCode, result.stderr).toBe(0);
    return result.stdout.trim();
  } finally {
    await ready.close();
  }
}

describe("package cache mounts", () => {
  it("adds only the active fill and keeps the existing bwrap options", async () => {
    const glossary = join(dir, "glossary.md");
    writeFileSync(glossary, "# Terms\n");
    const bwrap = vi.fn<(options?: SandboxOptions) => SandboxProvider>(() => ({
      name: "bwrap",
      env: {},
    }));
    await buildSandbox("bwrap", "claude-code", glossary, { bwrap }, input());
    await buildSandboxWithoutAgent("bwrap", { bwrap }, input());
    const mount = { hostPath: directory, sandboxPath: directory, readonly: true };
    expect(bwrap.mock.calls).toEqual([
      [
        {
          env: { CLAUDE_CODE_SHELL: "/bin/bash", GRADLE_USER_HOME: "/home/agent/.gradle" },
          mounts: [{ hostPath: glossary, sandboxPath: glossary, readonly: true }, mount],
        },
      ],
      [{ env: { GRADLE_USER_HOME: "/home/agent/.gradle" }, mounts: [mount] }],
    ]);
  });

  it("leaves a host sandbox cold even when given a package cache", async () => {
    pack(npmArchive, [".npm/_cacache"]);
    const home = join(dir, "home");
    mkdirSync(home);
    vi.stubEnv("HOME", home);
    const warn = vi.fn();
    const provider = await buildSandboxWithoutAgent(
      "no-sandbox",
      { "no-sandbox": noSandbox },
      input(),
    );
    expect(await open(provider, cold, "t/host", warn)).toBe("ready");
    expect(warn).not.toHaveBeenCalled();
  });

  it("leaves an unsupported provider's mount options alone", async () => {
    const podman = vi.fn<(options?: SandboxOptions) => SandboxProvider>(() => ({
      name: "podman",
      env: {},
    }));
    await buildSandbox("podman", "claude-code", undefined, { podman }, input());
    expect(podman).toHaveBeenCalledExactlyOnceWith(undefined);
  });

  it("builds a cold provider when the selected fill disappears in the factory", async () => {
    const bwrap = vi.fn<(options?: SandboxOptions) => SandboxProvider>(() => ({
      name: "bwrap",
      env: {},
    }));
    bwrap.mockImplementationOnce(() => {
      rmSync(directory, { recursive: true });
      throw new Error("Mount hostPath does not exist");
    });
    await buildSandboxWithoutAgent("bwrap", { bwrap }, input());
    expect(bwrap).toHaveBeenCalledTimes(2);
    expect(bwrap).toHaveBeenLastCalledWith({ env: { GRADLE_USER_HOME: "/home/agent/.gradle" } });
  });

  it.each(["bwrap", "docker"] as const)(
    "preserves the Analysis env through a %s cache fallback",
    async (name) => {
      const factory = vi.fn<(options?: SandboxOptions) => SandboxProvider>((options) => ({
        name,
        env: options?.env ?? {},
      }));
      factory.mockImplementationOnce(() => {
        rmSync(directory, { recursive: true });
        throw new Error("Mount hostPath does not exist");
      });
      const env = { ANALYZER_TOKEN: "dummy", ISENGARD_COMMIT: "test-commit" };
      const provider = await buildSandboxWithoutAgent(name, { [name]: factory }, input(), env);
      expect(factory.mock.calls.at(0)?.at(0)?.mounts).toHaveLength(1);
      expect(factory.mock.calls.at(0)?.at(0)?.env).toEqual(provider.env);
      expect(factory.mock.calls.at(1)?.at(0)?.mounts).toBeUndefined();
      expect(provider.env).toMatchObject(env);
    },
  );
});

it.skipIf(!hasBwrap)("unpacks the Analysis package cache before setup in bwrap", async () => {
  pack(npmArchive, [".npm/_cacache"]);
  vi.stubEnv("ANALYZER_TOKEN", "dummy-credential");
  const commit = git("rev-parse", "HEAD").toString().trim();
  const record = vi.fn<(line: string) => void>();
  const result = await runAnalysis({
    cwd: repo,
    branch: "feature/ticket",
    baseBranch: "main",
    commit,
    config: {
      sandbox: "bwrap",
      setup: setup(warm),
      copyToWorktree: [],
      analysis: {
        commands: [
          'test -f seen && test "$ISENGARD_COMMIT" = "$(git rev-parse HEAD)" && echo "$ANALYZER_TOKEN"',
        ],
        env: ["ANALYZER_TOKEN"],
      },
    },
    packageCache: { copy: input(), warn: record },
    onLine: record,
  });
  expect(result.outcome).toBe("passed");
  expect(record.mock.calls).toEqual([["***"]]);
  expect(git("branch", "--format=%(refname:short)").toString().trim()).toBe("main");
});

describe.skipIf(!hasBwrap)("the package cache in a real bwrap sandbox", () => {
  it("unpacks before setup, isolates writes and hides the other host files", async () => {
    pack(npmArchive, [".npm/_cacache"]);
    const state = join(dirname(directory), "state.json");
    writeFileSync(state, "{}\n");
    const original = readFileSync(npmArchive);
    const agent = await buildSandbox("bwrap", "claude-code", undefined, undefined, input());
    const probe = [
      "set -e",
      `test -r '${npmArchive}'`,
      `test ! -e '${state}'`,
      `test "$(ls -A '${dirname(directory)}')" = fill-1`,
      `if (echo changed >> '${npmArchive}') 2>/dev/null; then exit 1; fi`,
      'echo changed > "$HOME/.npm/_cacache/marker"',
      'cat seen "$HOME/.npm/_cacache/marker"',
    ].join("\n");
    expect(await open(agent, warm, "t/first", undefined, probe)).toBe("ready\nchanged");
    expect(readFileSync(npmArchive)).toEqual(original);
    const check = await buildSandboxWithoutAgent("bwrap", undefined, input());
    expect(await open(check, warm, "t/next")).toBe("ready");
    const unmounted = await buildSandboxWithoutAgent("bwrap");
    expect(await open(unmounted, cold, "t/unmounted")).toBe("ready");
  });

  it("cleans up a broken tool and warns once across sandboxes in the same session", async () => {
    pack(npmArchive, [".npm/_cacache"]);
    const uvArchive = join(directory, "uv.tar");
    pack(uvArchive, [".cache/uv"]);
    const mavenArchive = join(directory, "maven.tar");
    pack(mavenArchive, [".m2/repository", ".m2/wrapper"]);
    // Cut the final file's contents so tar extracts some members before it fails.
    truncateSync(mavenArchive, 5 * 512 + 4);
    const partial = join(dir, "partial");
    mkdirSync(partial);
    expect(spawnSync("tar", ["-xf", mavenArchive, "-C", partial]).status).not.toBe(0);
    expect(existsSync(join(partial, ".m2/repository/marker"))).toBe(true);
    expect(existsSync(join(partial, ".m2/wrapper/marker"))).toBe(true);
    const warn = vi.fn();
    const scope = packageCacheWarningScope(warn);
    const check = [
      warm,
      'test "$(cat "$HOME/.cache/uv/marker")" = downloaded',
      'test ! -e "$HOME/.m2/repository"',
      'test ! -e "$HOME/.m2/wrapper"',
    ].join(" && ");
    for (const branch of ["t/first", "t/next"]) {
      const provider = await buildSandboxWithoutAgent(
        "bwrap",
        undefined,
        input([mavenArchive, npmArchive, uvArchive]),
      );
      expect(await open(provider, check, branch, scope)).toBe("ready");
    }
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/maven.*package cache/i));
  });

  it("runs setup cold when the fill is deleted before startup", async () => {
    pack(npmArchive, [".npm/_cacache"]);
    const provider = await buildSandboxWithoutAgent("bwrap", undefined, input());
    rmSync(directory, { recursive: true });
    expect(await open(provider, cold, "t/deleted")).toBe("ready");
  });

  it("reports unpack and setup failures even when setup prints a long error", async () => {
    pack(npmArchive, [".npm/_cacache"]);
    truncateSync(npmArchive, 4);
    const sandbox = await buildSandboxWithoutAgent("bwrap", undefined, input());
    const warn = vi.fn();
    const command = "touch started; printf '%70000s\\n' failed >&2; exit 42";
    await expect(
      createReadySandbox(
        { sandbox, cwd: repo, branch: "t/failed", baseBranch: "main" },
        [command],
        warn,
      ),
    ).rejects.toThrow(`Command failed (exit 42): ${command}\n${" ".repeat(69_994)}failed\n`);
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/npm.*package cache/i));
    expect(git("worktree", "list", "--porcelain").toString()).not.toContain("refs/heads/t/failed");
  });
});
