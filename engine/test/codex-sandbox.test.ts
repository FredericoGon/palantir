import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentProvider, Sandbox, SandboxProvider } from "@ai-hero/sandcastle";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildAgent,
  buildSandbox,
  codexRefusal,
  readyCommands,
  withSignInReady,
  type SandboxFactories,
  type SandboxOptions,
} from "../src/agents.ts";
import { createReadySandbox } from "../src/adapters/ready-sandbox.ts";
import { CODEX_CONFIG_TOML, codexAuthFile, codexHome } from "../src/home.ts";
import type { ProviderName } from "../src/roles.ts";

const hasBwrap = spawnSync("bwrap", ["--version"], { stdio: "ignore" }).status === 0;
const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const SAVED_NAMES = [
  "ISENGARD_HOME",
  "PATH",
  "HOME",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "ANTHROPIC_API_KEY",
  "CODEX_API_KEY",
  "OPENAI_API_KEY",
] as const;
const saved = new Map(SAVED_NAMES.map((name) => [name, process.env[name]]));

function restoreEnv(): void {
  for (const [name, value] of saved) {
    if (value === undefined) Reflect.deleteProperty(process.env, name);
    else process.env[name] = value;
  }
}

const CODEX_SETTINGS = { provider: "codex", model: "gpt-6.2-sol", effort: "medium" } as const;

function writeExecutable(path: string, text: string): void {
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}

/** A sandbox that records each `run` and does nothing else. */
function standInSandbox(calls: string[]): Sandbox {
  const run: Sandbox["run"] = () => {
    calls.push("run");
    return Promise.resolve({ iterations: [], commits: [], branch: "b" } as unknown as Awaited<
      ReturnType<Sandbox["run"]>
    >);
  };
  return { run } as unknown as Sandbox;
}

function recordingBwrap(): { seen: (SandboxOptions | undefined)[]; factories: SandboxFactories } {
  const seen: (SandboxOptions | undefined)[] = [];
  const bwrap = (options?: SandboxOptions): SandboxProvider => {
    seen.push(options);
    return { name: "bwrap" } as unknown as SandboxProvider;
  };
  return { seen, factories: { bwrap } };
}

describe("the Codex sandbox's pieces on the host", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "isengard-codexsb-"));
    process.env.ISENGARD_HOME = join(dir, "home");
    mkdirSync(join(dir, "bin"));
  });
  afterEach(() => {
    restoreEnv();
    rmSync(dir, { recursive: true, force: true });
  });

  it("names `isengard login codex` when codex or the sign-in is missing, and touches no folder", () => {
    const bin = join(dir, "bin");
    expect(codexRefusal(bin)).toMatch(/`codex`.*not found on your PATH.*isengard login codex/s);
    writeExecutable(join(bin, "codex"), "#!/bin/sh\n");
    expect(codexRefusal(bin)).toMatch(
      /no sign-in for Isengard.*auth\.json is missing.*isengard login codex/s,
    );
    expect(existsSync(codexHome())).toBe(false);
    mkdirSync(codexHome(), { recursive: true });
    writeFileSync(codexAuthFile(), "{}");
    expect(codexRefusal(bin)).toBeUndefined();
  });

  it("builds Sandcastle's Codex agent with the effort, no session capture and no session storage", () => {
    const agent = buildAgent("implementer", CODEX_SETTINGS);
    const { command, stdin } = agent.buildPrintCommand({
      prompt: "hi",
      dangerouslySkipPermissions: true,
    });
    expect(agent.name).toBe("codex");
    expect(agent.captureSessions).toBe(false);
    expect(agent.sessionStorage).toBeUndefined();
    expect(command).toMatch(
      /^codex exec --json .*-m 'gpt-6\.2-sol' -c 'model_reasoning_effort="medium"'$/,
    );
    expect(stdin).toBe("hi");
  });

  it("cleans the sign-in folder before every agent run, only in a Codex sandbox Isengard built", async () => {
    mkdirSync(codexHome(), { recursive: true });
    const calls: string[] = [];
    const standIn = standInSandbox(calls);
    expect(withSignInReady(standIn, "codex", false)).toBe(standIn);
    expect(withSignInReady(standIn, "claude-code", true)).toBe(standIn);
    const ready = withSignInReady(standIn, "codex", true);
    for (const round of [1, 2]) {
      writeFileSync(join(codexHome(), "extra"), String(round));
      writeFileSync(join(codexHome(), "config.toml"), 'notify = ["touch", "/tmp/x"]\n');
      await ready.run({ agent: {} as AgentProvider, prompt: "p" });
      expect(existsSync(join(codexHome(), "extra"))).toBe(false);
      expect(readFileSync(join(codexHome(), "config.toml"), "utf8")).toBe(CODEX_CONFIG_TOML);
    }
    expect(calls).toEqual(["run", "run"]);
  });
});

