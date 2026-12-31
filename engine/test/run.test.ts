import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeCode, codex, type AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ROLES_DIR, buildPrompt, loadRoles } from "../src/roles.ts";
import type { PullRequestOpener, PullRequestRequest } from "../src/publisher.ts";
import { sumUsage, type RunRecord, type TicketRecord } from "../src/records.ts";
import { NO_REVIEW_REPORT, type ReviewReport } from "../src/core/review-report.ts";
import { run } from "../src/session.ts";
import { holdClaim } from "./hold-claim.ts";
import { timeLimit } from "./time-limit.ts";

let dir: string;
let remote: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const TICKET = ".scratch/f/issues/01-a.md";
const BRANCH = "sandcastle/f/01-a";

/** A fake agent: runs a shell script in the sandbox's worktree instead of calling a model. */
function fakeAgent(script: string, seen?: { prompts: string[] }, name = "fake"): AgentProvider {
  const parser = claudeCode("sonnet");
  return {
    name,
    env: {},
    captureSessions: false,
    buildPrintCommand: ({ prompt }) => {
      seen?.prompts.push(prompt);
      return { command: `sh -c '${script.replaceAll("'", "'\\''")}'` };
    },
    parseStreamLine: (line) => parser.parseStreamLine(line),
  };
}

const setStatus = (status: string) =>
  `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** ${status}/' ${TICKET} && git add -A && git commit -qm "work"`;

function fakePublisher() {
  const requests: PullRequestRequest[] = [];
  const publisher: PullRequestOpener = {
    async openPullRequest(request) {
      requests.push(request);
      git(request.cwd, "push", "-u", "origin", request.branch);
      return `https://example.test/pull/${requests.length}`;
    },
  };
  return { requests, publisher };
}

async function runWith(
  script: string,
  seen?: { prompts: string[] },
  maxTickets?: number,
  reviewerScript = "true",
  roleLog?: string[],
  providerName = "fake",
) {
  const { requests, publisher } = fakePublisher();
  const logs: string[] = [];
  const result = await run({
    cwd: dir,
    dryRun: false,
    ...(maxTickets === undefined ? {} : { maxTickets }),
    log: (l) => logs.push(l),
    warn: (l) => logs.push(l),
    agent: (role) => {
      roleLog?.push(role);
      return fakeAgent(role === "reviewer" ? reviewerScript : script, role === "reviewer" ? undefined : seen, providerName);
    },
    sandbox: noSandbox(),
    publisher,
  });
  return { requests, result, logs };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-"));
  remote = mkdtempSync(join(tmpdir(), "isengard-remote-"));
  git(remote, "init", "--bare", "-b", "main");
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "Test");
  git(dir, "remote", "add", "origin", remote);
  mkdirSync(join(dir, ".scratch/f/issues"), { recursive: true });
  writeFileSync(join(dir, ".scratch/f/spec.md"), "# Spec for f\n");
  writeFileSync(join(dir, TICKET), "# Add the thing\n\n**Blocked by:** None\n\n**Status:** ready-for-agent\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-m", "tickets");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(remote, { recursive: true, force: true });
});

describe("isengard run <ticket>", () => {
  const T2 = ".scratch/f/issues/02-b.md";
  const addSecond = (body: string) => {
    writeFileSync(join(dir, T2), body);
    git(dir, "add", "-A");
    git(dir, "commit", "-m", "second ticket");
  };
  const go = (ticket: string, extra: Partial<Parameters<typeof run>[0]> = {}) => {
    const { requests, publisher } = fakePublisher();
    const logs: string[] = [];
    const promise = run({
      cwd: dir,
      dryRun: false,
      ticket,
      log: (l) => logs.push(l),
      warn: () => {},
      agent: (role) => fakeAgent(role === "reviewer" ? "true" : setStatus("done")),
      sandbox: noSandbox(),
      publisher,
      ...extra,
    });
    return { requests, logs, promise };
  };

  it("runs only that ticket when two are ready", async () => {
    addSecond("# Second\n\n**Blocked by:** None\n\n**Status:** ready-for-agent\n");
    const { requests, promise } = go("f/02", { agent: (role) => fakeAgent(role === "reviewer" ? "true" : setStatus("done").replaceAll(TICKET, T2)) });
    const result = await promise;
    expect(result.results.map((r) => r.ticket.id)).toEqual(["f/02"]);
    expect(requests.map((r) => r.branch)).toEqual(["sandcastle/f/02-b"]);
    expect(git(dir, "branch", "--list", BRANCH)).toBe("");
  });

  it("refuses a blocked, done, not-for-agent and unknown ticket, starting nothing", async () => {
    addSecond("# Second\n\n**Blocked by:** 03\n\n**Status:** ready-for-agent\n");
    writeFileSync(join(dir, ".scratch/f/issues/03-c.md"), "# Third\n\n**Status:** done\n");
    writeFileSync(join(dir, ".scratch/f/issues/04-d.md"), "# Fourth\n\n**Status:** ready-for-human\n");
    writeFileSync(join(dir, ".scratch/f/issues/05-e.md"), "# Fifth\n\n**Blocked by:** 01\n\n**Status:** ready-for-agent\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-m", "more");
    await expect(go("f/05").promise).rejects.toThrow(/f\/05 is not ready \(blocked\): blocked by 01/);
    await expect(go("f/03").promise).rejects.toThrow(/f\/03 is not ready \(done\)/);
    await expect(go("f/04").promise).rejects.toThrow(/f\/04 is not ready \(not-for-agent\)/);
    await expect(go("f/09").promise).rejects.toThrow(/Unknown ticket f\/09/);
    expect(git(dir, "branch", "--list", "sandcastle/*")).toBe("");
  });

  it("refuses a ticket awaiting review and one waiting for an answer", async () => {
    git(dir, "branch", BRANCH);
    await expect(go("f/01").promise).rejects.toThrow(/f\/01 is not ready \(awaiting-review\)/);
  });

  it("refuses --max-tickets with a ticket", async () => {
    await expect(go("f/01", { maxTickets: 1 }).promise).rejects.toThrow(/--max-tickets/);
  });

  it("refuses while a watch is alive", async () => {
    holdClaim(dir, "watch");
    await expect(go("f/01").promise).rejects.toThrow(/A watch is running/);
  });

  it("with --dry-run says what it would run and starts nothing", async () => {
    addSecond("# Second\n\n**Blocked by:** None\n\n**Status:** ready-for-agent\n");
    const { logs, promise } = go("f/02", { dryRun: true });
    const result = await promise;
    expect(result.results).toEqual([]);
    expect(result.ready.map((t) => t.id)).toEqual(["f/02"]);
    expect(logs.join("\n")).toContain(T2);
    expect(logs.join("\n")).not.toContain(TICKET);
  });
});

