import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { finish } from "../src/adapters/finish.ts";
import { TICKET_LIST_END, TICKET_LIST_START } from "../src/core/final-pull-request.ts";
import type { OpenPullRequest, Publisher, PullRequestRequest } from "../src/publisher.ts";
import { timeLimit } from "./time-limit.ts";

let dir: string;
let remote: string;
const extraDirs: string[] = [];

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const quiet = (): void => undefined;

const write = (path: string, text: string): void => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
};

const commitAll = (message: string): void => {
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", message);
};

const ticketText = (title: string, status: string): string =>
  `# ${title}\n\n**Blocked by:** None\n\n**Status:** ${status}\n`;

interface RecordedPr {
  branch: string;
  base: string;
  title: string;
  body: string;
  pr: OpenPullRequest;
}

interface FakePublisherState {
  opened: PullRequestRequest[];
  updated: { number: number; body: string }[];
  findCalls: { branch: string; base?: string }[];
  draftCalls: () => number;
  prs: RecordedPr[];
  publisher: Publisher;
}

function fakePublisher(initial: RecordedPr[] = []): FakePublisherState {
  const opened: PullRequestRequest[] = [];
  const updated: { number: number; body: string }[] = [];
  const findCalls: { branch: string; base?: string }[] = [];
  let draftChanges = 0;
  const prs: RecordedPr[] = initial.map((item) => ({ ...item, pr: { ...item.pr } }));
  const publisher: Publisher = {
    openPullRequest(request) {
      opened.push(request);
      if (request.skipPush !== true) {
        git(request.cwd, "push", "-u", "origin", request.branch);
      }
      const number = prs.length + 1;
      const url = `https://example.test/pull/${String(number)}`;
      const head = git(request.cwd, "rev-parse", `refs/remotes/origin/${request.branch}`);
      prs.push({
        branch: request.branch,
        base: request.base,
        title: request.title,
        body: request.body,
        pr: { number, url, head, base: request.base, draft: request.draft ?? false, checks: [] },
      });
      return Promise.resolve(url);
    },
    findOpenPullRequest({ branch, base }) {
      findCalls.push(base === undefined ? { branch } : { branch, base });
      const found = prs.find(
        (item) => item.branch === branch && (base === undefined || item.base === base),
      );
      return Promise.resolve(found ? found.pr : null);
    },
    readPullRequestBody({ number }) {
      const found = prs.find((item) => item.pr.number === number);
      if (!found) return Promise.reject(new Error(`No PR #${String(number)}`));
      return Promise.resolve(found.body);
    },
    updatePullRequestBody({ number, body }) {
      const found = prs.find((item) => item.pr.number === number);
      if (!found) return Promise.reject(new Error(`No PR #${String(number)}`));
      found.body = body;
      updated.push({ number, body });
      return Promise.resolve();
    },
    mergePullRequest: () => Promise.resolve(),
    readEarlierChecks: () => Promise.resolve([]),
    readVisibility: () => Promise.resolve("public"),
    markPullRequestReady: () => {
      draftChanges += 1;
      return Promise.resolve();
    },
    convertToDraft: () => {
      draftChanges += 1;
      return Promise.resolve();
    },
    commentOnPullRequest: () => Promise.resolve("https://example.test/comment/1"),
    readReviewComments: () =>
      Promise.resolve({ account: "dev", threads: [], reviews: [], comments: [] }),
  };
  return { opened, updated, findCalls, draftCalls: () => draftChanges, prs, publisher };
}

function pushRemoteCommit(branch: string, files: [string, string][], message = "remote"): void {
  const tmp = mkdtempSync(join(tmpdir(), "isengard-finish-push-"));
  extraDirs.push(tmp);
  git(tmp, "clone", "-q", "-b", branch, remote, ".");
  git(tmp, "config", "user.email", "t@example.com");
  git(tmp, "config", "user.name", "Test");
  for (const [path, content] of files) {
    mkdirSync(dirname(join(tmp, path)), { recursive: true });
    writeFileSync(join(tmp, path), content);
  }
  git(tmp, "add", "-A");
  git(tmp, "commit", "-qm", message);
  git(tmp, "push", "-q", "origin", branch);
}

interface RepoOptions {
  baseBranch?: string;
  feature?: string;
  featureBranch?: string;
  ticketKey?: string;
  specText?: string | null;
  tickets?: [string, string, string][];
}

