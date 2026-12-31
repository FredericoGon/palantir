import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentProvider, Sandbox } from "@ai-hero/sandcastle";
import { afterEach, assert, beforeEach, describe, expect, it } from "vitest";
import { antigravityRefusal, buildSandbox, findAgy, readyCommands, withSignInReady } from "../src/agents.ts";
import { createReadySandbox } from "../src/adapters/ready-sandbox.ts";
import { antigravityTokenFile } from "../src/home.ts";

const hasBwrap = spawnSync("bwrap", ["--version"], { stdio: "ignore" }).status === 0;
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

describe("the Antigravity sandbox's pieces on the host", () => {
  let dir: string;
  const saved = { home: process.env.ISENGARD_HOME, path: process.env.PATH };
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "isengard-agysb-"));
    process.env.ISENGARD_HOME = join(dir, "home");
    process.env.PATH = join(dir, "bin");
    mkdirSync(join(dir, "bin"), { recursive: true });
  });
  afterEach(() => {
    process.env.ISENGARD_HOME = saved.home;
    if (saved.home === undefined) delete process.env.ISENGARD_HOME;
    process.env.PATH = saved.path;
    rmSync(dir, { recursive: true, force: true });
  });

  it("puts the link before the project's setup commands, and only for Antigravity", () => {
    const commands = readyCommands("antigravity", ["npm ci"], true);
    expect(commands).toHaveLength(2);
    expect(commands[0]).toContain(`ln -sf '${antigravityTokenFile()}' ~/.gemini/antigravity-cli/antigravity-oauth-token`);
    expect(commands[1]).toBe("npm ci");
    expect(readyCommands("claude-code", ["npm ci"], true)).toEqual(["npm ci"]);
  });

  it("never links the sign-in in a sandbox it did not build, where the link would replace the home's own", async () => {
    expect(readyCommands("antigravity", ["npm ci"], false)).toEqual(["npm ci"]);
    const calls: string[] = [];
    const standIn = {
      exec: (command: string) => {
        calls.push(command);
        return Promise.resolve({ stdout: "", stderr: "", exitCode: 0 });
      },
      run: () => {
        calls.push("run");
        return Promise.resolve({ iterations: [], commits: [], branch: "b" });
      },
    } as unknown as Sandbox;
    expect(withSignInReady(standIn, "antigravity", false)).toBe(standIn);
    expect(withSignInReady(standIn, "claude-code", true)).toBe(standIn);
    await withSignInReady(standIn, "antigravity", true).run({ agent: {} as AgentProvider, prompt: "p" });
    expect(calls).toEqual([expect.stringContaining("ln -sf"), "run"]);
  });

  it("names `isengard login antigravity` when agy or the sign-in is missing", () => {
    expect(findAgy()).toBeUndefined();
    expect(antigravityRefusal()).toMatch(/agy.*not found.*isengard login antigravity/s);
    writeFileSync(join(dir, "bin", "agy"), "#!/bin/sh\n");
    chmodSync(join(dir, "bin", "agy"), 0o755);
    expect(antigravityRefusal()).toMatch(/no sign-in.*isengard login antigravity/s);
    mkdirSync(join(antigravityTokenFile(), ".."), { recursive: true });
    writeFileSync(antigravityTokenFile(), "dummy");
    expect(antigravityRefusal()).toBeUndefined();
  });
});

