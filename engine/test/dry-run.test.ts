import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tickets } from "../src/overview.ts";
import { run } from "../src/session.ts";
import { planPullRequestBody, ticketsOnBranch } from "../src/tickets.ts";

let dir: string;
let remote: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function ticket(
  feature: string,
  file: string,
  opts: { status: string; blockedBy?: string; style?: "bold" | "plain" | "boldname" },
): void {
  const label = (name: string, value: string) =>
    opts.style === "plain"
      ? `${name}: ${value}`
      : opts.style === "boldname"
        ? `**${name}**: ${value}`
        : `**${name}:** ${value}`;
  const path = join(dir, ".scratch", feature, "issues", file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    `# Title of ${file}\n\n${label("Blocked by", opts.blockedBy ?? "None (can start immediately)")}\n\n${label("Status", opts.status)}\n`,
  );
}

const commit = (message = "tickets") => {
  git(dir, "add", "-A");
  git(dir, "commit", "-m", message);
};

async function dryRun() {
  const logs: string[] = [];
  const warnings: string[] = [];
  const result = await run({
    cwd: dir,
    dryRun: true,
    log: (l) => logs.push(l),
    warn: (w) => warnings.push(w),
  });
  return { ready: result.ready.map((t) => `${t.path} -> ${t.branch}`), logs, warnings };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-"));
  remote = mkdtempSync(join(tmpdir(), "isengard-remote-"));
  git(remote, "init", "--bare", "-b", "main");
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "Test");
  git(dir, "remote", "add", "origin", remote);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(remote, { recursive: true, force: true });
});

describe("isengard run --dry-run", () => {
  it("lists ready tickets with their default branches, ordered by feature then number", async () => {
    ticket("b-feature", "01-first.md", { status: "ready-for-agent" });
    ticket("a-feature", "10-tenth.md", { status: "ready-for-agent" });
    ticket("a-feature", "02-second.md", { status: "ready-for-agent" });
    commit();

    const { ready } = await dryRun();
    expect(ready).toEqual([
      ".scratch/a-feature/issues/02-second.md -> sandcastle/a-feature/02-second",
      ".scratch/a-feature/issues/10-tenth.md -> sandcastle/a-feature/10-tenth",
      ".scratch/b-feature/issues/01-first.md -> sandcastle/b-feature/01-first",
    ]);
  });

  it("changes nothing in the repo", async () => {
    ticket("f", "01-a.md", { status: "ready-for-agent" });
    commit();
    const before = [git(dir, "status", "--porcelain"), git(dir, "branch", "-a"), git(dir, "rev-parse", "HEAD")];
    await dryRun();
    expect([git(dir, "status", "--porcelain"), git(dir, "branch", "-a"), git(dir, "rev-parse", "HEAD")]).toEqual(before);
  });

  it("does not list tickets that are not ready-for-agent", async () => {
    ticket("f", "01-a.md", { status: "needs-triage" });
    ticket("f", "02-b.md", { status: "done" });
    ticket("f", "03-c.md", { status: "ready-for-human" });
    commit();
    expect((await dryRun()).ready).toEqual([]);
  });

  it.each(["bold", "plain", "boldname"] as const)("understands the %s ticket format", async (style) => {
    ticket("f", "01-a.md", { status: "done", style });
    ticket("f", "02-b.md", { status: "ready-for-agent", blockedBy: "01", style });
    ticket("f", "03-c.md", { status: "ready-for-agent", style });
    commit();
    expect((await dryRun()).ready).toEqual([
      ".scratch/f/issues/02-b.md -> sandcastle/f/02-b",
      ".scratch/f/issues/03-c.md -> sandcastle/f/03-c",
    ]);
  });

  it("understands a list of blockers", async () => {
    ticket("f", "01-a.md", { status: "done" });
    ticket("f", "03-c.md", { status: "done" });
    ticket("f", "04-d.md", { status: "ready-for-agent", blockedBy: "01, 03" });
    commit();
    expect((await dryRun()).ready).toEqual([".scratch/f/issues/04-d.md -> sandcastle/f/04-d"]);
  });

  it("does not list a ticket blocked by a ticket that is not done on the base branch", async () => {
    ticket("f", "01-a.md", { status: "done" });
    ticket("f", "02-b.md", { status: "ready-for-human" });
    ticket("f", "03-c.md", { status: "ready-for-agent", blockedBy: "01, 02" });
    commit();
    expect((await dryRun()).ready).toEqual([]);
  });

  it("treats a blocker done only on another branch as not done", async () => {
    ticket("f", "01-a.md", { status: "ready-for-agent" });
    ticket("f", "02-b.md", { status: "ready-for-agent", blockedBy: "01" });
    commit();
    git(dir, "checkout", "-b", "sandcastle/f/01-a");
    ticket("f", "01-a.md", { status: "done" });
    commit("done");
    git(dir, "checkout", "main");
    ticket("f", "01-a.md", { status: "ready-for-agent" });
    const { ready } = await dryRun();
    expect(ready).toEqual([]);
  });

  it("does not list a ticket whose blocker is missing, and warns naming it", async () => {
    ticket("f", "02-b.md", { status: "ready-for-agent", blockedBy: "07" });
    commit();
    git(dir, "push", "origin", "main");
    const { ready, warnings } = await dryRun();
    expect(ready).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("07");
    expect(warnings[0]).toContain("02-b.md");
  });

  it("skips a ticket whose branch exists locally, saying it is awaiting review", async () => {
    ticket("f", "01-a.md", { status: "ready-for-agent" });
    commit();
    git(dir, "branch", "sandcastle/f/01-a");
    const { ready, logs } = await dryRun();
    expect(ready).toEqual([]);
    expect(logs.join("\n")).toMatch(/01-a\.md.*awaiting review/);
  });

  it("skips a ticket whose branch exists only on the remote", async () => {
    ticket("f", "01-a.md", { status: "ready-for-agent" });
    commit();
    git(dir, "push", "origin", "main:sandcastle/f/01-a");
    const { ready, logs } = await dryRun();
    expect(ready).toEqual([]);
    expect(logs.join("\n")).toMatch(/01-a\.md.*awaiting review/);
  });

  it("uses the configured base branch and branch pattern", async () => {
    git(dir, "checkout", "-b", "develop");
    ticket("f", "01-a.md", { status: "done" });
    ticket("f", "02-b.md", { status: "ready-for-agent", blockedBy: "01" });
    mkdirSync(join(dir, ".isengard"));
    writeFileSync(
      join(dir, ".isengard", "config.json"),
      JSON.stringify({ baseBranch: "develop", branchPattern: "ticket/{feature}-{name}" }),
    );
    commit();
    expect((await dryRun()).ready).toEqual([".scratch/f/issues/02-b.md -> ticket/f-02-b"]);
  });

  it("rejects a config with an unknown key", async () => {
    mkdirSync(join(dir, ".isengard"));
    writeFileSync(join(dir, ".isengard", "config.json"), JSON.stringify({ nope: 1 }));
    commit();
    await expect(dryRun()).rejects.toThrow(/unknown key "nope"/);
  });
});

