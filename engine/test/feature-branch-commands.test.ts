import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { claudeCode, type AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fix } from "../src/adapters/fix.ts";
import { listFix } from "../src/adapters/fix-list.ts";
import { claimHolder, claimProject } from "../src/adapters/project-claim.ts";
import { answer } from "../src/answer.ts";
import type { ReviewComments } from "../src/core/fix-comments.ts";
import { merge } from "../src/merge.ts";
import { tickets } from "../src/overview.ts";
import { plan } from "../src/plan.ts";
import type { OpenPullRequest, Publisher, PullRequestRequest } from "../src/publisher.ts";
import { projectQuotas } from "../src/quota.ts";
import { retry } from "../src/retry.ts";
import { run } from "../src/session.ts";
import { stop } from "../src/stop.ts";
import { declareClaudeToken } from "./claude-token-fixture.ts";

let dir: string;
let remote: string;
let scratch: string;
let wtOther: string;
let home: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const quiet = (): void => undefined;

const write = (root: string, path: string, text: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};

const commitAll = (root: string, message: string) => {
  git(root, "add", "-A");
  git(root, "commit", "-qm", message);
};

const ticketText = (title: string, blockedBy: string, status = "ready-for-agent") =>
  `# ${title}\n\n**Blocked by:** ${blockedBy}\n\n**Status:** ${status}\n`;

const questionScript = (file: string) =>
  [
    `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** needs-info/' ${file}`,
    `printf '\\n## Questions\\n\\n### Question 1\\n\\n- **What**: Pick A or B.\\n' >> ${file}`,
    `git add -A && git commit -qm "Ask question 1"`,
  ].join(" && ");

const doneScript = (file: string, outputFile: string) =>
  [
    `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** done/' ${file}`,
    `echo done > ${outputFile}`,
    `git add -A && git commit -qm "Finish ${outputFile}"`,
  ].join(" && ");

function shellAgent(script: string): AgentProvider {
  return {
    name: "fake",
    env: {},
    captureSessions: false,
    buildPrintCommand: () => ({ command: `sh -c '${script.replaceAll("'", "'\\''")}'` }),
    parseStreamLine: () => [],
  };
}

const sessionStorage = {
  captureToHost: () => Promise.resolve(),
  resumeIntoSandbox: () => Promise.resolve(),
  readHostSession: () => Promise.resolve(undefined),
  existsOnHost: () => Promise.resolve(true),
  hostSessionFilePath: () => undefined,
  findByIdOnHost: () => Promise.resolve({ path: "/fake", searchedRoot: "/fake" }),
};

function streamLines(session: string, text: string): string {
  return [
    JSON.stringify({
      type: "system",
      subtype: "init",
      cwd: "/work",
      session_id: session,
      model: "claude-sonnet-5-5",
      permissionMode: "default",
    }),
    JSON.stringify({
      type: "assistant",
      message: {
        role: "assistant",
        type: "message",
        content: [{ type: "text", text }],
        usage: { input_tokens: 1, output_tokens: 1 },
      },
      parent_tool_use_id: null,
      session_id: session,
    }),
    JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      session_id: session,
      usage: {
        input_tokens: 1,
        output_tokens: 2,
        cache_read_input_tokens: 3,
        cache_creation_input_tokens: 4,
      },
      result: text,
    }),
  ].join("\n");
}

function claudeAgent(
  onPrompt: (prompt: string, resumed: boolean) => { shell: string; text: string },
): AgentProvider {
  let count = 0;
  return {
    ...claudeCode("sonnet"),
    name: "claude-code",
    env: {},
    captureSessions: false,
    sessionStorage,
    buildPrintCommand({ prompt, resumeSession }) {
      const step = onPrompt(prompt, resumeSession !== undefined);
      const file = join(scratch, `stream-${String(++count)}`);
      writeFileSync(file, `${streamLines("sess-1", step.text)}\n`);
      return {
        command: `sh -c '${`${step.shell}; cat '${file}'`.replaceAll("'", "'\\''")}'`,
      };
    },
  };
}