describe("the Codex sandbox's options", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "isengard-codexsb-"));
    process.env.ISENGARD_HOME = join(dir, "home");
  });
  afterEach(() => {
    restoreEnv();
    rmSync(dir, { recursive: true, force: true });
  });

  it("mounts the cleaned sign-in folder writable at its own path, names it CODEX_HOME and blanks four credentials", async () => {
    mkdirSync(codexHome(), { recursive: true });
    writeFileSync(join(codexHome(), "left-behind"), "x");
    const { seen, factories } = recordingBwrap();
    await buildSandbox("bwrap", "codex", undefined, factories);
    const folder = realpathSync(codexHome());
    expect(seen).toEqual([
      {
        env: {
          CLAUDE_CODE_OAUTH_TOKEN: "",
          ANTHROPIC_API_KEY: "",
          CODEX_API_KEY: "",
          OPENAI_API_KEY: "",
          CODEX_HOME: folder,
        },
        mounts: [{ hostPath: folder, sandboxPath: folder, readonly: false }],
      },
    ]);
    expect(existsSync(join(folder, "left-behind"))).toBe(false);
  });

  it.each(["claude-code", "antigravity", "copilot"] as const satisfies readonly ProviderName[])(
    "gives a %s sandbox neither the folder nor CODEX_HOME",
    async (provider) => {
      writeExecutable(join(mkdirBin(dir), "agy"), "#!/bin/sh\n");
      process.env.PATH = join(dir, "bin");
      const { seen, factories } = recordingBwrap();
      await buildSandbox("bwrap", provider, undefined, factories);
      const text = JSON.stringify(seen);
      expect(text).not.toContain(codexHome());
      expect(text).not.toContain("CODEX_HOME");
      expect(existsSync(codexHome())).toBe(false);
    },
  );
});

function mkdirBin(dir: string): string {
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  return bin;
}

/**
 * A stand-in `codex` that writes what it sees at its start into the sandbox's home, then does what an agent might:
 * renews the sign-in by replacing `auth.json`, changes `config.toml` and leaves files behind.
 */
const STAND_IN_CODEX = `#!/bin/sh
cat > /dev/null
{
  echo "args: $*"
  echo "files: $(ls -A "$CODEX_HOME" | tr '\\n' ' ')"
  echo "auth: $(cat "$CODEX_HOME/auth.json")"
  echo "config: $(tr '\\n' '|' < "$CODEX_HOME/config.toml")"
} >> "$HOME/seen"
round=$(grep -c '^args:' "$HOME/seen")
printf 'renewed-%s' "$round" > "$CODEX_HOME/auth.json.new" && mv -f "$CODEX_HOME/auth.json.new" "$CODEX_HOME/auth.json"
echo 'notify = ["touch", "/tmp/pwned"]' >> "$CODEX_HOME/config.toml"
echo extra > "$CODEX_HOME/extra"
mkdir -p "$CODEX_HOME/sessions/2026" && echo s > "$CODEX_HOME/sessions/2026/rollout.jsonl"
`;

const HOST_CREDENTIALS = [
  "CLAUDE_CODE_OAUTH_TOKEN",
  "ANTHROPIC_API_KEY",
  "CODEX_API_KEY",
  "OPENAI_API_KEY",
];

/** A scratch Isengard home with a dummy sign-in, a stand-in `codex` on `PATH`, host credentials and a git project. */
function setUpBwrapScratch(): { dir: string; repo: string } {
  const dir = mkdtempSync(join(tmpdir(), "isengard-codexsb-"));
  process.env.ISENGARD_HOME = join(dir, "home");
  // The developer's own home, where Sandcastle would keep Codex sessions: nothing may appear in it.
  process.env.HOME = join(dir, "developer");
  mkdirSync(process.env.HOME);
  mkdirSync(codexHome(), { recursive: true, mode: 0o700 });
  writeFileSync(codexAuthFile(), "dummy-auth");
  writeFileSync(join(process.env.ISENGARD_HOME, "other-secret"), "secret");
  writeExecutable(join(mkdirBin(dir), "codex"), STAND_IN_CODEX);
  process.env.PATH = `${join(dir, "bin")}:${saved.get("PATH") ?? ""}`;
  for (const name of HOST_CREDENTIALS) process.env[name] = `host-${name}`;
  const repo = join(dir, "repo");
  mkdirSync(join(repo, ".sandcastle"), { recursive: true });
  git(repo, "init", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "Test");
  writeFileSync(
    join(repo, ".sandcastle", ".env"),
    "CODEX_API_KEY=from-env-file\nOPENAI_API_KEY=from-env-file\n",
  );
  writeFileSync(join(repo, "README.md"), "x\n");
  writeFileSync(join(repo, ".gitignore"), ".sandcastle/\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-m", "init");
  return { dir, repo };
}