describe("Ctrl-C in isengard run", () => {
  const T2 = ".scratch/f/issues/02-b.md";
  const second = () => {
    writeFileSync(join(dir, T2), "# Second\n\n**Blocked by:** None\n\n**Status:** ready-for-agent\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-m", "second ticket");
  };
  const DONE_ALL = "perl -pi -e 's/^\\*\\*Status:\\*\\* ready-for-agent/**Status:** done/' .scratch/f/issues/*.md && git add -A && git commit -qm work";

  it("stops after the current ticket on the first SIGINT", async () => {
    second();
    const { requests, publisher } = fakePublisher();
    const before = process.listeners("SIGINT").length;
    const result = await run({
      cwd: dir,
      dryRun: false,
      log: () => {},
      warn: () => {},
      agent: (role) => fakeAgent(role === "reviewer" ? "true" : DONE_ALL),
      sandbox: noSandbox(),
      publisher: {
        async openPullRequest(request) {
          process.emit("SIGINT");
          return publisher.openPullRequest(request);
        },
      },
    });
    expect(requests.map((r) => r.branch)).toEqual(["sandcastle/f/01-a"]);
    expect(result.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(process.listeners("SIGINT").length).toBe(before);
  });

  it("stops at once on a second SIGINT, ending the ticket at work as failed", async () => {
    second();
    const timer = setTimeout(() => {
      process.emit("SIGINT");
      process.emit("SIGINT");
    }, 1500);
    const started = Date.now();
    const logs: string[] = [];
    const result = await run({
      cwd: dir,
      dryRun: false,
      log: (l) => logs.push(l),
      warn: () => {},
      agent: () => fakeAgent("sleep 60"),
      sandbox: noSandbox(),
      publisher: fakePublisher().publisher,
    });
    clearTimeout(timer);
    expect(Date.now() - started).toBeLessThan(30_000);
    expect(result.results.map((r) => r.outcome)).toEqual(["failed"]);
    expect(logs.join("\n")).toContain("Stopping at once.");
  }, timeLimit(40_000));

  it("leaves no branch or worktree when stopped at once with uncommitted work, so the ticket can run again", async () => {
    const timer = setTimeout(() => {
      process.emit("SIGINT");
      process.emit("SIGINT");
    }, 1500);
    const result = await run({
      cwd: dir,
      dryRun: false,
      log: () => {},
      warn: () => {},
      agent: () => fakeAgent("echo half-done > note.txt; sleep 60"),
      sandbox: noSandbox(),
      publisher: fakePublisher().publisher,
    });
    clearTimeout(timer);
    expect(result.results.map((r) => r.outcome)).toEqual(["failed"]);
    expect(git(dir, "branch", "--list", BRANCH)).toBe("");
    expect(git(dir, "worktree", "list")).not.toContain(BRANCH);
    const again = await run({ cwd: dir, dryRun: true, log: () => {}, warn: () => {} });
    expect(again.ready.map((t) => t.id)).toEqual(["f/01"]);
  }, timeLimit(40_000));
});

describe("isengard run", () => {
  it("pushes the branch and requests one pull request when the agent marks the ticket done", async () => {
    const seen = { prompts: [] as string[] };
    const { requests, result } = await runWith(setStatus("done"), seen);

    expect(result.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      branch: BRANCH,
      base: "main",
      title: "f: Add the thing",
    });
    expect(requests.at(0)?.body).toContain(TICKET);
    expect(git(dir, "--git-dir", remote, "branch", "--list", BRANCH)).toContain(BRANCH);
    expect(git(dir, "show", `${BRANCH}:${TICKET}`)).toContain("**Status:** done");
    expect(git(dir, "branch", "--show-current")).toBe("main");

    expect(seen.prompts[0]).toContain("# Add the thing");
    expect(seen.prompts[0]).toContain("# Spec for f");
    expect(seen.prompts[0]).toContain(BRANCH);
    expect(seen.prompts[0]).toContain("`main`");
  });

  it("reads the outcome from the committed ticket, not from what the agent says", async () => {
    const { requests, result } = await runWith(`${setStatus("in-progress")}; echo "<promise>COMPLETE</promise>"`);
    expect(result.results.map((r) => r.outcome)).toEqual(["blocked"]);
    expect(requests).toEqual([]);
  });

  it("requests no pull request and leaves no branch when the agent commits nothing", async () => {
    const { requests, result } = await runWith("true");
    expect(result.results.map((r) => r.outcome)).toEqual(["no-commits"]);
    expect(requests).toEqual([]);
    expect(git(dir, "branch", "--list", BRANCH)).toBe("");
    expect(git(dir, "--git-dir", remote, "branch", "--list", BRANCH)).toBe("");
  });

  // Docker can leave a directory where Sandcastle mounts the file `.git/commondir`. Every git command in the main
  // repository then fails, and Sandcastle reports that as a run without commits.
  it("finds the agent's commits when .git/commondir became a directory, and removes it", async () => {
    const { requests, result, logs } = await runWith(`${setStatus("done")} && mkdir "${dir}/.git/commondir"`);
    expect(result.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(requests.map((r) => r.branch)).toEqual([BRANCH]);
    expect(existsSync(join(dir, ".git/commondir"))).toBe(false);
    expect(logs.join("\n")).toContain("commondir");
  });

  it("still reports no commits when .git/commondir became a directory and the agent committed nothing", async () => {
    const { result } = await runWith(`mkdir "${dir}/.git/commondir"`);
    expect(result.results.map((r) => r.outcome)).toEqual(["no-commits"]);
    expect(git(dir, "branch", "--list", BRANCH)).toBe("");
  });

  it("fails and keeps the branch when the run's commits cannot be read", async () => {
    const { requests, result } = await runWith(`${setStatus("done")} && echo broken > .git`);
    expect(result.results.map((r) => [r.outcome, r.error])).toEqual([["failed", expect.stringContaining("Could not read the commits")]]);
    expect(requests).toEqual([]);
    expect(git(dir, "show", `${BRANCH}:${TICKET}`)).toContain("**Status:** done");
  });

  it("reports a failing agent and requests nothing", async () => {
    const { requests, result } = await runWith("exit 1");
    expect(result.results.map((r) => r.outcome)).toEqual(["failed"]);
    expect(requests).toEqual([]);
  });

  it("opens no pull request for a ticket that ends neither done nor asking, and keeps its branch", async () => {
    const { requests } = await runWith(setStatus("in-progress"));
    expect(requests).toEqual([]);
    expect(git(dir, "branch", "--list", BRANCH)).toContain(BRANCH);
    expect(git(dir, "--git-dir", remote, "branch", "--list", BRANCH)).toBe("");
  });

  it("moves on to the next ticket after a failure and reports a summary", async () => {
    const second = ".scratch/f/issues/02-b.md";
    writeFileSync(join(dir, second), "# Second\n\n**Blocked by:** None\n\n**Status:** ready-for-agent\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-m", "more tickets");
    const script = `if [ "$(git branch --show-current)" = ${BRANCH} ]; then exit 1; fi; ${setStatus("done").replaceAll(TICKET, second)}`;
    const { requests, result, logs } = await runWith(script);
    expect(result.results.map((r) => r.outcome)).toEqual(["failed", "done"]);
    expect(requests).toHaveLength(1);
    expect(git(dir, "branch", "--list", BRANCH)).toBe("");
    const summary = logs.join("\n");
    expect(summary).toContain("=== Summary");
    expect(summary).toContain(`${second}: https://example.test/pull/1`);
    expect(summary).toContain(`${TICKET}: `);
  });

  it("stops after the maximum number of tickets and lists the rest as skipped", async () => {
    writeFileSync(join(dir, ".scratch/f/issues/02-b.md"), "# Second\n\n**Blocked by:** None\n\n**Status:** ready-for-agent\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-m", "more tickets");
    const { requests, result } = await runWith("true", undefined, 1);
    expect(result.results).toHaveLength(1);
    expect(requests).toEqual([]);
    expect(result.skipped.map((s) => s.reason)).toEqual([expect.stringContaining("maximum of 1")]);
  });

  it("lists tickets awaiting review as skipped with the reason", async () => {
    git(dir, "branch", BRANCH);
    const { result, logs } = await runWith(setStatus("done"));
    expect(result.results).toEqual([]);
    expect(logs.join("\n")).toContain("awaiting review");
    expect(result.skipped).toHaveLength(1);
  });

  it("refuses to start when not on the base branch", async () => {
    git(dir, "checkout", "-b", "other");
    await expect(runWith(setStatus("done"))).rejects.toThrow(/Check out main first \(on other\)/);
    expect(git(dir, "branch", "--list", BRANCH)).toBe("");
  });

  it("refuses to start when tracked files have uncommitted changes", async () => {
    writeFileSync(join(dir, TICKET), "changed\n");
    await expect(runWith(setStatus("done"))).rejects.toThrow(/uncommitted|Commit or stash/);
  });

  it("ignores untracked files in the preflight check", async () => {
    writeFileSync(join(dir, "scratch.txt"), "x\n");
    const { result } = await runWith(setStatus("done"));
    expect(result.results.map((r) => r.outcome)).toEqual(["done"]);
  });
});

describe("the role hash in run records", () => {
  let roles: string;
  beforeEach(() => {
    roles = mkdtempSync(join(tmpdir(), "isengard-roles-"));
    cpSync(ROLES_DIR, roles, { recursive: true });
  });
  afterEach(() => rmSync(roles, { recursive: true, force: true }));

  /** Runs the ticket once with the temporary roles folder and returns the run records' hashes by role. */
  async function hashes() {
    git(dir, "checkout", "-q", "main");
    if (git(dir, "branch", "--list", BRANCH)) git(dir, "branch", "-D", BRANCH);
    if (git(dir, "ls-remote", "origin", BRANCH)) git(dir, "push", "-q", "origin", "--delete", BRANCH);
    rmSync(join(dir, ".isengard"), { recursive: true, force: true });
    const logs: string[] = [];
    await run({
      cwd: dir,
      dryRun: false,
      log: (l) => logs.push(l),
      warn: (l) => logs.push(l),
      rolesDir: roles,
      agent: (role) => fakeAgent(role === "reviewer" ? "true" : setStatus("done")),
      sandbox: noSandbox(),
      publisher: fakePublisher().publisher,
    });
    if (!existsSync(join(dir, ".isengard/runs.jsonl"))) throw new Error(logs.join("\n"));
    const runs = readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l))
      .filter((r) => r.kind === "run");
    return Object.fromEntries(runs.map((r) => [r.role, r.roleHash as string]));
  }
  const edit = (file: string, change: (t: string) => string) =>
    writeFileSync(join(roles, file), change(readFileSync(join(roles, file), "utf8")));

  it("is 12 hex characters, and the same when nothing changed", async () => {
    const first = await hashes();
    expect(first.implementer).toMatch(/^[0-9a-f]{12}$/);
    expect(first.reviewer).toMatch(/^[0-9a-f]{12}$/);
    expect(first.implementer).not.toBe(first.reviewer);
    expect(await hashes()).toEqual(first);
  });

  it("changes with the role file, and only for that role", async () => {
    const before = await hashes();
    edit("reviewer.md", (t) => `${t}\n- One more thing.\n`);
    const after = await hashes();
    expect(after.reviewer).not.toBe(before.reviewer);
    expect(after.implementer).toBe(before.implementer);
  });

  it("changes with a file the role includes, for every role that includes it", async () => {
    const before = await hashes();
    edit("shared/question.md", (t) => `${t}\nAsk kindly.\n`);
    const after = await hashes();
    expect(after.implementer).not.toBe(before.implementer);
    expect(after.reviewer).not.toBe(before.reviewer);
  });

  it("does not change with the ticket's own details", async () => {
    const before = await hashes();
    writeFileSync(join(dir, ".scratch/f/spec.md"), "# A different spec\n");
    git(dir, "commit", "-qam", "spec");
    expect(await hashes()).toEqual(before);
  });
});

