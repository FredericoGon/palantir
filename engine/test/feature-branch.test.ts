import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claimHolder } from "../src/adapters/project-claim.ts";
import { ConfigError } from "../src/config.ts";
import { tickets } from "../src/overview.ts";
import { plan } from "../src/plan.ts";
import type { PullRequestOpener, PullRequestRequest } from "../src/publisher.ts";
import { run } from "../src/session.ts";

let dir: string;
let remote: string;
let elsewhere: string;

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

const ticketText = (title: string, blockedBy: string) =>
  `# ${title}\n\n**Blocked by:** ${blockedBy}\n\n**Status:** ready-for-agent\n`;

/** A fake agent that runs a shell script in the ticket's worktree instead of calling a model. */
function fakeAgent(script: string): AgentProvider {
  return {
    name: "fake",
    env: {},
    captureSessions: false,
    buildPrintCommand: () => ({ command: `sh -c '${script.replaceAll("'", "'\\''")}'` }),
    parseStreamLine: () => [],
  };
}

/** The implementer marks `csv/01` done and commits. */
const FINISH_TICKET = `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** done/' .scratch/csv/issues/01-first.md && git add -A && git commit -qm work`;

function fakePublisher(push = true) {
  const requests: PullRequestRequest[] = [];
  const publisher: PullRequestOpener = {
    openPullRequest(request) {
      requests.push(request);
      if (push) git(request.cwd, "push", "-u", "origin", request.branch);
      return Promise.resolve(`https://example.test/pull/${String(requests.length)}`);
    },
  };
  return { requests, publisher };
}

function runOn(extra: Partial<Parameters<typeof run>[0]> = {}, push = true) {
  const { requests, publisher } = fakePublisher(push);
  const logs: string[] = [];
  const started: string[] = [];
  const promise = run({
    cwd: dir,
    dryRun: false,
    log: (l) => logs.push(l),
    warn: (l) => logs.push(l),
    agent: (role) => {
      started.push(role);
      return fakeAgent(role === "reviewer" ? "true" : FINISH_TICKET);
    },
    sandbox: noSandbox(),
    publisher,
    ...extra,
  });
  return { requests, logs, started, promise };
}

function planOn(feature: string) {
  const { requests, publisher } = fakePublisher();
  const started: string[] = [];
  const planner = `mkdir -p .scratch/${feature}/issues && printf '${ticketText("01: One", "None")}' > .scratch/${feature}/issues/01-one.md && git add -A && git commit -qm tickets`;
  const promise = plan({
    cwd: dir,
    feature,
    log: quiet,
    warn: quiet,
    agent: (role) => {
      started.push(role);
      return fakeAgent(role === "reviewer" ? "true" : planner);
    },
    sandbox: noSandbox(),
    publisher,
  });
  return { requests, started, promise };
}

/** Nothing was claimed or recorded. */
function expectNothingLeft() {
  expect(claimHolder(dir)).toBeUndefined();
  expect(existsSync(join(dir, ".isengard/runs.jsonl"))).toBe(false);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-feature-"));
  remote = mkdtempSync(join(tmpdir(), "isengard-feature-remote-"));
  elsewhere = join(mkdtempSync(join(tmpdir(), "isengard-feature-wt-")), "other");
  git(remote, "init", "--bare", "-b", "main");
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "Test");
  git(dir, "remote", "add", "origin", remote);
  write(".isengard/config.json", JSON.stringify({ featureBranch: "feature/{feature}" }));
  write(".scratch/csv/issues/01-first.md", ticketText("01: First", "None"));
  write(".scratch/csv/issues/02-second.md", ticketText("02: Second", "01"));
  write(".scratch/other/issues/01-elsewhere.md", ticketText("01: Elsewhere", "None"));
  commitAll("tickets");
  git(dir, "push", "-q", "origin", "main");
  git(dir, "switch", "-q", "-c", "feature/csv", "--no-track", "origin/main");
  write(".scratch/csv/spec.md", "# Spec: CSV export\n\n**Status:** planned\n");
  commitAll("spec");
  git(dir, "push", "-q", "-u", "origin", "feature/csv");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(remote, { recursive: true, force: true });
  rmSync(dirname(elsewhere), { recursive: true, force: true });
});

