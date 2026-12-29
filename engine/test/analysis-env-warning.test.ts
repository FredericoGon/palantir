import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeCode, type AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveAnalysisEnv } from "../src/adapters/analysis-env.ts";
import { finish } from "../src/adapters/finish.ts";
import { fix } from "../src/adapters/fix.ts";
import { answer } from "../src/answer.ts";
import { loadConfig } from "../src/config.ts";
import { merge } from "../src/merge.ts";
import { ghPublisher, type PullRequestOpener } from "../src/publisher.ts";
import { run } from "../src/session.ts";
import { watch } from "../src/watch.ts";

const ENV_FILE = ".isengard/analysis.env";
const TOKEN_NAME = "TEST_ANALYZER_TOKEN";
const ENV_SECRET = "env-secret-value-alpha-91";
const FILE_SECRET = "file-secret-value-beta-47";
const TICKET_1 = ".scratch/f/issues/01-first.md";
const TICKET_2 = ".scratch/f/issues/02-second.md";
const ANALYSIS = { commands: ["true"], env: [TOKEN_NAME] };

let dir: string;
let remote: string;
let scratch: string;

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const quiet = (): void => undefined;

function writeConfig(config: Record<string, unknown>): void {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(join(dir, ".isengard/config.json"), `${JSON.stringify(config, null, 2)}\n`);
}

function writeEnvFile(contents: string): void {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(join(dir, ENV_FILE), contents);
}

function addTicket(path: string, title: string, status = "ready-for-agent"): void {
  mkdirSync(join(dir, ".scratch/f/issues"), { recursive: true });
  writeFileSync(join(dir, path), `# ${title}\n\n**Blocked by:** None\n\n**Status:** ${status}\n`);
}

function fakeAgent(shell: () => string): AgentProvider {
  const parser = claudeCode("sonnet");
  return {
    name: "fake",
    env: {},
    captureSessions: false,
    buildPrintCommand: () => ({ command: `sh -c '${shell().replaceAll("'", "'\\''")}'` }),
    parseStreamLine: (line) => parser.parseStreamLine(line),
  };
}

function fakePublisher(): PullRequestOpener {
  let count = 0;
  return {
    openPullRequest(request) {
      count += 1;
      git(request.cwd, "push", "-u", "origin", request.branch);
      return Promise.resolve(`https://example.test/pull/${String(count)}`);
    },
  };
}

function assertOverrideWarning(warnings: readonly string[], forbidden: readonly string[]): void {
  expect(warnings).toHaveLength(1);
  const message = warnings.at(0) ?? "";
  expect(message).toContain(TOKEN_NAME);
  expect(message).toMatch(/environment/i);
  expect(message).toMatch(/ignored?/i);
  expect(message).toContain(`env -u ${TOKEN_NAME} isengard ...`);
  expect(message).toMatch(/remove/i);
  expect(message).toContain(ENV_FILE);
  for (const secret of forbidden) {
    expect(message).not.toContain(secret);
    if (secret.length >= 6) {
      expect(message).not.toContain(secret.slice(0, 6));
      expect(message).not.toContain(secret.slice(-6));
    }
    if (secret.length > 0) {
      expect(message).not.toContain(String(secret.length));
    }
  }
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-analysis-env-warn-"));
  remote = mkdtempSync(join(tmpdir(), "isengard-analysis-env-warn-remote-"));
  scratch = mkdtempSync(join(tmpdir(), "isengard-analysis-env-warn-out-"));
  git(remote, "init", "--bare", "-b", "main");
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "t@example.test");
  git(dir, "config", "user.name", "Test");
  git(dir, "remote", "add", "origin", remote);
  writeFileSync(join(dir, ".gitignore"), `.sandcastle/\n/${ENV_FILE}\n`);
  mkdirSync(join(dir, ".scratch/f/issues"), { recursive: true });
  writeFileSync(join(dir, ".scratch/f/spec.md"), "# Spec\n");
  addTicket(TICKET_1, "First ticket");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
  git(dir, "push", "-q", "-u", "origin", "main");
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
  rmSync(remote, { recursive: true, force: true });
  rmSync(scratch, { recursive: true, force: true });
});

