import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeCode, type AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Publisher, Visibility } from "../src/publisher.ts";
import { run } from "../src/session.ts";

let dir: string;
let remote: string;

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const quiet = (): void => undefined;
const ONLY_KEYS = "look for passwords and keys only.";
const ALSO_NAMES = "also for names of people, other projects and work details.";

const addTicket = (number: string): void => {
  const path = `.scratch/f/issues/${number}-t.md`;
  writeFileSync(
    join(dir, path),
    `# Ticket ${number}\n\n**Blocked by:** None\n\n**Status:** ready-for-agent\n`,
  );
};

/** A fake agent that, as the implementer, marks the ticket named in its prompt done; the reviewer changes nothing. */
function fakeAgent(role: string, events: string[]): AgentProvider {
  const parser = claudeCode("sonnet");
  return {
    name: "fake",
    env: {},
    captureSessions: false,
    buildPrintCommand: ({ prompt }) => {
      events.push(role);
      if (role === "reviewer") events.push(prompt);
      const path = /on ticket `([^`]+)`/.exec(prompt)?.[1] ?? "missing";
      const script =
        role === "implementer"
          ? `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** done/' ${path} && git add -A && git commit -qm work`
          : "true";
      return { command: `sh -c '${script.replaceAll("'", "'\\''")}'` };
    },
    parseStreamLine: (line) => parser.parseStreamLine(line),
  };
}

/** A full publisher that notes each visibility lookup among the agents' runs. */
function fakePublisher(events: string[], visibility: Visibility): Publisher {
  return {
    openPullRequest(request) {
      git(request.cwd, "push", "-q", "-u", "origin", request.branch);
      return Promise.resolve(`https://example.test/pull/${request.branch}`);
    },
    findOpenPullRequest: () => Promise.resolve(null),
    mergePullRequest: () => Promise.resolve(),
    markPullRequestReady: () => Promise.resolve(),
    convertToDraft: () => Promise.resolve(),
    readReviewComments: () =>
      Promise.resolve({ account: "dev", threads: [], reviews: [], comments: [] }),
    commentOnPullRequest: () => Promise.resolve(undefined),
    readPullRequestBody: () => Promise.resolve(""),
    updatePullRequestBody: () => Promise.resolve(),
    readEarlierChecks: () => Promise.resolve([]),
    readVisibility: ({ cwd }) => {
      events.push(`visibility in ${cwd}`);
      return Promise.resolve(visibility);
    },
  };
}

async function runSession(
  options: { dryRun?: boolean; visibility?: Visibility } = {},
): Promise<string[]> {
  const events: string[] = [];
  await run({
    cwd: dir,
    dryRun: options.dryRun ?? false,
    log: quiet,
    warn: quiet,
    agent: (role) => fakeAgent(role, events),
    sandbox: noSandbox(),
    publisher: fakePublisher(events, options.visibility ?? "public"),
  });
  return events;
}

const lookups = (events: string[]): string[] =>
  events.filter((e) => e.startsWith("visibility in "));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-visibility-"));
  remote = mkdtempSync(join(tmpdir(), "isengard-visibility-remote-"));
  git(remote, "init", "-q", "--bare", "-b", "main");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "Test");
  git(dir, "remote", "add", "origin", remote);
  mkdirSync(join(dir, ".scratch/f/issues"), { recursive: true });
  writeFileSync(join(dir, ".scratch/f/spec.md"), "# Spec for f\n");
  addTicket("01");
  addTicket("02");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "tickets");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(remote, { recursive: true, force: true });
});

describe("the repository's visibility in a session", () => {
  it("is read once, before the first reviewer run, however many tickets the session runs", async () => {
    const events = await runSession({ visibility: "not-public" });
    expect(lookups(events)).toEqual([`visibility in ${dir}`]);
    expect(events.filter((e) => e === "reviewer")).toHaveLength(2);
    expect(events.indexOf(`visibility in ${dir}`)).toBeLessThan(events.indexOf("reviewer"));
    const reviewerPrompts = events.filter((e) => e.includes("# Context"));
    expect(reviewerPrompts).toHaveLength(2);
    for (const prompt of reviewerPrompts) {
      expect(prompt).toContain(ONLY_KEYS);
      expect(prompt).not.toContain(ALSO_NAMES);
    }
  });

  it("tells the reviewer to look for names too when the repository is public", async () => {
    const events = await runSession({ visibility: "public" });
    const reviewerPrompts = events.filter((e) => e.includes("# Context"));
    expect(reviewerPrompts).toHaveLength(2);
    for (const prompt of reviewerPrompts) expect(prompt).toContain(ALSO_NAMES);
  });

  it("is never read by a session whose pipeline has no reviewer", async () => {
    mkdirSync(join(dir, ".isengard"), { recursive: true });
    writeFileSync(
      join(dir, ".isengard/config.json"),
      JSON.stringify({ pipeline: ["implementer"] }),
    );
    const events = await runSession();
    expect(events.filter((e) => e === "implementer")).toHaveLength(2);
    expect(lookups(events)).toEqual([]);
  });

  it("is never read on a dry run", async () => {
    const events = await runSession({ dryRun: true });
    expect(events).toEqual([]);
  });
});
