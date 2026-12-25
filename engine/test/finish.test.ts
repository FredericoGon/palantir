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
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { finish } from "../src/adapters/finish.ts";
import { TICKET_LIST_END, TICKET_LIST_START } from "../src/core/final-pull-request.ts";
import type { OpenPullRequest, Publisher, PullRequestRequest } from "../src/publisher.ts";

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
    expect(usage.stderr).toContain("isengard finish");

    const extraArg = spawnSync(process.execPath, [cliPath, "finish", "extra"], {
      cwd: dir,
      encoding: "utf8",
    });
    expect(extraArg.status).toBe(2);
    expect(extraArg.stderr).toContain("Usage: isengard finish");

    write(".isengard/config.json", JSON.stringify({ baseBranch: "main", sandbox: "no-sandbox" }));
    const refused = spawnSync(process.execPath, [cliPath, "finish"], {
      cwd: dir,
      encoding: "utf8",
    });
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("featureBranch");
  });
});