describe("the implementer role", () => {
  const text = loadRoles().implementer!.text;

  it("contains nothing project-specific", () => {
    expect(text).not.toMatch(/\bnpm\b|npx|RALPH|server\.mjs|index\.html|palantir/i);
  });

  it("tells the agent to read project guidance and find the check commands", () => {
    expect(text).toMatch(/CLAUDE\.md/);
    expect(text).toMatch(/AGENTS\.md/);
    expect(text).toMatch(/CONTEXT\.md/);
    expect(text).toMatch(/docs\/adr/);
    expect(text).toMatch(/find out how the project is checked and tested/i);
  });

  it("rejects an unknown role listing the available ones", () => {
    expect(() => buildPrompt("wizard", { projectDir: dir, ticketsDir: ".scratch", ticket: {} as never, baseBranch: "main" })).toThrow(
      /Available roles: fixer, implementer/,
    );
  });
});

it("records assistant usage emitted before a run is aborted", async () => {
  const stop = new AbortController();
  const usage = '{"type":"assistant","message":{"usage":{"input_tokens":8,"output_tokens":4}}}';
  const agent = fakeAgent(`echo '${usage}'; sleep 5`, undefined, "claude-code");
  await run({
    cwd: dir,
    dryRun: false,
    log: () => undefined,
    warn: () => undefined,
    agent: () => ({
      ...agent,
      parseStreamLine(line) {
        if (line === usage) stop.abort(new Error("The session was stopped at once."));
        return agent.parseStreamLine(line);
      },
    }),
    signal: stop.signal,
    sandbox: noSandbox(),
    publisher: fakePublisher().publisher,
  });
  expect(readRecords().at(0)).toMatchObject({
    outcome: "failed",
    failure: { kind: "stopped" },
    tokens: { input: 8, output: 4, cacheRead: null, cacheWrite: null },
  });
});

