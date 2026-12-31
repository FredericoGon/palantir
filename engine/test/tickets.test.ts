import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { formatLocalDateTime } from "../src/core/quota.ts";
import { formatTickets, tickets } from "../src/overview.ts";
import type { PullRequestOpener } from "../src/publisher.ts";
import { appendRecord, RECORD_SCHEMA_VERSION } from "../src/records.ts";
import { run } from "../src/session.ts";
import { setWatchSection } from "../src/status.ts";
import { prepareBaseWorktree } from "../src/watch.ts";
import { holdCodex } from "../src/adapters/codex-hold.ts";
import { holdClaim } from "./hold-claim.ts";
import { restoreIsengardHome } from "./codex-hold-fixture.ts";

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

    expect(overview).toMatchObject({ schemaVersion: 10, base: "main", source: "local", featureBranch: null });
    expect(overview.features.map((f) => [f.slug, f.specPath])).toEqual([["f", ".scratch/f/spec.md"], ["g", null]]);
    expect(states(overview)).toEqual({
      "f/01": ["done", "done"],
      "f/02": ["blocked", "blocked by 04"],
      "f/03": ["ready", null],
      "f/04": ["not-for-agent", "status is ready-for-human, not ready-for-agent"],
      "f/05": ["waiting-for-answer", "waiting for an answer"],
      "f/06": ["answered", null],
      "f/07": ["awaiting-review", "branch sandcastle/f/07-review already exists, awaiting review"],
      "f/08": [
        "branch-kept",
        "stopped without finishing or asking (status in-progress); branch sandcastle/f/08-stuck kept with 1 commit, no pull request. Run `isengard retry f/08` to start over.",
      ],
      "f/09": ["ready", null],
    });
    expect(states(overview, "g")).toEqual({ "g/01": ["ready", null] });
    const f03 = overview.features.at(0)?.tickets.find((t) => t.id === "f/03");
    expect(f03).toEqual({
      id: "f/03",
      path: file("03", "ready"),
      title: "Ready one",
      branch: "sandcastle/f/03-ready",
      status: "ready-for-agent",
      blockedBy: ["f/01"],
      ready: true,
      state: "ready",
      reason: null,
      provider: "claude-code",
      paused: null,
      pullRequest: null,
      commitsAhead: null,
      lastFix: null,
      size: null,
      estimate: null,
      estimatesByProvider: { "claude-code": null },
    });
    expect(overview.features.flatMap((f) => f.tickets).every((t) => t.pullRequest === null)).toBe(true);
    expect(overview.features.at(0)?.tickets.find((t) => t.id === "f/02")?.ready).toBe(false);
    expect(snapshot()).toEqual(before);
  });

  it("gives each ticket's branch and each feature's plan branch, and keeps look-again awaiting review", () => {
    rec({ kind: "ticket", session: "s", ticket: "f/07", outcome: "look-again", ticketBlob: null });
    const overview = tickets({ cwd: dir });
    expect(overview.schemaVersion).toBe(10);
    expect(overview.features.map((f) => f.planBranch)).toEqual(["sandcastle/f/plan", "sandcastle/g/plan"]);
    expect(overview.features.at(0)?.tickets.find((t) => t.id === "f/07")?.branch).toBe("sandcastle/f/07-review");
    expect(states(overview)["f/07"]).toEqual([
      "awaiting-review",
      "branch sandcastle/f/07-review was updated by a merge; look again and merge once more",
    ]);
  });

  it("reports each plan state of a spec and lists the specs waiting to be planned at the top", () => {
    const spec = (status: string, extra = "") => `# Spec\n\n**Status:** ${status}\n${extra}`;
    const specPath = (slug: string) => `.scratch/${slug}/spec.md`;
    const asked = "\n## Questions\n\n### Question 1\n\n**What**: which?\n";
    for (const slug of ["p-ready", "p-asked", "p-answered", "p-review", "p-empty", "p-done", "p-draft"]) {
      mkdirSync(join(dir, ".scratch", slug), { recursive: true });
      const status = slug === "p-done" ? "planned" : slug === "p-draft" ? "ready-for-agent" : "ready-for-planner";
      writeFileSync(join(dir, specPath(slug)), spec(status));
    }
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "specs");
    branch("sandcastle/p-asked/plan", specPath("p-asked"), spec("needs-info", asked));
    branch(
      "sandcastle/p-answered/plan",
      specPath("p-answered"),
      spec("ready-for-planner", asked + "\n**Answer** (2026-01-01):\n\nthis\n"),
    );
    rec({ kind: "run", session: "s", ticket: "p-answered/plan", role: "planner", outcome: "asked", question: 1 });
    branch("sandcastle/p-review/plan", specPath("p-review"), spec("planned"));
    git(dir, "branch", "sandcastle/p-empty/plan", "main");

    const overview = tickets({ cwd: dir });
    const plans = Object.fromEntries(overview.features.map((f) => [f.slug, [f.specStatus, f.plan]]));
    expect(plans).toMatchObject({
      f: ["", null],
      g: [null, null],
      "p-ready": ["ready-for-planner", "ready"],
      "p-asked": ["ready-for-planner", "waiting-for-answer"],
      "p-answered": ["ready-for-planner", "answered"],
      "p-review": ["ready-for-planner", "awaiting-review"],
      "p-empty": ["ready-for-planner", null],
      "p-done": ["planned", "planned"],
      "p-draft": ["ready-for-agent", null],
    });
    expect(overview.features.find((f) => f.slug === "g")!.tickets).toHaveLength(1);

    const text = formatTickets(overview, ".scratch").split("\n");
    const top = text.indexOf("Specs waiting to be planned");
    expect(text.slice(0, top)).toEqual([
      "Base main (local)",
      "",
      "Waiting for you",
      "  f/04  holds up 1 (f/02)  For a human - ready-for-human",
      "  f/05  holds up none  Asked one - waiting-for-answer",
      "  f/07  holds up none  In review - awaiting-review",
      "  f/08  holds up none  Stuck one - branch-kept",
      "",
    ]);
    expect(text.slice(top + 1, top + 5)).toEqual([
      "  p-answered  answered  (.scratch/p-answered/spec.md)",
      "  p-asked  waiting-for-answer  (.scratch/p-asked/spec.md)",
      "  p-ready  ready  (.scratch/p-ready/spec.md)",
      "  p-review  awaiting-review  (.scratch/p-review/spec.md)",
    ]);
    expect(text.indexOf("f (.scratch/f/spec.md)")).toBeGreaterThan(top + 4);
  });

  it("reads .isengard/base and origin/<base>, with the watch's skips, while a watch is alive, and fetches nothing", () => {
    writeFileSync(join(dir, file("04", "human")), ticket("For a human", "01", "ready-for-human"));
    git(dir, "commit", "-qam", "give the human ticket a blocker");
    git(dir, "push", "-q", "origin", "main");
    prepareBaseWorktree(dir, "origin/main");
    holdClaim(dir, "watch");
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
    writeFileSync(join(dir, file("01", "done")), ticket("Done one", "None"));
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
    expect(formatTickets(overview, ".scratch")).toContain("f/09  skipped  Failed one - needs a human after failed");
    expect(overview).toMatchObject({
      waitingForYou: [
        { id: "f/04", holdsUp: ["f/02"] },
        { id: "f/05", holdsUp: [] },
        { id: "f/07", holdsUp: [] },
        { id: "f/08", holdsUp: [] },
      ],
    });
  });
});

