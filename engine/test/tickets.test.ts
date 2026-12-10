import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { formatTickets, tickets } from "../src/overview.ts";
import { appendRecord, RECORD_SCHEMA_VERSION } from "../src/records.ts";
import { setWatchSection } from "../src/status.ts";
import { prepareBaseWorktree } from "../src/watch.ts";

let dir: string;
let remote: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const ticket = (title: string, blockedBy: string, status = "ready-for-agent") =>
  `# ${title}\n\n**Blocked by:** ${blockedBy}\n\n**Status:** ${status}\n`;

const file = (n: string, slug: string) => `.scratch/f/issues/${n}-${slug}.md`;

function branch(name: string, path: string, text: string) {
  git(dir, "checkout", "-q", "-b", name);
  writeFileSync(join(dir, path), text);
  git(dir, "commit", "-qam", "work on branch");
  git(dir, "checkout", "-q", "main");
}

const rec = (record: object) =>
  appendRecord(dir, { schemaVersion: RECORD_SCHEMA_VERSION, project: "p", ...record } as never);

const snapshot = () => {
  const walk = (d: string): string[] =>
    readdirSync(d, { withFileTypes: true }).flatMap((e) =>
      e.name === ".git" ? [] : e.isDirectory() ? walk(join(d, e.name)).map((p) => `${e.name}/${p}`) : [e.name],
    );
  return walk(dir).sort();
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-tickets-"));
  remote = mkdtempSync(join(tmpdir(), "isengard-tickets-remote-"));
  git(remote, "init", "--bare", "-b", "main");
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "Test");
  git(dir, "remote", "add", "origin", remote);
  mkdirSync(join(dir, ".scratch/f/issues"), { recursive: true });
  mkdirSync(join(dir, ".scratch/g/issues"), { recursive: true });
  writeFileSync(join(dir, ".scratch/f/spec.md"), "# Spec for f\n");
  writeFileSync(join(dir, file("01", "done")), ticket("Done one", "None", "done"));
  writeFileSync(join(dir, file("02", "blocked")), ticket("Blocked one", "04"));
  writeFileSync(join(dir, file("03", "ready")), ticket("Ready one", "01"));
  writeFileSync(join(dir, file("04", "human")), ticket("For a human", "None", "ready-for-human"));
  writeFileSync(join(dir, file("05", "asked")), ticket("Asked one", "None"));
  writeFileSync(join(dir, file("06", "answered")), ticket("Answered one", "None"));
  writeFileSync(join(dir, file("07", "review")), ticket("In review", "None"));
  writeFileSync(join(dir, file("08", "stuck")), ticket("Stuck one", "None"));
  writeFileSync(join(dir, file("09", "failed")), ticket("Failed one", "None"));
  writeFileSync(join(dir, ".scratch/g/issues/01-only.md"), ticket("Only one", "None"));
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "tickets");
  git(dir, "push", "-q", "-u", "origin", "main");

  const asked = ticket("Asked one", "None", "needs-info") +
    "\n## Questions\n\n### Question 1\n\n**What**: which one?\n";
  branch("sandcastle/f/05-asked", file("05", "asked"), asked);
  branch(
    "sandcastle/f/06-answered",
    file("06", "answered"),
    asked.replace("needs-info", "ready-for-agent") + "\n**Answer** (2026-01-01):\n\nthis one\n",
  );
  branch("sandcastle/f/07-review", file("07", "review"), ticket("In review", "None", "done"));
  branch("sandcastle/f/08-stuck", file("08", "stuck"), ticket("Stuck one", "None", "in-progress"));
  rec({ kind: "run", session: "s", ticket: "f/06", role: "implementer", outcome: "asked", question: 1 });
  rec({ kind: "ticket", session: "s", ticket: "f/08", outcome: "blocked", ticketBlob: null });
  rec({ kind: "ticket", session: "s", ticket: "f/09", outcome: "failed", ticketBlob: git(dir, "rev-parse", `main:${file("09", "failed")}`) });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(remote, { recursive: true, force: true });
});

const states = (overview: ReturnType<typeof tickets>, slug = "f") =>
  Object.fromEntries(overview.features.find((f) => f.slug === slug)!.tickets.map((t) => [t.id, [t.state, t.reason]]));

describe("isengard tickets", () => {
  it("lists every feature and ticket with its state and the reason a session gives", () => {
    const before = snapshot();
    const overview = tickets({ cwd: dir });

    expect(overview).toMatchObject({ schemaVersion: 1, base: "main", source: "local" });
    expect(overview.features.map((f) => [f.slug, f.specPath])).toEqual([["f", ".scratch/f/spec.md"], ["g", null]]);
    expect(states(overview)).toEqual({
      "f/01": ["done", "done"],
      "f/02": ["blocked", "blocked by 04"],
      "f/03": ["ready", null],
      "f/04": ["not-for-agent", "status is ready-for-human, not ready-for-agent"],
      "f/05": ["waiting-for-answer", "waiting for an answer"],
      "f/06": ["answered", null],
      "f/07": ["awaiting-review", "branch sandcastle/f/07-review already exists, awaiting review"],
      "f/08": ["skipped", "stopped without finishing or asking (status in-progress), no pull request; see branch sandcastle/f/08-stuck"],
      "f/09": ["ready", null],
    });
    expect(states(overview, "g")).toEqual({ "g/01": ["ready", null] });
    const f03 = overview.features[0].tickets.find((t) => t.id === "f/03")!;
    expect(f03).toEqual({
      id: "f/03",
      path: file("03", "ready"),
      title: "Ready one",
      status: "ready-for-agent",
      blockedBy: ["f/01"],
      ready: true,
      state: "ready",
      reason: null,
    });
    expect(overview.features[0].tickets.find((t) => t.id === "f/02")!.ready).toBe(false);
    expect(snapshot()).toEqual(before);
  });

  it("reads .isengard/base and origin/<base>, with the watch's skips, while a watch is alive, and fetches nothing", () => {
    prepareBaseWorktree(dir, "origin/main");
    setWatchSection(dir, {
      pid: process.pid,
      startedAt: new Date().toISOString(),
      lastCheckAt: null,
      nextCheckAt: null,
      intervalMinutes: 5,
      fetchFailure: null,
      startedToday: 0,
      maxTicketsPerDay: 10,
      skipped: [],
    });
    const clone = mkdtempSync(join(tmpdir(), "isengard-tickets-clone-"));
    git(clone, "clone", "-q", remote, ".");
    git(clone, "config", "user.email", "t@example.com");
    git(clone, "config", "user.name", "Test");
    writeFileSync(join(clone, file("03", "ready")), ticket("Ready one", "01", "done"));
    git(clone, "commit", "-qam", "merged elsewhere");
    git(clone, "push", "-q", "origin", "main");
    rmSync(clone, { recursive: true, force: true });
    const originBefore = git(dir, "rev-parse", "origin/main");
    writeFileSync(join(dir, file("03", "ready")), ticket("Ready one", "01", "wontfix"));
    git(dir, "commit", "-qam", "local only");

    const overview = tickets({ cwd: dir });

    expect(overview.source).toBe("origin");
    expect(states(overview)["f/03"]).toEqual(["ready", null]);
    expect(states(overview)["f/09"]).toEqual([
      "skipped",
      "needs a human after failed; change the ticket or run `isengard retry f/09`",
    ]);
    expect(git(dir, "rev-parse", "origin/main")).toBe(originBefore);
    expect(formatTickets(overview)).toContain("f/09  skipped  Failed one - needs a human after failed");
  });
});
