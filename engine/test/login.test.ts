import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const cli = join(import.meta.dirname, "../src/cli.ts");
let dir: string;
let bin: string;
let home: string;

/** A stand-in `agy` that records its arguments and environment, and exits with the code in $FAKE_AGY_STATUS for `login --status`. */
function fakeAgy() {
  const script = `#!/bin/sh
echo "$*" >> "${dir}/calls"
echo "HOME=$HOME DBUS=$DBUS_SESSION_BUS_ADDRESS XDG=\${XDG_RUNTIME_DIR-unset}" >> "${dir}/envs"
if [ "$1 $2" = "login --status" ]; then exit \${FAKE_AGY_STATUS:-0}; fi
exit 0
`;
  writeFileSync(join(bin, "agy"), script);
  chmodSync(join(bin, "agy"), 0o755);
}

const isengard = (args: string[], env: Record<string, string> = {}, path = `${bin}:${process.env.PATH}`) =>
  spawnSync(process.execPath, [cli, ...args], {
    encoding: "utf8",
    env: { ...process.env, ISENGARD_HOME: home, PATH: path, XDG_RUNTIME_DIR: "/run/user/1", ...env },
  });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-login-"));
  bin = join(dir, "bin");
  home = join(dir, "home");
  spawnSync("mkdir", [bin]);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("isengard login antigravity", () => {
  it("creates the folder 0700 and runs login then status with the sign-in's environment", () => {
    fakeAgy();
    const result = isengard(["login", "antigravity"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Signed in");
    expect(statSync(join(home, "antigravity")).mode & 0o777).toBe(0o700);
    expect(readFileSync(join(dir, "calls"), "utf8").trim().split("\n").slice(-2)).toEqual(["login --no-browser", "login --status"]);
    for (const line of readFileSync(join(dir, "envs"), "utf8").trim().split("\n").slice(-2)) {
      expect(line).toBe(`HOME=${join(home, "antigravity")} DBUS=disabled: XDG=unset`);
    }
  });

  it("sets 0700 on a folder that exists", () => {
    fakeAgy();
    spawnSync("mkdir", ["-m", "755", "-p", join(home, "antigravity")]);
    isengard(["login", "antigravity"]);
    expect(statSync(join(home, "antigravity")).mode & 0o777).toBe(0o700);
  });

  it("says it failed and exits non-zero when the status check fails", () => {
    fakeAgy();
    const result = isengard(["login", "antigravity"], { FAKE_AGY_STATUS: "1" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("did not succeed");
  });

  it("reports a missing agy before creating anything", () => {
    const result = isengard(["login", "antigravity"], {}, "/nonexistent");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Install");
    expect(existsSync(join(home, "antigravity"))).toBe(false);
  });

  it("--remove deletes the folder, prints the hint and runs no agy", () => {
    fakeAgy();
    spawnSync("mkdir", ["-p", join(home, "antigravity", ".gemini")]);
    const result = isengard(["login", "antigravity", "--remove"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Google account");
    expect(existsSync(join(home, "antigravity"))).toBe(false);
    expect(existsSync(join(dir, "calls"))).toBe(false);
  });

  it.each([[["login"]], [["login", "claude"]], [["login", "antigravity", "--x"]]])("prints the usage with code 2 for %j", (args) => {
    fakeAgy();
    const result = isengard(args);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("Usage: isengard login antigravity");
    expect(existsSync(join(dir, "calls"))).toBe(false);
  });
});