describe("isengard tickets: Waiting for you", () => {
  const json = (): unknown =>
    JSON.parse(execFileSync(process.execPath, [join(import.meta.dirname, "../src/cli.ts"), "tickets", "--json"], {
      cwd: dir,
      encoding: "utf8",
      env: { ...process.env, ISENGARD_HOME: join(dir, "isengard-home") },
    }));

  it("reports all unfinished dependents once in full list order, even across features and cycles", () => {
    writeFileSync(join(dir, file("01", "done")), ticket("Awaiting triage", "None", "needs-triage"));
    writeFileSync(join(dir, file("02", "blocked")), ticket("Blocked one", "04, g/01"));
    writeFileSync(join(dir, file("05", "asked")), ticket("Asked one", "11", "needs-info"));
    writeFileSync(join(dir, file("10", "chain")), ticket("Through two chains", "02, 11"));
    writeFileSync(join(dir, file("11", "chain")), ticket("Second chain", "04, 05"));
    writeFileSync(join(dir, file("12", "done")), ticket("Done dependent", "04", "done"));
    writeFileSync(join(dir, file("13", "closed")), ticket("Closed dependent", "04", "wontfix"));
    writeFileSync(join(dir, file("14", "behind-closed")), ticket("Behind closed tickets", "12, 13"));
    writeFileSync(join(dir, ".scratch/g/issues/01-only.md"), ticket("Only one", "f/02"));

    expect(json()).toMatchObject({
      schemaVersion: 10,
      waitingForYou: [
        { id: "f/04", holdsUp: ["f/02", "f/05", "f/10", "f/11", "g/01"] },
        { id: "f/05", holdsUp: ["f/10", "f/11"] },
        { id: "f/01", holdsUp: ["f/03"] },
        { id: "f/07", holdsUp: [] },
        { id: "f/08", holdsUp: [] },
      ],
    });
    expect(formatTickets(tickets({ cwd: dir }), ".scratch").split("\n").slice(2, 8)).toEqual([
      "Waiting for you",
      "  f/04  holds up 5 (f/02, f/05, f/10, f/11, g/01)  For a human - ready-for-human",
      "  f/05  holds up 2 (f/10, f/11)  Asked one - waiting-for-answer",
      "  f/01  holds up 1 (f/03)  Awaiting triage - needs-triage",
      "  f/07  holds up none  In review - awaiting-review",
      "  f/08  holds up none  Stuck one - branch-kept",
    ]);
  });

  it("lists human work only when its blockers are done on the base", () => {
    writeFileSync(join(dir, file("01", "done")), ticket("Done one", "None"));
    writeFileSync(join(dir, file("03", "ready")), ticket("Ready one", "01", "done"));
    writeFileSync(join(dir, file("04", "human")), ticket("For a human", "01", "ready-for-human"));
    writeFileSync(join(dir, file("10", "triage")), ticket("Triage", "01", "needs-triage"));
    writeFileSync(join(dir, file("11", "unfinished")), ticket("Unfinished blocker", "03", "ready-for-human"));
    writeFileSync(join(dir, file("12", "missing")), ticket("Missing blocker", "g/02", "ready-for-human"));
    writeFileSync(join(dir, file("13", "closed")), ticket("Closed", "None", "wontfix"));
    writeFileSync(join(dir, file("14", "unknown")), ticket("Unknown status", "None", "unknown"));
    writeFileSync(join(dir, file("15", "no-status")), "# No status\n");

    expect(tickets({ cwd: dir })).toMatchObject({
      waitingForYou: [
        { id: "f/04", holdsUp: ["f/02"] },
        { id: "f/05", holdsUp: [] },
        { id: "f/07", holdsUp: [] },
        { id: "f/08", holdsUp: [] },
        { id: "f/10", holdsUp: [] },
      ],
    });
  });

  it("omits the group in text and returns an empty list in JSON when nothing waits", () => {
    rmSync(join(dir, ".scratch/f"), { recursive: true });

    expect(formatTickets(tickets({ cwd: dir }), ".scratch")).toBe(
      "Base main (local)\n\ng\n  g/01  ready  Only one",
    );
    expect(json()).toMatchObject({ schemaVersion: 10, waitingForYou: [] });
  });
});

