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

function installFakeGh(
  stdout: string,
  options: { stderr?: string; exitCode?: number } = {},
): { bin: string; argsLog: string } {
  const bin = tempDir("isengard-fake-gh-");
  const argsLog = join(bin, "args.json");
  const stderr = options.stderr ?? "";
  const exitCode = options.exitCode ?? 0;
  const script = `#!/usr/bin/env node
const fs = require("node:fs");
fs.writeFileSync(${JSON.stringify(argsLog)}, JSON.stringify(process.argv.slice(2)));
if (${JSON.stringify(stdout)}) process.stdout.write(${JSON.stringify(stdout)});
if (${JSON.stringify(stderr)}) process.stderr.write(${JSON.stringify(stderr)});
process.exit(${String(exitCode)});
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

it("cancels the gh process when a pull request lookup is interrupted", async () => {
  const { bin } = installFakeGh("[]");
  const controller = new AbortController();
  const lookup = ghPublisher.findOpenPullRequest({
    cwd: bin,
    branch: "feature/csv",
    signal: controller.signal,
  });
  controller.abort();
  await expect(lookup).rejects.toThrow(/aborted/i);
});

it("keeps the workflow name of jobs reported by gh", async () => {
  const { bin } = installFakeGh(
    JSON.stringify([
      {
        number: 42,
        url: "https://github.com/org/repo/pull/42",
        headRefOid: "abc1234",
        baseRefName: "main",
        isDraft: false,
        statusCheckRollup: [
          {
            __typename: "CheckRun",
            name: "build",
            workflowName: "Tests",
            status: "COMPLETED",
            conclusion: "SUCCESS",
          },
          { __typename: "StatusContext", context: "build", state: "PENDING" },
        ],
      },
    ]),
  );
  const pr = await ghPublisher.findOpenPullRequest({ cwd: bin, branch: "feature/csv" });
  expect(pr?.checks).toEqual([
    { name: "build", workflow: "Tests", state: "passed" },
    { name: "build", state: "pending" },
  ]);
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
    const pushedSha = git(remote, "--git-dir", remote, "rev-parse", "refs/heads/feature/csv");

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
    expect(git(remote, "--git-dir", remote, "rev-parse", "refs/heads/feature/csv")).toBe(pushedSha);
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

describe("ghPublisher.readPullRequestBody", () => {
  it("calls gh pr view --json body and returns the pull request text", async () => {
    const { bin, argsLog } = installFakeGh(JSON.stringify({ body: "Intro\n\nBody text" }));

    const body = await ghPublisher.readPullRequestBody({ cwd: bin, number: 42 });

    expect(body).toBe("Intro\n\nBody text");
    const args = JSON.parse(readFileSync(argsLog, "utf8")) as string[];
    expect(args).toEqual(["pr", "view", "42", "--json", "body"]);
  });

  it("returns an empty string when gh reports a null or empty body", async () => {
    const empty = installFakeGh(JSON.stringify({ body: "" }));
    expect(await ghPublisher.readPullRequestBody({ cwd: empty.bin, number: 42 })).toBe("");

    const nullable = installFakeGh(JSON.stringify({ body: null }));
    expect(await ghPublisher.readPullRequestBody({ cwd: nullable.bin, number: 42 })).toBe("");
  });

  it("rejects when gh pr view returns an unexpected payload instead of treating it as empty", async () => {
    for (const payload of ["{}", "null", JSON.stringify({ body: 123 })]) {
      const { bin } = installFakeGh(payload);
      await expect(ghPublisher.readPullRequestBody({ cwd: bin, number: 42 })).rejects.toThrow(
        /unexpected pull request body/i,
      );
    }
  });

  it("rejects with gh's stderr when gh pr view fails", async () => {
    const { bin } = installFakeGh("", { stderr: "pull request not found\n", exitCode: 1 });
    await expect(ghPublisher.readPullRequestBody({ cwd: bin, number: 99 })).rejects.toThrow(
      /pull request not found/,
    );
  });
});

describe("ghPublisher.updatePullRequestBody", () => {
  it("calls gh pr edit --body without touching title or draft state", async () => {
    const { bin, argsLog } = installFakeGh("https://github.com/org/repo/pull/42\n");

    await ghPublisher.updatePullRequestBody({
      cwd: bin,
      number: 42,
      body: "Updated body\n\n- `csv/01`: First",
    });

    const args = JSON.parse(readFileSync(argsLog, "utf8")) as string[];
    expect(args).toEqual(["pr", "edit", "42", "--body", "Updated body\n\n- `csv/01`: First"]);
  });

  it("rejects with gh's stderr when gh pr edit fails", async () => {
    const { bin } = installFakeGh("", { stderr: "permission denied\n", exitCode: 1 });
    await expect(
      ghPublisher.updatePullRequestBody({ cwd: bin, number: 42, body: "Updated" }),
    ).rejects.toThrow(/permission denied/);
  });
});

/** A stub `gh` that answers only `gh repo view --json visibility`, and fails on any other arguments. */
function installVisibilityGh(answer: {
  stdout?: string;
  stderr?: string;
  exitCode?: number;
}): string {
  const bin = tempDir("isengard-fake-gh-visibility-");
  const script = `#!/usr/bin/env node
const args = process.argv.slice(2);
if (JSON.stringify(args) !== JSON.stringify(["repo", "view", "--json", "visibility"])) {
  process.stderr.write("unexpected arguments: " + args.join(" "));
  process.exit(64);
}
process.stdout.write(${JSON.stringify(answer.stdout ?? "")});
process.stderr.write(${JSON.stringify(answer.stderr ?? "")});
process.exit(${String(answer.exitCode ?? 0)});
`;
  writeFileSync(join(bin, "gh"), script);
  chmodSync(join(bin, "gh"), 0o755);
  process.env.PATH = `${bin}:${savedPath ?? ""}`;
  return bin;
}

describe("ghPublisher.readVisibility", () => {
  const cases: {
    name: string;
    answer: { stdout?: string; stderr?: string; exitCode?: number };
    expected: string;
  }[] = [
    { name: "PRIVATE", answer: { stdout: '{"visibility":"PRIVATE"}\n' }, expected: "not-public" },
    { name: "INTERNAL", answer: { stdout: '{"visibility":"INTERNAL"}\n' }, expected: "not-public" },
    { name: "PUBLIC", answer: { stdout: '{"visibility":"PUBLIC"}\n' }, expected: "public" },
    {
      name: "an unknown value",
      answer: { stdout: '{"visibility":"SECRET"}\n' },
      expected: "public",
    },
    {
      name: "output that is not JSON",
      answer: { stdout: "visibility: private\n" },
      expected: "public",
    },
    {
      name: "a gh error",
      answer: { stderr: "not a git repository\n", exitCode: 1 },
      expected: "public",
    },
  ];

  for (const { name, answer, expected } of cases) {
    it(`resolves to ${expected} for ${name}`, async () => {
      const bin = installVisibilityGh(answer);
      await expect(ghPublisher.readVisibility({ cwd: bin })).resolves.toBe(expected);
    });
  }
});

describe("ghPublisher.readEarlierChecks", () => {
  // The shape `gh api graphql` returned for a real pull request, plus a status and a check run outside Actions.
  const TEST_RUN = {
    __typename: "CheckRun",
    name: "test",
    checkSuite: { workflowRun: { workflow: { name: "CI" } } },
  };
  const APP_RUN = { __typename: "CheckRun", name: "scan", checkSuite: { workflowRun: null } };
  const STATUS = { __typename: "StatusContext", context: "deploy" };
  const commit = (oid: string, contexts: object[] | null) => ({
    commit: { oid, statusCheckRollup: contexts && { contexts: { nodes: contexts } } },
  });
  const answer = (nodes: object[]): string =>
    JSON.stringify({ data: { repository: { pullRequest: { commits: { nodes } } } } });
  const read = (bin: string) =>
    ghPublisher.readEarlierChecks({ cwd: bin, number: 7, head: "head" });

  it("names the checks of the latest earlier commit that has any", async () => {
    const { bin } = installFakeGh(
      answer([
        commit("first", [STATUS]),
        commit("second", [TEST_RUN, APP_RUN, STATUS]),
        commit("third", null),
        commit("head", [APP_RUN]),
      ]),
    );
    await expect(read(bin)).resolves.toEqual([
      { name: "test", workflow: "CI" },
      { name: "scan", workflow: "" },
      { name: "deploy" },
    ]);
  });

  it("names none when no earlier commit has checks", async () => {
    const { bin } = installFakeGh(answer([commit("first", null), commit("head", [TEST_RUN])]));
    await expect(read(bin)).resolves.toEqual([]);
  });

  it("rejects with the reason gh gives", async () => {
    const { bin } = installFakeGh("", { stderr: "HTTP 502\n", exitCode: 1 });
    await expect(read(bin)).rejects.toThrow("HTTP 502");
  });
});