describe("on a feature branch", () => {
  it("tickets lists only the feature, with the feature branch as its base", () => {
    const overview = tickets({ cwd: dir });
    expect(overview.base).toBe("feature/csv");
    expect(overview.features.map((f) => f.slug)).toEqual(["csv"]);
    expect(overview.features.flatMap((f) => f.tickets.map((t) => [t.id, t.state]))).toEqual([
      ["csv/01", "ready"],
      ["csv/02", "blocked"],
    ]);
  });

  it("run runs only the feature's ticket, cut from the feature branch, with its pull request into it", async () => {
    const { requests, promise } = runOn();
    const result = await promise;
    expect(result.results.map((r) => [r.ticket.id, r.outcome])).toEqual([["csv/01", "done"]]);
    expect(requests.map((r) => [r.branch, r.base])).toEqual([
      ["sandcastle/csv/01-first", "feature/csv"],
    ]);
    expect(git(dir, "merge-base", "--is-ancestor", "feature/csv", "sandcastle/csv/01-first")).toBe(
      "",
    );
    expect(git(dir, "branch", "--list", "sandcastle/other/01-elsewhere")).toBe("");
    expect(git(dir, "rev-parse", "main")).toBe(git(dir, "rev-parse", "origin/main"));
  });

  it("a ticket becomes ready once its blocker is merged into the feature branch", async () => {
    await runOn().promise;
    expect(
      tickets({ cwd: dir })
        .features.at(0)
        ?.tickets.map((t) => t.state),
    ).toEqual(["awaiting-review", "blocked"]);
    git(dir, "merge", "-q", "--ff-only", "sandcastle/csv/01-first");
    git(dir, "push", "-q", "origin", "feature/csv");
    const states = tickets({ cwd: dir })
      .features.at(0)
      ?.tickets.map((t) => [t.id, t.state]);
    expect(states).toContainEqual(["csv/02", "ready"]);
    expect(git(dir, "show", "main:.scratch/csv/issues/01-first.md")).toContain("ready-for-agent");
  });

  it("plan cuts the plan branch from the feature branch and opens its pull request into it", async () => {
    git(dir, "switch", "-q", "-c", "feature/new", "--no-track", "origin/main");
    write(".scratch/new/spec.md", "# Spec: New\n\n**Status:** ready-for-planner\n");
    commitAll("spec");
    git(dir, "push", "-q", "-u", "origin", "feature/new");
    const { requests, promise } = planOn("new");
    expect(await promise).toMatchObject({ outcome: "done" });
    expect(requests.map((r) => [r.branch, r.base])).toEqual([
      ["sandcastle/new/plan", "feature/new"],
    ]);
    expect(git(dir, "merge-base", "--is-ancestor", "feature/new", "sandcastle/new/plan")).toBe("");
  });
});

it("checks another feature's blocker on the feature branch without listing or running that feature", async () => {
  const blocker = ".scratch/other/issues/01-elsewhere.md";
  write(".scratch/csv/issues/01-first.md", ticketText("01: First", "other/01"));
  write(".scratch/other/issues/02-elsewhere.md", ticketText("02: Elsewhere", "None"));
  commitAll("add cross-feature blocker");

  const overview = tickets({ cwd: dir });
  expect(overview.features.map((f) => f.slug)).toEqual(["csv"]);
  expect(overview.features.at(0)?.tickets.find((t) => t.id === "csv/01")).toMatchObject({
    state: "blocked",
    reason: "blocked by other/01",
  });

  write(blocker, ticketText("01: Elsewhere", "None").replace("ready-for-agent", "done"));
  commitAll("finish blocker on feature branch");
  git(dir, "push", "-q", "origin", "feature/csv");
  expect(git(dir, "show", `main:${blocker}`)).toContain("ready-for-agent");
  const { requests, promise } = runOn();
  const result = await promise;
  expect(result.results.map((r) => [r.ticket.id, r.outcome])).toEqual([["csv/01", "done"]]);
  expect(requests.map((r) => r.branch)).toEqual(["sandcastle/csv/01-first"]);
  expect(git(dir, "branch", "--list", "sandcastle/other/*")).toBe("");
});

