import { execFileSync } from "node:child_process";
import {
  chmodSync,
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
import {
  CODEX_CONFIG_TOML,
  codexAuthFile,
  codexConfigFile,
  codexEnv,
  codexHome,
  prepareCodexHome,
} from "../src/home.ts";

let dir: string;
let savedHome: string | undefined;

beforeEach(() => {
  savedHome = process.env.ISENGARD_HOME;
  dir = mkdtempSync(join(tmpdir(), "isengard-codex-home-"));
  process.env.ISENGARD_HOME = dir;
});

afterEach(() => {
  if (savedHome === undefined) delete process.env.ISENGARD_HOME;
  else process.env.ISENGARD_HOME = savedHome;
  rmSync(dir, { recursive: true, force: true });
});

describe("codexEnv", () => {
  it("sets CODEX_HOME to Isengard's codex folder and strips API keys", () => {
    const base: NodeJS.ProcessEnv = {
      PATH: "/usr/bin",
      CODEX_HOME: "/tmp/developer-codex",
      OPENAI_API_KEY: "sk-openai",
      CODEX_API_KEY: "sk-codex",
    };
    const env = codexEnv(base);
    expect(env.CODEX_HOME).toBe(codexHome());
    expect("OPENAI_API_KEY" in env).toBe(false);
    expect("CODEX_API_KEY" in env).toBe(false);
    expect(base.OPENAI_API_KEY).toBe("sk-openai");
    expect(base.CODEX_API_KEY).toBe("sk-codex");
  });
});

describe("prepareCodexHome", () => {
  it("creates a 0700 folder and controlled config.toml on first use without auth.json", () => {
    const folder = prepareCodexHome();
    expect(folder).toBe(codexHome());
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    expect(readdirSync(folder).sort()).toEqual(["config.toml"]);
    expect(readFileSync(codexConfigFile(), "utf8")).toBe(CODEX_CONFIG_TOML);
  });

  it("keeps ordinary auth.json untouched, removes all other entries and rewrites config.toml", () => {
    const folder = codexHome();
    mkdirSync(join(folder, "sessions", "nested"), { recursive: true, mode: 0o755 });
    writeFileSync(codexAuthFile(), '{"token":"private-secret"}\n', { mode: 0o600 });
    writeFileSync(codexConfigFile(), 'forced_login_method = "api"\n');
    writeFileSync(join(folder, ".hidden"), "x");
    writeFileSync(join(folder, "sessions", "nested", "s.jsonl"), "session");
    symlinkSync("/tmp/target", join(folder, "link"));

    prepareCodexHome();

    expect(statSync(folder).mode & 0o777).toBe(0o700);
    expect(readdirSync(folder).sort()).toEqual(["auth.json", "config.toml"]);
    expect(readFileSync(codexAuthFile(), "utf8")).toBe('{"token":"private-secret"}\n');
    expect(readFileSync(codexConfigFile(), "utf8")).toBe(CODEX_CONFIG_TOML);
  });

  it("replaces a symlinked config.toml instead of writing through it", () => {
    const folder = codexHome();
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const outside = join(dir, "outside.toml");
    writeFileSync(outside, "untouched\n");
    symlinkSync(outside, codexConfigFile());

    prepareCodexHome();

    expect(readFileSync(outside, "utf8")).toBe("untouched\n");
    expect(readFileSync(codexConfigFile(), "utf8")).toBe(CODEX_CONFIG_TOML);
  });
});

describe("prepareCodexHome with folders left closed", () => {
  it("removes read-only and unreadable folders without touching what a link in them points to", () => {
    const folder = codexHome();
    const outside = join(dir, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "keep"), "safe");
    chmodSync(outside, 0o500);
    const nested = join(folder, "read-only", "nested");
    mkdirSync(nested, { recursive: true });
    writeFileSync(join(nested, "file"), "x");
    symlinkSync(outside, join(nested, "link"));
    chmodSync(nested, 0o500);
    chmodSync(join(folder, "read-only"), 0o500);
    mkdirSync(join(folder, "unreadable"));
    writeFileSync(join(folder, "unreadable", "file"), "x");
    chmodSync(join(folder, "unreadable"), 0o000);
    writeFileSync(codexAuthFile(), "{}");

    prepareCodexHome();

    expect(readdirSync(folder).sort()).toEqual(["auth.json", "config.toml"]);
    expect(readFileSync(join(outside, "keep"), "utf8")).toBe("safe");
    expect(statSync(outside).mode & 0o777).toBe(0o500);
    chmodSync(outside, 0o700);
  });
});

describe("prepareCodexHome refusals", () => {
  it("refuses symlinked, dangling, directory and FIFO auth.json without deleting other files", () => {
    const folder = codexHome();
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const target = join(dir, "real-auth.json");
    writeFileSync(target, "{}");
    const extra = join(folder, "keep-until-valid");
    writeFileSync(extra, "x");

    symlinkSync(target, codexAuthFile());
    expect(() => prepareCodexHome()).toThrow(/not an ordinary file/);
    expect(readFileSync(extra, "utf8")).toBe("x");
    rmSync(codexAuthFile());

    symlinkSync(join(dir, "missing"), codexAuthFile());
    expect(() => prepareCodexHome()).toThrow(/not an ordinary file/);
    rmSync(codexAuthFile());

    mkdirSync(codexAuthFile());
    expect(() => prepareCodexHome()).toThrow(/not an ordinary file/);
    rmSync(codexAuthFile(), { recursive: true });

    execFileSync("mkfifo", [codexAuthFile()]);
    expect(() => prepareCodexHome()).toThrow(/not an ordinary file/);
    rmSync(codexAuthFile());
  });

  it("refuses when the codex sign-in path itself is a symlink or file", () => {
    const realDir = join(dir, "real-codex");
    mkdirSync(realDir);
    writeFileSync(join(realDir, "keep"), "safe");
    symlinkSync(realDir, codexHome());

    expect(() => prepareCodexHome()).toThrow(/not a directory/);
    expect(readFileSync(join(realDir, "keep"), "utf8")).toBe("safe");
  });
});