describe("isengard tickets: providers", () => {
  const providerOf = (overview: ReturnType<typeof tickets>) =>
    Object.fromEntries(overview.features.flatMap((f) => f.tickets.map((t) => [t.id, t.provider])));
  const list = (...names: string[]) => {
    mkdirSync(join(dir, ".isengard"), { recursive: true });
    writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify({ sandbox: "bwrap", providers: names.map((name) => ({ name })) }));
  };

  it("names the one provider for every ready or answered ticket when there is no list, and null for the others", () => {
    const overview = tickets({ cwd: dir });
    expect(overview.providers).toEqual(["claude-code"]);
    expect(providerOf(overview)).toEqual({
      "f/01": null, "f/02": null, "f/03": "claude-code", "f/04": null, "f/05": null,
      "f/06": "claude-code", "f/07": null, "f/08": null, "f/09": "claude-code", "g/01": "claude-code",
    });
  });

  it("suggests an alternating split in the order a run takes the tickets, from the provider the last ticket did not use", () => {
    list("claude-code", "antigravity");
    expect(tickets({ cwd: dir }).providers).toEqual(["claude-code", "antigravity"]);
    expect(providerOf(tickets({ cwd: dir }))).toMatchObject({ "f/03": "claude-code", "f/09": "antigravity", "g/01": "claude-code" });
    rec({ kind: "run", session: "s", ticket: "f/01", role: "implementer", provider: "claude-code", outcome: "committed" });
    rec({ kind: "run", session: "s", ticket: "f/00", role: "merger", provider: "claude-code", outcome: "committed" });
    rec({ kind: "run", session: "s", ticket: "f/plan", role: "planner", provider: "claude-code", outcome: "committed" });
    expect(providerOf(tickets({ cwd: dir }))).toMatchObject({ "f/03": "antigravity", "f/09": "claude-code", "g/01": "antigravity" });
  });

  it("gives an answered ticket the provider that asked, or the primary when that one is no longer listed", () => {
    list("claude-code", "antigravity");
    rec({ kind: "run", session: "s", ticket: "f/06", role: "implementer", provider: "antigravity", outcome: "asked", question: 1 });
    const overview = tickets({ cwd: dir });
    expect(providerOf(overview)).toMatchObject({ "f/06": "antigravity", "f/03": "claude-code" });
    list("claude-code");
    expect(providerOf(tickets({ cwd: dir }))).toMatchObject({ "f/06": "claude-code" });
  });
});