/** Merges `branch` into `base` directly in the bare remote repo, as GitHub's merge commit does. */
function mergeOnRemote(branch: string, base: string, number: number): void {
  const baseSha = git(remote, "--git-dir", remote, "rev-parse", `refs/heads/${base}`);
  const headSha = git(remote, "--git-dir", remote, "rev-parse", `refs/heads/${branch}`);
  const tree = git(remote, "--git-dir", remote, "merge-tree", "--write-tree", baseSha, headSha)
    .split("\n")
    .at(0);
  if (tree === undefined) throw new Error("merge-tree returned no tree");
  const commit = git(
    remote,
    "--git-dir",
    remote,
    "-c",
    "user.name=GitHub",
    "-c",
    "user.email=gh@example.test",
    "commit-tree",
    tree,
    "-p",
    baseSha,
    "-p",
    headSha,
    "-m",
    `Merge pull request #${String(number)} from ${branch}`,
  );
  git(remote, "--git-dir", remote, "update-ref", `refs/heads/${base}`, commit);
}

interface StoredPr {
  number: number;
  url: string;
  branch: string;
  base: string;
  open: boolean;
}

function fakeGitHub(review?: ReviewComments) {
  const opened: PullRequestRequest[] = [];
  const prs: StoredPr[] = [];
  const comments: { number: number; body: string }[] = [];
  const publisher: Publisher = {
    openPullRequest(request) {
      opened.push(request);
      git(request.cwd, "push", "-u", "origin", request.branch);
      const number = prs.length + 1;
      const url = `https://example.test/pull/${String(number)}`;
      prs.push({ number, url, branch: request.branch, base: request.base, open: true });
      return Promise.resolve(url);
    },
    findOpenPullRequest({ cwd, branch }): Promise<OpenPullRequest | null> {
      const pr = prs.find((p) => p.branch === branch && p.open);
      if (!pr) return Promise.resolve(null);
      return Promise.resolve({
        number: pr.number,
        url: pr.url,
        head: git(cwd, "rev-parse", `origin/${branch}`),
        base: pr.base,
        draft: false,
        checks: [],
      });
    },
    mergePullRequest({ number }) {
      const pr = prs.find((p) => p.number === number);
      if (!pr) return Promise.reject(new Error(`PR ${String(number)} not found`));
      mergeOnRemote(pr.branch, pr.base, number);
      pr.open = false;
      return Promise.resolve();
    },
    markPullRequestReady: () => Promise.resolve(),
    convertToDraft: () => Promise.resolve(),
    readPullRequestBody: () => Promise.resolve(""),
    updatePullRequestBody: () => Promise.resolve(),
    readEarlierChecks: () => Promise.resolve([]),
    readVisibility: () => Promise.resolve("public"),
    commentOnPullRequest({ number, body }) {
      comments.push({ number, body });
      return Promise.resolve(`https://example.test/pull/${String(number)}#comment`);
    },
    readReviewComments: () =>
      Promise.resolve(review ?? { account: "dev", threads: [], reviews: [], comments: [] }),
  };
  return { opened, prs, comments, publisher };
}