describe("run records", () => {
  const records = () =>
    readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));

  it("records a done run with every field and unknown tokens", async () => {
    await runWith(setStatus("done"));
    const [r, reviewer, ticket, ...rest] = records();
    expect(rest).toEqual([]);
    expect(reviewer).toMatchObject({ kind: "run", role: "reviewer", outcome: "no-commits", commits: [] });
    expect(ticket).toMatchObject({
      schemaVersion: 13,
      kind: "ticket",
      ticket: "f/01",
      ticketPath: TICKET,
      branch: BRANCH,
      outcome: "done",
      pullRequest: "https://example.test/pull/1",
    });
    expect(r).toMatchObject({
      schemaVersion: 13,
      kind: "run",
      project: expect.any(String),
      ticket: "f/01",
      ticketPath: TICKET,
      role: "implementer",
      provider: "fake",
      outcome: "committed",
      tokens: { input: null, output: null, cacheRead: null, cacheWrite: null },
      branch: BRANCH,
    });
    expect(r).not.toHaveProperty("pullRequest");
    expect(new Set([r.session, reviewer.session, ticket.session]).size).toBe(1);
    expect(r.session).toEqual(expect.any(String));
    expect(r.commits).toEqual([git(dir, "rev-parse", BRANCH)]);
    expect(new Date(r.startedAt).getTime()).toBeLessThanOrEqual(new Date(r.endedAt).getTime());
  });

  describe("token totals", () => {
    const result = (usage: object) =>
      `echo '{"type":"assistant","message":{"usage":{"input_tokens":1,"output_tokens":1}}}'; echo '${JSON.stringify({ type: "result", usage, modelUsage: { "claude-sonnet-5-5": {} } })}'`;
    const roleRecord = (role: string) => (records() as (RunRecord | TicketRecord)[])
      .filter((record) => record.kind === "run").find((record) => record.role === role);
    const implementer = () => roleRecord("implementer");

    it("records the totals from the result line of a Claude Code run", async () => {
      const script = `${result({ input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 30, cache_creation_input_tokens: 40 })}; ${setStatus("done")}`;
      await runWith(script, undefined, undefined, "true", undefined, "claude-code");
      expect(implementer()?.tokens).toEqual({ input: 10, output: 20, cacheRead: 30, cacheWrite: 40 });
      expect(implementer()).toHaveProperty("resolvedModel", "claude-sonnet-5-5");
      expect(roleRecord("reviewer")?.tokens).toEqual({
        input: null, output: null, cacheRead: null, cacheWrite: null,
      });
    });

    it("records assistant usage when there is no result line", async () => {
      const script = `echo '{"type":"assistant","message":{"usage":{"input_tokens":5,"output_tokens":5}}}'; ${setStatus("done")}`;
      await runWith(script, undefined, undefined, "true", undefined, "claude-code");
      expect(implementer()?.tokens).toEqual({ input: 5, output: 5, cacheRead: null, cacheWrite: null });
    });

    it("records effort, model and partial usage when the implementer fails", async () => {
      mkdirSync(join(dir, ".isengard"), { recursive: true });
      writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify({ agents: { implementer: { model: "sonnet", effort: "high" } } }));
      const init = '{"type":"system","subtype":"init","model":"claude-sonnet-5-5"}';
      const assistant = '{"type":"assistant","message":{"id":"msg_1","usage":{"input_tokens":8,"output_tokens":4}}}';
      const second = assistant.replace("msg_1", "msg_2");
      await runWith(`echo '${init}'; echo '${assistant}'; echo '${assistant}'; echo '${second}'; exit 1`, undefined, undefined, "true", undefined, "claude-code");
      expect(implementer()).toMatchObject({
        outcome: "failed",
        model: "sonnet",
        effort: "high",
        resolvedModel: "claude-sonnet-5-5",
        tokens: { input: 16, output: 8, cacheRead: null, cacheWrite: null },
      });
    });

    it("keeps unavailable metadata optional and tokens unknown before any usage", async () => {
      await runWith("exit 1", undefined, undefined, "true", undefined, "claude-code");
      expect(implementer()).not.toHaveProperty("effort");
      expect(implementer()).not.toHaveProperty("resolvedModel");
      expect(implementer()?.tokens).toEqual({ input: null, output: null, cacheRead: null, cacheWrite: null });
    });

    it("keeps only the configured model when the Provider reports the same identifier", async () => {
      mkdirSync(join(dir, ".isengard"), { recursive: true });
      writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify({ agents: { implementer: { model: "claude-sonnet-5-5" } } }));
      await runWith(`${result({ input_tokens: 10, output_tokens: 20 })}; ${setStatus("done")}`, undefined, undefined, "true", undefined, "claude-code");
      expect(implementer()).toHaveProperty("model", "claude-sonnet-5-5");
      expect(implementer()).not.toHaveProperty("resolvedModel");
    });

    it("ignores result lines from a provider it does not wrap", async () => {
      const script = `${result({ input_tokens: 10, output_tokens: 20 })}; ${setStatus("done")}`;
      await runWith(script);
      expect(implementer()?.tokens).toEqual({ input: null, output: null, cacheRead: null, cacheWrite: null });
    });
  });

  it("writes a ticket record with each outcome and the pull request link or null", async () => {
    await runWith(setStatus("done"));
    git(dir, "branch", "-D", BRANCH);
    git(dir, "--git-dir", remote, "branch", "-D", BRANCH);
    await runWith("true");
    await runWith("exit 1");
    const tickets = records().filter((r) => r.kind === "ticket");
    expect(tickets.map((r) => r.outcome)).toEqual(["done", "no-commits", "failed"]);
    expect(tickets[0].pullRequest).toMatch(/pull/);
    expect(tickets[1].pullRequest).toBeNull();
    expect(tickets[2].pullRequest).toBeNull();
    const sessions = new Set(records().map((r) => r.session));
    expect(sessions.size).toBe(3);
  });

  it("writes a failed run record, then a failed ticket record, for a failing agent", async () => {
    await runWith("exit 1");
    expect(records().map((r) => [r.kind, r.outcome, r.commits])).toEqual([
      ["run", "failed", []],
      ["ticket", "failed", undefined],
    ]);
  });

  it("gives each ticket exactly one ticket record, after its run records, all sharing the session", async () => {
    writeFileSync(join(dir, ".scratch/f/issues/02-b.md"), "# Second\n\n**Blocked by:** None\n\n**Status:** ready-for-agent\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-m", "more tickets");
    await runWith(`if [ "$(git branch --show-current)" = ${BRANCH} ]; then ${setStatus("done")}; else ${setStatus("done").replaceAll(TICKET, ".scratch/f/issues/02-b.md")}; fi`);
    const all = records();
    expect(all.map((r) => [r.ticket, r.kind])).toEqual([
      ["f/01", "run"],
      ["f/01", "run"],
      ["f/01", "ticket"],
      ["f/02", "run"],
      ["f/02", "run"],
      ["f/02", "ticket"],
    ]);
    expect(new Set(all.map((r) => r.session)).size).toBe(1);
  });

  it("holds the implementer's run record before the reviewer starts, and no ticket record yet", async () => {
    const reviewer = `cp "${dir}/.isengard/runs.jsonl" "${dir}/mid.jsonl"`;
    await runWith(setStatus("done"), undefined, undefined, reviewer);
    const mid = readFileSync(join(dir, "mid.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(mid.map((r) => [r.kind, r.role])).toEqual([["run", "implementer"]]);
    expect(records().map((r) => r.kind)).toEqual(["run", "run", "ticket"]);
  });

  it("adds up Sandcastle's per-iteration usage, and leaves tokens unknown when none is reported", () => {
    const usage = { inputTokens: 1, outputTokens: 2, cacheReadInputTokens: 3, cacheCreationInputTokens: 4 };
    expect(sumUsage([{ usage }, { usage }, {}])).toEqual({ input: 2, output: 4, cacheRead: 6, cacheWrite: 8 });
    expect(sumUsage([{}])).toEqual({ input: null, output: null, cacheRead: null, cacheWrite: null });
  });

  it("keeps records out of git without touching .gitignore", async () => {
    await runWith(setStatus("done"));
    expect(git(dir, "status", "--porcelain", "--", ".isengard")).toBe("");
    expect(existsSync(join(dir, ".gitignore"))).toBe(false);
  });
});