function setupRepo(opts: RepoOptions = {}): void {
  const baseBranch = opts.baseBranch ?? "main";
  const feature = opts.feature ?? "csv-export";
  const featureBranchPattern = opts.featureBranch ?? "feature/{feature}";
  const branch = featureBranchPattern.replace("{feature}", feature);
  remote = mkdtempSync(join(tmpdir(), "isengard-finish-remote-"));
  dir = mkdtempSync(join(tmpdir(), "isengard-finish-repo-"));
  git(remote, "init", "--bare", "-q", "-b", baseBranch);
  git(dir, "init", "-q", "-b", baseBranch);
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "Test");
  const config: Record<string, unknown> = {
    baseBranch,
    featureBranch: featureBranchPattern,
    sandbox: "no-sandbox",
  };
  if (opts.ticketKey !== undefined) config.ticketKey = opts.ticketKey;
  write(".isengard/config.json", JSON.stringify(config, null, 2));
  write("src/app.ts", "export const version = 1;\n");
  commitAll("init");
  git(dir, "remote", "add", "origin", remote);
  git(dir, "push", "-q", "-u", "origin", baseBranch);

  git(dir, "switch", "-q", "-c", branch, "--no-track", `origin/${baseBranch}`);
  if (opts.specText !== null) {
    write(
      `.scratch/${feature}/spec.md`,
      opts.specText ?? "# Spec: Export rows as CSV\n\n**Status:** planned\n",
    );
  }
  const tickets = opts.tickets ?? [
    ["01-first.md", "01: First ticket", "done"],
    ["02-second.md", "02: Skipped ticket", "wontfix"],
  ];
  for (const [file, title, status] of tickets) {
    write(`.scratch/${feature}/issues/${file}`, ticketText(title, status));
  }
  write("src/csv.ts", "export const toCsv = () => '';\n");
  commitAll("feature work");
  git(dir, "push", "-q", "-u", "origin", branch);
}

beforeEach(() => {
  setupRepo();
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
  rmSync(remote, { recursive: true, force: true });
  while (extraDirs.length > 0) {
    const tmp = extraDirs.pop();
    if (tmp !== undefined) rmSync(tmp, { recursive: true, force: true });
  }
});

describe("finish: opening the final pull request", () => {
  it("opens the final pull request from the feature branch to the base branch and prints its URL", async () => {
    const { opened, publisher } = fakePublisher();
    const logs: string[] = [];
    const result = await finish({ cwd: dir, publisher, log: (l) => logs.push(l), warn: quiet });

    expect(result).toEqual({
      feature: "csv-export",
      branch: "feature/csv-export",
      base: "main",
      pullRequest: "https://example.test/pull/1",
      action: "opened",
      warnings: [],
    });
    expect(logs.some((l) => /opened/i.test(l) && l.includes("https://example.test/pull/1"))).toBe(
      true,
    );
    expect(opened).toHaveLength(1);
    const req = opened.at(0);
    expect(req?.branch).toBe("feature/csv-export");
    expect(req?.base).toBe("main");
    expect(req?.skipPush).toBe(true);
    expect(req?.title).toBe("csv-export: Export rows as CSV");
    expect(req?.body.split("\n").at(0)).toBe("Spec: `.scratch/csv-export/spec.md`");
    expect(req?.body).toContain(TICKET_LIST_START);
    expect(req?.body).toContain(TICKET_LIST_END);
    expect(req?.body).toContain("- `csv-export/01`: 01: First ticket");
    expect(req?.body).toContain("- `csv-export/02`: 02: Skipped ticket (wontfix, left out)");
    expect(req?.body).toMatch(/did not check the feature as a whole/i);
    expect(req?.body).toContain("Rebase and merge");
  });

  it("uses ticketKey when configured and falls back to the feature name without a spec title", async () => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(remote, { recursive: true, force: true });
    setupRepo({ feature: "prj-42-csv", ticketKey: "PRJ-\\d+", specText: "# Spec: Export CSV\n" });
    const first = fakePublisher();
    await finish({ cwd: dir, publisher: first.publisher, log: quiet, warn: quiet });
    expect(first.opened.at(0)?.title).toBe("PRJ-42: Export CSV");

    rmSync(dir, { recursive: true, force: true });
    rmSync(remote, { recursive: true, force: true });
    setupRepo({ feature: "csv-no-title", specText: null });
    const second = fakePublisher();
    await finish({ cwd: dir, publisher: second.publisher, log: quiet, warn: quiet });
    expect(second.opened.at(0)?.title).toBe("csv-no-title");
  });

  it("leaves no claim or record and changes no local branch or tracked file", async () => {
    write("src/app.ts", "export const version = 999;\n");
    const headBefore = git(dir, "rev-parse", "HEAD");
    const branchBefore = git(dir, "branch", "--show-current");
    const { publisher } = fakePublisher();

    await finish({ cwd: dir, publisher, log: quiet, warn: quiet });

    expect(git(dir, "rev-parse", "HEAD")).toBe(headBefore);
    expect(git(dir, "branch", "--show-current")).toBe(branchBefore);
    expect(readFileSync(join(dir, "src/app.ts"), "utf8")).toBe("export const version = 999;\n");
    expect(readdirSync(join(dir, ".isengard")).sort()).toEqual(["config.json"]);
    expect(existsSync(join(dir, ".isengard/claim.json"))).toBe(false);
    expect(existsSync(join(dir, ".isengard/records"))).toBe(false);
  });
});

