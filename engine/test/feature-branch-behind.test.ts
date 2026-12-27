import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { merge } from "../src/merge.ts";
import { formatTickets, tickets, TICKETS_SCHEMA_VERSION } from "../src/overview.ts";
import type { OpenPullRequest, Publisher, PullRequestRequest } from "../src/publisher.ts";
import { run } from "../src/session.ts";
import { watch } from "../src/watch.ts";

let dir: string;
let remote: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const quiet = (): void => undefined;

const write = (path: string, text: string) => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
};

const commitAll = (message: string) => {
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", message);
};

const ticketText = (title: string, status = "ready-for-agent", blockedBy = "None") =>
  `# ${title}\n\n**Blocked by:** ${blockedBy}\n\n**Status:** ${status}\n`;

/** Pushes commits directly to `branch` on `origin` via a temporary clone, leaving `dir` untouched. */
function pushRemoteCommits(branch: string, files: [string, string][]): void {
  const tmp = mkdtempSync(join(tmpdir(), "isengard-behind-push-"));
  try {
    git(tmp, "clone", "-q", "-b", branch, remote, ".");
    git(tmp, "config", "user.email", "t@example.com");
    git(tmp, "config", "user.name", "Test");
    for (const [path, content] of files) {
      mkdirSync(dirname(join(tmp, path)), { recursive: true });
      writeFileSync(join(tmp, path), content);
      git(tmp, "add", "-A");
      git(tmp, "commit", "-qm", `remote ${path}`);
    }
    git(tmp, "push", "-q", "origin", branch);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Merges `branch` into `target` on `origin` via a temporary clone. */
function mergeOnRemote(branch: string, target: string): void {
  const tmp = mkdtempSync(join(tmpdir(), "isengard-behind-merge-"));
  try {
    git(tmp, "clone", "-q", "-b", target, remote, ".");
    git(tmp, "config", "user.email", "t@example.com");
    git(tmp, "config", "user.name", "Test");
    git(tmp, "fetch", "-q", "origin", branch);
    git(tmp, "merge", "-q", "--no-ff", "FETCH_HEAD", "-m", `Merge ${branch}`);
    git(tmp, "push", "-q", "origin", target);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function fakeAgent(script: string): AgentProvider {
  return {
    name: "fake",
    env: {},
    captureSessions: false,
    buildPrintCommand: () => ({ command: `sh -c '${script.replaceAll("'", "'\\''")}'` }),
    parseStreamLine: () => [],
  };
}

function fakePublisher(initialPrs: OpenPullRequest[] = []): {
  opened: PullRequestRequest[];
  publisher: Publisher;
} {
  const opened: PullRequestRequest[] = [];
  const prs = initialPrs.map((pr) => ({ pr, open: true }));
  const publisher: Publisher = {
    openPullRequest(request) {
      opened.push(request);
      git(request.cwd, "push", "-u", "origin", request.branch);
      const number = prs.length + 1;
      const url = `https://example.test/pull/${String(number)}`;
      const head = git(request.cwd, "rev-parse", `refs/heads/${request.branch}`);
      prs.push({
        open: true,
        pr: { number, url, head, draft: request.draft ?? false, checks: [], base: request.base },
      });
      return Promise.resolve(url);
    },
    findOpenPullRequest({ branch }) {
      const found = prs.find((p) => p.open && p.pr.base !== undefined && p.pr.url.length > 0);
      if (branch === "") return Promise.resolve(null);
      return Promise.resolve(found ? found.pr : null);
    },
    mergePullRequest({ number }) {
      const found = prs.find((p) => p.pr.number === number);
      if (!found) return Promise.reject(new Error(`PR ${String(number)} not found`));
      const req = opened.at(number - 1);
      const branch = req?.branch ?? "sandcastle/csv/02-second";
      mergeOnRemote(branch, found.pr.base ?? "feature/csv");
      found.open = false;
      return Promise.resolve();
    },
    markPullRequestReady: () => Promise.resolve(),
    convertToDraft: () => Promise.resolve(),
    readPullRequestBody: () => Promise.resolve(""),
    updatePullRequestBody: () => Promise.resolve(),
    readEarlierChecks: () => Promise.resolve([]),
    readVisibility: () => Promise.resolve("public"),
    commentOnPullRequest: () => Promise.resolve("https://example.test/comment/1"),
    readReviewComments: () =>
      Promise.resolve({ account: "dev", threads: [], reviews: [], comments: [] }),
  };
  return { opened, publisher };
}

/** Pushes a finished ticket branch for `csv/02` and returns a publisher with an open PR for it. */
function setupDoneTicketPr(branch = "sandcastle/csv/02-second") {
  git(dir, "switch", "-q", "-c", branch);
  write(".scratch/csv/issues/02-second.md", ticketText("02: Second", "done"));
  write("work.txt", "work\n");
  commitAll("finish 02");
  git(dir, "push", "-q", "-u", "origin", branch);
  const head = git(dir, "rev-parse", `refs/heads/${branch}`);
  git(dir, "switch", "-q", "feature/csv");
  const pr: OpenPullRequest = {
    number: 1,
    url: "https://example.test/pull/1",
    head,
    draft: false,
    checks: [],
    base: "feature/csv",
  };
  return fakePublisher([pr]).publisher;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-behind-"));
  remote = mkdtempSync(join(tmpdir(), "isengard-behind-remote-"));
  git(remote, "init", "--bare", "-b", "main");
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "Test");
  git(dir, "remote", "add", "origin", remote);
  write(".isengard/config.json", JSON.stringify({ featureBranch: "feature/{feature}" }));
  commitAll("init");
  git(dir, "push", "-q", "origin", "main");
  git(dir, "switch", "-q", "-c", "feature/csv", "--no-track", "origin/main");
  write(".scratch/csv/spec.md", "# Spec: CSV\n\n**Status:** planned\n");
  write(".scratch/csv/issues/01-first.md", ticketText("01: First", "ready-for-agent"));
  write(".scratch/csv/issues/02-second.md", ticketText("02: Second", "ready-for-agent"));
  commitAll("feature tickets");
  git(dir, "push", "-q", "-u", "origin", "feature/csv");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(remote, { recursive: true, force: true });
});

describe("tickets: commits behind the base branch", () => {
  it("reports schemaVersion 8, featureBranch object, and commits behind in text and JSON without fetching", () => {
    const zero = tickets({ cwd: dir });
    expect(zero.schemaVersion).toBe(TICKETS_SCHEMA_VERSION);
    expect(zero.schemaVersion).toBe(8);
    expect(zero.base).toBe("feature/csv");
    expect(zero.featureBranch).toEqual({
      feature: "csv",
      into: "main",
      behind: 0,
      readyToFinish: false,
    });
    expect(formatTickets(zero, ".scratch").split("\n").at(0)).toBe(
      "Feature branch feature/csv (local), 0 commits behind main",
    );

    // Commits pushed on origin/main are not counted until fetched (`tickets` fetches nothing).
    pushRemoteCommits("main", [["a.txt", "a\n"]]);
    expect(tickets({ cwd: dir }).featureBranch?.behind).toBe(0);

    git(dir, "fetch", "--quiet", "origin", "main");
    const one = tickets({ cwd: dir });
    expect(one.featureBranch?.behind).toBe(1);
    expect(formatTickets(one, ".scratch").split("\n").at(0)).toBe(
      "Feature branch feature/csv (local), 1 commit behind main",
    );

    pushRemoteCommits("main", [
      ["b.txt", "b\n"],
      ["c.txt", "c\n"],
    ]);
    git(dir, "fetch", "--quiet", "origin", "main");
    const three = tickets({ cwd: dir });
    expect(three.featureBranch?.behind).toBe(3);
    expect(formatTickets(three, ".scratch").split("\n").at(0)).toBe(
      "Feature branch feature/csv (local), 3 commits behind main",
    );
  });

  it("copes with a base branch that was never fetched", () => {
    git(dir, "update-ref", "-d", "refs/remotes/origin/main");
    const overview = tickets({ cwd: dir });
    expect(overview.featureBranch).toEqual({
      feature: "csv",
      into: "main",
      behind: null,
      readyToFinish: false,
    });
    expect(formatTickets(overview, ".scratch").split("\n").at(0)).toBe(
      "Feature branch feature/csv (local), commits behind main unknown",
    );
  });

  it("sets featureBranch to null and keeps text output unchanged without the setting", () => {
    git(dir, "switch", "-q", "main");
    write(".isengard/config.json", JSON.stringify({}));
    const overview = tickets({ cwd: dir });
    expect(overview.schemaVersion).toBe(8);
    expect(overview.base).toBe("main");
    expect(overview.featureBranch).toBeNull();
    expect(formatTickets(overview, ".scratch").split("\n").at(0)).toBe("Base main (local)");
    expect(formatTickets(overview, ".scratch")).not.toContain("isengard finish");
  });
});

describe("fetching the base branch in run and watch", () => {
  it("updates the behind count after run", async () => {
    pushRemoteCommits("main", [
      ["m1.txt", "1\n"],
      ["m2.txt", "2\n"],
    ]);
    expect(tickets({ cwd: dir }).featureBranch?.behind).toBe(0);

    await run({ cwd: dir, dryRun: true, log: quiet, warn: quiet });

    expect(tickets({ cwd: dir }).featureBranch?.behind).toBe(2);
  });

  it("updates the behind count after a watch check and reports it while watching", async () => {
    pushRemoteCommits("main", [
      ["w1.txt", "1\n"],
      ["w2.txt", "2\n"],
      ["w3.txt", "3\n"],
    ]);
    expect(tickets({ cwd: dir }).featureBranch?.behind).toBe(0);

    let duringWatch: ReturnType<typeof tickets> | undefined;
    const { publisher } = fakePublisher();
    const result = await watch({
      cwd: dir,
      maxChecks: 1,
      log: quiet,
      warn: quiet,
      agent: () => {
        duringWatch ??= tickets({ cwd: dir });
        return fakeAgent("true");
      },
      sandbox: noSandbox(),
      publisher,
    });

    expect(result.fetchFailures).toEqual([]);
    expect(duringWatch?.source).toBe("origin");
    expect(duringWatch?.featureBranch?.behind).toBe(3);
    expect(duringWatch ? formatTickets(duringWatch, ".scratch").split("\n").at(0) : "").toBe(
      "Feature branch feature/csv (origin), 3 commits behind main",
    );
    expect(tickets({ cwd: dir }).featureBranch?.behind).toBe(3);
  });

  it("only warns when fetching the base branch fails in run or watch", async () => {
    // Point origin's HEAD to feature/csv so main can be deleted on origin while feature/csv remains fetchable.
    git(remote, "--git-dir", remote, "symbolic-ref", "HEAD", "refs/heads/feature/csv");
    git(remote, "--git-dir", remote, "branch", "-D", "main");
    git(dir, "update-ref", "-d", "refs/remotes/origin/main");

    const runWarnings: string[] = [];
    const { publisher: runPub } = fakePublisher();
    const runResult = await run({
      cwd: dir,
      dryRun: false,
      maxTickets: 1,
      log: quiet,
      warn: (l) => runWarnings.push(l),
      agent: () => fakeAgent("true"),
      sandbox: noSandbox(),
      publisher: runPub,
    });
    expect(runResult.ready.map((t) => t.id)).toEqual(["csv/01", "csv/02"]);
    expect(runResult.results).toHaveLength(1);
    expect(runWarnings.some((w) => w.includes("main"))).toBe(true);

    const watchWarnings: string[] = [];
    const { publisher } = fakePublisher();
    const watchResult = await watch({
      cwd: dir,
      maxChecks: 1,
      log: quiet,
      warn: (l) => watchWarnings.push(l),
      agent: () => fakeAgent("true"),
      sandbox: noSandbox(),
      publisher,
    });
    expect(watchResult.fetchFailures).toEqual([]);
    expect(watchResult.sessions).toHaveLength(1);
    expect(watchWarnings.filter((w) => w.includes("cannot fetch base branch main"))).toHaveLength(
      1,
    );
  });
});

describe("ready to finish: when ready", () => {
  it("says to run isengard finish in tickets and run when all tickets on origin are done or wontfix", async () => {
    write(".scratch/csv/issues/01-first.md", ticketText("01: First", "done"));
    write(".scratch/csv/issues/02-second.md", ticketText("02: Second", "wontfix"));
    commitAll("all finished");
    git(dir, "push", "-q", "origin", "feature/csv");

    const overview = tickets({ cwd: dir });
    expect(overview.featureBranch?.readyToFinish).toBe(true);
    expect(formatTickets(overview, ".scratch")).toContain("isengard finish");

    const runLogs: string[] = [];
    await run({ cwd: dir, dryRun: false, log: (l) => runLogs.push(l), warn: quiet });
    expect(runLogs).toContain("No ready tickets.");
    expect(runLogs.some((l) => l.includes("isengard finish"))).toBe(true);
  });

  it("says to run isengard finish after merging the last ticket", async () => {
    write(".scratch/csv/issues/01-first.md", ticketText("01: First", "wontfix"));
    commitAll("01 wontfix");
    git(dir, "push", "-q", "origin", "feature/csv");

    const publisher = setupDoneTicketPr();
    const logs: string[] = [];
    const res = await merge({
      cwd: dir,
      ticket: "csv/02",
      log: (l) => logs.push(l),
      warn: quiet,
      publisher,
    });

    expect(res.outcome).toBe("merged");
    expect(logs.some((l) => l.includes("isengard finish"))).toBe(true);
    expect(tickets({ cwd: dir }).featureBranch?.readyToFinish).toBe(true);
  });
});

describe("ready to finish: when not ready", () => {
  it("does not say it when an open ticket remains on origin", async () => {
    const publisher = setupDoneTicketPr();
    const mergeLogs: string[] = [];
    const res = await merge({
      cwd: dir,
      ticket: "csv/02",
      log: (l) => mergeLogs.push(l),
      warn: quiet,
      publisher,
    });
    expect(res.outcome).toBe("merged");
    expect(mergeLogs.some((l) => l.includes("isengard finish"))).toBe(false);

    const overview = tickets({ cwd: dir });
    expect(overview.featureBranch?.readyToFinish).toBe(false);
    expect(formatTickets(overview, ".scratch")).not.toContain("isengard finish");
  });

  it("does not say it with only wontfix tickets", async () => {
    write(".scratch/csv/issues/01-first.md", ticketText("01: First", "wontfix"));
    write(".scratch/csv/issues/02-second.md", ticketText("02: Second", "wontfix"));
    commitAll("all wontfix");
    git(dir, "push", "-q", "origin", "feature/csv");

    const overview = tickets({ cwd: dir });
    expect(overview.featureBranch?.readyToFinish).toBe(false);
    expect(formatTickets(overview, ".scratch")).not.toContain("isengard finish");

    const runLogs: string[] = [];
    await run({ cwd: dir, dryRun: false, log: (l) => runLogs.push(l), warn: quiet });
    expect(runLogs.some((l) => l.includes("isengard finish"))).toBe(false);
  });

  it("does not say it when a ticket is done only locally", async () => {
    const publisher = setupDoneTicketPr();
    write(".scratch/csv/issues/01-first.md", ticketText("01: First", "done"));
    write(".scratch/csv/issues/02-second.md", ticketText("02: Second", "done"));
    commitAll("done locally only");

    const overview = tickets({ cwd: dir });
    expect(overview.featureBranch?.readyToFinish).toBe(false);
    expect(formatTickets(overview, ".scratch")).not.toContain("isengard finish");

    const runLogs: string[] = [];
    await run({ cwd: dir, dryRun: false, log: (l) => runLogs.push(l), warn: quiet });
    expect(runLogs.some((l) => l.includes("isengard finish"))).toBe(false);

    // Even after merging csv/02 onto origin/feature/csv, csv/01 is still only done locally.
    const mergeLogs: string[] = [];
    const res = await merge({
      cwd: dir,
      ticket: "csv/02",
      log: (l) => mergeLogs.push(l),
      warn: quiet,
      publisher,
    });
    expect(res.outcome).toBe("merged");
    expect(mergeLogs.some((l) => l.includes("isengard finish"))).toBe(false);
    expect(tickets({ cwd: dir }).featureBranch?.readyToFinish).toBe(false);
  });
});