describe("isengard tickets: reserve providers", () => {
  const providerOf = (overview: ReturnType<typeof tickets>) =>
    Object.fromEntries(overview.features.flatMap((f) => f.tickets.map((t) => [t.id, t.provider])));

  it("omits reserves from new-ticket turns without reading quota or live availability", () => {
    const savedHome = process.env.ISENGARD_HOME;
    const tempHome = mkdtempSync(join(tmpdir(), "isengard-tickets-home-"));
    process.env.ISENGARD_HOME = tempHome;
    try {
      mkdirSync(join(dir, ".isengard"), { recursive: true });
      writeFileSync(
        join(dir, ".isengard/config.json"),
        JSON.stringify({
          sandbox: "bwrap",
          providers: [
            { name: "claude-code", reserve: true },
            { name: "antigravity" },
            { name: "codex" },
          ],
        }),
      );
      // Even with a competing Codex hold, no Antigravity sign-in, and no quota files, listing stays offline and omits reserves.
      const held = holdCodex({ kind: "work", project: "project-a", ticket: "f/01" });
      try {
        const first = tickets({ cwd: dir });
        expect(first.providers).toEqual(["claude-code", "antigravity", "codex"]);
        expect(providerOf(first)).toMatchObject({
          "f/03": "antigravity",
          "f/09": "codex",
          "g/01": "antigravity",
        });

        rec({ kind: "run", session: "s", ticket: "f/01", role: "implementer", provider: "antigravity", outcome: "committed" });
        expect(providerOf(tickets({ cwd: dir }))).toMatchObject({
          "f/03": "codex",
          "f/09": "antigravity",
          "g/01": "codex",
        });

        rec({ kind: "run", session: "s", ticket: "f/02", role: "implementer", provider: "claude-code", outcome: "committed" });
        expect(providerOf(tickets({ cwd: dir }))).toMatchObject({
          "f/03": "antigravity",
          "f/09": "codex",
          "g/01": "antigravity",
        });
      } finally {
        held.release();
      }
    } finally {
      restoreIsengardHome(savedHome);
      rmSync(tempHome, { recursive: true, force: true });
    }
  });

  it("keeps recorded providers on answered and paused tickets, including reserve and Codex", () => {
    mkdirSync(join(dir, ".isengard"), { recursive: true });
    writeFileSync(
      join(dir, ".isengard/config.json"),
      JSON.stringify({
        sandbox: "bwrap",
        providers: [
          { name: "claude-code", reserve: true },
          { name: "antigravity" },
          { name: "codex" },
        ],
      }),
    );
    rec({ kind: "run", session: "s", ticket: "f/06", role: "implementer", provider: "claude-code", outcome: "asked", question: 1 });
    rec({
      kind: "ticket",
      session: "s",
      ticket: "f/07",
      outcome: "paused",
      pause: { role: "reviewer", provider: "codex" },
      failure: { kind: "limit-reached", message: "rate limited", limit: "5-hour" },
      ticketBlob: null,
    });
    expect(providerOf(tickets({ cwd: dir }))).toMatchObject({
      "f/06": "claude-code",
      "f/07": "codex",
      "f/03": "antigravity",
    });
  });
});

