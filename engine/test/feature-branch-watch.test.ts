import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { claudeCode, type AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fix } from "../src/adapters/fix.ts";
import { claimHolder } from "../src/adapters/project-claim.ts";
import { answer } from "../src/answer.ts";
import type { ReviewComments } from "../src/core/fix-comments.ts";
import { merge } from "../src/merge.ts";
import { tickets } from "../src/overview.ts";
import {
  ghPublisher,
  type OpenPullRequest,
  type Publisher,
  type PullRequestRequest,
} from "../src/publisher.ts";
import { retry } from "../src/retry.ts";
import { readStatus, setWatchSection, STATUS_FILE, type WatchSection } from "../src/status.ts";
import { watch, type WatchOptions } from "../src/watch.ts";
import { holdClaim } from "./hold-claim.ts";

let dir: string;
let remote: string;
let scratch: string;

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

const doneScript = (file: string, outFile: string) =>
  [
    `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** done/' ${file}`,
    `echo done > ${outFile}`,
    `git add -A && git commit -qm "Finish ${outFile}"`,
  ].join(" && ");

const questionScript = (file: string) =>
  [
    `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** needs-info/' ${file}`,
    `printf '\\n## Questions\\n\\n### Question 1\\n\\n- **What**: Pick A or B.\\n' >> ${file}`,
    `git add -A && git commit -qm "Ask question 1"`,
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

function pushRemoteCommit(branch: string, file: string, content: string): void {
  const clone = mkdtempSync(join(tmpdir(), "isengard-fw-push-"));
  try {
    git(clone, "clone", "-q", "-b", branch, remote, ".");
    git(clone, "config", "user.email", "t@example.com");
    git(clone, "config", "user.name", "Test");
    write(clone, file, content);
    commitAll(clone, `add ${file}`);
    git(clone, "push", "-q", "origin", branch);
  } finally {
    rmSync(clone, { recursive: true, force: true });
  }
}

interface StoredPr {
  number: number;
  url: string;
  branch: string;
  base: string | undefined;
  open: boolean;
}

function fakeGitHub(review?: ReviewComments) {
  const opened: PullRequestRequest[] = [];
  const prs: StoredPr[] = [];
  const merged: number[] = [];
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
        ...(pr.base === undefined ? {} : { base: pr.base }),
        draft: false,
        checks: [],
      });
    },
    mergePullRequest({ number }) {
      const pr = prs.find((p) => p.number === number);
      if (!pr) return Promise.reject(new Error(`PR ${String(number)} not found`));
      merged.push(number);
      if (pr.base !== undefined) mergeOnRemote(pr.branch, pr.base, number);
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
  return { opened, prs, merged, comments, publisher };
}

function makeWatchOptions(
  publisher: Publisher,
  script: string,
  extra: Partial<WatchOptions> = {},
): WatchOptions {
  return {
    cwd: dir,
    maxChecks: 1,
    sleep: () => Promise.resolve(),
    log: quiet,
    warn: quiet,
    agent: (role) => shellAgent(role === "reviewer" ? "true" : script),
    sandbox: noSandbox(),
    publisher,
    ...extra,
  };
}

function setupFeatureRepo(): void {
  write(dir, ".isengard/config.json", JSON.stringify({ featureBranch: "feature/{feature}" }));
  write(dir, ".scratch/other/issues/01-elsewhere.md", ticketText("01: Elsewhere", "None"));
  commitAll(dir, "base with other feature");
  git(dir, "push", "-q", "origin", "main");
  git(dir, "switch", "-q", "-c", "feature/other", "--no-track", "origin/main");
  write(dir, ".scratch/other/spec.md", "# Spec: Other\n\n**Status:** planned\n");
  commitAll(dir, "other spec");
  git(dir, "push", "-q", "-u", "origin", "feature/other");
  git(dir, "switch", "-q", "-c", "feature/csv", "--no-track", "origin/main");
  write(dir, ".scratch/csv/spec.md", "# Spec: CSV export\n\n**Status:** planned\n");
  write(dir, ".scratch/csv/issues/01-first.md", ticketText("01: First", "None"));
  write(dir, ".scratch/csv/issues/02-second.md", ticketText("02: Second", "01"));
  commitAll(dir, "csv feature");
  git(dir, "push", "-q", "-u", "origin", "feature/csv");
}

