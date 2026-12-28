import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { claudeCode, type AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach } from "vitest";
import type { Publisher } from "../src/publisher.ts";
import { declareClaudeToken } from "./claude-token-fixture.ts";
import { streamLines } from "./fix-fixture.ts";

/** A project on `main` with a remote, whose folder a test may read after `useTicketsDirProject`. */
export let dir: string;

let remote: string;
let scratch: string;

/** Every prompt, message, title and pull request text of the test, in order. */
export let said: string[];

export const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

export const write = (path: string, text: string): void => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
};

export const commitAll = (message: string): void => {
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", message);
  git(dir, "push", "-q", "origin", "HEAD");
};

export const ticketText = (title: string, status = "ready-for-agent"): string =>
  `# 01: ${title}\n\n**Blocked by:** None\n\n**Status:** ${status}\n`;

export const setStatus = (path: string, status: string): string =>
  `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** ${status}/' '${path}'`;

export const commit = (message: string): string => `git add -A && git commit -qm '${message}'`;

export const ask = (path: string): string =>
  [
    setStatus(path, "needs-info"),
    `printf '\\n## Questions\\n\\n### Question 1\\n\\n**What:** A or B?\\n' >> '${path}'`,
    commit("Ask question 1"),
  ].join(" && ");

export interface Step {
  shell: string;
  text?: string;
}

const sessionStorage = {
  captureToHost: () => Promise.resolve(),
  resumeIntoSandbox: () => Promise.resolve(),
  readHostSession: () => Promise.resolve(undefined),
  existsOnHost: () => Promise.resolve(true),
  hostSessionFilePath: () => undefined,
  findByIdOnHost: () => Promise.resolve({ path: "/fake", searchedRoot: "/fake" }),
};

let streams = 0;

/** A stand-in Claude Code that keeps its prompts in `said` and runs the shell `act` gives for the role and prompt. */
const agentFor =
  (act: (role: string, prompt: string) => Step) =>
  (role: string): AgentProvider => ({
    ...claudeCode("opus"),
    name: "claude-code",
    env: {},
    captureSessions: false,
    sessionStorage,
    buildPrintCommand: ({ prompt }) => {
      said.push(prompt);
      const { shell, text = "done" } = act(role, prompt);
      const file = join(scratch, `stream-${String(streams++)}`);
      const lines = streamLines(`session-${role}`, text).map((line) => `${line}\n`);
      writeFileSync(file, lines.join(""));
      return { command: `sh -c '${`${shell}; cat '${file}'`.replaceAll("'", "'\\''")}'` };
    },
  });

const pullRequests = new Map<string, { number: number; url: string; base: string; body: string }>();

const publisher: Publisher = {
  openPullRequest({ cwd, branch, base, title, body }) {
    said.push(title, body);
    git(cwd, "push", "-q", "-u", "origin", branch);
    const number = pullRequests.size + 1;
    const url = `https://example.test/pull/${String(number)}`;
    pullRequests.set(branch, { number, url, base, body });
    return Promise.resolve(url);
  },
  findOpenPullRequest({ cwd, branch }) {
    const found = pullRequests.get(branch);
    if (found === undefined) return Promise.resolve(null);
    const head = git(cwd, "rev-parse", `origin/${branch}`);
    return Promise.resolve({ ...found, head, draft: false, checks: [] });
  },
  commentOnPullRequest({ body }) {
    said.push(body);
    return Promise.resolve("https://example.test/comment/1");
  },
  updatePullRequestBody({ body }) {
    said.push(body);
    return Promise.resolve();
  },
  mergePullRequest: () => Promise.resolve(),
  markPullRequestReady: () => Promise.resolve(),
  convertToDraft: () => Promise.resolve(),
  readPullRequestBody: () => Promise.resolve(""),
  readReviewComments: () =>
    Promise.resolve({ account: "dev", threads: [], reviews: [], comments: [] }),
  readEarlierChecks: () => Promise.resolve([]),
  readVisibility: () => Promise.resolve("public"),
};

const say = (line: string): void => {
  said.push(line);
};

/** What every command of a test is given: the project, the stand-in agent and publisher, and `said` for its messages. */
export const options = (
  act: (role: string, prompt: string) => Step = () => ({ shell: "true" }),
) => ({
  cwd: dir,
  log: say,
  warn: say,
  agent: agentFor(act),
  sandbox: noSandbox(),
  publisher,
});

export const recordsText = (): string => {
  const file = join(dir, ".isengard/runs.jsonl");
  return existsSync(file) ? readFileSync(file, "utf8") : "";
};

export const ticketPaths = (): string[] => {
  const lines = recordsText().split("\n").filter(Boolean);
  const paths = lines.map((line) => (JSON.parse(line) as { ticketPath?: string }).ticketPath);
  return [...new Set(paths.filter((path) => path !== undefined))];
};

export function useTicketsDirProject(ticketsDir: string, config: object = {}): void {
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "isengard-td-"));
    remote = mkdtempSync(join(tmpdir(), "isengard-td-remote-"));
    scratch = mkdtempSync(join(tmpdir(), "isengard-td-streams-"));
    said = [];
    pullRequests.clear();
    git(remote, "init", "-q", "--bare", "-b", "main");
    git(dir, "init", "-q", "-b", "main");
    git(dir, "config", "user.email", "t@example.com");
    git(dir, "config", "user.name", "Test");
    git(dir, "remote", "add", "origin", remote);
    declareClaudeToken(dir);
    const settings = { ticketsDir, retro: false, minQuotaPercent: 0, ...config };
    write(".isengard/config.json", JSON.stringify(settings));
    write(`${ticketsDir}/f/spec.md`, "# Spec: The feature\n\n**Status:** planned\n");
    write(`${ticketsDir}/f/issues/01-first.md`, ticketText("First"));
  });

  afterEach(() => {
    for (const path of [dir, remote, scratch]) rmSync(path, { recursive: true, force: true });
  });
}