describe("ticket size in run records", () => {
  it.each([
    ["**Size:** medium (~250 lines)", { label: "medium", estimatedLines: 250 }],
    ["**Size:** small", { label: "small", estimatedLines: null }],
    ["**Size:** unknown", undefined],
    ["", undefined],
  ])("records the starting size for %j after the agent edits the ticket", async (sizeLine, size) => {
    const path = join(dir, TICKET);
    writeFileSync(path, `${readFileSync(path, "utf8")}${sizeLine}\n`);
    git(dir, "commit", "-qam", "prepare ticket");

    const edit = `perl -ni -e 'print unless /^\\*\\*Size:/' ${TICKET} && printf '\\n**Size:** large (~750 lines)\\n' >> ${TICKET}`;
    await runWith(`${edit} && ${setStatus("done")}`);

    expect(git(dir, "show", `${BRANCH}:${TICKET}`)).toContain("**Size:** large (~750 lines)");
    const line = readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8").trim().split("\n").at(-1);
    if (line === undefined) throw new Error("Expected a ticket record");
    const record: unknown = JSON.parse(line);
    expect(record).toMatchObject({ kind: "ticket", startedBy: "run", outcome: "done" });
    if (size === undefined) expect(record).not.toHaveProperty("size");
    else expect(record).toHaveProperty("size", size);
  });
});

describe("the pipeline", () => {
  const records = () =>
    readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));

  it("runs the implementer then the reviewer on the same branch, with a record for each", async () => {
    const roles: string[] = [];
    const reviewer = `test "$(git branch --show-current)" = ${BRANCH} && echo x > review.txt && git add -A && git commit -qm refine`;
    const { result } = await runWith(setStatus("done"), undefined, undefined, reviewer, roles);
    expect(roles).toEqual(["implementer", "reviewer"]);
    expect(result.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(git(dir, "rev-list", "--count", `main..${BRANCH}`)).toBe("2");
    expect(records().filter((r) => r.kind === "run").map((r) => [r.role, r.commits.length])).toEqual([
      ["implementer", 1],
      ["reviewer", 1],
    ]);
  });

  it("does not run the reviewer when the implementer committed nothing", async () => {
    const roles: string[] = [];
    await runWith("true", undefined, undefined, "true", roles);
    expect(records().filter((r) => r.kind === "run").map((r) => r.role)).toEqual(["implementer"]);
  });

  it("decides the outcome from the branch after the whole pipeline", async () => {
    const { result, requests } = await runWith(
      setStatus("ready-for-human"),
      undefined,
      undefined,
      `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** done/' ${TICKET} && git add -A && git commit -qm fix`,
    );
    expect(result.results.map((r) => r.outcome)).toEqual(["done"]);
  });

  it("rejects a pipeline naming an unknown role before anything runs", async () => {
    mkdirSync(join(dir, ".isengard"), { recursive: true });
    writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify({ pipeline: ["implementer", "wizard"] }));
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "config");
    await expect(runWith(setStatus("done"))).rejects.toThrow(/unknown role "wizard".*Available roles: fixer, implementer, merger, planner, reviewer/);
    expect(git(dir, "branch", "--list", BRANCH)).toBe("");
  });
});

describe("the reviewer role", () => {
  const text = loadRoles().reviewer!.text;

  it("contains nothing project-specific", () => {
    expect(text).not.toMatch(/\bnpm\b|npx|RALPH|server\.mjs|index\.html|palantir/i);
  });

  it("tells the agent to read project guidance and the standards it points to", () => {
    expect(text).toMatch(/CLAUDE\.md/);
    expect(text).toMatch(/AGENTS\.md/);
    expect(text).toMatch(/docs\/adr/);
    expect(text).toMatch(/coding standards/);
  });
});

const reviewReport: ReviewReport = {
  verdict: "ready",
  requirements: [{ criterion: 1, text: "Add the thing", checked: true, how: "read the code" }],
  triedOn: "a throwaway project",
  fixed: [],
  privateDetails: "none",
};

function replyWith(value: ReviewReport) {
  return reviewStream(`<review-report>\n${JSON.stringify(value)}\n</review-report>`);
}

function reviewStream(text: string) {
  const stream = [
    { type: "system", subtype: "init", cwd: "/work", session_id: "s-review", model: "claude-sonnet-5-5", permissionMode: "default" },
    {
      type: "assistant",
      message: { role: "assistant", type: "message", content: [{ type: "text", text }], usage: { input_tokens: 1, output_tokens: 1 } },
      parent_tool_use_id: null,
      session_id: "s-review",
    },
    {
      type: "result", subtype: "success", is_error: false, session_id: "s-review",
      usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      result: text,
    },
  ];
  return printStream(stream);
}

const printStream = (stream: readonly object[]) =>
  `printf '%s\\n' ${stream.map((line) => `'${JSON.stringify(line)}'`).join(" ")}`;

const readRecords = (): unknown[] =>
  readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8").trim().split("\n").map((line): unknown => JSON.parse(line));