/** Pushes a commit directly to `branch` on `origin` via a temporary worktree, leaving `dir` untouched. */
function pushRemoteCommit(branch: string, file: string, content: string): string {
  const tmp = mkdtempSync(join(tmpdir(), "isengard-fb-push-"));
  try {
    git(tmp, "clone", "-q", "-b", branch, remote, ".");
    git(tmp, "config", "user.email", "t@example.com");
    git(tmp, "config", "user.name", "Test");
    write(tmp, file, content);
    commitAll(tmp, `add ${file}`);
    git(tmp, "push", "-q", "origin", branch);
    return git(tmp, "rev-parse", "HEAD");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function expectNothingLeft(root: string): void {
  expect(claimHolder(root)).toBeUndefined();
  expect(existsSync(join(root, ".isengard/runs.jsonl"))).toBe(false);
}

const REVIEW_COMMENT: ReviewComments = {
  account: "dev",
  threads: [],
  reviews: [],
  comments: [
    {
      id: "ic-1",
      author: "dev",
      body: "Add a trailing newline to first.txt.",
      url: "https://example.test/pull/1#issuecomment-1",
      createdAt: "2026-12-22T10:00:00Z",
      viewerDidAuthor: true,
    },
  ],
};

function setupFeatureRepo(): void {
  write(dir, ".isengard/config.json", JSON.stringify({ featureBranch: "feature/{feature}" }));
  write(dir, ".scratch/csv/issues/01-first.md", ticketText("01: First", "None"));
  write(dir, ".scratch/other/issues/01-elsewhere.md", ticketText("01: Elsewhere", "None"));
  commitAll(dir, "base");
  git(dir, "push", "-q", "origin", "main");
  git(dir, "switch", "-q", "-c", "feature/csv", "--no-track", "origin/main");
  write(dir, ".scratch/csv/spec.md", "# Spec: CSV export\n\n**Status:** planned\n");
  commitAll(dir, "spec");
  git(dir, "push", "-q", "-u", "origin", "feature/csv");
}

/** Runs `csv/01` to an open PR into `feature/csv`. */
async function openCsvFirstPr(gh: ReturnType<typeof fakeGitHub>): Promise<void> {
  const result = await run({
    cwd: dir,
    dryRun: false,
    log: quiet,
    warn: quiet,
    agent: (role) =>
      shellAgent(
        role === "reviewer" ? "true" : doneScript(".scratch/csv/issues/01-first.md", "first.txt"),
      ),
    sandbox: noSandbox(),
    publisher: gh.publisher,
  });
  expect(result.results.map((r) => [r.ticket.id, r.outcome])).toEqual([["csv/01", "done"]]);
}

const ticketStates = (root: string) =>
  tickets({ cwd: root })
    .features.at(0)
    ?.tickets.map((t) => [t.id, t.state]);

const mergeTicket = (ticket: string, publisher: Publisher) =>
  merge({ cwd: dir, ticket, publisher, log: quiet, warn: quiet });

const FIX_REPORT = `<fix-report>\n${JSON.stringify({ C1: { result: "changed", explanation: "Added newline." } })}\n</fix-report>`;

function fixAgent(prompts?: string[]) {
  return () =>
    claudeAgent((prompt, resumed) => {
      prompts?.push(prompt);
      return {
        shell: resumed
          ? "true"
          : "echo fixed > fixed.txt && git add fixed.txt && git commit -qm fix",
        text: resumed ? `<retro>{"findings":[],"failedCommands":[]}</retro>` : FIX_REPORT,
      };
    });
}

function setupUnplannedCsv(): string {
  write(dir, ".isengard/config.json", JSON.stringify({ featureBranch: "feature/{feature}" }));
  commitAll(dir, "config");
  git(dir, "push", "-q", "origin", "main");
  const mainBefore = git(dir, "rev-parse", "main");
  git(dir, "switch", "-q", "-c", "feature/csv", "--no-track", "origin/main");
  write(dir, ".scratch/csv/spec.md", "# Spec: CSV\n\n**Status:** ready-for-planner\n");
  commitAll(dir, "spec");
  git(dir, "push", "-q", "-u", "origin", "feature/csv");
  return mainBefore;
}

const PLAN_TWO_TICKETS = [
  `mkdir -p .scratch/csv/issues`,
  `printf '${ticketText("01: First", "None")}' > .scratch/csv/issues/01-first.md`,
  `printf '${ticketText("02: Second", "01")}' > .scratch/csv/issues/02-second.md`,
  `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** planned/' .scratch/csv/spec.md`,
  `git add -A && git commit -qm "Plan csv"`,
].join(" && ");

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-fbc-"));
  remote = mkdtempSync(join(tmpdir(), "isengard-fbc-remote-"));
  scratch = mkdtempSync(join(tmpdir(), "isengard-fbc-scratch-"));
  wtOther = join(mkdtempSync(join(tmpdir(), "isengard-fbc-wt-")), "other");
  home = mkdtempSync(join(tmpdir(), "isengard-fbc-home-"));
  process.env.ISENGARD_HOME = home;
  git(remote, "init", "--bare", "-b", "main");
  git(dir, "init", "-b", "main");
  declareClaudeToken(dir);
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "Test");
  git(dir, "remote", "add", "origin", remote);
});

