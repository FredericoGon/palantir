import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentProvider } from "@ai-hero/sandcastle";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createReadySandbox } from "../src/adapters/ready-sandbox.ts";
import { buildSandbox } from "../src/agents.ts";
import type { Publisher } from "../src/publisher.ts";
import { run } from "../src/session.ts";

const hasBwrap = spawnSync("bwrap", ["--version"], { stdio: "ignore" }).status === 0;
const quiet = (): void => undefined;
const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

function fakePublisher(): Publisher {
  return {
    openPullRequest: () => Promise.resolve("https://example.test/pull/1"),
    findOpenPullRequest: () => Promise.resolve(null),
    mergePullRequest: () => Promise.resolve(),
    commentOnPullRequest: () => Promise.resolve(),
    markPullRequestReady: () => Promise.resolve(),
    readReviewComments: () =>
      Promise.resolve({ account: "dev", threads: [], reviews: [], comments: [] }),
    convertToDraft: () => Promise.resolve(),
    readPullRequestBody: () => Promise.resolve(""),
    updatePullRequestBody: () => Promise.resolve(),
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
    `sed -i 's/ready-for-agent/done/' .scratch/f/issues/01-a.md`,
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