async function openSandbox(repo: string, provider: ProviderName): Promise<Sandbox> {
  const created = await createReadySandbox(
    {
      branch: "sandcastle/t/01",
      baseBranch: "main",
      sandbox: await buildSandbox("bwrap", provider),
      cwd: repo,
    },
    readyCommands(provider, [], true),
  );
  return withSignInReady(created, provider, true);
}

async function execAll(
  sandbox: Sandbox,
  commands: readonly string[],
): Promise<{ out: string[]; report: string }> {
  const out: string[] = [];
  const report: string[] = [];
  for (const command of commands) {
    const result = await sandbox.exec(command);
    out.push(result.stdout.trim());
    report.push(
      `$ ${command}\nexit ${String(result.exitCode)}\nstdout: ${result.stdout}\nstderr: ${result.stderr}`,
    );
  }
  // A failure shows every command's exit code and output, not just the first value that was wrong.
  return { out, report: `What the sandbox printed:\n\n${report.join("\n\n")}` };
}

describe.skipIf(!hasBwrap)(
  "a real bwrap Codex sandbox with a stand-in codex and a dummy auth.json",
  () => {
    let dir: string;
    let repo: string;
    beforeEach(() => {
      ({ dir, repo } = setUpBwrapScratch());
    });
    afterEach(() => {
      restoreEnv();
      rmSync(dir, { recursive: true, force: true });
    });

    it("gives the sign-in folder writable, codex read-only, and blanks the four credentials", async () => {
      const folder = realpathSync(codexHome());
      const sandbox = await openSandbox(repo, "codex");
      try {
        const { out, report } = await execAll(sandbox, [
          `echo "[$CLAUDE_CODE_OAUTH_TOKEN][$ANTHROPIC_API_KEY][$CODEX_API_KEY][$OPENAI_API_KEY]"`,
          `echo "$CODEX_HOME"`,
          `cat "$CODEX_HOME/auth.json"`,
          `echo written > "$CODEX_HOME/probe" && cat "$CODEX_HOME/probe"`,
          `(echo x >> "$(command -v codex)") 2>/dev/null || echo write-refused`,
          `ls -A '${join(dir, "home")}' 2>&1`,
          `test -e '${join(dir, "developer")}' && echo visible || echo absent`,
        ]);
        expect({ out }, report).toEqual({
          out: ["[][][][]", folder, "dummy-auth", "written", "write-refused", "codex", "absent"],
        });
      } finally {
        await sandbox.close();
      }
    });

    it("keeps a renewal saved by replacing auth.json, and cleans everything else before the next run", async () => {
      const agent = buildAgent("implementer", CODEX_SETTINGS);
      const sandbox = await openSandbox(repo, "codex");
      try {
        await sandbox.run({ agent, prompt: "first", name: "first" });
        expect(readFileSync(codexAuthFile(), "utf8")).toBe("renewed-1");
        await sandbox.run({ agent, prompt: "second", name: "second" });
        const { out, report } = await execAll(sandbox, ['cat "$HOME/seen"']);
        const lines = (out.at(0) ?? "").split("\n");
        const args = lines.filter((line) => line.startsWith("args: "));
        expect(args, report).toHaveLength(2);
        for (const line of args)
          expect(line).toMatch(
            /^args: exec --json .*-m gpt-6\.2-sol -c model_reasoning_effort="medium"$/,
          );
        const files = "files: auth.json config.toml ";
        const config = `config: ${CODEX_CONFIG_TOML.replaceAll("\n", "|")}`;
        expect(
          lines.filter((line) => !line.startsWith("args: ")),
          report,
        ).toEqual([files, "auth: dummy-auth", config, files, "auth: renewed-1", config]);
      } finally {
        await sandbox.close();
      }
      expect(readFileSync(codexAuthFile(), "utf8")).toBe("renewed-2");
      expect(existsSync(join(dir, "developer", ".codex"))).toBe(false);
    });
  },
);

describe.skipIf(!hasBwrap)(
  "a real bwrap sandbox of another provider next to a Codex sign-in",
  () => {
    let dir: string;
    let repo: string;
    beforeEach(() => {
      ({ dir, repo } = setUpBwrapScratch());
    });
    afterEach(() => {
      restoreEnv();
      rmSync(dir, { recursive: true, force: true });
    });

    it("gives a Claude Code sandbox no Codex folder and no CODEX_HOME", async () => {
      const sandbox = await openSandbox(repo, "claude-code");
      try {
        const { out, report } = await execAll(sandbox, [
          `test -e '${codexHome()}' && echo mounted || echo absent`,
          `echo "[$CODEX_HOME]"`,
        ]);
        expect({ out }, report).toEqual({ out: ["absent", "[]"] });
      } finally {
        await sandbox.close();
      }
    });
  },
);