describe("finish: refreshing an open pull request", () => {
  it("updates the list after a new ticket is merged, opens no second PR, and keeps developer text", async () => {
    const state = fakePublisher();
    await finish({ cwd: dir, publisher: state.publisher, log: quiet, warn: quiet });

    const existing = state.prs.at(0);
    if (!existing) throw new Error("expected opened PR");
    const markerIndex = existing.body.indexOf(TICKET_LIST_START);
    const endIndex = existing.body.indexOf(TICKET_LIST_END) + TICKET_LIST_END.length;
    const before = `Developer summary before.\n\n${existing.body.slice(0, markerIndex)}`;
    const after = `${existing.body.slice(endIndex)}\n\nDeveloper footer after.`;
    existing.body = `${before}${existing.body.slice(markerIndex, endIndex)}${after}`;

    pushRemoteCommit(
      "feature/csv-export",
      [[".scratch/csv-export/issues/03-third.md", ticketText("03: Review follow-up", "done")]],
      "merge ticket 03",
    );

    const logs: string[] = [];
    const result = await finish({
      cwd: dir,
      publisher: state.publisher,
      log: (l) => logs.push(l),
      warn: quiet,
    });

    expect(result.action).toBe("updated");
    expect(result.pullRequest).toBe("https://example.test/pull/1");
    expect(state.opened).toHaveLength(1);
    expect(state.updated).toHaveLength(1);
    expect(logs.some((l) => /updated/i.test(l) && l.includes("https://example.test/pull/1"))).toBe(
      true,
    );
    expect(existing.body.startsWith(before)).toBe(true);
    expect(existing.body.endsWith(after)).toBe(true);
    expect(existing.body).toContain("- `csv-export/03`: 03: Review follow-up");
  });

  it("does not edit the pull request when nothing changed, including with CRLF line endings", async () => {
    const state = fakePublisher();
    await finish({ cwd: dir, publisher: state.publisher, log: quiet, warn: quiet });
    const existing = state.prs.at(0);
    if (!existing) throw new Error("expected opened PR");
    existing.body = existing.body.replace(/\n/g, "\r\n");

    const logs: string[] = [];
    const result = await finish({
      cwd: dir,
      publisher: state.publisher,
      log: (l) => logs.push(l),
      warn: quiet,
    });

    expect(result.action).toBe("up-to-date");
    expect(state.updated).toHaveLength(0);
    expect(state.opened).toHaveLength(1);
    expect(
      logs.some((l) => /up to date/i.test(l) && l.includes("https://example.test/pull/1")),
    ).toBe(true);
  });
});

describe("finish: hand-opened pull request and base matching", () => {
  it("adds the list at the end of a hand-opened draft PR without markers, keeping title and draft state", async () => {
    const head = git(dir, "rev-parse", "refs/remotes/origin/feature/csv-export");
    const state = fakePublisher([
      {
        branch: "feature/csv-export",
        base: "main",
        title: "Hand-written draft title",
        body: "Written by hand.",
        pr: {
          number: 7,
          url: "https://example.test/pull/7",
          head,
          base: "main",
          draft: true,
          checks: [],
        },
      },
    ]);
    const first = await finish({ cwd: dir, publisher: state.publisher, log: quiet, warn: quiet });
    const pr = state.prs.at(0);
    if (!pr) throw new Error("expected PR #7");

    expect(first.action).toBe("updated");
    expect(state.opened).toHaveLength(0);
    expect(state.updated).toHaveLength(1);
    expect(state.findCalls).toEqual([{ branch: "feature/csv-export", base: "main" }]);
    expect(pr.title).toBe("Hand-written draft title");
    expect(pr.pr.draft).toBe(true);
    expect(state.draftCalls()).toBe(0);
    expect(pr.body.startsWith("Written by hand.\n\n")).toBe(true);
    expect(pr.body).toContain(TICKET_LIST_START);
    expect(pr.body).toContain("- `csv-export/01`: 01: First ticket");

    const secondLogs: string[] = [];
    const second = await finish({
      cwd: dir,
      publisher: state.publisher,
      log: (l) => secondLogs.push(l),
      warn: quiet,
    });
    expect(second.action).toBe("up-to-date");
    expect(state.updated).toHaveLength(1);
    expect(pr.body.split(TICKET_LIST_START)).toHaveLength(2);
    expect(secondLogs.some((l) => /up to date/i.test(l))).toBe(true);
  });

  it("does not mistake an open pull request to another branch for the final pull request", async () => {
    const head = git(dir, "rev-parse", "refs/remotes/origin/feature/csv-export");
    const { opened, publisher } = fakePublisher([
      {
        branch: "feature/csv-export",
        base: "release",
        title: "Other PR",
        body: "Release PR",
        pr: {
          number: 3,
          url: "https://example.test/pull/3",
          head,
          base: "release",
          draft: false,
          checks: [],
        },
      },
    ]);
    const result = await finish({ cwd: dir, publisher, log: quiet, warn: quiet });

    expect(result.action).toBe("opened");
    expect(opened).toHaveLength(1);
    expect(opened.at(0)?.base).toBe("main");
  });
});