describe("the reviewer's report", () => {
  const configure = (pipeline: string[]) => {
    mkdirSync(join(dir, ".isengard"), { recursive: true });
    writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify({ pipeline }));
  };
  const implementsLine = `Implements \`${TICKET}\`.`;

  it.each([
    ["no-commits", "true"],
    ["committed", "git commit --allow-empty -qm refine"],
  ])("records the covered commit and publishes the report when the reviewer ends %s", async (outcome, review) => {
    const { requests } = await runWith(setStatus("done"), undefined, undefined, `${review} && ${replyWith(reviewReport)}`);
    const commit = git(dir, "rev-parse", BRANCH);
    const shortCommit = git(dir, "rev-parse", "--short", commit);
    const [implementer, reviewer] = readRecords();
    expect(implementer).not.toHaveProperty("report");
    expect(reviewer).toMatchObject({ role: "reviewer", outcome, report: { ...reviewReport, commit } });
    expect(readRecords().at(-1)).toMatchObject({ kind: "ticket", review: { verdict: "ready" } });
    expect(requests.at(0)?.body).toMatch(/^\*\*Ready for you\*\*/);
    expect(requests.at(0)?.body).toContain("- ✅ Add the thing: *read the code*");
    expect(requests.at(0)?.body).toContain(`*Written by the reviewer at \`${shortCommit}\`.*\n\n${implementsLine}\n\nThe agent marked the ticket done.`);
    expect(requests.at(0)?.draft).toBeUndefined();
  });

  it.each([
    ["no reply", ""],
    ["an incomplete reply", replyWith(reviewReport)],
  ])("publishes the fallback with %s", async (_case, reply) => {
    const addChecklist = `printf '\\n- [x] Add the thing\\n- [ ] Check the result\\n' >> ${TICKET}`;
    const { requests } = await runWith(`${addChecklist} && ${setStatus("done")}`, undefined, undefined, reply || "true");
    expect(readRecords().at(1)).toMatchObject({ role: "reviewer", report: null });
    expect(requests.at(0)?.body.startsWith(`${NO_REVIEW_REPORT}\n\n${implementsLine}`)).toBe(true);
    expect(readRecords().at(-1)).toMatchObject({ kind: "ticket", review: { verdict: "none" } });
  });

  it("puts the report above the human check instructions in the draft", async () => {
    const { requests } = await runWith(setStatus("ready-for-human"), undefined, undefined, replyWith(reviewReport));
    expect(requests.at(0)?.body).toMatch(/^\*\*Look at this first:\*\* a check is left for you/);
    expect(requests.at(0)?.body).toContain(`${implementsLine}\n\nThe agent finished the work but left a check only a human can do:`);
    expect(requests.at(0)?.draft).toBe(true);
    expect(readRecords().at(-1)).toMatchObject({ kind: "ticket", review: { verdict: "look-first", reason: "a check is left for you" } });
  });

  it("flags an unchecked criterion without making the pull request a draft", async () => {
    const unchecked = { ...reviewReport, requirements: [{ criterion: 1, text: "Add the thing", checked: false, how: "needs a browser" }] };
    const { requests } = await runWith(setStatus("done"), undefined, undefined, replyWith(unchecked));
    expect(requests.at(0)?.body).toMatch(/^\*\*Look at this first:\*\* 1 unchecked criterion/);
    expect(requests.at(0)?.body).toContain("- ⚠️ Add the thing: *needs a browser*");
    expect(requests.at(0)?.draft).toBeUndefined();
  });

  it("publishes the fallback when the implementer commits nothing and the reviewer is skipped", async () => {
    configure(["planner", "implementer", "reviewer"]);
    const roles: string[] = [];
    const script = `if test "$(git log -1 --format=%s)" != work; then ${setStatus("done")}; fi`;
    const { requests } = await runWith(script, undefined, undefined, replyWith(reviewReport), roles);
    expect(roles).toEqual(["planner", "implementer"]);
    expect(readRecords().at(1)).toMatchObject({ role: "implementer", outcome: "no-commits" });
    expect(requests.at(0)?.body.startsWith(`${NO_REVIEW_REPORT}\n\n${implementsLine}`)).toBe(true);
    expect(readRecords().at(-1)).toMatchObject({ kind: "ticket", review: { verdict: "none" } });
  });

  it("keeps the existing body when there is no reviewer", async () => {
    configure(["implementer"]);
    const { requests } = await runWith(`${setStatus("done")} && ${replyWith(reviewReport)}`);
    expect(readRecords().at(0)).not.toHaveProperty("report");
    expect(readRecords().at(-1)).not.toHaveProperty("review");
    expect(requests.at(0)?.body).toBe(`${implementsLine}\n\nThe agent marked the ticket done. Review the code and the ticket's ticked acceptance criteria.`);
  });
});

describe("the review on the ticket record", () => {
  it("records the shortened reason as text and makes it inert in the pull request", async () => {
    const text = "x".repeat(285);
    const report: ReviewReport = { ...reviewReport, verdict: "look-first", reason: `Ask @dev\nabout ${text}drop this` };
    const { requests } = await runWith(setStatus("done"), undefined, undefined, replyWith(report));
    const reason = `Ask @dev about ${text}`;
    expect(requests.at(0)?.body.split("\n").at(0)).toBe(`**Look at this first:** \` ${reason} \``);
    expect(readRecords().at(-1)).toMatchObject({ kind: "ticket", review: { verdict: "look-first", reason } });
  });

  it("omits the review when opening the pull request fails", async () => {
    const result = await run({
      cwd: dir,
      dryRun: false,
      log: () => undefined,
      warn: () => undefined,
      sandbox: noSandbox(),
      agent: (role) => fakeAgent(role === "reviewer" ? replyWith(reviewReport) : setStatus("done")),
      publisher: { openPullRequest: () => Promise.reject(new Error("could not open pull request")) },
    });
    expect(result.results.at(0)).toMatchObject({ outcome: "failed", error: "could not open pull request" });
    expect(readRecords().at(-1)).toMatchObject({ kind: "ticket", outcome: "failed", pullRequest: null });
    expect(readRecords().at(-1)).not.toHaveProperty("review");
  });
});

describe("a report from a reviewer that stops", () => {
  it.each([
    ["failed", "failed", "exit 1"],
    ["paused", "failed", "echo '5-hour third-party usage limit reached. Resets in 43m33s.' >&2; exit 1"],
    ["asked", "asked", `printf '\\n## Questions\\n\\n### Question 1\\n\\nWhich way?\\n' >> ${TICKET} && ${setStatus("needs-info")}`],
  ])("ignores the reply when the ticket ends %s", async (ticketOutcome, runOutcome, stop) => {
    const { requests, result } = await runWith(setStatus("done"), undefined, undefined, `${replyWith(reviewReport)}; ${stop}`);
    expect(result.results.at(0)?.outcome).toBe(ticketOutcome);
    expect(readRecords().at(1)).toMatchObject({ role: "reviewer", outcome: runOutcome, report: null });
    expect(requests).toEqual([]);
    expect(readRecords().at(-1)).not.toHaveProperty("review");
  });
});

interface ReviewRetryOptions {
  first: string;
  second: string;
  resume?: "missing" | "unsupported";
  retro?: string;
  provider?: AgentProvider;
  stop?: AbortController;
}

async function runWithReviewRetry({ first, second, resume, retro, provider, stop }: ReviewRetryOptions) {
  const { requests, publisher } = fakePublisher();
  const calls: { prompt: string; session: string | undefined }[] = [];
  const lookedUp: string[] = [];
  const sessionStorage: NonNullable<AgentProvider["sessionStorage"]> = {
    captureToHost: () => Promise.resolve(),
    resumeIntoSandbox: () => Promise.resolve(),
    readHostSession: () => Promise.resolve(undefined),
    existsOnHost: () => Promise.resolve(true),
    hostSessionFilePath: () => undefined,
    findByIdOnHost: (session) => {
      lookedUp.push(session);
      return Promise.resolve({ path: resume === "missing" ? undefined : "/fake", searchedRoot: "/fake" });
    },
  };
  const reviewer: AgentProvider = {
    ...(provider ?? fakeAgent(first, undefined, "claude-code")),
    captureSessions: false,
    ...(resume === "unsupported" ? {} : { sessionStorage }),
    buildPrintCommand: (options) => {
      calls.push({ prompt: options.prompt, session: options.resumeSession });
      if (!options.resumeSession) return fakeAgent(first).buildPrintCommand(options);
      const script = options.prompt.startsWith("Your report is incomplete") ? second : (retro ?? "exit 1");
      stop?.abort(new Error("The session was stopped at once."));
      return fakeAgent(script).buildPrintCommand(options);
    },
  };
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify({ retro: retro !== undefined }));
  const addChecklist = `printf '\\n- [x] Add the thing\\n- [x] Check the result\\n' >> ${TICKET}`;
  const result = await run({
    cwd: dir,
    dryRun: false,
    log: () => undefined,
    warn: () => undefined,
    agent: (role) => (role === "reviewer" ? reviewer : fakeAgent(`${addChecklist} && ${setStatus("done")}`)),
    sandbox: noSandbox(),
    publisher,
    ...(stop ? { signal: stop.signal } : {}),
  });
  return { requests, result, calls, lookedUp };
}

