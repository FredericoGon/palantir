import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBindMountSandboxProvider } from "@ai-hero/sandcastle";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runAnalysis, type AnalysisParams } from "../src/adapters/analysis.ts";
import { closeDiscarding, openCheckSandbox } from "../src/adapters/check-sandbox.ts";
import { buildSandbox } from "../src/agents.ts";
import { git } from "../src/git.ts";
import { timeLimit } from "./time-limit.ts";

const value = "dummy-analysis-credential";
let dir: string;
let repo: string;
let report: string;
let commit: string;
const script = `
printf '%s\\n' "$ISENGARD_BRANCH" "$ISENGARD_BASE" "$ISENGARD_COMMIT" \\
  "$(git rev-parse HEAD)" "$ANALYZER_TOKEN" > "$1"
test -f setup && test -f copied && test ! -e local && test ! -e newer || exit 99
touch discarded
printf '%s' "$ANALYZER_TOKEN"
if [ "$2" = 8 ]; then
  printf '%11998s' '' | tr ' ' x
fi
printf '\\n'
exit "$2"
`;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-analysis-"));
  repo = join(dir, "repo");
  report = join(dir, "report");
  git(dir, "init", "-q", "-b", "main", repo);
  git(repo, "config", "user.email", "test@example.com");
  git(repo, "config", "user.name", "Test");
  writeFileSync(join(repo, "analyze.sh"), script);
  git(repo, "add", "analyze.sh");
  git(repo, "commit", "-qm", "First");
  commit = git(repo, "rev-parse", "HEAD");
  writeFileSync(join(repo, "newer"), "");
  git(repo, "add", "newer");
  git(repo, "commit", "-qm", "Later");
  writeFileSync(join(repo, "local"), "");
  writeFileSync(join(repo, "copied"), "");
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

function params(exitCode: number): AnalysisParams {
  return {
    cwd: repo,
    config: {
      sandbox: "no-sandbox",
      setup: ["touch setup"],
      copyToWorktree: ["copied"],
      analysis: {
        commands: [`sh ./analyze.sh '${report}' ${String(exitCode)}`, `touch '${report}.next'`],
        env: ["ANALYZER_TOKEN"],
        unreachableExitCode: 75,
      },
    },
    commit,
    branch: "feature/ticket",
    baseBranch: "feature/base",
  };
}