function fakeAliveWatch(pid: number, featureBranch: string): void {
  holdClaim(dir, "watch", pid);
  const section: WatchSection = {
    pid,
    startedAt: new Date().toISOString(),
    lastCheckAt: null,
    nextCheckAt: null,
    intervalMinutes: 5,
    fetchFailure: null,
    startedToday: 0,
    maxTicketsPerDay: 10,
    skipped: [],
    featureBranch,
  };
  setWatchSection(dir, section);
}

/** Marks only the ticket named in the prompt done, so later tickets on the branch stay ready-for-agent. */
function ticketDoneAgent(): AgentProvider {
  return {
    name: "fake",
    env: {},
    captureSessions: false,
    buildPrintCommand: ({ prompt }) => {
      const file = /You are working on ticket `([^`]+)`/.exec(prompt)?.[1];
      const script =
        file === undefined ? "true" : doneScript(file, `${file.replaceAll("/", "-")}.out`);
      return { command: `sh -c '${script.replaceAll("'", "'\\''")}'` };
    },
    parseStreamLine: () => [],
  };
}

const REVIEW_COMMENT: ReviewComments = {
  account: "dev",
  threads: [],
  reviews: [],
  comments: [
    {
      id: "ic-1",
      author: "dev",
      body: "Fix the greeting.",
      url: "https://example.test/pull/1#issuecomment-1",
      createdAt: "2026-12-22T10:00:00Z",
      viewerDidAuthor: true,
    },
  ],
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-fw-"));
  remote = mkdtempSync(join(tmpdir(), "isengard-fw-remote-"));
  scratch = mkdtempSync(join(tmpdir(), "isengard-fw-scratch-"));
  git(remote, "init", "-q", "--bare", "-b", "main");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "Test");
  git(dir, "remote", "add", "origin", remote);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(remote, { recursive: true, force: true });
  rmSync(scratch, { recursive: true, force: true });
});

it("waits for another feature's blocker to be done on the watched ref", async () => {
  setupFeatureRepo();
  const blocker = ".scratch/other/issues/01-elsewhere.md";
  write(dir, ".scratch/csv/issues/01-first.md", ticketText("01: First", "other/01"));
  commitAll(dir, "add cross-feature blocker");
  git(dir, "push", "-q", "origin", "feature/csv");
  const gh = fakeGitHub();

  const result = await watch(
    makeWatchOptions(gh.publisher, doneScript(".scratch/csv/issues/01-first.md", "first.out"), {
      maxChecks: 2,
      sleep: () => {
        expect(gh.opened).toEqual([]);
        pushRemoteCommit("feature/csv", blocker, ticketText("01: Elsewhere", "None", "done"));
        return Promise.resolve();
      },
    }),
  );
  expect(result.checks).toBe(2);
  expect(result.sessions.flatMap((s) => s.results.map((r) => [r.ticket.id, r.outcome]))).toEqual([
    ["csv/01", "done"],
  ]);
  expect(git(dir, "show", `feature/csv:${blocker}`)).toContain("ready-for-agent");
});

describe("watch stays on the feature it started with", () => {
  it("keeps running its feature after the developer switches branches, and leaves out another feature's ready ticket", async () => {
    setupFeatureRepo();
    const gh = fakeGitHub();
    const seenFeatureBranches: (string | undefined)[] = [];

    const result = await watch(
      makeWatchOptions(gh.publisher, "", {
        maxChecks: 2,
        agent: (role) => (role === "reviewer" ? shellAgent("true") : ticketDoneAgent()),
        sleep: () => {
          seenFeatureBranches.push(readStatus(dir)?.watch?.featureBranch);
          mergeOnRemote("sandcastle/csv/01-first", "feature/csv", 1);
          git(dir, "switch", "-q", "feature/other");
          return Promise.resolve();
        },
      }),
    );

    expect(seenFeatureBranches).toEqual(["feature/csv"]);
    expect(result.sessions.map((s) => s.results.map((r) => [r.ticket.id, r.outcome]))).toEqual([
      [["csv/01", "done"]],
      [["csv/02", "done"]],
    ]);
    expect(gh.opened.map((r) => [r.branch, r.base])).toEqual([
      ["sandcastle/csv/01-first", "feature/csv"],
      ["sandcastle/csv/02-second", "feature/csv"],
    ]);
    expect(git(dir, "branch", "--list", "sandcastle/other/01-elsewhere")).toBe("");
    expect(git(dir, "branch", "--show-current")).toBe("feature/other");
    expect(readStatus(dir)?.watch).toBeUndefined();
  });

  it("refuses to start with no feature branch checked out, or one origin lacks, leaving no claim or status", async () => {
    setupFeatureRepo();
    const gh = fakeGitHub();

    git(dir, "switch", "-q", "main");
    await expect(watch(makeWatchOptions(gh.publisher, "true"))).rejects.toThrow(
      /main doesn't match feature\/\{feature\}/,
    );
    expect(claimHolder(dir)).toBeUndefined();
    expect(existsSync(join(dir, ".isengard", STATUS_FILE))).toBe(false);

    git(dir, "switch", "-q", "-c", "feature/unpushed", "--no-track", "origin/main");
    await expect(watch(makeWatchOptions(gh.publisher, "true"))).rejects.toThrow(
      /git push -u origin feature\/unpushed/,
    );
    expect(claimHolder(dir)).toBeUndefined();
    expect(existsSync(join(dir, ".isengard", STATUS_FILE))).toBe(false);
  });

  it("leaves the live status watch section unchanged without featureBranch", async () => {
    write(dir, ".scratch/f/issues/01-a.md", ticketText("01: A", "None"));
    commitAll(dir, "ticket");
    git(dir, "push", "-q", "origin", "main");
    const gh = fakeGitHub();
    let seenWatch: WatchSection | undefined;

    await watch(
      makeWatchOptions(gh.publisher, "true", {
        maxChecks: 2,
        sleep: () => {
          seenWatch = readStatus(dir)?.watch;
          return Promise.resolve();
        },
      }),
    );

    expect(seenWatch).toBeDefined();
    expect(seenWatch !== undefined && "featureBranch" in seenWatch).toBe(false);
  });
});

function pushDoneBranch(branch: string, file: string, content: string): void {
  git(dir, "switch", "-q", "-c", branch);
  write(dir, file, content);
  commitAll(dir, "done");
  git(dir, "push", "-q", "origin", branch);
  git(dir, "switch", "-q", "-");
  git(dir, "branch", "-q", "-D", branch);
}

describe("watch when the checked-out branch's settings don't fit its feature", () => {
  it.each([
    ["no featureBranch", {}],
    ["another pattern", { featureBranch: "feat/{feature}" }],
  ])("starts nothing with %s, and carries on once they fit again", async (_name, settings) => {
    setupFeatureRepo();
    git(dir, "switch", "-q", "-c", "old", "--no-track", "origin/main");
    write(dir, ".isengard/config.json", JSON.stringify(settings));
    commitAll(dir, "other settings");
    git(dir, "switch", "-q", "feature/csv");
    const gh = fakeGitHub();
    const warnings: string[] = [];
    const openedAtCheck: number[] = [];

    await watch(
      makeWatchOptions(gh.publisher, "", {
        maxChecks: 3,
        agent: (role) => (role === "reviewer" ? shellAgent("true") : ticketDoneAgent()),
        warn: (line) => {
          warnings.push(line);
        },
        sleep: () => {
          openedAtCheck.push(gh.opened.length);
          if (openedAtCheck.length === 1) {
            mergeOnRemote("sandcastle/csv/01-first", "feature/csv", 1);
            git(dir, "switch", "-q", "old");
            expect(() => tickets({ cwd: dir })).toThrow(/git switch feature\/csv/);
            expect(() => retry({ cwd: dir, ticket: "csv/02", log: quiet })).toThrow(
              /git switch feature\/csv/,
            );
          } else {
            git(dir, "switch", "-q", "feature/csv");
          }
          return Promise.resolve();
        },
      }),
    );

    expect(openedAtCheck).toEqual([1, 1]);
    expect(warnings.filter((w) => w.includes("git switch feature/csv"))).toHaveLength(1);
    expect(gh.opened.map((r) => [r.branch, r.base])).toEqual([
      ["sandcastle/csv/01-first", "feature/csv"],
      ["sandcastle/csv/02-second", "feature/csv"],
    ]);
  });
});

describe("tickets and answer follow a running watch", () => {
  it("work on the watch's feature while another branch is checked out", async () => {
    setupFeatureRepo();
    const gh = fakeGitHub();
    let overviewWhileWatching: ReturnType<typeof tickets> | undefined;
    const answerLogs: string[] = [];

    const result = await watch(
      makeWatchOptions(gh.publisher, "", {
        maxChecks: 2,
        agent: (role) =>
          claudeAgent((_prompt, resumed) => ({
            shell:
              role === "reviewer"
                ? "true"
                : resumed
                  ? doneScript(".scratch/csv/issues/01-first.md", "out.txt")
                  : questionScript(".scratch/csv/issues/01-first.md"),
            text: "Done.",
          })),
        sleep: async () => {
          git(dir, "switch", "-q", "main");
          overviewWhileWatching = tickets({ cwd: dir });
          await answer({
            cwd: dir,
            ticket: "csv/01",
            text: "Pick A.",
            log: (l) => answerLogs.push(l),
          });
          await expect(
            answer({ cwd: dir, ticket: "other/01", text: "Nope.", log: quiet }),
          ).rejects.toThrow(/feature\/csv/);
        },
      }),
    );

    expect(overviewWhileWatching?.base).toBe("feature/csv");
    expect(overviewWhileWatching?.source).toBe("origin");
    expect(overviewWhileWatching?.features.map((f) => f.slug)).toEqual(["csv"]);
    expect(answerLogs).toContain(
      "A watch is running in this project; it will resume csv/01 at its next check.",
    );
    expect(result.sessions.map((s) => s.results.map((r) => [r.ticket.id, r.outcome]))).toEqual([
      [["csv/01", "asked"]],
      [["csv/01", "done"]],
    ]);
    expect(gh.opened.map((r) => [r.branch, r.base])).toEqual([
      ["sandcastle/csv/01-first", "feature/csv"],
    ]);
  });
});

describe("retry follows a running watch, and stops once the watch is gone", () => {
  it("retry works on the watch's feature while another branch is checked out", async () => {
    setupFeatureRepo();
    const gh = fakeGitHub();
    let check = 0;

    const result = await watch(
      makeWatchOptions(gh.publisher, "", {
        maxChecks: 2,
        agent: (role) =>
          shellAgent(
            role === "reviewer"
              ? "true"
              : check === 0
                ? "echo partial > partial.txt && git add -A && git commit -qm partial && exit 1"
                : doneScript(".scratch/csv/issues/01-first.md", "done.txt"),
          ),
        sleep: () => {
          check++;
          git(dir, "switch", "-q", "feature/other");
          expect(retry({ cwd: dir, ticket: "csv/01", log: quiet })).toEqual({ ticket: "csv/01" });
          expect(() => retry({ cwd: dir, ticket: "other/01", log: quiet })).toThrow(/feature\/csv/);
          return Promise.resolve();
        },
      }),
    );

    expect(result.sessions.map((s) => s.results.map((r) => [r.ticket.id, r.outcome]))).toEqual([
      [["csv/01", "failed"]],
      [["csv/01", "done"]],
    ]);
    expect(gh.opened.map((r) => r.base)).toEqual(["feature/csv"]);
  });

  it("reverts to the checked-out branch once the watch stops or its process is gone", async () => {
    setupFeatureRepo();
    const gh = fakeGitHub();
    await watch(makeWatchOptions(gh.publisher, "exit 1"));
    git(dir, "switch", "-q", "main");

    // Stopped cleanly: main is not a feature branch.
    expect(() => tickets({ cwd: dir })).toThrow(/main doesn't match feature\/\{feature\}/);
    expect(() => retry({ cwd: dir, ticket: "csv/01", log: quiet })).toThrow(
      /git switch feature\/csv/,
    );

    // Dead watch process leaving claim and status behind: checked-out branch still decides.
    fakeAliveWatch(2 ** 22 + 54321, "feature/csv");
    expect(() => tickets({ cwd: dir })).toThrow(/main doesn't match feature\/\{feature\}/);
    await expect(answer({ cwd: dir, ticket: "csv/01", text: "A", log: quiet })).rejects.toThrow(
      /git switch feature\/csv/,
    );

    git(dir, "switch", "-q", "feature/other");
    const overview = tickets({ cwd: dir });
    expect(overview.base).toBe("feature/other");
    expect(overview.features.map((f) => f.slug)).toEqual(["other"]);
    expect(retry({ cwd: dir, ticket: "other/01", log: quiet })).toEqual({ ticket: "other/01" });
  });
});

function watchResumingAfterSwitch(
  publisher: Publisher,
  answerText: string,
  shell: string,
  text: string,
) {
  let answered = false;
  return watch(
    makeWatchOptions(publisher, "true", {
      maxChecks: 2,
      agent: () => claudeAgent(() => ({ shell, text })),
      sleep: async () => {
        if (answered) return;
        answered = true;
        git(dir, "switch", "-q", "main");
        await answer({ cwd: dir, ticket: "csv/01", text: answerText, log: quiet });
      },
    }),
  );
}

describe("watch passes its feature branch to resumed merges and fixes", () => {
  it("resumes a merger Question on the watch's feature while another branch is checked out", async () => {
    setupFeatureRepo();
    const gh = fakeGitHub();
    await watch(
      makeWatchOptions(gh.publisher, "", {
        agent: (role) => (role === "reviewer" ? shellAgent("true") : ticketDoneAgent()),
      }),
    );
    pushRemoteCommit("feature/csv", "work.txt", "base change\n");

    const askMerge = await merge({
      cwd: dir,
      ticket: "csv/01",
      log: quiet,
      warn: quiet,
      agent: () =>
        claudeAgent(() => ({
          shell: questionScript(".scratch/csv/issues/01-first.md"),
          text: "Need choice.",
        })),
      sandbox: noSandbox(),
      publisher: gh.publisher,
    });
    expect(askMerge.outcome).toBe("asked");

    await watchResumingAfterSwitch(
      gh.publisher,
      "Keep ours.",
      `git merge -X ours -m "Merge feature/csv" origin/feature/csv`,
      "Resolved.",
    );
    expect(gh.comments).toHaveLength(1);
    expect(gh.comments.at(0)?.body).toContain("Merge feature/csv");
  });

  it("resumes a fixer Question on the watch's feature while another branch is checked out", async () => {
    setupFeatureRepo();
    const gh = fakeGitHub(REVIEW_COMMENT);
    await watch(
      makeWatchOptions(gh.publisher, "", {
        agent: (role) => (role === "reviewer" ? shellAgent("true") : ticketDoneAgent()),
      }),
    );

    const askFix = await fix({
      cwd: dir,
      ticket: "csv/01",
      log: quiet,
      warn: quiet,
      agent: () =>
        claudeAgent(() => ({
          shell: questionScript(".scratch/csv/issues/01-first.md"),
          text: "Which greeting?",
        })),
      sandbox: noSandbox(),
      publisher: gh.publisher,
    });
    expect(askFix.outcome).toBe("asked");

    await watchResumingAfterSwitch(
      gh.publisher,
      "Say hello.",
      `echo fixed > fixed.txt && git add -A && git commit -qm "Fix greeting"`,
      `<fix-report>\n${JSON.stringify({ C1: { result: "changed", explanation: "Fixed greeting." } })}\n</fix-report>`,
    );
    expect(gh.comments).toHaveLength(1);
    expect(gh.comments.at(0)?.body).toContain("Fixed greeting.");
  });
});

describe("merge target check with featureBranch", () => {
  it("refuses a ticket or plan PR targeting another branch without merging or recording", async () => {
    setupFeatureRepo();
    const gh = fakeGitHub();
    pushDoneBranch(
      "sandcastle/csv/01-first",
      ".scratch/csv/issues/01-first.md",
      ticketText("01: First", "None", "done"),
    );
    gh.prs.push({
      number: 9,
      url: "https://example.test/pull/9",
      branch: "sandcastle/csv/01-first",
      base: "main",
      open: true,
    });

    const mainBefore = git(remote, "--git-dir", remote, "rev-parse", "refs/heads/main");
    const prHeadBefore = git(
      remote,
      "--git-dir",
      remote,
      "rev-parse",
      "refs/heads/sandcastle/csv/01-first",
    );
    const err = await merge({
      cwd: dir,
      ticket: "csv/01",
      publisher: gh.publisher,
      log: quiet,
      warn: quiet,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(String(err)).toContain("#9");
    expect(String(err)).toContain("https://example.test/pull/9");
    expect(String(err)).toContain("main");
    expect(String(err)).toContain("feature/csv");
    expect(String(err)).toMatch(/change .*base .*GitHub/i);
    expect(gh.merged).toEqual([]);
    expect(git(remote, "--git-dir", remote, "rev-parse", "refs/heads/main")).toBe(mainBefore);
    expect(
      git(remote, "--git-dir", remote, "rev-parse", "refs/heads/sandcastle/csv/01-first"),
    ).toBe(prHeadBefore);
    expect(claimHolder(dir)).toBeUndefined();
    expect(existsSync(join(dir, ".isengard/runs.jsonl"))).toBe(false);

    pushDoneBranch(
      "sandcastle/csv/plan",
      ".scratch/csv/spec.md",
      "# Spec: CSV export\n\n**Status:** planned\n\nPlanned.\n",
    );
    gh.prs.push({
      number: 10,
      url: "https://example.test/pull/10",
      branch: "sandcastle/csv/plan",
      base: "main",
      open: true,
    });
    await expect(
      merge({ cwd: dir, ticket: "csv/plan", publisher: gh.publisher, log: quiet, warn: quiet }),
    ).rejects.toThrow(/#10.*main.*feature\/csv/i);
    expect(gh.merged).toEqual([]);
    expect(claimHolder(dir)).toBeUndefined();
    expect(existsSync(join(dir, ".isengard/runs.jsonl"))).toBe(false);
  });
});

describe("merge target check without featureBranch", () => {
  it("leaves merge unchanged whatever the pull request's base", async () => {
    write(dir, ".scratch/f/issues/01-first.md", ticketText("01: First", "None"));
    commitAll(dir, "ticket");
    git(dir, "push", "-q", "origin", "main");
    pushDoneBranch(
      "sandcastle/f/01-first",
      ".scratch/f/issues/01-first.md",
      ticketText("01: First", "None", "done"),
    );
    const gh = fakeGitHub();
    gh.prs.push({
      number: 4,
      url: "https://example.test/pull/4",
      branch: "sandcastle/f/01-first",
      base: "release",
      open: true,
    });
    git(dir, "push", "-q", "origin", "main:release");

    const result = await merge({
      cwd: dir,
      ticket: "f/01",
      publisher: gh.publisher,
      log: quiet,
      warn: quiet,
    });
    expect(result.outcome).toBe("merged");
    expect(gh.merged).toEqual([4]);
  });
});

describe("ghPublisher.findOpenPullRequest", () => {
  const savedPath = process.env.PATH;

  afterEach(() => {
    process.env.PATH = savedPath;
  });

  it("requests and reads baseRefName from gh pr list", async () => {
    const bin = mkdtempSync(join(tmpdir(), "isengard-fake-gh-"));
    const argsLog = join(bin, "args.json");
    const fakeGh = `#!/usr/bin/env node
const fs = require("node:fs");
fs.writeFileSync(${JSON.stringify(argsLog)}, JSON.stringify(process.argv.slice(2)));
process.stdout.write(JSON.stringify([
  {
    number: 17,
    url: "https://github.com/org/repo/pull/17",
    headRefOid: "abc1234567890",
    baseRefName: "feature/csv",
    isDraft: false,
    statusCheckRollup: []
  }
]));
`;
    try {
      writeFileSync(join(bin, "gh"), fakeGh);
      chmodSync(join(bin, "gh"), 0o755);
      process.env.PATH = `${bin}:${savedPath ?? ""}`;

      const pr = await ghPublisher.findOpenPullRequest({
        cwd: bin,
        branch: "sandcastle/csv/01-first",
      });
      const args = JSON.parse(readFileSync(argsLog, "utf8")) as string[];
      const jsonIdx = args.indexOf("--json");
      expect(jsonIdx).toBeGreaterThan(-1);
      expect(args.at(jsonIdx + 1)?.split(",")).toContain("baseRefName");
      expect(pr).toEqual({
        number: 17,
        url: "https://github.com/org/repo/pull/17",
        head: "abc1234567890",
        base: "feature/csv",
        draft: false,
        checks: [],
      });
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });
});