describe("blockers across features", () => {
  it("waits for the named ticket to be done on the base", async () => {
    ticket("search", "01-local.md", { status: "ready-for-human" });
    ticket("search", "02-local.md", { status: "done" });
    ticket("search", "03-local.md", { status: "done" });
    ticket("search", "04-search.md", { status: "ready-for-agent", blockedBy: "01, search/2, csv-2/3" });
    ticket("csv-2", "03-export.md", { status: "ready-for-human" });
    commit();

    expect(tickets({ cwd: dir }).features.flatMap((f) => f.tickets).find((t) => t.id === "search/04")).toMatchObject({
      blockedBy: ["search/01", "search/02", "csv-2/03"],
      reason: "blocked by 01, blocked by csv-2/03",
      ready: false,
    });

    ticket("search", "01-local.md", { status: "done" });
    commit("finish local blocker");
    ticket("csv-2", "03-export.md", { status: "done" });
    expect((await dryRun()).ready).toEqual([]);
    commit("finish export blocker");
    expect((await dryRun()).ready).toEqual([
      ".scratch/search/issues/04-search.md -> sandcastle/search/04-search",
    ]);
  });

  it("warns with the full id of a missing blocker", async () => {
    ticket("search", "03-local.md", { status: "done" });
    ticket("search", "04-search.md", { status: "ready-for-agent", blockedBy: "csv-export/03" });
    commit();
    git(dir, "push", "origin", "main");

    const { ready, warnings } = await dryRun();
    expect(ready).toEqual([]);
    expect(warnings).toContain(
      "Warning: .scratch/search/issues/04-search.md: blocker csv-export/03 not found, treating ticket as not ready",
    );
  });

  it("finds blockers in Git with non-ASCII feature and ticket names", async () => {
    ticket("search", "01-search.md", { status: "ready-for-agent", blockedBy: "données/03, export/03" });
    ticket("données", "03-table.md", { status: "done" });
    ticket("export", "03-résumé.md", { status: "done" });
    commit();
    git(dir, "push", "origin", "main");

    expect(await dryRun()).toMatchObject({
      ready: [".scratch/search/issues/01-search.md -> sandcastle/search/01-search"],
      warnings: [],
    });
  });

  it("formats plan blockers from committed ticket files", () => {
    ticket("search", "01-local.md", { status: "done" });
    ticket("search", "02-empty.md", { status: "done", blockedBy: "" });
    ticket("search", "03-search.md", { status: "ready-for-agent", blockedBy: "01, search/2, csv-2/3" });
    commit();

    const body = planPullRequestBody(".scratch/search/spec.md", ticketsOnBranch(dir, "main", "search", ".scratch"));
    expect(body).toContain("Title of 01-local.md (blocked by: none)");
    expect(body).toContain("Title of 02-empty.md (blocked by: none)");
    expect(body).toContain("Title of 03-search.md (blocked by: 01, 02, csv-2/03)");
  });
});

describe("dry run status", () => {
  it("writes no live status", async () => {
    ticket("f", "01-a.md", { status: "ready-for-agent" });
    commit();
    await dryRun();
    expect(existsSync(join(dir, ".isengard"))).toBe(false);
  });
});