afterEach(() => {
  for (const d of [dir, remote, scratch, dirname(wtOther), home]) {
    rmSync(d, { recursive: true, force: true });
  }
});

describe("a whole feature through plan, two tickets and merges", () => {
  it("plans, merges the plan, runs and merges two sequential tickets into the feature branch without moving main", async () => {
    const mainBefore = setupUnplannedCsv();
    const gh = fakeGitHub();
    const planned = await plan({
      cwd: dir,
      feature: "csv",
      log: quiet,
      warn: quiet,
      agent: (role) => shellAgent(role === "reviewer" ? "true" : PLAN_TWO_TICKETS),
      sandbox: noSandbox(),
      publisher: gh.publisher,
    });
    expect(planned.outcome).toBe("done");
    expect((await mergeTicket("csv/plan", gh.publisher)).outcome).toBe("merged");
    expect(ticketStates(dir)).toEqual([
      ["csv/01", "ready"],
      ["csv/02", "blocked"],
    ]);

    await openCsvFirstPr(gh);
    expect((await mergeTicket("csv/01", gh.publisher)).outcome).toBe("merged");
    expect(ticketStates(dir)).toEqual([
      ["csv/01", "done"],
      ["csv/02", "ready"],
    ]);

    const second = await run({
      cwd: dir,
      dryRun: false,
      log: quiet,
      warn: quiet,
      agent: (role) =>
        shellAgent(
          role === "reviewer"
            ? "true"
            : `test -f first.txt && ${doneScript(".scratch/csv/issues/02-second.md", "second.txt")}`,
        ),
      sandbox: noSandbox(),
      publisher: gh.publisher,
    });
    expect(second.results.map((r) => [r.ticket.id, r.outcome])).toEqual([["csv/02", "done"]]);
    expect((await mergeTicket("csv/02", gh.publisher)).outcome).toBe("merged");

    expect(gh.opened.map((r) => [r.branch, r.base])).toEqual([
      ["sandcastle/csv/plan", "feature/csv"],
      ["sandcastle/csv/01-first", "feature/csv"],
      ["sandcastle/csv/02-second", "feature/csv"],
    ]);
    expect(git(dir, "rev-parse", "main")).toBe(mainBefore);
    expect(git(remote, "--git-dir", remote, "rev-parse", "main")).toBe(mainBefore);
    expect(existsSync(join(dir, "first.txt"))).toBe(true);
    expect(existsSync(join(dir, "second.txt"))).toBe(true);
  });
});

describe("merging into a feature branch", () => {
  it("brings origin/<feature branch> into a behind ticket branch and never brings in main", async () => {
    setupFeatureRepo();
    const gh = fakeGitHub();
    await openCsvFirstPr(gh);
    pushRemoteCommit("main", "main-only.txt", "from main\n");
    const featureHead = pushRemoteCommit("feature/csv", "feature-only.txt", "from feature\n");
    const prompts: string[] = [];
    const merged = await merge({
      cwd: dir,
      ticket: "csv/01",
      publisher: gh.publisher,
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      agent: () =>
        claudeAgent((prompt, resumed) => {
          prompts.push(prompt);
          return {
            shell: resumed ? "true" : `git merge --no-edit ${featureHead}`,
            text: resumed
              ? `<retro>{"findings":[],"failedCommands":[]}</retro>`
              : "Merged cleanly.",
          };
        }),
    });
    expect(merged.outcome).toBe("merged");
    expect(prompts.at(0)).toContain("origin/feature/csv");
    expect(prompts.at(0)).toContain(featureHead);
    expect(existsSync(join(dir, "feature-only.txt"))).toBe(true);
    expect(existsSync(join(dir, "first.txt"))).toBe(true);
    expect(existsSync(join(dir, "main-only.txt"))).toBe(false);
  });
});