describe("isengard tickets: paused tickets", () => {
  const RESET = "2026-12-15T18:30:00.000Z";

  it("shows a paused ticket with role, limit, reset time and provider, with schemaVersion 5 and no network calls", () => {
    mkdirSync(join(dir, ".isengard"), { recursive: true });
    writeFileSync(
      join(dir, ".isengard/config.json"),
      JSON.stringify({ sandbox: "bwrap", providers: [{ name: "claude-code" }, { name: "antigravity" }] }),
    );
    rec({
      kind: "ticket",
      session: "s",
      ticket: "f/07",
      outcome: "paused",
      pause: { role: "reviewer", provider: "antigravity" },
      lowLimit: {
        limit: "Gemini Models: Five Hour Limit Remaining",
        remaining: 0.04,
        remainingPercent: 4,
        minQuotaPercent: 10,
        resetsAt: RESET,
        reason: `antigravity's Gemini Models: Five Hour Limit Remaining is at 4% (minimum 10%), resets ${formatLocalDateTime(RESET)}`,
      },
      ticketBlob: null,
    });
    // Point origin at an unreachable URL to verify `tickets` makes no network calls.
    git(dir, "remote", "set-url", "origin", "https://127.0.0.1:1/unreachable.git");

    const overview = tickets({ cwd: dir });
    expect(overview.schemaVersion).toBe(10);
    const f07 = overview.features[0]?.tickets.find((t) => t.id === "f/07");
    expect(f07).toMatchObject({
      id: "f/07",
      ready: true,
      state: "paused",
      reason: null,
      provider: "antigravity",
      paused: {
        role: "reviewer",
        limit: "Gemini Models: Five Hour Limit Remaining",
        resetsAt: RESET,
      },
    });
    expect(formatTickets(overview, ".scratch")).toContain(
      `  f/07  paused  In review - at reviewer, Gemini Models: Five Hour Limit Remaining, resets ${formatLocalDateTime(RESET)}`,
    );

    // When the paused provider is no longer listed, falls back to the primary provider.
    writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify({ sandbox: "bwrap", providers: [{ name: "claude-code" }] }));
    expect(tickets({ cwd: dir }).features[0]?.tickets.find((t) => t.id === "f/07")?.provider).toBe("claude-code");
  });

  it("reads limit and reset time from a limit-reached failure, handles unknown reset time, and falls back to ready when the branch is gone", () => {
    rec({
      kind: "ticket",
      session: "s",
      ticket: "f/07",
      outcome: "paused",
      pause: { role: "reviewer", provider: "claude-code" },
      failure: { kind: "limit-reached", message: "rate limited", limit: "5-hour" },
      ticketBlob: null,
    });

    const overview = tickets({ cwd: dir });
    const f07 = overview.features[0]?.tickets.find((t) => t.id === "f/07");
    expect(f07).toMatchObject({
      state: "paused",
      ready: true,
      paused: { role: "reviewer", limit: "5-hour", resetsAt: null },
    });
    expect(formatTickets(overview, ".scratch")).toContain("  f/07  paused  In review - at reviewer, 5-hour, reset time unknown");

    // Once the branch is deleted, the ticket is ready to start over from the first role.
    git(dir, "branch", "-D", "sandcastle/f/07-review");
    const afterDelete = tickets({ cwd: dir }).features[0]?.tickets.find((t) => t.id === "f/07");
    expect(afterDelete).toMatchObject({ state: "ready", ready: true, paused: null });
  });
});