describe("finish: refuses without touching an open pull request", () => {
  it("refuses on an open ticket and leaves the open pull request untouched", async () => {
    const head = git(dir, "rev-parse", "refs/remotes/origin/feature/csv-export");
    const state = fakePublisher([
      {
        branch: "feature/csv-export",
        base: "main",
        title: "Existing PR",
        body: "Original body",
        pr: {
          number: 7,
          url: "https://example.test/pull/7",
          head,
          base: "main",
          draft: false,
          checks: [],
        },
      },
    ]);
    pushRemoteCommit(
      "feature/csv-export",
      [[".scratch/csv-export/issues/03-open.md", ticketText("03: Still open", "ready-for-agent")]],
      "add open ticket",
    );

    await expect(
      finish({ cwd: dir, publisher: state.publisher, log: quiet, warn: quiet }),
    ).rejects.toThrow(/csv-export\/03/);
    expect(state.updated).toHaveLength(0);
    expect(state.opened).toHaveLength(0);
    expect(state.draftCalls()).toBe(0);
    expect(state.prs.at(0)?.body).toBe("Original body");
  });

  it("refuses on a conflict and leaves the open pull request untouched", async () => {
    write("src/app.ts", "export const version = 2;\n");
    commitAll("feature edit");
    git(dir, "push", "-q", "origin", "feature/csv-export");
    const head = git(dir, "rev-parse", "refs/remotes/origin/feature/csv-export");
    const state = fakePublisher([
      {
        branch: "feature/csv-export",
        base: "main",
        title: "Existing PR",
        body: "Original body",
        pr: {
          number: 7,
          url: "https://example.test/pull/7",
          head,
          base: "main",
          draft: false,
          checks: [],
        },
      },
    ]);
    pushRemoteCommit("main", [["src/app.ts", "export const version = 3;\n"]], "conflicting main");

    await expect(
      finish({ cwd: dir, publisher: state.publisher, log: quiet, warn: quiet }),
    ).rejects.toThrow(/src\/app\.ts/);
    expect(state.updated).toHaveLength(0);
    expect(state.opened).toHaveLength(0);
    expect(state.draftCalls()).toBe(0);
    expect(state.prs.at(0)?.body).toBe("Original body");
  });
});

describe("finish: warnings", () => {
  it("warns when behind base without conflicts and when local commits are unpushed, and opens without pushing", async () => {
    pushRemoteCommit("main", [["other.txt", "unrelated change on main\n"]], "advance main");
    const originShaBefore = git(
      remote,
      "--git-dir",
      remote,
      "rev-parse",
      "refs/heads/feature/csv-export",
    );
    write(".scratch/csv-export/spec.md", "# Spec: Local unpushed title\n");
    write("src/local-only.ts", "export const local = true;\n");
    commitAll("local unpushed commit");

    const { opened, publisher } = fakePublisher();
    const warnings: string[] = [];
    const result = await finish({
      cwd: dir,
      publisher,
      log: quiet,
      warn: (l) => warnings.push(l),
    });

    expect(result.action).toBe("opened");
    expect(opened).toHaveLength(1);
    expect(warnings.some((w) => /behind origin\/main/i.test(w))).toBe(true);
    expect(warnings.some((w) => /local commit.*not on origin/i.test(w))).toBe(true);
    expect(git(remote, "--git-dir", remote, "rev-parse", "refs/heads/feature/csv-export")).toBe(
      originShaBefore,
    );
    expect(opened.at(0)?.title).toBe("csv-export: Export rows as CSV");
  });
});

