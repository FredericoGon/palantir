import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CODEX_HOLD_FILE, CODEX_HOLD_SCHEMA_VERSION } from "../src/adapters/codex-hold.ts";
import { processStart } from "../src/adapters/claim-files.ts";
import { CODEX_CONFIG_TOML } from "../src/home.ts";
import { timeLimit } from "./time-limit.ts";

const cli = join(import.meta.dirname, "../src/cli.ts");
let dir: string;
let bin: string;
let home: string;
let devHome: string;
const children: ChildProcess[] = [];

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

/** A stand-in `codex` recording calls, env, hold presence, and optional stdin/wait behavior. */
function fakeCodex(): void {
  const holdFile = join(home, CODEX_HOLD_FILE);
  const script = `#!/bin/sh
trap 'exit 130' INT
trap 'exit 143' TERM
echo "$*" >> "${dir}/codex-calls"
echo "CODEX_HOME=\${CODEX_HOME-unset} OPENAI=\${OPENAI_API_KEY+set} CODEX_KEY=\${CODEX_API_KEY+set} HOLD=$(test -e "${holdFile}" && echo yes || echo no)" >> "${dir}/codex-envs"
if [ "$1" = "--version" ]; then echo "codex-cli 0.180.0"; exit 0; fi
if [ "$1" = "login" ] && [ "$2" = "status" ]; then
  if [ "\${FAKE_CODEX_STATUS:-0}" = "0" ]; then echo "Logged in using ChatGPT"; else echo "Not logged in"; fi
  exit \${FAKE_CODEX_STATUS:-0}
fi
if [ "$1" = "login" ]; then
  if [ -n "\${FAKE_CODEX_READ_STDIN:-}" ]; then
    IFS= read -r line || true
    printf '%s' "$line" > "${dir}/codex-stdin"
    echo "codex-login-stdout"
    echo "codex-login-stderr" >&2
  fi
  if [ -n "\${FAKE_CODEX_STARTED:-}" ]; then
    touch "$FAKE_CODEX_STARTED"
    while [ ! -e "$FAKE_CODEX_GATE" ]; do sleep 0.05; done
  fi
  if [ "\${FAKE_CODEX_WRITE_AUTH:-1}" = "1" ] && [ ! -e "$CODEX_HOME/auth.json" ]; then
    printf '{"access_token":"secret-token-value"}\\n' > "$CODEX_HOME/auth.json"
  fi
  exit \${FAKE_CODEX_LOGIN_EXIT:-0}
fi
exit 0
`;
  writeFileSync(join(bin, "codex"), script);
  chmodSync(join(bin, "codex"), 0o755);
}

function seedDeveloperCodex(): string {
  const devCodex = join(devHome, ".codex");
  mkdirSync(join(devCodex, "sessions"), { recursive: true });
  writeFileSync(join(devCodex, "auth.json"), '{"dev":"own-sign-in"}\n');
  writeFileSync(join(devCodex, "config.toml"), 'model = "dev-custom"\n');
  writeFileSync(join(devCodex, "sessions", "mine.jsonl"), "dev-session\n");
  return devCodex;
}

function writeHold(pid: number, start: string | null, project = "project-a", ticket = "f/03"): void {
  mkdirSync(home, { recursive: true });
  writeFileSync(
    join(home, CODEX_HOLD_FILE),
    JSON.stringify({
      schemaVersion: CODEX_HOLD_SCHEMA_VERSION,
      pid,
      processStart: start,
      claimedAt: "2026-12-24T12:00:00.000Z",
      kind: "work",
      project,
      ticket,
    }),
  );
}

async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ["-e", "0"], { stdio: "ignore" });
  await new Promise((r) => child.once("exit", r));
  return child.pid ?? 0;
}

async function waitForFile(path: string): Promise<void> {
  for (const end = Date.now() + timeLimit(5_000); Date.now() < end && !existsSync(path); ) {
    await new Promise((r) => setTimeout(r, 25));
  }
  if (!existsSync(path)) throw new Error(`timed out waiting for ${path}`);
}

const isengard = (
  args: string[],
  env: Record<string, string> = {},
  path = `${bin}:${process.env.PATH}`,
  input?: string,
) =>
  spawnSync(process.execPath, [cli, ...args], {
    encoding: "utf8",
    ...(input !== undefined ? { input } : {}),
    env: {
      ...process.env,
      HOME: devHome,
      ISENGARD_HOME: home,
      PATH: path,
      XDG_RUNTIME_DIR: "/run/user/1",
      ...env,
    },
  });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-login-"));
  bin = join(dir, "bin");
  home = join(dir, "home");
  devHome = join(dir, "dev-home");
  mkdirSync(bin, { recursive: true });
  mkdirSync(devHome, { recursive: true });
});
afterEach(() => {
  for (const c of children.splice(0)) c.kill("SIGKILL");
  rmSync(dir, { recursive: true, force: true });
});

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

  it.each([[["login"]], [["login", "claude"]], [["login", "antigravity", "--x"]], [["login", "codex", "--x"]]])(
    "prints the usage with code 2 for %j",
    (args) => {
      fakeAgy();
      const result = isengard(args);
      expect(result.status).toBe(2);
      expect(result.stderr).toContain("Usage: isengard login antigravity");
      expect(result.stderr).toContain("isengard login codex [--remove]");
      expect(existsSync(join(dir, "calls"))).toBe(false);
    },
  );
});