describe("isengard tickets: paused tickets while a watch is alive", () => {
  it("still shows a paused ticket as paused while a watch, which waits for its reset, is alive", () => {
    const later = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    rec({
      kind: "ticket",
      session: "s",
      ticket: "f/07",
      outcome: "paused",
      pause: { role: "reviewer", provider: "claude-code" },
      failure: { kind: "limit-reached", message: "rate limited", limit: "5-hour", resetsAt: later },
      ticketBlob: null,
    });
    prepareBaseWorktree(dir, "origin/main");
    holdClaim(dir, "watch");

    const f07 = tickets({ cwd: dir }).features[0]?.tickets.find((t) => t.id === "f/07");

    expect(f07).toMatchObject({ state: "paused", reason: null, paused: { role: "reviewer", limit: "5-hour", resetsAt: later } });
    // Other skips of the watch still show.
    expect(states(tickets({ cwd: dir }))).toMatchObject({ "f/09": ["skipped", expect.any(String)] });
  });
});

describe("isengard tickets: paused plans", () => {
  const RESET = "2026-12-15T18:30:00.000Z";

  it("shows a paused plan with role, limit and reset time in text and --json, and handles unknown reset time and deleted branch", () => {
    const spec = (status: string) => `# Spec\n\n**Status:** ${status}\n`;
    mkdirSync(join(dir, ".scratch/p-low"), { recursive: true });
    mkdirSync(join(dir, ".scratch/p-fail"), { recursive: true });
    writeFileSync(join(dir, ".scratch/p-low/spec.md"), spec("ready-for-planner"));
    writeFileSync(join(dir, ".scratch/p-fail/spec.md"), spec("ready-for-planner"));
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "plan specs");
    branch("sandcastle/p-low/plan", ".scratch/p-low/spec.md", spec("planned"));
    branch("sandcastle/p-fail/plan", ".scratch/p-fail/spec.md", spec("planned"));
    rec({
      kind: "ticket",
      session: "s",
      ticket: "p-low/plan",
      outcome: "paused",
      pause: { role: "reviewer", provider: "antigravity" },
      lowLimit: {
        limit: "Gemini Models: Five Hour Limit Remaining",
        remaining: 0.04,
        remainingPercent: 4,
        minQuotaPercent: 10,
        resetsAt: RESET,
        reason: `antigravity's Gemini Models: Five Hour Limit Remaining is at 4% (minimum 10%), resets ${formatLocalDateTime(RESET)}`,
      },
      ticketBlob: null,
    });
    rec({
      kind: "ticket",
      session: "s",
      ticket: "p-fail/plan",
      outcome: "paused",
      pause: { role: "reviewer", provider: "claude-code" },
      failure: { kind: "limit-reached", message: "rate limited", limit: "5-hour" },
      ticketBlob: null,
    });
    git(dir, "remote", "set-url", "origin", "https://127.0.0.1:1/unreachable.git");

    const overview = tickets({ cwd: dir });
    expect(overview.schemaVersion).toBe(10);
    const pLow = overview.features.find((f) => f.slug === "p-low");
    const pFail = overview.features.find((f) => f.slug === "p-fail");
    const fFeature = overview.features.find((f) => f.slug === "f");
    expect(pLow).toMatchObject({
      plan: "paused",
      planPaused: {
        role: "reviewer",
        limit: "Gemini Models: Five Hour Limit Remaining",
        resetsAt: RESET,
      },
    });
    expect(pFail).toMatchObject({
      plan: "paused",
      planPaused: { role: "reviewer", limit: "5-hour", resetsAt: null },
    });
    expect(fFeature?.planPaused).toBeNull();

    const formatted = formatTickets(overview, ".scratch");
    expect(formatted).toContain(
      `  p-low  paused  (.scratch/p-low/spec.md) - at reviewer, Gemini Models: Five Hour Limit Remaining, resets ${formatLocalDateTime(RESET)}`,
    );
    expect(formatted).toContain("  p-fail  paused  (.scratch/p-fail/spec.md) - at reviewer, 5-hour, reset time unknown");

    // Once the paused plan branch is deleted, the plan is ready to start over.
    git(dir, "branch", "-D", "sandcastle/p-low/plan");
    const afterDelete = tickets({ cwd: dir }).features.find((f) => f.slug === "p-low");
    expect(afterDelete).toMatchObject({ plan: "ready", planPaused: null });
  });
});