describe("analysis credential override warning", () => {
  it.each([
    {
      label: "a different value in .isengard/analysis.env",
      fileLine: `${TOKEN_NAME}=${FILE_SECRET}\n`,
      forbidden: [ENV_SECRET, FILE_SECRET],
    },
    {
      label: "an empty value in .isengard/analysis.env",
      fileLine: `${TOKEN_NAME}=\n`,
      forbidden: [ENV_SECRET],
    },
  ])("warns once without leaking values for $label", async ({ fileLine, forbidden }) => {
    writeConfig({ sandbox: "no-sandbox", analysis: ANALYSIS });
    writeEnvFile(fileLine);
    vi.stubEnv(TOKEN_NAME, ENV_SECRET);
    const warnings: string[] = [];

    await run({
      cwd: dir,
      dryRun: true,
      log: quiet,
      warn: (line) => {
        warnings.push(line);
      },
      providerRefusal: () => undefined,
    });

    assertOverrideWarning(warnings, forbidden);
    expect(resolveAnalysisEnv(dir, loadConfig(dir))).toEqual({ [TOKEN_NAME]: ENV_SECRET });
  });

  it("still refuses when neither place has a non-empty value and emits no warning", async () => {
    writeConfig({ sandbox: "no-sandbox", analysis: ANALYSIS });
    writeEnvFile(`${TOKEN_NAME}=\n`);
    vi.stubEnv(TOKEN_NAME, "");
    const warnings: string[] = [];

    await expect(
      run({
        cwd: dir,
        dryRun: true,
        log: quiet,
        warn: (line) => {
          warnings.push(line);
        },
      }),
    ).rejects.toThrow(/TEST_ANALYZER_TOKEN.*environment.*\.isengard\/analysis\.env/);
    expect(warnings).toEqual([]);
  });
});

describe("cases that emit no analysis credential warning", () => {
  it.each([
    {
      label: "only the environment has the name (no file)",
      withAnalysis: true,
      fileContents: undefined,
      envValue: ENV_SECRET,
      expected: { [TOKEN_NAME]: ENV_SECRET },
    },
    {
      label: "only the environment has the name (file lacks the name)",
      withAnalysis: true,
      fileContents: `OTHER_TOKEN=${FILE_SECRET}\n`,
      envValue: ENV_SECRET,
      expected: { [TOKEN_NAME]: ENV_SECRET },
    },
    {
      label: "only the file has the name (environment unset)",
      withAnalysis: true,
      fileContents: `${TOKEN_NAME}=${FILE_SECRET}\n`,
      envValue: undefined,
      expected: { [TOKEN_NAME]: FILE_SECRET },
    },
    {
      label: "only the file has the name (environment empty)",
      withAnalysis: true,
      fileContents: `${TOKEN_NAME}=${FILE_SECRET}\n`,
      envValue: "",
      expected: { [TOKEN_NAME]: FILE_SECRET },
    },
    {
      label: "both places have the same value",
      withAnalysis: true,
      fileContents: `${TOKEN_NAME}=${ENV_SECRET}\n`,
      envValue: ENV_SECRET,
      expected: { [TOKEN_NAME]: ENV_SECRET },
    },
    {
      label: "analysis is not set",
      withAnalysis: false,
      fileContents: `${TOKEN_NAME}=${FILE_SECRET}\n`,
      envValue: ENV_SECRET,
      expected: {},
    },
  ])("does not warn when $label", async ({ withAnalysis, fileContents, envValue, expected }) => {
    writeConfig({ sandbox: "no-sandbox", ...(withAnalysis ? { analysis: ANALYSIS } : {}) });
    if (fileContents !== undefined) writeEnvFile(fileContents);
    vi.stubEnv(TOKEN_NAME, envValue);
    const warnings: string[] = [];

    await run({
      cwd: dir,
      dryRun: true,
      log: quiet,
      warn: (line) => {
        warnings.push(line);
      },
      providerRefusal: () => undefined,
    });

    expect(warnings).toEqual([]);
    expect(resolveAnalysisEnv(dir, loadConfig(dir))).toEqual(expected);
  });

  it("does not warn for an unlisted variable that differs between environment and file", async () => {
    writeConfig({ sandbox: "no-sandbox", analysis: ANALYSIS });
    writeEnvFile(`${TOKEN_NAME}=${ENV_SECRET}\nUNLISTED_TOKEN=${FILE_SECRET}\n`);
    vi.stubEnv(TOKEN_NAME, ENV_SECRET);
    vi.stubEnv("UNLISTED_TOKEN", "other-env-secret");
    const warnings: string[] = [];

    await run({
      cwd: dir,
      dryRun: true,
      log: quiet,
      warn: (line) => {
        warnings.push(line);
      },
      providerRefusal: () => undefined,
    });

    expect(warnings).toEqual([]);
  });
});

