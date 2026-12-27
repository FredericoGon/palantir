import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SandboxProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createReadySandbox } from "../src/adapters/ready-sandbox.ts";
import { buildSandbox, buildSandboxWithoutAgent } from "../src/agents.ts";

const hasBwrap = spawnSync("bwrap", ["--version"], { stdio: "ignore" }).status === 0;

/** Does what Maven's own launcher does before it starts Java: reads the start-up file, then uses `MAVEN_OPTS`. */
const LAUNCHER = `#!/bin/sh
if [ -z "$MAVEN_SKIP_RC" ] && [ -f "$HOME/.mavenrc" ]; then . "$HOME/.mavenrc"; fi
echo "[$MAVEN_OPTS]"
`;

let dir: string;
let repo: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });

beforeEach(() => {
  // Not under the system's temporary folder, which the sandbox replaces with an empty one.
  const cache = join(import.meta.dirname, "..", "node_modules", ".cache");
  mkdirSync(cache, { recursive: true });
  dir = mkdtempSync(join(cache, "isengard-maven-"));
  repo = join(dir, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "Test");
  writeFileSync(join(repo, "launcher.sh"), LAUNCHER);
  chmodSync(join(repo, "launcher.sh"), 0o755);
  git("add", "-A");
  git("commit", "-qm", "init");
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function outputOf(
  provider: SandboxProvider,
  setup: readonly string[],
  command: string,
): Promise<string> {
  const sandbox = await createReadySandbox(
    { branch: "t/01", baseBranch: "main", sandbox: provider, cwd: repo },
    setup,
  );
  try {
    return (await sandbox.exec(command)).stdout.trim();
  } finally {
    await sandbox.close();
  }
}

describe.skipIf(!hasBwrap)("Maven's home in a real bwrap sandbox", () => {
  it("is the home that lasts between commands, with and without an agent", async () => {
    const command = `test "$(./launcher.sh)" = "[-Duser.home=$HOME ]" && echo same`;
    for (const provider of [
      await buildSandbox("bwrap", "claude-code"),
      await buildSandboxWithoutAgent("bwrap"),
    ]) {
      expect(await outputOf(provider, [], command)).toBe("same");
    }
  });

  it("is set before the project's setup, whose failure is still the one reported", async () => {
    const provider = await buildSandboxWithoutAgent("bwrap");
    const setup = ["./launcher.sh > seen.txt"];
    expect(await outputOf(provider, setup, "cat seen.txt")).toContain("-Duser.home=");
    await expect(outputOf(provider, ["echo boom >&2; exit 42"], "true")).rejects.toThrow(
      "Command failed (exit 42): echo boom >&2; exit 42\nboom\n",
    );
  });

  it("keeps the project's own options, placed last so that they win", async () => {
    const provider = await buildSandboxWithoutAgent("bwrap");
    const command = "MAVEN_OPTS='-Xmx1g -Duser.home=/own' ./launcher.sh";
    expect(await outputOf(provider, [], command)).toMatch(
      /^\[-Duser\.home=\S+ -Xmx1g -Duser\.home=\/own\]$/,
    );
  });
});

describe("Maven's home without a bwrap sandbox", () => {
  it("is left alone, because the start-up file there would be the developer's own", async () => {
    const home = join(dir, "home");
    mkdirSync(home);
    const saved = process.env.HOME;
    process.env.HOME = home;
    try {
      await outputOf(noSandbox(), ["true"], "true");
    } finally {
      process.env.HOME = saved;
    }
    expect(existsSync(join(home, ".mavenrc"))).toBe(false);
  });
});

describe.skipIf(!hasBwrap)("Gradle's home in a real bwrap sandbox", () => {
  it("keeps setup's files between commands until the sandbox closes", async () => {
    const home = join(dir, "home");
    mkdirSync(home);
    vi.stubEnv("HOME", home);
    try {
      mkdirSync(join(repo, ".sandcastle"));
      writeFileSync(
        join(repo, ".sandcastle", ".env"),
        "GRADLE_USER_HOME=/tmp/gradle\nCACHE_MARKER=cached\n",
      );
      const setup = [
        'test "$GRADLE_USER_HOME" = "$HOME/.gradle" && mkdir -p "$GRADLE_USER_HOME" && echo "$CACHE_MARKER" > "$GRADLE_USER_HOME/marker"',
        'test "$(cat "$GRADLE_USER_HOME/marker")" = cached',
      ];
      const provider = await buildSandboxWithoutAgent("bwrap");
      expect(await outputOf(provider, setup, 'cat "$GRADLE_USER_HOME/marker"')).toBe("cached");
      expect(await outputOf(provider, [], 'test ! -e "$GRADLE_USER_HOME" && echo empty')).toBe(
        "empty",
      );
      expect(existsSync(join(home, ".gradle"))).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