function expectClean(): void {
  expect(git(repo, "branch", "--format=%(refname:short)")).toBe("main");
  expect(git(repo, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
  expect(existsSync(join(repo, "local"))).toBe(true);
  expect(existsSync(join(repo, "discarded"))).toBe(false);
}

it.each([
  [0, "passed"],
  [8, "refused"],
  [75, "not-analyzed"],
  [126, "not-analyzed"],
  [127, "not-analyzed"],
])("classifies exit %i and cleans up the exact-commit sandbox", async (exitCode, outcome) => {
  vi.stubEnv("ANALYZER_TOKEN", value);
  const lines: string[] = [];
  const result = await runAnalysis({ ...params(exitCode), onLine: (line) => lines.push(line) });
  expect(result.outcome).toBe(outcome);
  expect(result.commands.at(0)?.exitCode).toBe(exitCode);
  expect(readFileSync(report, "utf8").trim().split("\n")).toEqual([
    "feature/ticket",
    "feature/base",
    commit,
    commit,
    value,
  ]);
  expect(existsSync(`${report}.next`)).toBe(exitCode === 0);
  expect(lines.at(0)).toMatch(/^\*\*\*/);
  expect(JSON.stringify(result)).not.toContain(value);
  expect(lines.join("\n")).not.toContain(value);
  if (exitCode === 8) {
    expect(result.commands.at(0)?.output).toMatch(/^\*{1,3}x+$/);
    expect(result.commands.at(0)?.output).toHaveLength(12000);
  }
  expectClean();
});

it("reports a redacted setup failure and removes its dirty worktree", async () => {
  vi.stubEnv("ANALYZER_TOKEN", value);
  const input = params(0);
  const result = await runAnalysis({
    ...input,
    config: { ...input.config, setup: ['touch dirty; printf "%s" "$ANALYZER_TOKEN" >&2; exit 4'] },
  });
  expect(result).toMatchObject({ outcome: "not-analyzed", commands: [] });
  expect(JSON.stringify(result)).toContain("***");
  expect(JSON.stringify(result)).not.toContain(value);
  expect(existsSync(report)).toBe(false);
  expectClean();
});

it.each(["analyze.sh", " leading-space"])("refuses to overwrite tracked %j", async (path) => {
  vi.stubEnv("ANALYZER_TOKEN", value);
  const input = params(0);
  writeFileSync(join(repo, path), "committed\n");
  git(repo, "add", "--", path);
  git(repo, "commit", "-qm", "Track the copied path");
  writeFileSync(join(repo, path), "changed\n");
  const result = await runAnalysis({
    ...input,
    commit: git(repo, "rev-parse", "HEAD"),
    config: { ...input.config, copyToWorktree: [path] },
  });
  expect(result).toMatchObject({ outcome: "not-analyzed", commands: [] });
  expect(existsSync(report)).toBe(false);
  expectClean();
});

function commandRun(commands: string[], options: Partial<AnalysisParams> = {}) {
  const input = params(0);
  return runAnalysis({
    ...input,
    ...options,
    config: { ...input.config, analysis: { ...input.config.analysis, commands } },
  });
}

it("redacts a credential whose final carriage return is stripped from the stream", async () => {
  vi.stubEnv("ANALYZER_TOKEN", `${value}\r`);
  const streamed = vi.fn<(line: string) => void>();
  const result = await commandRun(['printf "%s\\n" "$ANALYZER_TOKEN"; exit 8'], {
    onLine: streamed,
  });
  expect(result.commands.at(0)?.output).toBe("***");
  expect(streamed).toHaveBeenCalledExactlyOnceWith("***");
  expectClean();
});

it("times out with redacted stderr and stops before the next command", async () => {
  vi.stubEnv("ANALYZER_TOKEN", value);
  const streamed = vi.fn<(line: string) => void>();
  const result = await commandRun(
    ['printf "%s\\n" "$ANALYZER_TOKEN" >&2; sleep 30', `touch '${report}'`],
    { timeoutMs: 300, onLine: streamed },
  );
  expect(result.outcome).toBe("not-analyzed");
  expect(result.commands).toHaveLength(1);
  expect(result.commands.at(0)?.output).toMatch(/^\*\*\*\nCommand timed out/);
  expect(streamed).toHaveBeenCalledExactlyOnceWith("***");
  expect(existsSync(report)).toBe(false);
  expectClean();
});

it("propagates cancellation during a command after redacting the reason", async () => {
  vi.stubEnv("ANALYZER_TOKEN", value);
  const controller = new AbortController();
  await expect(
    commandRun(["echo started; touch dirty; sleep 30"], {
      signal: controller.signal,
      onLine: () => {
        controller.abort(new Error(`Stopped ${value}`));
      },
    }),
  ).rejects.toThrow("Stopped ***");
  expectClean();
});

it("cancels setup in progress and removes the worktree even after setup detached HEAD", async () => {
  vi.stubEnv("ANALYZER_TOKEN", value);
  const input = params(0);
  const controller = new AbortController();
  const running = runAnalysis({
    ...input,
    signal: controller.signal,
    config: {
      ...input.config,
      setup: [`git checkout --detach -q; touch dirty '${report}.setup'; sleep 30`],
    },
  });
  const stopped = expect(running).rejects.toThrow("Stopped in setup");
  try {
    await vi.waitFor(
      () => {
        expect(existsSync(`${report}.setup`)).toBe(true);
      },
      { timeout: timeLimit(10_000) },
    );
  } finally {
    controller.abort(new Error("Stopped in setup"));
    await stopped;
  }
  expect(existsSync(report)).toBe(false);
  expectClean();
});

it("redacts captured stderr and cleanup errors from a provider", async () => {
  vi.stubEnv("ANALYZER_TOKEN", value);
  const warn = vi.fn<(line: string) => void>();
  const sandbox = createBindMountSandboxProvider({
    name: "test",
    create: ({ worktreePath }) =>
      Promise.resolve({
        worktreePath,
        exec: (command) =>
          Promise.resolve(
            command.includes("analyze")
              ? { stdout: value, stderr: `stderr ${value}`, exitCode: 1 }
              : { stdout: "", stderr: "", exitCode: 0 },
          ),
        close: () => Promise.reject(new Error(`Cannot close ${value}`)),
        copyFileIn: () => Promise.resolve(),
        copyFileOut: () => Promise.resolve(),
      }),
  });
  const result = await commandRun(["analyze"], { sandbox, warn });
  expect(result.outcome).toBe("refused");
  expect(result.commands.at(0)?.output).toBe("***\nstderr ***");
  expect(warn.mock.calls.flat().join("\n")).toContain("Cannot close ***");
  expect(warn.mock.calls.flat().join("\n")).not.toContain(value);
  expectClean();
});

it("clears inherited Analysis inputs from ordinary host sandbox commands", async () => {
  vi.stubEnv("ANALYZER_TOKEN", value);
  vi.stubEnv("ISENGARD_COMMIT", value);
  vi.stubEnv("UNRELATED", "available");
  const input = params(0);
  const agent = await buildSandbox("no-sandbox", undefined, undefined, undefined, undefined, [
    "ANALYZER_TOKEN",
  ]);
  for (const sandbox of [agent, undefined]) {
    git(repo, "branch", "ordinary", commit);
    const ready = await openCheckSandbox({ ...input, sandbox }, "ordinary");
    try {
      const { stdout } = await ready.exec(
        'printf "[%s][%s][%s]" "$ANALYZER_TOKEN" "$ISENGARD_COMMIT" "$UNRELATED"',
      );
      expect(stdout).toBe("[][][available]");
    } finally {
      await closeDiscarding(ready, console.warn);
      git(repo, "branch", "-D", "ordinary");
    }
  }
  expectClean();
});