function writeTwoAttemptAnalysisScript(logPath: string): string {
  mkdirSync(join(dir, "scripts"), { recursive: true });
  const script = [
    "#!/bin/sh",
    `printf '%s\\n' "$${TOKEN_NAME}" >> '${logPath}'`,
    `count=$(wc -l < '${logPath}' | tr -d ' ')`,
    'if [ "$count" -eq 1 ]; then',
    '  echo "needs fix-up"',
    "  exit 1",
    "fi",
    "exit 0",
  ].join("\n");
  writeFileSync(join(dir, "scripts/analyze.sh"), `${script}\n`);
  git(dir, "add", "scripts/analyze.sh");
  git(dir, "commit", "-qm", "add analysis script");
  git(dir, "push", "-q", "origin", "main");
  return "sh ./scripts/analyze.sh";
}

function writeRecordingAnalysisScript(logPath: string): string {
  mkdirSync(join(dir, "scripts"), { recursive: true });
  const script = ["#!/bin/sh", `printf '%s\\n' "$${TOKEN_NAME}" >> '${logPath}'`, "exit 0"].join(
    "\n",
  );
  writeFileSync(join(dir, "scripts/analyze.sh"), `${script}\n`);
  git(dir, "add", "scripts/analyze.sh");
  git(dir, "commit", "-qm", "add recording analysis script");
  git(dir, "push", "-q", "origin", "main");
  return "sh ./scripts/analyze.sh";
}

describe("warns once per command across repeated analysis runs", () => {
  it("warns once when one run command executes analysis twice", async () => {
    const analysisLog = join(scratch, "analysis-runs.log");
    const cmd = writeTwoAttemptAnalysisScript(analysisLog);
    writeConfig({
      sandbox: "no-sandbox",
      pipeline: ["implementer"],
      retro: false,
      analysis: { commands: [cmd], env: [TOKEN_NAME] },
    });
    writeEnvFile(`${TOKEN_NAME}=${FILE_SECRET}\n`);
    vi.stubEnv(TOKEN_NAME, ENV_SECRET);

    const shells = [
      `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** done/' ${TICKET_1} && git add -A && git commit -qm "work"`,
      'printf "fixed\\n" > fix.txt && git add fix.txt && git commit -qm "fix analysis"',
    ];
    const warnings: string[] = [];
    const result = await run({
      cwd: dir,
      dryRun: false,
      log: quiet,
      warn: (line) => {
        warnings.push(line);
      },
      agent: () => fakeAgent(() => shells.shift() ?? "true"),
      sandbox: noSandbox(),
      publisher: fakePublisher(),
      providerRefusal: () => undefined,
    });

    expect(result.results.at(0)?.outcome).toBe("done");
    expect(readFileSync(analysisLog, "utf8").trim().split("\n")).toEqual([ENV_SECRET, ENV_SECRET]);
    assertOverrideWarning(warnings, [ENV_SECRET, FILE_SECRET]);
  });

  it("warns once when isengard watch starts, not for every ticket or check", async () => {
    const analysisLog = join(scratch, "watch-analysis.log");
    const cmd = writeRecordingAnalysisScript(analysisLog);
    addTicket(TICKET_2, "Second ticket");
    git(dir, "add", TICKET_2);
    git(dir, "commit", "-qm", "second ticket");
    git(dir, "push", "-q", "origin", "main");
    writeConfig({
      sandbox: "no-sandbox",
      pipeline: ["implementer"],
      retro: false,
      analysis: { commands: [cmd], env: [TOKEN_NAME] },
    });
    writeEnvFile(`${TOKEN_NAME}=${FILE_SECRET}\n`);
    vi.stubEnv(TOKEN_NAME, ENV_SECRET);

    const shells = [
      `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** done/' ${TICKET_1} && git add -A && git commit -qm "first"`,
      `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** done/' ${TICKET_2} && git add -A && git commit -qm "second"`,
    ];
    const warnings: string[] = [];
    await watch({
      cwd: dir,
      maxChecks: 2,
      sleep: () => Promise.resolve(),
      log: quiet,
      warn: (line) => {
        warnings.push(line);
      },
      agent: () => fakeAgent(() => shells.shift() ?? "true"),
      sandbox: noSandbox(),
      publisher: fakePublisher(),
      providerRefusal: () => undefined,
    });

    expect(readFileSync(analysisLog, "utf8").trim().split("\n")).toEqual([ENV_SECRET, ENV_SECRET]);
    assertOverrideWarning(warnings, [ENV_SECRET, FILE_SECRET]);
  });
});