describe("finish: refusals 1 to 4 and feature-branch checks", () => {
  it("refusal 1: refuses when the project has no featureBranch setting", async () => {
    write(".isengard/config.json", JSON.stringify({ baseBranch: "main", sandbox: "no-sandbox" }));
    const { opened, publisher } = fakePublisher();
    await expect(finish({ cwd: dir, publisher, log: quiet, warn: quiet })).rejects.toThrow(
      /featureBranch/,
    );
    expect(opened).toHaveLength(0);
  });

  it("refuses when not on a feature branch", async () => {
    git(dir, "switch", "-q", "main");
    const { opened, publisher } = fakePublisher();
    await expect(finish({ cwd: dir, publisher, log: quiet, warn: quiet })).rejects.toThrow(
      /No feature branch is checked out/,
    );
    expect(opened).toHaveLength(0);
  });

  it("refusal 2: refuses when origin is unreachable or lacks the feature or base branch", async () => {
    const { opened, publisher } = fakePublisher();

    // Missing feature branch on origin
    git(dir, "push", "-q", "origin", "--delete", "feature/csv-export");
    await expect(finish({ cwd: dir, publisher, log: quiet, warn: quiet })).rejects.toThrow(
      /git push -u origin feature\/csv-export/,
    );
    git(dir, "push", "-q", "-u", "origin", "feature/csv-export");

    // Missing base branch on origin
    git(remote, "--git-dir", remote, "symbolic-ref", "HEAD", "refs/heads/feature/csv-export");
    git(dir, "push", "-q", "origin", "--delete", "main");
    await expect(finish({ cwd: dir, publisher, log: quiet, warn: quiet })).rejects.toThrow(
      /origin has no branch main/,
    );
    git(dir, "push", "-q", "origin", "main");

    // Unreachable origin
    git(dir, "remote", "set-url", "origin", "/nonexistent/origin/path.git");
    await expect(finish({ cwd: dir, publisher, log: quiet, warn: quiet })).rejects.toThrow(
      /Cannot fetch feature\/csv-export from origin/,
    );
    expect(opened).toHaveLength(0);
  });

  it("refusal 3: refuses when origin/<feature branch> has no done ticket", async () => {
    write(".scratch/csv-export/issues/01-first.md", ticketText("01: First ticket", "wontfix"));
    commitAll("only wontfix");
    git(dir, "push", "-q", "origin", "feature/csv-export");

    const { opened, publisher } = fakePublisher();
    await expect(finish({ cwd: dir, publisher, log: quiet, warn: quiet })).rejects.toThrow(
      /no done ticket/i,
    );
    expect(opened).toHaveLength(0);
  });

  it("refusal 4: refuses and lists every open ticket with its status", async () => {
    write(
      ".scratch/csv-export/issues/03-third.md",
      ticketText("03: Third ticket", "ready-for-agent"),
    );
    write(".scratch/csv-export/issues/04-fourth.md", ticketText("04: Fourth ticket", "needs-info"));
    commitAll("open tickets");
    git(dir, "push", "-q", "origin", "feature/csv-export");

    const { opened, publisher } = fakePublisher();
    let message = "";
    try {
      await finish({ cwd: dir, publisher, log: quiet, warn: quiet });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("csv-export/03");
    expect(message).toContain("ready-for-agent");
    expect(message).toContain("csv-export/04");
    expect(message).toContain("needs-info");
    expect(message).not.toContain("csv-export/01");
    expect(opened).toHaveLength(0);
  });
});

describe("finish: refusals 5 and 6", () => {
  it("refusal 5: refuses on conflicts, naming the files and commands with the real base branch", async () => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(remote, { recursive: true, force: true });
    setupRepo({ baseBranch: "develop" });
    write("src/app.ts", "export const version = 2;\n");
    write("src/shared.txt", "feature side\n");
    commitAll("feature edits");
    git(dir, "push", "-q", "origin", "feature/csv-export");
    pushRemoteCommit(
      "develop",
      [
        ["src/app.ts", "export const version = 3;\n"],
        ["src/shared.txt", "develop side\n"],
      ],
      "conflicting develop edits",
    );

    const { opened, publisher } = fakePublisher();
    let message = "";
    try {
      await finish({ cwd: dir, publisher, log: quiet, warn: quiet });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("src/app.ts");
    expect(message).toContain("src/shared.txt");
    expect(message).toContain("git fetch origin");
    expect(message).toContain("git merge origin/develop");
    expect(message).toContain("git push");
    expect(opened).toHaveLength(0);
  });

  it("refusal 6: refuses when merging would change nothing, such as after a squash merge", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "isengard-finish-squash-"));
    extraDirs.push(tmp);
    git(tmp, "clone", "-q", "-b", "main", remote, ".");
    git(tmp, "config", "user.email", "t@example.com");
    git(tmp, "config", "user.name", "Test");
    git(tmp, "fetch", "-q", "origin", "feature/csv-export");
    git(tmp, "merge", "-q", "--squash", "FETCH_HEAD");
    git(tmp, "commit", "-qm", "Squash merge feature/csv-export");
    git(tmp, "push", "-q", "origin", "main");

    const { opened, publisher } = fakePublisher();
    await expect(finish({ cwd: dir, publisher, log: quiet, warn: quiet })).rejects.toThrow(
      /would change nothing/i,
    );
    expect(opened).toHaveLength(0);
  });
});

describe("finish: Git version check and CLI", () => {
  it("refuses Git older than 2.38", async () => {
    const stubs = mkdtempSync(join(tmpdir(), "isengard-finish-git-"));
    extraDirs.push(stubs);
    const realGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
    writeFileSync(
      join(stubs, "git"),
      `#!/bin/sh\nif [ "$1" = version ]; then echo 'git version 2.30.2'; exit 0; fi\nexec ${realGit} "$@"\n`,
      { mode: 0o755 },
    );
    const savedPath = process.env.PATH;
    process.env.PATH = `${stubs}:${savedPath ?? ""}`;
    try {
      const { opened, publisher } = fakePublisher();
      await expect(finish({ cwd: dir, publisher, log: quiet, warn: quiet })).rejects.toThrow(
        /Git 2\.38 or newer is needed to finish \(this is 2\.30\)/,
      );
      expect(opened).toHaveLength(0);
    } finally {
      process.env.PATH = savedPath;
    }
  });

  it("exits non-zero from the CLI on refusal and on unexpected arguments, and lists finish in usage", () => {
    const cliPath = join(import.meta.dirname, "../src/cli.ts");
    const usage = spawnSync(process.execPath, [cliPath], { cwd: dir, encoding: "utf8" });
    expect(usage.status).toBe(2);
    expect(usage.stderr).toContain("isengard finish [--skip-analysis]");

    const extraArg = spawnSync(process.execPath, [cliPath, "finish", "extra"], {
      cwd: dir,
      encoding: "utf8",
    });
    expect(extraArg.status).toBe(2);
    expect(extraArg.stderr).toContain("Usage: isengard finish [--skip-analysis]");

    write(".isengard/config.json", JSON.stringify({ baseBranch: "main", sandbox: "no-sandbox" }));
    const refused = spawnSync(process.execPath, [cliPath, "finish"], {
      cwd: dir,
      encoding: "utf8",
    });
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("featureBranch");
  });
});

const featureBranch = "feature/csv-export";
const analysisStart = "<!-- isengard:analysis:start -->";
const analysisEnd = "<!-- isengard:analysis:end -->";
const legacyChecks =
  "Isengard did not check the feature as a whole; rely on CI and a review of the combined diff.";