describe("isengard login codex", () => {
  it("creates 0700 folder and settings, strips API keys, runs both commands under hold and preserves developer ~/.codex", () => {
    fakeCodex();
    const devCodex = seedDeveloperCodex();
    const result = isengard(["login", "codex"], {
      CODEX_HOME: devCodex,
      OPENAI_API_KEY: "sk-openai-secret",
      CODEX_API_KEY: "sk-codex-secret",
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Signed in to Codex for Isengard.");
    expect(result.stdout + result.stderr).not.toContain("secret-token-value");
    const codexDir = join(home, "codex");
    expect(statSync(codexDir).mode & 0o777).toBe(0o700);
    expect(readFileSync(join(codexDir, "config.toml"), "utf8")).toBe(CODEX_CONFIG_TOML);
    expect(readFileSync(join(dir, "codex-calls"), "utf8").trim().split("\n")).toEqual([
      "login",
      "login status",
    ]);
    for (const line of readFileSync(join(dir, "codex-envs"), "utf8").trim().split("\n")) {
      expect(line).toBe(`CODEX_HOME=${codexDir} OPENAI= CODEX_KEY= HOLD=yes`);
    }
    expect(existsSync(join(home, CODEX_HOLD_FILE))).toBe(false);
    expect(readFileSync(join(devCodex, "auth.json"), "utf8")).toBe('{"dev":"own-sign-in"}\n');
    expect(readFileSync(join(devCodex, "config.toml"), "utf8")).toBe('model = "dev-custom"\n');
    expect(readFileSync(join(devCodex, "sessions", "mine.jsonl"), "utf8")).toBe("dev-session\n");
  });

  it("inherits terminal stdin, stdout and stderr for codex login", () => {
    fakeCodex();
    const result = isengard(
      ["login", "codex"],
      { FAKE_CODEX_READ_STDIN: "1" },
      `${bin}:${process.env.PATH ?? ""}`,
      "confirm-from-tty\n",
    );
    expect(result.status).toBe(0);
    expect(readFileSync(join(dir, "codex-stdin"), "utf8")).toBe("confirm-from-tty");
    expect(result.stdout).toContain("codex-login-stdout");
    expect(result.stderr).toContain("codex-login-stderr");
    const warning = result.stdout.indexOf("signs in your own Codex, not Isengard's");
    expect(warning).toBeGreaterThanOrEqual(0);
    expect(warning).toBeLessThan(result.stdout.indexOf("codex-login-stdout"));
  });

  it("cleans extra contents on re-login, preserves ordinary auth.json and refuses non-ordinary auth.json", () => {
    fakeCodex();
    const codexDir = join(home, "codex");
    mkdirSync(join(codexDir, "sessions"), { recursive: true, mode: 0o755 });
    writeFileSync(join(codexDir, "auth.json"), '{"keep":"existing-secret"}\n');
    writeFileSync(join(codexDir, "config.toml"), 'forced_login_method = "api"\n');
    writeFileSync(join(codexDir, "extra.txt"), "junk");
    writeFileSync(join(codexDir, "sessions", "old.jsonl"), "old");

    const ok = isengard(["login", "codex"]);
    expect(ok.status).toBe(0);
    expect(ok.stdout + ok.stderr).not.toContain("existing-secret");
    expect(statSync(codexDir).mode & 0o777).toBe(0o700);
    expect(readdirSync(codexDir).sort()).toEqual(["auth.json", "config.toml"]);
    expect(readFileSync(join(codexDir, "auth.json"), "utf8")).toBe('{"keep":"existing-secret"}\n');
    expect(readFileSync(join(codexDir, "config.toml"), "utf8")).toBe(CODEX_CONFIG_TOML);

    rmSync(join(dir, "codex-calls"), { force: true });
    rmSync(join(codexDir, "auth.json"));
    const target = join(dir, "real-auth.json");
    writeFileSync(target, "{}");
    symlinkSync(target, join(codexDir, "auth.json"));
    const bad = isengard(["login", "codex"]);
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain("not an ordinary file");
    expect(existsSync(join(dir, "codex-calls"))).toBe(false);
    expect(existsSync(join(home, CODEX_HOLD_FILE))).toBe(false);
  });
});

describe("isengard login codex failures and removal", () => {
  it("reports failed login status, failed login exit and missing codex while releasing the hold", () => {
    fakeCodex();
    const badStatus = isengard(["login", "codex"], { FAKE_CODEX_STATUS: "1" });
    expect(badStatus.status).toBe(1);
    expect(badStatus.stderr).toContain("did not succeed");
    expect(existsSync(join(home, CODEX_HOLD_FILE))).toBe(false);

    const badLogin = isengard(["login", "codex"], { FAKE_CODEX_LOGIN_EXIT: "1" });
    expect(badLogin.status).toBe(1);
    expect(badLogin.stderr).toContain("did not complete");
    expect(existsSync(join(home, CODEX_HOLD_FILE))).toBe(false);

    rmSync(join(home, "codex"), { recursive: true, force: true });
    const missing = isengard(["login", "codex"], {}, "/nonexistent");
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("Install");
    expect(existsSync(join(home, "codex"))).toBe(false);
    expect(existsSync(join(home, CODEX_HOLD_FILE))).toBe(false);
  });

  it("--remove deletes the isolated folder, explains ChatGPT revocation, preserves developer sign-in and lists usage", () => {
    fakeCodex();
    const devCodex = seedDeveloperCodex();
    mkdirSync(join(home, "codex"), { recursive: true });
    writeFileSync(join(home, "codex", "auth.json"), '{"token":"x"}\n');
    const result = isengard(["login", "codex", "--remove"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("ChatGPT");
    expect(existsSync(join(home, "codex"))).toBe(false);
    expect(existsSync(join(dir, "codex-calls"))).toBe(false);
    expect(existsSync(join(home, CODEX_HOLD_FILE))).toBe(false);
    expect(readFileSync(join(devCodex, "auth.json"), "utf8")).toBe('{"dev":"own-sign-in"}\n');

    const topUsage = isengard(["--help"]);
    expect(topUsage.status).toBe(2);
    expect(topUsage.stderr).toContain("isengard login codex [--remove]");
  });
});

describe("isengard login codex --remove with folders left closed", () => {
  it("deletes a sign-in folder holding a read-only folder and still explains ChatGPT revocation", () => {
    const closed = join(home, "codex", "closed");
    mkdirSync(closed, { recursive: true });
    writeFileSync(join(closed, "file"), "x");
    chmodSync(closed, 0o500);
    chmodSync(join(home, "codex"), 0o500);
    const result = isengard(["login", "codex", "--remove"]);
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("ChatGPT");
    expect(existsSync(join(home, "codex"))).toBe(false);
  });
});

describe("isengard login codex contention and signals", () => {
  it("refuses login and --remove promptly before changes when a live hold exists, and takes over a stale hold", async () => {
    fakeCodex();
    writeHold(process.pid, processStart(process.pid), "project-a", "f/03");
    const blockedLogin = isengard(["login", "codex"]);
    expect(blockedLogin.status).toBe(1);
    expect(blockedLogin.stderr).toContain("Codex is in use by project-a (ticket f/03)");
    expect(existsSync(join(home, "codex"))).toBe(false);
    expect(existsSync(join(dir, "codex-calls"))).toBe(false);

    mkdirSync(join(home, "codex"), { recursive: true });
    writeFileSync(join(home, "codex", "auth.json"), '{"keep":true}\n');
    const blockedRemove = isengard(["login", "codex", "--remove"]);
    expect(blockedRemove.status).toBe(1);
    expect(blockedRemove.stderr).toContain("project-a");
    expect(existsSync(join(home, "codex", "auth.json"))).toBe(true);
    expect(existsSync(join(home, CODEX_HOLD_FILE))).toBe(true);

    writeHold(await deadPid(), "old-boot", "project-b", "f/09");
    const takenOver = isengard(["login", "codex"]);
    expect(takenOver.status).toBe(0);
    expect(existsSync(join(home, CODEX_HOLD_FILE))).toBe(false);
  });

  it("blocks concurrent login/remove while a login is active and releases the hold on SIGINT", async () => {
    fakeCodex();
    const started = join(dir, "started");
    const gate = join(dir, "gate");
    const env = {
      ...process.env,
      HOME: devHome,
      ISENGARD_HOME: home,
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      FAKE_CODEX_STARTED: started,
      FAKE_CODEX_GATE: gate,
    };
    const first = spawn(process.execPath, [cli, "login", "codex"], { env, stdio: "ignore" });
    children.push(first);
    const firstDone = new Promise<number | null>((r) => first.once("exit", r));
    await waitForFile(started);

    const competing = isengard(["login", "codex"]);
    expect(competing.status).toBe(1);
    expect(competing.stderr).toContain("isengard login codex");
    const competingRemove = isengard(["login", "codex", "--remove"]);
    expect(competingRemove.status).toBe(1);
    expect(existsSync(join(home, "codex"))).toBe(true);

    first.kill("SIGINT");
    expect(await firstDone).toBe(130);
    expect(existsSync(join(home, CODEX_HOLD_FILE))).toBe(false);
    expect(readFileSync(join(dir, "codex-calls"), "utf8").trim().split("\n")).toEqual([
      "login",
    ]);
  });
});
