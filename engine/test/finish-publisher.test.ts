import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ghPublisher } from "../src/publisher.ts";

const savedPath = process.env.PATH;
const dirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function installFakeGh(stdout: string): { bin: string; argsLog: string } {
  const bin = tempDir("isengard-fake-gh-");
  const argsLog = join(bin, "args.json");
  const script = `#!/usr/bin/env node
const fs = require("node:fs");
fs.writeFileSync(${JSON.stringify(argsLog)}, JSON.stringify(process.argv.slice(2)));
process.stdout.write(${JSON.stringify(stdout)});
`;
  writeFileSync(join(bin, "gh"), script);
  chmodSync(join(bin, "gh"), 0o755);
  process.env.PATH = `${bin}:${savedPath ?? ""}`;
  return { bin, argsLog };
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

afterEach(() => {
  process.env.PATH = savedPath;
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

describe("ghPublisher.findOpenPullRequest with base filter", () => {
  it("passes --base when base is given and omits it when absent", async () => {
    const { bin, argsLog } = installFakeGh(
      JSON.stringify([
        {
          number: 42,
          url: "https://github.com/org/repo/pull/42",
          headRefOid: "abc1234",
          baseRefName: "main",
          isDraft: false,
          statusCheckRollup: [],
        },
      ]),
    );

    const pr = await ghPublisher.findOpenPullRequest({
      cwd: bin,
      branch: "feature/csv",
      base: "main",
    });
    const withBase = JSON.parse(readFileSync(argsLog, "utf8")) as string[];
    const baseIdx = withBase.indexOf("--base");
    expect(baseIdx).toBeGreaterThan(-1);
    expect(withBase.at(baseIdx + 1)).toBe("main");
    expect(pr?.number).toBe(42);
    expect(pr?.base).toBe("main");

    await ghPublisher.findOpenPullRequest({ cwd: bin, branch: "feature/csv" });
    const withoutBase = JSON.parse(readFileSync(argsLog, "utf8")) as string[];
    expect(withoutBase).not.toContain("--base");
  });
});

describe("ghPublisher.openPullRequest with skipPush", () => {
  it("skips git push and calls gh pr create with the expected arguments", async () => {
    const repo = tempDir("isengard-skip-push-repo-");
    const remote = tempDir("isengard-skip-push-remote-");
    git(remote, "init", "--bare", "-q", "-b", "main");
    git(repo, "init", "-q", "-b", "main");
    git(repo, "config", "user.email", "t@example.com");
    git(repo, "config", "user.name", "Test");
    writeFileSync(join(repo, "file.txt"), "v1\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "init");
    git(repo, "remote", "add", "origin", remote);
    git(repo, "push", "-q", "-u", "origin", "main");
    git(repo, "checkout", "-q", "-b", "feature/csv");
    writeFileSync(join(repo, "file.txt"), "v2\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "pushed");
    git(repo, "push", "-q", "-u", "origin", "feature/csv");
    const pushedSha = git(remote, "rev-parse", "refs/heads/feature/csv");

    writeFileSync(join(repo, "file.txt"), "v3-local-only\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "local only");

    const { argsLog } = installFakeGh("https://github.com/org/repo/pull/99\n");
    const url = await ghPublisher.openPullRequest({
      cwd: repo,
      branch: "feature/csv",
      base: "main",
      title: "csv: Export as CSV",
      body: "Body text",
      skipPush: true,
    });

    expect(url).toBe("https://github.com/org/repo/pull/99");
    expect(git(remote, "rev-parse", "refs/heads/feature/csv")).toBe(pushedSha);
    const args = JSON.parse(readFileSync(argsLog, "utf8")) as string[];
    expect(args).toEqual([
      "pr",
      "create",
      "--base",
      "main",
      "--head",
      "feature/csv",
      "--title",
      "csv: Export as CSV",
      "--body",
      "Body text",
    ]);
  });
});