describe("fix and retry on a feature branch", () => {
  it("fix and listFix work on a feature branch, diffing against origin/<feature branch>", async () => {
    setupFeatureRepo();
    const gh = fakeGitHub(REVIEW_COMMENT);
    await openCsvFirstPr(gh);
    const listed = await listFix({ cwd: dir, ticket: "csv/01", publisher: gh.publisher });
    expect(listed.comments.map((c) => c.id)).toEqual(["ic-1"]);
    expect(listed.refusal).toBeNull();

    const prompts: string[] = [];
    const fixed = await fix({
      cwd: dir,
      ticket: "csv/01",
      publisher: gh.publisher,
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      agent: fixAgent(prompts),
    });
    expect(fixed.outcome).toBe("fixed");
    expect(prompts.at(0)).toContain("origin/feature/csv");
    expect(gh.comments).toHaveLength(1);
  });

  it("retry drops a kept branch against the feature branch and makes the ticket ready again", async () => {
    setupFeatureRepo();
    const gh = fakeGitHub();
    const failed = await run({
      cwd: dir,
      dryRun: false,
      log: quiet,
      warn: quiet,
      agent: (role) =>
        shellAgent(
          role === "implementer"
            ? doneScript(".scratch/csv/issues/01-first.md", "wip.txt")
            : "exit 1",
        ),
      sandbox: noSandbox(),
      publisher: gh.publisher,
    });
    expect(failed.results.at(0)?.outcome).toBe("failed");
    expect(tickets({ cwd: dir }).features.at(0)?.tickets.at(0)?.state).toBe("branch-kept");

    const logs: string[] = [];
    retry({ cwd: dir, ticket: "csv/01", log: (l) => logs.push(l) });
    expect(logs.at(0)).toContain(
      "its 1 commit is kept in `refs/isengard/failed/sandcastle/csv/01-first/",
    );
    expect(git(dir, "branch", "--list", "sandcastle/csv/01-first")).toBe("");
    expect(tickets({ cwd: dir }).features.at(0)?.tickets.at(0)?.state).toBe("ready");
  });
});

describe("answer on a feature branch", () => {
  it("answers a ticket Question and resumes it into the feature branch", async () => {
    setupFeatureRepo();
    const gh = fakeGitHub();
    const asked = await run({
      cwd: dir,
      dryRun: false,
      log: quiet,
      warn: quiet,
      agent: () => shellAgent(questionScript(".scratch/csv/issues/01-first.md")),
      sandbox: noSandbox(),
      publisher: gh.publisher,
    });
    expect(asked.results.at(0)?.outcome).toBe("asked");

    const answered = await answer({
      cwd: dir,
      ticket: "csv/01",
      text: "Pick A.",
      log: quiet,
      warn: quiet,
      agent: (role) =>
        shellAgent(
          role === "reviewer" ? "true" : doneScript(".scratch/csv/issues/01-first.md", "first.txt"),
        ),
      sandbox: noSandbox(),
      publisher: gh.publisher,
    });
    expect(answered.resumed).toBe(true);
    expect(gh.opened.map((r) => [r.branch, r.base])).toEqual([
      ["sandcastle/csv/01-first", "feature/csv"],
    ]);
  });

  it("answers a spec Question and resumes planning into the feature branch", async () => {
    setupFeatureRepo();
    git(dir, "switch", "-q", "-c", "feature/new", "--no-track", "origin/main");
    write(dir, ".scratch/new/spec.md", "# Spec: New\n\n**Status:** ready-for-planner\n");
    commitAll(dir, "new spec");
    git(dir, "push", "-q", "-u", "origin", "feature/new");

    const gh = fakeGitHub();
    const asked = await plan({
      cwd: dir,
      feature: "new",
      log: quiet,
      warn: quiet,
      agent: () => shellAgent(questionScript(".scratch/new/spec.md")),
      sandbox: noSandbox(),
      publisher: gh.publisher,
    });
    expect(asked.outcome).toBe("asked");

    const finishPlan = [
      `mkdir -p .scratch/new/issues`,
      `printf '${ticketText("01: One", "None")}' > .scratch/new/issues/01-one.md`,
      `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** planned/' .scratch/new/spec.md`,
      `git add -A && git commit -qm "Plan new"`,
    ].join(" && ");
    const answered = await answer({
      cwd: dir,
      ticket: "new",
      text: "Pick A.",
      log: quiet,
      warn: quiet,
      agent: (role) => shellAgent(role === "reviewer" ? "true" : finishPlan),
      sandbox: noSandbox(),
      publisher: gh.publisher,
    });
    expect(answered.resumed).toBe(true);
    expect(gh.opened.map((r) => [r.branch, r.base])).toEqual([
      ["sandcastle/new/plan", "feature/new"],
    ]);
  });
});