function fakeCheckAgent(script: string): AgentProvider {
  return {
    name: "fake",
    env: {},
    captureSessions: false,
    buildPrintCommand: () => ({ command: `sh -c '${script.replaceAll("'", "'\\''")}'` }),
    parseStreamLine: () => [],
  };
}

async function runCheckFailedTicket(ticketId: string, ticketPath: string): Promise<string> {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify({ check: ["exit 1"] }));

  let count = 0;
  const publisher: PullRequestOpener = {
    openPullRequest(request) {
      count++;
      git(request.cwd, "push", "-u", "origin", request.branch);
      return Promise.resolve(`https://example.test/pull/${String(count)}`);
    },
  };
  const discarded: string[] = [];
  const discard = (line: string) => void discarded.push(line);
  const doneScript = `perl -pi -e 's/^\\*\\*Status:\\*\\* ready-for-agent/**Status:** done/' '${ticketPath}' && git add -A && git commit -qm work`;
  const result = await run({
    cwd: dir,
    dryRun: false,
    ticket: ticketId,
    log: discard,
    warn: discard,
    agent: (role) => fakeCheckAgent(role === "reviewer" ? "true" : doneScript),
    sandbox: noSandbox(),
    publisher,
  });
  const first = result.results.at(0);
  if (first?.outcome !== "check-failed" || !first.pullRequest) {
    throw new Error(`Expected check-failed with PR, got ${JSON.stringify(first)}`);
  }
  return first.pullRequest;
}

describe("isengard tickets and run: check-failed tickets", () => {
  it("skips a check-failed ticket in run naming its draft PR, and shows state check-failed with pullRequest in tickets offline", async () => {
    const prUrl = await runCheckFailedTicket("f/03", file("03", "ready"));

    const logs: string[] = [];
    const nextRun = await run({ cwd: dir, dryRun: true, log: (l) => void logs.push(l), warn: (l) => void logs.push(l) });
    const skipped = nextRun.skipped.find((s) => s.ticket.id === "f/03");
    expect(skipped?.reason).toContain("check failed");
    expect(skipped?.reason).toContain(prUrl);
    expect(skipped?.reason).not.toContain("awaiting review");
    expect(logs.join("\n")).toContain(`Skipping ${file("03", "ready")}: ${skipped?.reason ?? ""}`);
    await expect(run({ cwd: dir, dryRun: true, ticket: "f/03", log: (l) => void logs.push(l) })).rejects.toThrow(
      `f/03 is not ready (check-failed): ${skipped?.reason ?? ""}`,
    );

    git(dir, "remote", "set-url", "origin", "https://127.0.0.1:1/unreachable.git");
    const overview = tickets({ cwd: dir });
    expect(overview.schemaVersion).toBe(10);
    const allEntries = overview.features.flatMap((f) => f.tickets);
    const f03 = allEntries.find((t) => t.id === "f/03");
    expect(f03).toMatchObject({
      id: "f/03",
      ready: false,
      state: "check-failed",
      pullRequest: prUrl,
    });
    expect(f03?.reason).toContain("check failed");
    expect(f03?.reason).toContain(prUrl);
    for (const other of allEntries.filter((t) => t.id !== "f/03")) {
      expect(other.pullRequest).toBeNull();
    }
    const formatted = formatTickets(overview, ".scratch");
    expect(formatted).toContain(`  f/03  check-failed  Ready one - `);
    expect(formatted).toContain("  f/03  holds up none  Ready one - check-failed");
    expect(formatted).toContain(prUrl);
  });

  it("keeps check-failed visible while a watch is alive until its branch is removed", async () => {
    const prUrl = await runCheckFailedTicket("f/03", file("03", "ready"));
    prepareBaseWorktree(dir, "origin/main");
    holdClaim(dir, "watch");

    const whileWatching = tickets({ cwd: dir }).features.flatMap((f) => f.tickets).find((t) => t.id === "f/03");
    expect(whileWatching).toMatchObject({ state: "check-failed", ready: false, pullRequest: prUrl });

    git(dir, "branch", "-D", "sandcastle/f/03-ready");
    git(dir, "update-ref", "-d", "refs/remotes/origin/sandcastle/f/03-ready");
    const branchGoneWatching = tickets({ cwd: dir }).features.flatMap((f) => f.tickets).find((t) => t.id === "f/03");
    expect(branchGoneWatching).toMatchObject({
      state: "skipped",
      ready: false,
      pullRequest: null,
      reason: "needs a human after check-failed; change the ticket or run `isengard retry f/03`",
    });

    rmSync(join(dir, ".isengard/claim.json"));
    const branchGoneLocal = tickets({ cwd: dir }).features.flatMap((f) => f.tickets).find((t) => t.id === "f/03");
    expect(branchGoneLocal).toMatchObject({ state: "ready", ready: true, pullRequest: null });
  });
});

