import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeCode, type AgentProvider } from "@ai-hero/sandcastle";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fix } from "../src/adapters/fix.ts";
import { createReadySandbox } from "../src/adapters/ready-sandbox.ts";
import { buildSandbox } from "../src/agents.ts";
import { merge } from "../src/merge.ts";
import type { OpenPullRequest, Publisher } from "../src/publisher.ts";
import { run } from "../src/session.ts";
import { declareClaudeToken } from "./claude-token-fixture.ts";

const hasBwrap = spawnSync("bwrap", ["--version"], { stdio: "ignore" }).status === 0;
const quiet = (): void => undefined;
const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

function fakePublisher(pr: OpenPullRequest | null = null): Publisher {
  return {
    openPullRequest: () => Promise.resolve("https://example.test/pull/1"),
    findOpenPullRequest: ({ cwd, branch }) =>
      Promise.resolve(
        pr === null ? null : { ...pr, head: git(cwd, "rev-parse", `origin/${branch}`) },
      ),
    mergePullRequest: () => Promise.resolve(),
    commentOnPullRequest: () => Promise.resolve("https://example.test/pull/7#issuecomment-1"),
    markPullRequestReady: () => Promise.resolve(),
    readReviewComments: () =>
      Promise.resolve({ account: "dev", threads: [], reviews: [], comments: [] }),
    convertToDraft: () => Promise.resolve(),
    readPullRequestBody: () => Promise.resolve(""),
    updatePullRequestBody: () => Promise.resolve(),
    readEarlierChecks: () => Promise.resolve([]),
    readVisibility: () => Promise.resolve("public"),
  };
}

function initTwoRepos(root: string): {
  repo: string;
  glossary: string;
  neighbour: string;
} {
  const repo = join(root, "project");
  const otherRepo = join(root, "reference-repo");
  mkdirSync(repo, { recursive: true });
  mkdirSync(otherRepo, { recursive: true });

  git(repo, "init", "-b", "main");
  declareClaudeToken(repo);
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "Test");
  writeFileSync(join(repo, "README.md"), "project\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-m", "init");

  git(otherRepo, "init", "-b", "main");
  git(otherRepo, "config", "user.email", "t@example.com");
  git(otherRepo, "config", "user.name", "Test");
  const glossary = join(otherRepo, "glossary.md");
  const neighbour = join(otherRepo, "secret.md");
  writeFileSync(glossary, "committed-term\n");
  writeFileSync(neighbour, "must-not-be-visible\n");
  git(otherRepo, "add", "-A");
  git(otherRepo, "commit", "-m", "init other");
  return { repo, glossary, neighbour };
}

function setUpRunProject(repo: string): void {
  mkdirSync(join(repo, ".isengard"), { recursive: true });
  mkdirSync(join(repo, ".scratch/f/issues"), { recursive: true });
  writeFileSync(
    join(repo, ".isengard/config.json"),
    JSON.stringify({
      sandbox: "bwrap",
      pipeline: ["implementer"],
      retro: false,
      glossary: "../reference-repo/glossary.md",
    }),
  );
  writeFileSync(join(repo, ".scratch/f/spec.md"), "# Spec\n\n**Status:** planned\n");
  writeFileSync(
    join(repo, ".scratch/f/issues/01-a.md"),
    "# 01: A\n\n**Blocked by:** None\n\n**Status:** ready-for-agent\n",
  );
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "setup");
}

function probeAgent(real: string, realNeighbour: string): AgentProvider {
  const command = [
    `cat '${real}' > seen.txt`,
    `((echo nope >> '${real}') 2>/dev/null && echo writable || echo ro) >> seen.txt`,
    `(test -e '${realNeighbour}' && echo visible || echo hidden) >> seen.txt`,
    `perl -pi -e 's/ready-for-agent/done/' .scratch/f/issues/01-a.md`,
    `git add seen.txt .scratch/f/issues/01-a.md && git commit -qm done`,
  ].join(" && ");
  return {
    name: "claude-code",
    env: {},
    captureSessions: false,
    buildPrintCommand: () => ({ command }),
    parseStreamLine: () => [],
  };
}

describe.skipIf(!hasBwrap)("shared glossary in a real bwrap sandbox", () => {
  let root: string;
  let repo: string;
  let glossary: string;
  let neighbour: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "isengard-glossary-bwrap-"));
    process.env.ISENGARD_HOME = join(root, "home");
    ({ repo, glossary, neighbour } = initTwoRepos(root));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("reads the live uncommitted glossary read-only and hides neighbouring files", async () => {
    writeFileSync(glossary, "committed-term\nuncommitted-edit\n");
    const real = realpathSync(glossary);
    const realNeighbour = realpathSync(neighbour);

    const sandbox = await createReadySandbox(
      {
        branch: "sandcastle/t/01",
        baseBranch: "main",
        sandbox: await buildSandbox("bwrap", "claude-code", glossary),
        cwd: repo,
      },
      [],
    );
    try {
      const read = await sandbox.exec(`cat '${real}'`);
      const write = await sandbox.exec(`(echo tamper >> '${real}') 2>&1 || echo write-refused`);
      const remove = await sandbox.exec(`(rm -f '${real}') 2>&1; test -e '${real}' && echo kept`);
      const seenNeighbour = await sandbox.exec(
        `test -e '${realNeighbour}' && echo visible || echo hidden`,
      );
      expect({
        readCode: read.exitCode,
        content: read.stdout.trim(),
        writeRefused: write.stdout.includes("write-refused"),
        stillThere: remove.stdout.includes("kept"),
        neighbour: seenNeighbour.stdout.trim(),
      }).toEqual({
        readCode: 0,
        content: "committed-term\nuncommitted-edit",
        writeRefused: true,
        stillThere: true,
        neighbour: "hidden",
      });
    } finally {
      await sandbox.close();
    }
  });

  it("mounts a relative glossary into a run's bwrap worktree read-only", async () => {
    writeFileSync(glossary, "committed-term\nedit-before-run\n");
    const real = realpathSync(glossary);
    const realNeighbour = realpathSync(neighbour);
    setUpRunProject(repo);
    const res = await run({
      cwd: repo,
      dryRun: false,
      log: quiet,
      warn: quiet,
      publisher: fakePublisher(),
      agent: () => probeAgent(real, realNeighbour),
    });
    expect(res.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(git(repo, "show", "sandcastle/f/01-a:seen.txt")).toBe(
      "committed-term\nedit-before-run\nro\nhidden",
    );
  });
});