describe("another feature is refused, naming the branch to check out", () => {
  it("run other/01 when the branch exists", async () => {
    git(dir, "branch", "feature/other", "main");
    const { started, promise } = runOn({ ticket: "other/01" });
    await expect(promise).rejects.toThrow(
      /feature other .*branch feature\/other, which isn't checked out here.*git switch feature\/other/,
    );
    expect(started).toEqual([]);
    expectNothingLeft();
  });

  it("plan other when the branch exists only on origin", async () => {
    git(dir, "push", "-q", "origin", "main:feature/other");
    write(".scratch/other/spec.md", "# Spec\n\n**Status:** ready-for-planner\n");
    const { started, promise } = planOn("other");
    await expect(promise).rejects.toThrow(/git switch feature\/other/);
    expect(started).toEqual([]);
    expectNothingLeft();
  });

  it("run other/01 when origin has the branch but it was never fetched: commands that work", async () => {
    git(dir, "push", "-q", "origin", "main:feature/other");
    git(dir, "update-ref", "-d", "refs/remotes/origin/feature/other");
    await expect(runOn({ ticket: "other/01" }).promise).rejects.toThrow(
      /git fetch origin, then git switch feature\/other/,
    );
    expectNothingLeft();
    git(dir, "fetch", "-q", "origin");
    git(dir, "switch", "-q", "feature/other");
    expect(git(dir, "branch", "--show-current")).toBe("feature/other");
  });

  it("run other/01 when the branch is missing: the commands that create it, with --no-track", async () => {
    await expect(runOn({ ticket: "other/01" }).promise).rejects.toThrow(
      /git switch -c feature\/other --no-track origin\/main, then git push -u origin feature\/other/,
    );
    expectNothingLeft();
  });

  it("run other/01 when the branch is checked out in another worktree: its path", async () => {
    git(dir, "worktree", "add", "-q", "-b", "feature/other", elsewhere, "main");
    const error = await runOn({ ticket: "other/01" }).promise.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).toContain(`worktree ${realpathSync(elsewhere)}`);
    expect(String(error)).not.toContain("git switch");
    expectNothingLeft();
  });
});

describe("not on a feature branch", () => {
  it("tickets, run and plan refuse with how to check out or create one, in 300 characters", async () => {
    git(dir, "switch", "-q", "main");
    let message = "";
    try {
      tickets({ cwd: dir });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("main doesn't match feature/{feature}");
    expect(message).toContain("git switch feature/<feature>");
    expect(message).toContain("--no-track origin/main");
    expect(message.length).toBeLessThanOrEqual(300);
    const { started, promise } = runOn();
    await expect(promise).rejects.toThrow(/main doesn't match feature\/\{feature\}/);
    await expect(planOn("csv").promise).rejects.toThrow(
      /feature\/csv, which isn't checked out here.*git switch feature\/csv/,
    );
    expect(started).toEqual([]);
    expectNothingLeft();
  });
});

describe("origin and the feature branch", () => {
  it("run and plan refuse a feature branch origin lacks, before an agent starts", async () => {
    git(dir, "switch", "-q", "-c", "feature/new", "--no-track", "origin/main");
    write(".scratch/new/spec.md", "# Spec: New\n\n**Status:** ready-for-planner\n");
    write(".scratch/new/issues/01-one.md", ticketText("01: One", "None"));
    commitAll("new");
    const { started, promise } = runOn();
    await expect(promise).rejects.toThrow(
      "origin has no branch feature/new, so the pull requests would have nowhere to go. Push it first: git push -u origin feature/new",
    );
    const planned = planOn("new");
    await expect(planned.promise).rejects.toThrow(/git push -u origin feature\/new/);
    expect([...started, ...planned.started]).toEqual([]);
    expectNothingLeft();
  });

  it("with origin out of reach, run warns and carries on as today", async () => {
    git(dir, "remote", "set-url", "origin", join(remote, "gone"));
    const { requests, logs, promise } = runOn({}, false);
    const result = await promise;
    expect(result.results.map((r) => [r.ticket.id, r.outcome])).toEqual([["csv/01", "done"]]);
    expect(requests.map((r) => r.base)).toEqual(["feature/csv"]);
    expect(logs.some((l) => l.startsWith("Warning: cannot fetch feature/csv from origin"))).toBe(
      true,
    );
  });
});

describe("the featureBranch setting", () => {
  const refusal = (featureBranch: unknown, extra: Record<string, unknown> = {}) => {
    write(".isengard/config.json", JSON.stringify({ featureBranch, ...extra }));
    try {
      tickets({ cwd: dir });
    } catch (error) {
      return error;
    }
    return undefined;
  };

  it.each([
    ["no {feature}", "feature/csv", {}],
    ["{feature} twice", "{feature}/{feature}", {}],
    ["a folder clash with the ticket branches", "sandcastle/{feature}", {}],
    ["a folder clash with the base branch", "main/{feature}", {}],
    ["a match of the base branch", "{feature}", {}],
    ["a match of a ticket branch", "t-{feature}", { branchPattern: "t-{feature}-{name}" }],
    ["not a string", 3, {}],
  ])(
    "refuses %s with a configuration error that names the key",
    (_, value, extra: Record<string, unknown>) => {
      const error = refusal(value, extra);
      expect(error).toBeInstanceOf(ConfigError);
      expect(String(error)).toContain('.isengard/config.json: "featureBranch"');
    },
  );
});