const review = "Review the combined diff.";
const fakeCredential = "fixture-analysis-value";
const analysisScript = `
printf '%s\\n' "$ISENGARD_BRANCH" "$ISENGARD_BASE" "$ISENGARD_COMMIT" \\
  "$(git rev-parse HEAD)" "$(cat src/app.ts)" > "$1"
test ! -e local-only || exit 99
touch discarded
printf 'analysis output: %s\\n' "$FINISH_ANALYZER_TOKEN"
if [ "$2" = 88 ]; then sleep 30; fi
exit "$2"
`;

function configureAnalysis(exitCode = 0, setup: string[] = []): string {
  pushRemoteCommit(featureBranch, [["analyze.sh", analysisScript]]);
  const tmp = mkdtempSync(join(tmpdir(), "isengard-finish-analysis-"));
  extraDirs.push(tmp);
  const report = join(tmp, "report");
  vi.stubEnv("FINISH_ANALYZER_TOKEN", fakeCredential);
  write(
    ".isengard/config.local.json",
    JSON.stringify({
      setup,
      analysis: {
        commands: [`sh ./analyze.sh '${report}' ${String(exitCode)}`],
        env: ["FINISH_ANALYZER_TOKEN"],
        unreachableExitCode: 75,
      },
    }),
  );
  return report;
}

function finishWith(
  state: FakePublisherState,
  overrides: Partial<Parameters<typeof finish>[0]> = {},
) {
  return finish({ cwd: dir, publisher: state.publisher, log: quiet, warn: quiet, ...overrides });
}

function expectNoPublication(state: FakePublisherState): void {
  expect(state.opened).toEqual([]);
  expect(state.updated).toEqual([]);
  expect(state.draftCalls()).toBe(0);
}