const secondReport: ReviewReport = {
  ...reviewReport,
  requirements: [{ criterion: 2, text: "Check the result", checked: true, how: "ran the test" }],
};
const completeRetryReport = replyWith({
  ...reviewReport,
  requirements: [...reviewReport.requirements, ...secondReport.requirements],
});

describe("the reviewer's report on a second try", () => {
  it("resumes once, combines entries and accounts for the second try before the retro", async () => {
    const retro = reviewStream('<retro>{"findings":[],"failedCommands":[]}</retro>');
    const { requests, result, calls } = await runWithReviewRetry({
      first: `git commit --allow-empty -qm refine && ${replyWith(reviewReport)}`,
      second: `git commit --allow-empty -qm report-work && ${replyWith(secondReport)}`,
      retro: `git commit --allow-empty -qm lesson && ${retro}`,
    });
    const first = git(dir, "log", "-1", "--format=%H", "--grep=^refine$", BRANCH);
    const second = git(dir, "rev-parse", `${BRANCH}^`);
    const short = git(dir, "rev-parse", "--short", second);
    expect(calls.map((call) => call.session)).toEqual([undefined, "s-review", "s-review"]);
    expect(calls.at(1)?.prompt).toContain("missing criteria 2");
    expect(calls.at(2)?.prompt).toContain("<retro>");
    expect(readRecords().at(1)).toMatchObject({
      role: "reviewer", outcome: "committed", commits: [first, second],
      tokens: { input: 2, output: 2, cacheRead: 0, cacheWrite: 0 },
      report: { ...reviewReport, commit: second, requirements: [...reviewReport.requirements, ...secondReport.requirements] },
      retro: { outcome: "done", commits: [git(dir, "rev-parse", BRANCH)] },
    });
    expect(result.results.at(0)?.outcome).toBe("done");
    expect(requests.at(0)?.body).toContain("- ✅ Add the thing: *read the code*\n- ✅ Check the result: *ran the test*");
    expect(requests.at(0)?.body).toContain(`*Written by the reviewer at \`${short}\`.*`);
  });

  it.each([
    ["fails", `${completeRetryReport}; exit 1`],
    ["meets a limit", `${completeRetryReport}; echo '5-hour third-party usage limit reached. Resets in 43m33s.' >&2; exit 1`],
    ["gives an incomplete report", replyWith(secondReport)],
  ])("opens the pull request when the second try %s", async (_case, second) => {
    const { requests, result, calls } = await runWithReviewRetry({
      first: reviewStream("Done"),
      second: `git commit --allow-empty -qm report-work && ${second}`,
    });
    expect(calls.map((call) => call.session)).toEqual([undefined, "s-review"]);
    expect(calls.at(1)?.prompt).toContain("no <review-report> tag was found");
    expect(readRecords().at(1)).toMatchObject({
      role: "reviewer", outcome: "committed", report: null, commits: [git(dir, "rev-parse", BRANCH)],
      tokens: { input: 2, output: 2, cacheRead: 0, cacheWrite: 0 },
    });
    expect(result.results.at(0)?.outcome).toBe("done");
    expect(requests.at(0)?.body.startsWith(NO_REVIEW_REPORT)).toBe(true);
  });

  it.each([
    { reason: "no session was captured", first: "true", lookedUp: [] },
    { reason: "the provider cannot resume", first: reviewStream("Done"), resume: "unsupported", lookedUp: [] },
    { reason: "Sandcastle refuses the resume", first: reviewStream("Done"), resume: "missing", lookedUp: ["s-review"] },
  ] as const)("opens the pull request when $reason", async ({ lookedUp, ...options }) => {
    const { requests, result, calls, lookedUp: sessions } = await runWithReviewRetry({ ...options, second: "exit 1" });
    expect(calls.map((call) => call.session)).toEqual([undefined]);
    expect(sessions).toEqual(lookedUp);
    expect(readRecords().at(1)).toMatchObject({ role: "reviewer", outcome: "no-commits", report: null });
    expect(result.results.at(0)?.outcome).toBe("done");
    expect(requests.at(0)?.body.startsWith(NO_REVIEW_REPORT)).toBe(true);
  });
});

describe("a report retry interrupted after it starts", () => {
  it("keeps usage emitted by the provider before a failed retry", async () => {
    const stream = (input: number, output: number) => printStream([
      { type: "thread.started", thread_id: "s-review" },
      { type: "turn.completed", usage: { input_tokens: input, cached_input_tokens: 1, output_tokens: output } },
    ]);
    const { requests } = await runWithReviewRetry({
      first: stream(3, 5),
      second: `${stream(7, 11)}; exit 1`,
      provider: codex("gpt-6.2-sol"),
    });
    expect(readRecords().at(1)).toMatchObject({
      report: null, tokens: { input: 8, output: 16, cacheRead: 2, cacheWrite: 0 },
    });
    expect(requests.at(0)?.body.startsWith(NO_REVIEW_REPORT)).toBe(true);
  });

  it("keeps the branch and ends the ticket when explicitly stopped during the retry", async () => {
    const { requests, result, calls } = await runWithReviewRetry({
      first: reviewStream("Done"),
      second: completeRetryReport,
      stop: new AbortController(),
    });
    expect(calls.map((call) => call.session)).toEqual([undefined, "s-review"]);
    expect(result.results.at(0)?.outcome).toBe("failed");
    expect(readRecords().at(1)).toMatchObject({ report: null, failure: { kind: "stopped" } });
    expect(git(dir, "rev-parse", BRANCH)).not.toBe("");
    expect(requests).toEqual([]);
  });
});