describe("isengard tickets: kept branches", () => {
  const keepFailed = () => {
    branch("sandcastle/f/09-failed", file("09", "failed"), ticket("Failed one", "None", "in-progress"));
    git(dir, "checkout", "-q", "sandcastle/f/09-failed");
    writeFileSync(join(dir, "more.txt"), "more\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "second commit");
    git(dir, "checkout", "-q", "main");
  };
  const entryOf = (id: string, overview = tickets({ cwd: dir })) => {
    const found = overview.features.flatMap((f) => f.tickets).find((t) => t.id === id);
    if (!found) throw new Error(`no ticket ${id}`);
    return found;
  };

  it("reports a failed ticket's branch as branch-kept with its commit count, never awaiting review", () => {
    keepFailed();
    const e = entryOf("f/09");
    expect(e).toMatchObject({
      state: "branch-kept",
      ready: false,
      commitsAhead: 2,
      branch: "sandcastle/f/09-failed",
      reason:
        "failed after committing; branch sandcastle/f/09-failed kept with 2 commits, no pull request. Run `isengard retry f/09` to start over.",
    });
    expect(formatTickets(tickets({ cwd: dir }), ".scratch")).toContain("kept with 2 commits");
  });

  it("reports a blocked ticket's branch as branch-kept naming its status, and unknown when it cannot be read", () => {
    expect(entryOf("f/08")).toMatchObject({ state: "branch-kept", commitsAhead: 1 });
    expect(entryOf("f/08").reason).toContain("(status in-progress)");
    git(dir, "update-ref", "refs/heads/sandcastle/f/08-stuck", "main");
    expect(entryOf("f/08").reason).toContain("(status ready-for-agent)");
  });

  it("leaves the count out when git cannot count, and gives commitsAhead null for every other state", () => {
    keepFailed();
    git(dir, "update-ref", "-d", "refs/heads/main");
    git(dir, "symbolic-ref", "HEAD", "refs/heads/sandcastle/f/09-failed");
    const e = entryOf("f/09");
    expect(e.state).toBe("branch-kept");
    expect(e.commitsAhead).toBeNull();
    expect(e.reason).toBe(
      "failed after committing; branch sandcastle/f/09-failed kept, no pull request. Run `isengard retry f/09` to start over.",
    );
  });

  it("gives commitsAhead null outside branch-kept, and keeps no-record, look-again and needs-info as they were", () => {
    const overview = tickets({ cwd: dir });
    for (const t of overview.features.flatMap((f) => f.tickets)) {
      if (t.state !== "branch-kept") expect(t.commitsAhead).toBeNull();
    }
    expect(entryOf("f/07", overview).state).toBe("awaiting-review");
    expect(entryOf("f/05", overview).state).toBe("waiting-for-answer");
    rec({ kind: "ticket", session: "s", ticket: "f/07", outcome: "look-again", ticketBlob: null });
    expect(entryOf("f/07").state).toBe("awaiting-review");
    rec({ kind: "ticket", session: "s", ticket: "f/05", outcome: "blocked", ticketBlob: null });
    expect(entryOf("f/05").state).toBe("waiting-for-answer");
  });

  it("keeps a kept branch branch-kept while a watch is alive", () => {
    keepFailed();
    prepareBaseWorktree(dir, "origin/main");
    holdClaim(dir, "watch");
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
    const overview = tickets({ cwd: dir });
    expect(overview.source).toBe("origin");
    expect(entryOf("f/09", overview)).toMatchObject({ state: "branch-kept", commitsAhead: 2 });
    expect(entryOf("f/08", overview).state).toBe("branch-kept");
  });
});