function setUpRemoteBranch(root: string, repo: string): OpenPullRequest {
  const remote = join(root, "remote");
  mkdirSync(remote, { recursive: true });
  git(remote, "init", "-q", "--bare", "-b", "main");
  git(repo, "remote", "add", "origin", remote);
  setUpRunProject(repo);
  git(repo, "push", "-q", "-u", "origin", "main");
  git(repo, "checkout", "-q", "-b", "sandcastle/f/01-a");
  writeFileSync(
    join(repo, ".scratch/f/issues/01-a.md"),
    "# 01: A\n\n**Blocked by:** None\n\n**Status:** done\n",
  );
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "done");
  git(repo, "push", "-q", "origin", "sandcastle/f/01-a");
  const head = git(repo, "rev-parse", "HEAD");
  git(repo, "checkout", "-q", "main");
  git(repo, "branch", "-q", "-D", "sandcastle/f/01-a");
  writeFileSync(join(repo, "base.txt"), "base\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "advance main");
  git(repo, "push", "-q", "origin", "main");
  return { number: 7, url: "https://example.test/pull/7", head, draft: false, checks: [] };
}

function probeScript(real: string, realNeighbour: string): string {
  return [
    `cat '${real}' > seen.txt`,
    `((echo nope >> '${real}') 2>/dev/null && echo writable || echo ro) >> seen.txt`,
    `(test -e '${realNeighbour}' && echo visible || echo hidden) >> seen.txt`,
  ].join(" && ");
}

function fixerProbeAgent(real: string, realNeighbour: string): AgentProvider {
  const reply = `<fix-report>{"N":{"result":"changed","explanation":"Checked glossary."}}</fix-report>`;
  const assistant = JSON.stringify({
    type: "assistant",
    message: { role: "assistant", type: "message", content: [{ type: "text", text: reply }] },
    parent_tool_use_id: null,
  });
  const result = JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    result: reply,
  });
  const command = `${probeScript(real, realNeighbour)} && git add seen.txt && git commit -qm fix && printf '%s\\n%s\\n' '${assistant}' '${result}'`;
  return {
    ...claudeCode("sonnet"),
    name: "claude-code",
    env: {},
    captureSessions: false,
    buildPrintCommand: () => ({ command }),
  };
}

describe.skipIf(!hasBwrap)("shared glossary in merger and fixer bwrap sandboxes", () => {
  let root: string;
  let repo: string;
  let glossary: string;
  let neighbour: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "isengard-glossary-bwrap-mf-"));
    process.env.ISENGARD_HOME = join(root, "home");
    ({ repo, glossary, neighbour } = initTwoRepos(root));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("mounts the glossary read-only into the merger's bwrap sandbox", async () => {
    writeFileSync(glossary, "committed-term\nmerger-edit\n");
    const real = realpathSync(glossary);
    const realNeighbour = realpathSync(neighbour);
    const pr = setUpRemoteBranch(root, repo);
    const command = `git merge --no-edit origin/main && ${probeScript(real, realNeighbour)} && git add seen.txt && git commit -qm probe`;
    const res = await merge({
      cwd: repo,
      ticket: "f/01",
      log: quiet,
      warn: quiet,
      publisher: fakePublisher(pr),
      agent: () => ({
        name: "claude-code",
        env: {},
        captureSessions: false,
        buildPrintCommand: () => ({ command }),
        parseStreamLine: () => [],
      }),
    });
    expect(res.outcome).toBe("look-again");
    expect(git(repo, "show", "origin/sandcastle/f/01-a:seen.txt")).toBe(
      "committed-term\nmerger-edit\nro\nhidden",
    );
  });

  it("mounts the glossary read-only into the fixer's bwrap sandbox", async () => {
    writeFileSync(glossary, "committed-term\nfixer-edit\n");
    const real = realpathSync(glossary);
    const realNeighbour = realpathSync(neighbour);
    const pr = setUpRemoteBranch(root, repo);
    const res = await fix({
      cwd: repo,
      ticket: "f/01",
      note: "Check glossary",
      log: quiet,
      warn: quiet,
      publisher: fakePublisher(pr),
      agent: () => fixerProbeAgent(real, realNeighbour),
    });
    expect(res.outcome).toBe("fixed");
    expect(git(repo, "show", "origin/sandcastle/f/01-a:seen.txt")).toBe(
      "committed-term\nfixer-edit\nro\nhidden",
    );
  });
});