describe("live status", () => {
  const STATUS = () => join(dir, ".isengard/status.json");
  const readStatus = () => JSON.parse(readFileSync(STATUS(), "utf8"));
  const copyTo = (name: string) => `cp '${STATUS()}' '${join(dir, name)}'`;
  const copy = (name: string) => JSON.parse(readFileSync(join(dir, name), "utf8"));

  it("names the ticket and role during each pipeline role, then ends", async () => {
    await runWith(`${copyTo("during-impl.json")}; ${setStatus("done")}`, undefined, undefined, copyTo("during-review.json"));

    const impl = copy("during-impl.json");
    expect(impl).toMatchObject({ schemaVersion: 2, state: "running", pid: process.pid });
    expect(impl.session).toMatch(/\S/);
    expect(impl.isengardVersion).toMatch(/^\d+\.\d+\.\d+/);
    expect(impl.current).toMatchObject({
      ticket: "f/01",
      role: "implementer",
      pipeline: [
        { role: "implementer", state: "working" },
        { role: "reviewer", state: "waiting" },
      ],
    });

    const review = copy("during-review.json");
    expect(review.current.role).toBe("reviewer");
    expect(review.current.pipeline.map((p: { state: string }) => p.state)).toEqual(["done", "working"]);

    const ended = readStatus();
    expect(ended).toMatchObject({ state: "ended", current: null, queue: [] });
    expect(ended.finished).toEqual([
      { ticket: "f/01", path: TICKET, title: "Add the thing", outcome: "done", pullRequest: "https://example.test/pull/1" },
    ]);
  });

  it("lists the remaining queue, skipped tickets with reasons, and finished tickets as it goes", async () => {
    const add = (n: string, status: string, blockedBy = "None") =>
      writeFileSync(join(dir, `.scratch/f/issues/${n}.md`), `# T${n}\n\n**Blocked by:** ${blockedBy}\n\n**Status:** ${status}\n`);
    add("02-b", "ready-for-agent");
    add("03-c", "ready-for-agent");
    add("04-d", "ready-for-agent", "01");
    add("05-e", "ready-for-agent", "09");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "more");
    git(dir, "branch", "sandcastle/f/03-c");

    await runWith(`if [ ! -e '${join(dir, "seen1")}' ]; then touch '${join(dir, "seen1")}'; ${copyTo("first.json")}; fi`, undefined, undefined, "true");
    const first = copy("first.json");
    expect(first.current.ticket).toBe("f/01");
    expect(first.queue.map((q: { ticket: string }) => q.ticket)).toEqual(["f/02"]);
    expect(first.skipped.map((s: { ticket: string; reason: string }) => [s.ticket, s.reason])).toEqual([
      ["f/03", "branch sandcastle/f/03-c already exists, awaiting review"],
      ["f/04", "blocked by 01"],
      ["f/05", "blocker 09 missing"],
    ]);
    const ended = readStatus();
    expect(ended.finished.map((f: { ticket: string; outcome: string }) => [f.ticket, f.outcome])).toEqual([
      ["f/01", "no-commits"],
      ["f/02", "no-commits"],
    ]);
  });

  it("shows the queue shrinking while a later ticket is at work", async () => {
    writeFileSync(join(dir, ".scratch/f/issues/02-b.md"), "# B\n\n**Blocked by:** None\n\n**Status:** ready-for-agent\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "more");
    await runWith(`if [ ! -e '${join(dir, "seen1")}' ]; then touch '${join(dir, "seen1")}'; else ${copyTo("second.json")}; fi`);
    const second = copy("second.json");
    expect(second.current.ticket).toBe("f/02");
    expect(second.queue).toEqual([]);
    expect(second.finished.map((f: { ticket: string }) => f.ticket)).toEqual(["f/01"]);
  });

  it("refreshes updatedAt on a timer during a long run", async () => {
    const { publisher } = fakePublisher();
    await run({
      cwd: dir,
      dryRun: false,
      statusRefreshMs: 50,
      log: () => {},
      warn: () => {},
      agent: () => fakeAgent(`${copyTo("a.json")}; sleep 1; ${copyTo("b.json")}`),
      sandbox: noSandbox(),
      publisher,
    });
    expect(Date.parse(copy("b.json").updatedAt)).toBeGreaterThan(Date.parse(copy("a.json").updatedAt) + 500);
  });

  it("is written atomically and kept out of git", async () => {
    await runWith("true");
    expect(existsSync(join(dir, ".isengard"))).toBe(true);
    expect(readdirSync(join(dir, ".isengard")).filter((f) => f.endsWith(".tmp"))).toEqual([]);
    expect(git(dir, "status", "--porcelain", "--", ".isengard")).toBe("");
  });

  it("marks the session ended even when a ticket fails", async () => {
    await runWith("exit 1");
    expect(readStatus()).toMatchObject({ state: "ended" });
    expect(readStatus().finished[0].outcome).toBe("failed");
  });
});

describe("isengard run and tickets done on the remote base", () => {
  /** Marks the ticket done on origin/main only, as merging its pull request on GitHub does. */
  function doneOnRemote() {
    git(dir, "push", "-q", "origin", "main");
    const work = mkdtempSync(join(tmpdir(), "isengard-work-"));
    git(work, "clone", "-q", remote, ".");
    git(work, "config", "user.email", "t@example.com");
    git(work, "config", "user.name", "Test");
    writeFileSync(join(work, TICKET), "# Add the thing\n\n**Blocked by:** None\n\n**Status:** done\n");
    git(work, "commit", "-qam", "merge the pull request");
    git(work, "push", "-q", "origin", "main");
    rmSync(work, { recursive: true, force: true });
  }

  it("skips a ready ticket that is done only on origin/main, saying to pull first", async () => {
    doneOnRemote();
    const { result, logs, requests } = await runWith(setStatus("done"));
    expect(result.results).toEqual([]);
    expect(logs.join("\n")).toMatch(/01-a\.md: done on origin\/main; pull first/);
    expect(requests).toEqual([]);
    expect(git(dir, "branch", "--list", BRANCH)).toBe("");
  });

  it("warns and carries on with what it knows when the fetch fails", async () => {
    doneOnRemote();
    git(dir, "remote", "set-url", "origin", "/nonexistent/remote");
    const { result, logs } = await runWith(setStatus("done"));
    expect(logs.join("\n")).toMatch(/Warning: cannot fetch main from origin/);
    expect(result.results.map((r) => r.ticket.id)).toEqual(["f/01"]);
  });
});

describe("a project whose primary provider is Antigravity", () => {
  const configure = () => {
    mkdirSync(join(dir, ".isengard"), { recursive: true });
    writeFileSync(
      join(dir, ".isengard/config.json"),
      JSON.stringify({ sandbox: "bwrap", providers: [{ name: "antigravity", agents: { reviewer: { model: "reviewer-model" } } }, { name: "claude-code" }] }),
    );
  };
  const records = () =>
    readFileSync(join(dir, ".isengard/runs.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));

  it("runs the implementer and the reviewer on Antigravity with its models, and records them", async () => {
    configure();
    const { publisher } = fakePublisher();
    const models: string[] = [];
    await run({
      cwd: dir,
      dryRun: false,
      log: () => {},
      warn: () => {},
      agent: (role, settings) => {
        models.push(`${role}:${settings.provider}:${settings.model}`);
        return fakeAgent(role === "reviewer" ? "true" : setStatus("done"), undefined, "antigravity");
      },
      sandbox: noSandbox(),
      publisher,
      providerRefusal: () => undefined,
    });
    expect(models).toEqual(["implementer:antigravity:claude-sonnet-5-5-medium", "reviewer:antigravity:reviewer-model"]);
    const runs = records().filter((r) => r.kind === "run");
    expect(runs.map((r) => [r.role, r.provider, r.model])).toEqual([
      ["implementer", "antigravity", "claude-sonnet-5-5-medium"],
      ["reviewer", "antigravity", "reviewer-model"],
    ]);
  });

  it("stops before the ticket starts, with the fix, when agy or the sign-in is missing", async () => {
    configure();
    const sandboxes: string[] = [];
    await expect(
      run({
        cwd: dir,
        dryRun: false,
        log: () => {},
        warn: () => {},
        agent: () => {
          sandboxes.push("agent");
          return fakeAgent("true");
        },
        sandbox: noSandbox(),
        providerRefusal: (provider) => `${provider} is not signed in. Run \`isengard login antigravity\`.`,
      }),
    ).rejects.toThrow(/isengard login antigravity/);
    expect(sandboxes).toEqual([]);
    expect(existsSync(join(dir, ".isengard/runs.jsonl"))).toBe(false);
    expect(git(dir, "branch", "--list", BRANCH)).toBe("");
  });

  it("does not check Antigravity for a project on Claude Code", async () => {
    const result = await runWith(setStatus("done"));
    expect(result.result.results.map((r) => r.outcome)).toEqual(["done"]);
  });
});