describe("refusals without a feature branch or for another feature", () => {
  it("refuses all four commands when no feature branch is checked out, leaving no claim or record", async () => {
    setupFeatureRepo();
    git(dir, "switch", "-q", "main");
    const gh = fakeGitHub();
    const pattern = /feature\/csv, which isn't checked out here.*git switch feature\/csv/;
    await expect(mergeTicket("csv/01", gh.publisher)).rejects.toThrow(pattern);
    await expect(
      fix({ cwd: dir, ticket: "csv/01", publisher: gh.publisher, log: quiet, warn: quiet }),
    ).rejects.toThrow(pattern);
    await expect(listFix({ cwd: dir, ticket: "csv/01", publisher: gh.publisher })).rejects.toThrow(
      pattern,
    );
    await expect(answer({ cwd: dir, ticket: "csv/01", text: "yes", log: quiet })).rejects.toThrow(
      pattern,
    );
    await expect(answer({ cwd: dir, ticket: "csv", text: "yes", log: quiet })).rejects.toThrow(
      pattern,
    );
    expect(() => retry({ cwd: dir, ticket: "csv/01", log: quiet })).toThrow(pattern);
    expectNothingLeft(dir);
  });

  it("refuses all four commands for another feature's ticket, plan or spec, leaving no claim or record", async () => {
    setupFeatureRepo();
    git(dir, "branch", "feature/other", "main");
    const gh = fakeGitHub();
    const pattern = /feature\/other, which isn't checked out here.*git switch feature\/other/;
    await expect(mergeTicket("other/01", gh.publisher)).rejects.toThrow(pattern);
    await expect(mergeTicket("other/plan", gh.publisher)).rejects.toThrow(pattern);
    await expect(
      fix({ cwd: dir, ticket: "other/01", publisher: gh.publisher, log: quiet, warn: quiet }),
    ).rejects.toThrow(pattern);
    await expect(
      listFix({ cwd: dir, ticket: "other/01", publisher: gh.publisher }),
    ).rejects.toThrow(pattern);
    await expect(answer({ cwd: dir, ticket: "other/01", text: "yes", log: quiet })).rejects.toThrow(
      pattern,
    );
    await expect(answer({ cwd: dir, ticket: "other", text: "yes", log: quiet })).rejects.toThrow(
      pattern,
    );
    expect(() => retry({ cwd: dir, ticket: "other/01", log: quiet })).toThrow(pattern);
    expect(() => retry({ cwd: dir, ticket: "other/plan", log: quiet })).toThrow(pattern);
    expectNothingLeft(dir);
  });
});