function expectAnalysisClean(): void {
  expect(git(dir, "branch", "--format=%(refname:short)")).toBe(`${featureBranch}\nmain`);
  expect(git(dir, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
  expect(readdirSync(join(dir, ".isengard")).sort()).toEqual(["config.json", "config.local.json"]);
  expect(existsSync(join(dir, "discarded"))).toBe(false);
}

function withExistingBody(body: string): FakePublisherState {
  return fakePublisher([
    {
      branch: featureBranch,
      base: "main",
      title: "Existing PR",
      body,
      pr: {
        number: 7,
        url: "https://example.test/pull/7",
        head: git(dir, "rev-parse", "HEAD"),
        base: "main",
        draft: false,
        checks: [],
      },
    },
  ]);
}

it("looks up the final pull request after warnings and streams redacted Analysis of the fetched commit", async () => {
  const report = configureAnalysis();
  pushRemoteCommit("main", [["base.txt", "advance base"]]);
  write("local-only", "local commit");
  git(dir, "add", "local-only");
  git(dir, "commit", "-qm", "Local commit");
  write("src/app.ts", "uncommitted edit");
  const local = git(dir, "rev-parse", "HEAD");
  const state = fakePublisher();
  const events: string[] = [];
  const find = state.publisher.findOpenPullRequest.bind(state.publisher);
  state.publisher.findOpenPullRequest = (request) => {
    expect(existsSync(report)).toBe(false);
    events.push("lookup");
    return find(request);
  };
  await finishWith(state, { warn: (line) => events.push(line), log: (line) => events.push(line) });

  const commit = git(remote, "--git-dir", remote, "rev-parse", `refs/heads/${featureBranch}`);
  expect(readFileSync(report, "utf8").trimEnd().split("\n")).toEqual([
    featureBranch,
    "main",
    commit,
    commit,
    "export const version = 1;",
  ]);
  expect(events.at(0)).toContain("behind origin/main");
  expect(events.at(1)).toContain("1 local commit");
  expect(events.at(2)).toBe("lookup");
  expect(events).toContain("analysis output: ***");
  expect(events.join("\n")).not.toContain(fakeCredential);
  const short = git(dir, "rev-parse", "--short", commit);
  const body = state.opened.at(0)?.body;
  expect(body).toContain(
    `${analysisStart}\nAnalysis passed on commit \`${short}\`.\n${review}\n${analysisEnd}`,
  );
  expect(body).not.toContain(legacyChecks);
  expect(body).not.toContain("analyze.sh");
  expect(body).not.toContain("analysis output");
  expect(git(dir, "rev-parse", "HEAD")).toBe(local);
  expect(readFileSync(join(dir, "src/app.ts"), "utf8")).toBe("uncommitted edit");
  expectAnalysisClean();
});

it("refuses open tickets before the lookup or Analysis", async () => {
  const report = configureAnalysis();
  pushRemoteCommit(featureBranch, [
    [".scratch/csv-export/issues/03-open.md", ticketText("03: Open", "needs-info")],
  ]);
  const state = fakePublisher();
  await expect(finishWith(state)).rejects.toThrow("csv-export/03");
  expect(state.findCalls).toEqual([]);
  expect(existsSync(report)).toBe(false);
});

it("reports a failed publisher lookup before Analysis starts", async () => {
  const report = configureAnalysis();
  const state = fakePublisher();
  state.publisher.findOpenPullRequest = () => Promise.reject(new Error("Lookup failed"));
  await expect(finishWith(state)).rejects.toThrow("Lookup failed");
  expect(existsSync(report)).toBe(false);
  expectNoPublication(state);
});

it.each([false, true])(
  "refuses publication after Analysis fails (existing PR: %s)",
  async (existing) => {
    const report = configureAnalysis(8);
    const state = existing ? withExistingBody("Keep this body") : fakePublisher();
    await expect(finishWith(state)).rejects.toThrow(
      /Analysis refused.*Fix the feature branch or add tickets.*isengard finish/s,
    );
    expect(existsSync(report)).toBe(true);
    expectNoPublication(state);
    if (existing) expect(state.prs.at(0)?.body).toBe("Keep this body");
    expectAnalysisClean();
  },
);

it("warns and publishes only the public disposition when Analysis is unavailable", async () => {
  configureAnalysis(75);
  const state = fakePublisher();
  const result = await finishWith(state);
  expect(result.warnings.join("\n")).toContain("Analysis could not be completed");
  const body = state.opened.at(0)?.body;
  expect(body).toContain("Analysis was not completed.");
  expect(body).not.toContain("The analyzer could not be reached");
  expect(body).not.toContain(fakeCredential);
  expect(body).not.toContain("analyze.sh");
});

it("refuses when the feature branch moves during Analysis, including after an Analysis refusal", async () => {
  configureAnalysis(8);
  const state = withExistingBody("Keep this body");
  await expect(
    finishWith(state, {
      log: (line) => {
        if (line === "analysis output: ***")
          pushRemoteCommit(featureBranch, [["later.txt", "advance"]]);
      },
    }),
  ).rejects.toThrow(/origin\/feature\/csv-export.*moved.*isengard finish/s);
  expectNoPublication(state);
  expect(state.prs.at(0)?.body).toBe("Keep this body");
  expectAnalysisClean();
});

it("repeats the merge check when the base moves during Analysis", async () => {
  configureAnalysis();
  pushRemoteCommit(featureBranch, [["src/app.ts", "feature side"]]);
  const state = fakePublisher();
  await expect(
    finishWith(state, {
      log: (line) => {
        if (line === "analysis output: ***")
          pushRemoteCommit("main", [["src/app.ts", "base side"]]);
      },
    }),
  ).rejects.toThrow(/would conflict:[\s\S]*src\/app\.ts/);
  expectNoPublication(state);
});

it("publishes when a moved base still passes the ticket and merge checks", async () => {
  configureAnalysis();
  const before = git(remote, "--git-dir", remote, "rev-parse", "main");
  const state = fakePublisher();
  await finishWith(state, {
    log: (line) => {
      if (line === "analysis output: ***") pushRemoteCommit("main", [["later.txt", "advance"]]);
    },
  });
  const after = git(remote, "--git-dir", remote, "rev-parse", "main");
  expect(after).not.toBe(before);
  expect(git(dir, "rev-parse", "refs/remotes/origin/main")).toBe(after);
  expect(state.opened.at(0)?.body).toContain("Analysis passed on commit");
});

it("skips Analysis and the second fetch when explicitly requested", async () => {
  const report = configureAnalysis(8);
  const state = fakePublisher();
  const find = state.publisher.findOpenPullRequest.bind(state.publisher);
  const base = git(dir, "rev-parse", "refs/remotes/origin/main");
  state.publisher.findOpenPullRequest = (request) => {
    pushRemoteCommit("main", [["later.txt", "advance after fetch"]]);
    return find(request);
  };
  await finishWith(state, { skipAnalysis: true });
  expect(existsSync(report)).toBe(false);
  expect(git(dir, "rev-parse", "refs/remotes/origin/main")).toBe(base);
  expect(state.opened.at(0)?.body).toContain("Analysis was skipped.");
});

it("refuses --skip-analysis without configured Analysis before the lookup", async () => {
  const state = fakePublisher();
  await expect(finishWith(state, { skipAnalysis: true })).rejects.toThrow(
    /--skip-analysis.*configured/,
  );
  expect(state.findCalls).toEqual([]);
  expectNoPublication(state);
});

it("exits 1 for an Analysis refusal and accepts --skip-analysis through the CLI", () => {
  const report = configureAnalysis(8);
  const bin = mkdtempSync(join(tmpdir(), "isengard-finish-gh-"));
  extraDirs.push(bin);
  const calls = join(bin, "calls");
  writeFileSync(
    join(bin, "gh"),
    `#!/bin/sh
printf '%s %s\\n' "$1" "$2" >> "$FINISH_GH_CALLS"
case "$1 $2" in
  'pr list') printf '[]\\n' ;;
  'pr create') printf 'https://example.test/pull/1\\n' ;;
  *) exit 99 ;;
esac
`,
    { mode: 0o755 },
  );
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}`, FINISH_GH_CALLS: calls };
  const cli = join(import.meta.dirname, "../src/cli.ts");
  const refused = spawnSync(process.execPath, [cli, "finish"], { cwd: dir, encoding: "utf8", env });
  expect(refused.status).toBe(1);
  expect(refused.stderr).toContain("Analysis refused");
  expect(refused.stdout).toContain("analysis output: ***");
  expect(readFileSync(calls, "utf8")).toBe("pr list\n");
  expect(existsSync(report)).toBe(true);
  rmSync(report);

  const skipped = spawnSync(process.execPath, [cli, "finish", "--skip-analysis"], {
    cwd: dir,
    encoding: "utf8",
    env,
  });
  expect(skipped.status).toBe(0);
  expect(skipped.stdout).toContain("Final pull request opened");
  expect(readFileSync(calls, "utf8")).toBe("pr list\npr list\npr create\n");
  expect(existsSync(report)).toBe(false);
  expectAnalysisClean();
});

it.each([false, true])(
  "requires credentials before the lookup (skip: %s)",
  async (skipAnalysis) => {
    const report = configureAnalysis();
    vi.stubEnv("FINISH_ANALYZER_TOKEN", undefined);
    const state = fakePublisher();
    await expect(finishWith(state, { skipAnalysis })).rejects.toThrow(
      "Missing Analysis credential FINISH_ANALYZER_TOKEN",
    );
    expect(state.findCalls).toEqual([]);
    expect(existsSync(report)).toBe(false);
  },
);

const ticketSection = `${TICKET_LIST_START}\n- \`csv-export/01\`: 01: First ticket\n- \`csv-export/02\`: 02: Skipped ticket (wontfix, left out)\n${TICKET_LIST_END}`;
const oldList = `${TICKET_LIST_START}\nObsolete ticket list\n${TICKET_LIST_END}`;
const skippedSection = `${analysisStart}\nAnalysis was skipped.\n${review}\n${analysisEnd}`;

it("keeps a ticket title that quotes the legacy sentence when opening and refreshing", async () => {
  configureAnalysis();
  pushRemoteCommit(featureBranch, [
    [".scratch/csv-export/issues/01-first.md", ticketText(legacyChecks, "done")],
  ]);
  const state = fakePublisher();
  await finishWith(state, { skipAnalysis: true });
  const opened = state.opened.at(0)?.body;
  expect(opened).toContain(`- \`csv-export/01\`: ${legacyChecks}\n`);
  expect(opened).toContain(
    `## Checks\n\nEach ticket was reviewed and checked on its own on the feature branch.\n\n${skippedSection}`,
  );

  const existing = withExistingBody(`${oldList}\n\n## Checks\n\n${legacyChecks}\n\nFooter`);
  await finishWith(existing, { skipAnalysis: true });
  expect(existing.updated.at(0)?.body).toBe(
    `${ticketSection.replace("01: First ticket", legacyChecks)}\n\n## Checks\n\n${skippedSection}\n\nFooter`,
  );
});

it.each([
  [
    `Intro  \n${analysisStart}\nOld summary\n${analysisEnd}\nFooter \t\n${oldList}\n`,
    `Intro  \n${skippedSection}\nFooter \t\n${ticketSection}\n`,
  ],
  [
    `Intro. ${legacyChecks}\nFooter \t\n${oldList}`,
    `Intro. \n\n${skippedSection}\nFooter \t\n${ticketSection}`,
  ],
  [`Intro \t\n${oldList}\nFooter  `, `Intro \t\n${ticketSection}\nFooter  \n\n${skippedSection}`],
])(
  "refreshes the Analysis section and ticket list while preserving surrounding text",
  async (body, expected) => {
    configureAnalysis();
    const state = withExistingBody(body);
    await finishWith(state, { skipAnalysis: true });
    expect(state.updated).toEqual([{ number: 7, body: expected }]);
    expect(state.opened).toEqual([]);
  },
);

it("keeps an existing Analysis section verbatim when Analysis is disabled", async () => {
  const state = withExistingBody(
    `${oldList}\r\n\r\n${skippedSection.replaceAll("\n", "\r\n")}\r\nFooter  `,
  );
  await finishWith(state);
  expect(state.updated.at(0)?.body).toBe(
    `${ticketSection.replaceAll("\n", "\r\n")}\r\n\r\n${skippedSection.replaceAll("\n", "\r\n")}\r\nFooter  `,
  );
});

it("awaits cleanup and leaves an existing pull request alone on Ctrl-C during Analysis commands", async () => {
  const report = configureAnalysis(88);
  const state = withExistingBody("Keep this body");
  await expect(
    finishWith(state, {
      log: (line) => {
        if (line === "analysis output: ***") process.emit("SIGINT");
      },
    }),
  ).rejects.toThrow("Finish interrupted");
  expect(existsSync(report)).toBe(true);
  expectNoPublication(state);
  expectAnalysisClean();
});

it("awaits cleanup and opens nothing on Ctrl-C during sandbox setup", async () => {
  const started = join(dir, "setup-started");
  const report = configureAnalysis(0, [`touch '${started}'; sleep 30`]);
  const state = fakePublisher();
  const running = finishWith(state);
  const stopped = expect(running).rejects.toThrow("Finish interrupted");
  try {
    await vi.waitFor(
      () => {
        expect(existsSync(started)).toBe(true);
      },
      { timeout: timeLimit(10_000) },
    );
  } finally {
    process.emit("SIGINT");
    await stopped;
  }
  expect(existsSync(report)).toBe(false);
  expectNoPublication(state);
  expectAnalysisClean();
});