describe.skipIf(!hasBwrap)("a real bwrap sandbox with a stand-in agy and a dummy token file", () => {
  let dir: string;
  const saved = { home: process.env.ISENGARD_HOME, path: process.env.PATH, token: process.env.CLAUDE_CODE_OAUTH_TOKEN, key: process.env.ANTHROPIC_API_KEY };
  const restore = (name: string, value: string | undefined) => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "isengard-agysb-"));
    process.env.ISENGARD_HOME = join(dir, "home");
    mkdirSync(join(antigravityTokenFile(), ".."), { recursive: true });
    writeFileSync(antigravityTokenFile(), "dummy-token");
    writeFileSync(join(process.env.ISENGARD_HOME, "other-secret"), "secret");
    mkdirSync(join(dir, "bin"));
    writeFileSync(join(dir, "bin", "agy"), "#!/bin/sh\necho stand-in agy\n");
    chmodSync(join(dir, "bin", "agy"), 0o755);
    process.env.PATH = `${join(dir, "bin")}:${saved.path}`;
    process.env.CLAUDE_CODE_OAUTH_TOKEN = "host-claude-token";
    process.env.ANTHROPIC_API_KEY = "host-api-key";
    const repo = join(dir, "repo");
    mkdirSync(join(repo, ".sandcastle"), { recursive: true });
    git(repo, "init", "-b", "main");
    git(repo, "config", "user.email", "t@example.com");
    git(repo, "config", "user.name", "Test");
    writeFileSync(join(repo, ".sandcastle", ".env"), "CLAUDE_CODE_OAUTH_TOKEN=from-env-file\nANTHROPIC_API_KEY=from-env-file\n");
    writeFileSync(join(repo, "README.md"), "x\n");
    writeFileSync(join(repo, ".gitignore"), ".sandcastle/\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-m", "init");
  });
  afterEach(() => {
    restore("ISENGARD_HOME", saved.home);
    restore("PATH", saved.path);
    restore("CLAUDE_CODE_OAUTH_TOKEN", saved.token);
    restore("ANTHROPIC_API_KEY", saved.key);
    rmSync(dir, { recursive: true, force: true });
  });

  const openSandbox = async (provider: "antigravity" | "claude-code", setup: string[]) =>
    withSignInReady(
      await createReadySandbox({
        branch: "sandcastle/t/01",
        baseBranch: "main",
        sandbox: await buildSandbox("bwrap", provider),
        cwd: join(dir, "repo"),
      }, readyCommands(provider, setup, true)),
      provider,
      true,
    );

  async function inSandbox(provider: "antigravity" | "claude-code", setup: string[], commands: string[]) {
    const sandbox = await openSandbox(provider, setup);
    try {
      const out: string[] = [];
      const report: string[] = [];
      for (const command of commands) {
        const result = await sandbox.exec(command);
        out.push(result.stdout.trim());
        report.push(`$ ${command}\nexit ${result.exitCode}\nstdout: ${result.stdout.trim()}\nstderr: ${result.stderr.trim()}`);
      }
      // A failure shows every command's exit code and output, not just the first value that was wrong.
      return { out, report: `What the sandbox printed:\n\n${report.join("\n\n")}` };
    } finally {
      await sandbox.close();
    }
  }

  it("links the read-only token file before setup, blanks the Claude credentials, and runs agy", async () => {
    const token = antigravityTokenFile();
    const link = "~/.gemini/antigravity-cli/antigravity-oauth-token";
    const { out, report } = await inSandbox(
      "antigravity",
      [`cat ${link} > "$HOME/seen-by-setup"`],
      [
        `cat "$HOME/seen-by-setup"`,
        `cat ${link}`,
        `(echo changed >> '${token}') 2>&1 || echo write-refused`,
        `(rm -f '${token}') 2>&1; test -e '${token}' && echo still-there`,
        `ls '${join(dir, "home")}' 2>&1; ls '${join(token, "..")}'`,
        `echo "[$CLAUDE_CODE_OAUTH_TOKEN][$ANTHROPIC_API_KEY]"`,
        `${findAgy()}`,
      ],
    );
    const [seenBySetup, content, write, remove, home, claude, agy] = out;
    assert.isDefined(write, report);
    assert.isDefined(remove, report);
    assert.isDefined(home, report);
    expect(
      {
        seenBySetup,
        content,
        writeRefused: write.includes("write-refused"),
        stillThere: remove.includes("still-there"),
        homeShowsOtherSecret: home.includes("other-secret"),
        claude,
        agy,
      },
      report,
    ).toEqual({
      seenBySetup: "dummy-token",
      content: "dummy-token",
      writeRefused: true,
      stillThere: true,
      homeShowsOtherSecret: false,
      claude: "[][]",
      agy: "stand-in agy",
    });
  });

  it("gives a Claude Code sandbox bash as its shell, no token mount, and keeps its credentials", async () => {
    const { out, report } = await inSandbox(
      "claude-code",
      [],
      [`test -e '${antigravityTokenFile()}' && echo mounted || echo absent`, `echo "[$CLAUDE_CODE_OAUTH_TOKEN]"`, `"$CLAUDE_CODE_SHELL" -c 'echo "\${BASH_VERSION:+bash}"'`],
    );
    const [token, claude, shell] = out;
    expect({ token, claude, shell }, report).toEqual({ token: "absent", claude: "[from-env-file]", shell: "bash" });
  });

  it("gives each agent run the host's current sign-in, after the host renewed it and something replaced the link", async () => {
    const token = antigravityTokenFile();
    const link = "~/.gemini/antigravity-cli/antigravity-oauth-token";
    // An agent that copies what it sees at the link into the sandbox's home.
    const reader: AgentProvider = {
      name: "antigravity",
      env: {},
      captureSessions: false,
      buildPrintCommand: () => ({ command: `sh -c 'cat ${link} > "$HOME/seen-by-agent" 2>&1 || echo unreadable > "$HOME/seen-by-agent"'` }),
      parseStreamLine: () => [],
    };
    const sandbox = await openSandbox("antigravity", []);
    try {
      // What happened on 2026-12-16: something in the sandbox (a script, a test, `agy` saving a token) replaced the
      // link with a file of its own, and the host renewed the sign-in into a new file (a new inode) between roles.
      const replaced = await sandbox.exec(`rm -f ${link} && echo stale-copy > ${link}`);
      const before = statSync(token).ino;
      writeFileSync(`${token}.new`, "renewed-token");
      renameSync(`${token}.new`, token);
      expect(statSync(token).ino).not.toBe(before);
      await sandbox.run({ agent: reader, prompt: "read the sign-in", name: "reader" });
      const seen = await sandbox.exec(`cat "$HOME/seen-by-agent"; echo; test -L ${link} && echo linked`);
      const write = await sandbox.exec(`(echo changed >> '${token}') 2>&1 || echo write-refused`);
      expect(
        { replaced: replaced.exitCode, seen: seen.stdout.trim().split("\n"), writeRefused: write.stdout.includes("write-refused") },
        `${seen.stdout}\n${seen.stderr}`,
      ).toEqual({ replaced: 0, seen: ["renewed-token", "linked"], writeRefused: true });
    } finally {
      await sandbox.close();
    }
  });
});