describe("preflight override warning in other commands", () => {
  it.each(["answer", "fix", "merge", "finish"] as const)(
    "warns in preflight for %s before failing on later command checks",
    async (command) => {
      writeConfig({ sandbox: "no-sandbox", analysis: ANALYSIS });
      writeEnvFile(`${TOKEN_NAME}=${FILE_SECRET}\n`);
      vi.stubEnv(TOKEN_NAME, ENV_SECRET);
      const warnings: string[] = [];
      const common = {
        cwd: dir,
        ticket: "f/01",
        log: quiet,
        warn: (line: string) => {
          warnings.push(line);
        },
        publisher: { ...ghPublisher, findOpenPullRequest: () => Promise.resolve(null) },
      };
      const runCommand = {
        answer: () => answer({ ...common, text: "reply" }),
        fix: () => fix(common),
        merge: () => merge(common),
        finish: () => finish(common),
      };

      await expect(runCommand[command]()).rejects.toThrow();
      assertOverrideWarning(warnings, [ENV_SECRET, FILE_SECRET]);
    },
  );

  it("warns once when answer resumes a ticket and runs analysis", async () => {
    const analysisLog = join(scratch, "answer-analysis.log");
    const cmd = writeRecordingAnalysisScript(analysisLog);
    writeConfig({
      sandbox: "no-sandbox",
      pipeline: ["implementer"],
      retro: false,
      analysis: { commands: [cmd], env: [TOKEN_NAME] },
    });
    writeEnvFile(`${TOKEN_NAME}=${FILE_SECRET}\n`);
    vi.stubEnv(TOKEN_NAME, ENV_SECRET);

    const askScript = [
      `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** needs-info/' ${TICKET_1}`,
      `printf '\\n## Questions\\n\\n### Question 1\\n\\n- **What:** Continue?\\n' >> ${TICKET_1}`,
      'git add -A && git commit -qm "ask"',
    ].join(" && ");
    await run({
      cwd: dir,
      dryRun: false,
      log: quiet,
      warn: quiet,
      agent: () => fakeAgent(() => askScript),
      sandbox: noSandbox(),
      publisher: fakePublisher(),
      providerRefusal: () => undefined,
    });

    const warnings: string[] = [];
    const doneScript = `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** done/' ${TICKET_1} && git add -A && git commit -qm "done"`;
    const answered = await answer({
      cwd: dir,
      ticket: "f/01",
      text: "Yes, continue.",
      log: quiet,
      warn: (line) => {
        warnings.push(line);
      },
      agent: () => fakeAgent(() => doneScript),
      sandbox: noSandbox(),
      publisher: fakePublisher(),
      providerRefusal: () => undefined,
    });

    expect(answered.resumed).toBe(true);
    expect(readFileSync(analysisLog, "utf8").trim().split("\n")).toEqual([ENV_SECRET]);
    assertOverrideWarning(warnings, [ENV_SECRET, FILE_SECRET]);
  });
});
