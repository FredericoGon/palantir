import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createReadySandbox } from "../src/adapters/ready-sandbox.ts";

let dir: string;
let out: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: join(dir, "repo") });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-ready-"));
  out = join(dir, "out");
  execFileSync("git", ["init", "-q", "-b", "main", join(dir, "repo")]);
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "Test");
  writeFileSync(join(dir, "repo", "README.md"), "x\n");
  git("add", "-A");
  git("commit", "-qm", "init");
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function open(commands: readonly string[]): Promise<void> {
  const sandbox = await createReadySandbox(
    { branch: "t/01", baseBranch: "main", sandbox: noSandbox(), cwd: join(dir, "repo") },
    commands,
  );
  await sandbox.close();
}

async function failureOf(commands: readonly string[]): Promise<string> {
  try {
    await open(commands);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("The sandbox opened although a command should have failed.");
}

describe("the commands run when a sandbox is ready", () => {
  it("start only after the one before has finished", async () => {
    await open([`sleep 0.5; echo installed > '${out}'`, `cat '${out}' > '${out}.build'`]);
    expect(readFileSync(`${out}.build`, "utf8")).toBe("installed\n");
  });

  it("stop at the first failure, which names only that command and its own output", async () => {
    const message = await failureOf([
      `echo warning-of-first >&2`,
      `sleep 0.3; echo boom >&2; exit 42`,
      `touch '${out}'`,
    ]);
    expect(message).toBe("Command failed (exit 42): sleep 0.3; echo boom >&2; exit 42\nboom\n");
    expect(existsSync(out)).toBe(false);
  });

  it("cannot affect the next one through cd, exit, variables, quotes, comments or several lines", async () => {
    await open([
      "cd / && LEAK=1 && export LEAK # it's a comment",
      "exit 0",
      `cat > '${out}' <<'END'\nit's "quoted" $HOME\nEND`,
      `echo "[$LEAK]" >> '${out}'; test -f README.md && echo in-repo >> '${out}'`,
    ]);
    expect(readFileSync(out, "utf8")).toBe(`it's "quoted" $HOME\n[]\nin-repo\n`);
  });

  it("report a syntax error as the failure of the command that has it", async () => {
    const message = await failureOf([`touch '${out}'`, "echo 'unclosed", "true"]);
    expect(message).toMatch(/^Command failed \(exit \d+\): echo 'unclosed\n/);
    expect(existsSync(out)).toBe(true);
  });

  it("may be none at all", async () => {
    await expect(open([])).resolves.toBeUndefined();
  });
});