describe("uncommitted tracked changes on a feature branch", () => {
  it("merge and fix accept uncommitted tracked changes", async () => {
    setupFeatureRepo();
    const gh = fakeGitHub(REVIEW_COMMENT);
    await openCsvFirstPr(gh);
    write(dir, ".scratch/csv/spec.md", "# Spec: CSV export\n\nlocal edit\n");

    const listed = await listFix({ cwd: dir, ticket: "csv/01", publisher: gh.publisher });
    expect(listed.comments).toHaveLength(1);
    const fixed = await fix({
      cwd: dir,
      ticket: "csv/01",
      publisher: gh.publisher,
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      agent: fixAgent(),
    });
    expect(fixed.outcome).toBe("fixed");
    expect((await mergeTicket("csv/01", gh.publisher)).outcome).toBe("merged");
    expect(readFileSync(join(dir, ".scratch/csv/spec.md"), "utf8")).toContain("local edit");
  });

  it("answer accepts uncommitted tracked changes, recording the answer while holding a run resume", async () => {
    setupFeatureRepo();
    const gh = fakeGitHub();
    await run({
      cwd: dir,
      dryRun: false,
      log: quiet,
      warn: quiet,
      agent: () => shellAgent(questionScript(".scratch/csv/issues/01-first.md")),
      sandbox: noSandbox(),
      publisher: gh.publisher,
    });
    write(dir, ".scratch/csv/spec.md", "# Spec: CSV export\n\nlocal edit\n");
    const logs: string[] = [];
    const answered = await answer({
      cwd: dir,
      ticket: "csv/01",
      text: "Pick A.",
      log: (l) => logs.push(l),
    });
    expect(answered.resumed).toBe(false);
    expect(
      logs.some((l) => l.includes("Commit or stash your changes to tracked files first")),
    ).toBe(true);
  });
});

describe("worktrees, quota and stop", () => {
  it("two worktrees of one repo list and run only their own feature and hold claims at the same time", async () => {
    setupFeatureRepo();
    git(dir, "worktree", "add", "-q", "--no-track", "-b", "feature/other", wtOther, "origin/main");
    write(wtOther, ".scratch/other/spec.md", "# Spec: Other\n\n**Status:** planned\n");
    commitAll(wtOther, "other spec");
    git(wtOther, "push", "-q", "-u", "origin", "feature/other");
    expect(tickets({ cwd: dir }).features.map((f) => f.slug)).toEqual(["csv"]);
    expect(tickets({ cwd: wtOther }).features.map((f) => f.slug)).toEqual(["other"]);

    const gh = fakeGitHub();
    const otherClaim = claimProject(wtOther, "run", quiet);
    let bothHeld = false;
    try {
      const csvRun = await run({
        cwd: dir,
        dryRun: false,
        log: quiet,
        warn: quiet,
        sandbox: noSandbox(),
        publisher: gh.publisher,
        agent: (role) => {
          bothHeld = claimHolder(dir) !== undefined && claimHolder(wtOther) !== undefined;
          return shellAgent(
            role === "reviewer" ? "true" : doneScript(".scratch/csv/issues/01-first.md", "csv.txt"),
          );
        },
      });
      expect(csvRun.results.map((r) => [r.ticket.id, r.outcome])).toEqual([["csv/01", "done"]]);
    } finally {
      otherClaim.release();
    }
    expect(bothHeld).toBe(true);

    const csvClaim = claimProject(dir, "run", quiet);
    try {
      const otherRun = await run({
        cwd: wtOther,
        dryRun: false,
        log: quiet,
        warn: quiet,
        sandbox: noSandbox(),
        publisher: gh.publisher,
        agent: (role) =>
          shellAgent(
            role === "reviewer"
              ? "true"
              : doneScript(".scratch/other/issues/01-elsewhere.md", "other.txt"),
          ),
      });
      expect(otherRun.results.map((r) => [r.ticket.id, r.outcome])).toEqual([["other/01", "done"]]);
    } finally {
      csvClaim.release();
    }
    expect(gh.opened.map((r) => [r.branch, r.base])).toEqual([
      ["sandcastle/csv/01-first", "feature/csv"],
      ["sandcastle/other/01-elsewhere", "feature/other"],
    ]);
  });

  it("quota and stop work with no feature branch checked out", async () => {
    setupFeatureRepo();
    git(dir, "switch", "-q", "main");
    expect((await projectQuotas(dir)).schemaVersion).toBe(1);
    expect(await stop({ cwd: dir, log: quiet })).toEqual({ pid: null, target: null });
  });
});
