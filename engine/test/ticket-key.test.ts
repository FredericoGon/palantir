import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { plan } from "../src/plan.ts";
import type { PullRequestOpener, PullRequestRequest } from "../src/publisher.ts";
import { run } from "../src/session.ts";

const FEATURE = "prj-123-export";
const TICKET = `.scratch/${FEATURE}/issues/01-csv.md`;
const SPEC = `.scratch/${FEATURE}/spec.md`;

let dir: string;
let remote: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const fakeAgent = (script: string): AgentProvider => ({
  name: "fake",
  env: {},
  captureSessions: false,
  buildPrintCommand: () => ({ command: `sh -c '${script.replaceAll("'", "'\\''")}'` }),
  parseStreamLine: () => [],
});

const markDone = `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** done/' ${TICKET} && git add -A && git commit -qm work`;

const PLANNER = [
  `mkdir -p .scratch/${FEATURE}/issues`,
  `printf '# 01: Export as CSV\\n\\n**Blocked by:** None\\n\\n**Status:** ready-for-agent\\n' > ${TICKET}`,
  `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** planned/' ${SPEC}`,
  `git add -A && git commit -qm tickets`,
].join(" && ");

function fakePublisher() {
  const requests: PullRequestRequest[] = [];
  const publisher: PullRequestOpener = {
    openPullRequest(request) {
      requests.push(request);
      git(request.cwd, "push", "-u", "origin", request.branch);
      return Promise.resolve(`https://example.test/pull/${String(requests.length)}`);
    },
  };
  return { requests, publisher };
}

function writeConfig(config: Record<string, unknown>): void {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify(config));
}

function commitAll(message: string): void {
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", message);
}

function writeTicket(): void {
  mkdirSync(join(dir, `.scratch/${FEATURE}/issues`), { recursive: true });
  writeFileSync(
    join(dir, TICKET),
    "# 01: Export as CSV\n\n**Blocked by:** None\n\n**Status:** ready-for-agent\n",
  );
  commitAll("ticket");
}

async function runTicket(script = markDone, dryRun = false) {
  const { requests, publisher } = fakePublisher();
  const warnings: string[] = [];
  await run({
    cwd: dir,
    dryRun,
    log: (): void => undefined,
    warn: (line) => {
      warnings.push(line);
    },
    agent: (role) => fakeAgent(role === "reviewer" ? "true" : script),
    sandbox: noSandbox(),
    publisher,
  });
  return {
    titles: requests.map((r) => r.title),
    drafts: requests.map((r) => r.draft === true),
    warnings,
  };
}

async function planFeature() {
  const { requests, publisher } = fakePublisher();
  const warnings: string[] = [];
  await plan({
    cwd: dir,
    feature: FEATURE,
    log: (): void => undefined,
    warn: (line) => {
      warnings.push(line);
    },
    agent: (role) => fakeAgent(role === "reviewer" ? "true" : PLANNER),
    sandbox: noSandbox(),
    publisher,
  });
  return { titles: requests.map((r) => r.title), warnings };
}

const keyWarnings = (warnings: string[]) => warnings.filter((w) => w.includes("ticketKey"));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-ticket-key-"));
  remote = mkdtempSync(join(tmpdir(), "isengard-ticket-key-remote-"));
  git(remote, "init", "--bare", "-b", "main");
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "t@example.test");
  git(dir, "config", "user.name", "Test");
  git(dir, "remote", "add", "origin", remote);
  mkdirSync(join(dir, `.scratch/${FEATURE}`), { recursive: true });
  writeFileSync(join(dir, SPEC), "# Spec\n\n**Status:** ready-for-planner\n");
  commitAll("spec");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(remote, { recursive: true, force: true });
});

describe("ticketKey: pull request titles with a matching key", () => {
  it("starts the normal pull request's title with the key in capitals", async () => {
    writeConfig({ ticketKey: "PRJ-\\d+" });
    writeTicket();
    const { titles, warnings } = await runTicket();
    expect(titles).toEqual(["PRJ-123: 01: Export as CSV"]);
    expect(keyWarnings(warnings)).toEqual([]);
  });

  it("starts the check-failed pull request's title with the key", async () => {
    writeConfig({ ticketKey: "prj-\\d+", check: ["false"] });
    writeTicket();
    const { titles, drafts } = await runTicket();
    expect(titles).toEqual(["PRJ-123: 01: Export as CSV"]);
    expect(drafts).toEqual([true]);
  });

  it("starts the plan's title with the key before the feature", async () => {
    writeConfig({ ticketKey: "PRJ-\\d+" });
    const { titles } = await planFeature();
    expect(titles).toEqual([`PRJ-123: ${FEATURE}: tickets`]);
  });
});

describe("ticketKey: no match and no key", () => {
  it("keeps today's titles and warns once for the ticket when the pattern does not match", async () => {
    writeConfig({ ticketKey: "ABC-\\d+" });
    writeTicket();
    const { titles, warnings } = await runTicket();
    expect(titles).toEqual([`${FEATURE}: 01: Export as CSV`]);
    expect(keyWarnings(warnings)).toHaveLength(1);
    expect(keyWarnings(warnings).at(0)).toContain("ABC-\\d+");
    expect(keyWarnings(warnings).at(0)).toContain(FEATURE);
  });

  it("keeps today's plan title and warns once when the pattern does not match", async () => {
    writeConfig({ ticketKey: "ABC-\\d+" });
    const { titles, warnings } = await planFeature();
    expect(titles).toEqual([`${FEATURE}: tickets`]);
    expect(keyWarnings(warnings)).toHaveLength(1);
  });

  it("keeps today's titles without ticketKey", async () => {
    writeTicket();
    const { titles, warnings } = await runTicket();
    expect(titles).toEqual([`${FEATURE}: 01: Export as CSV`]);
    expect(keyWarnings(warnings)).toEqual([]);
    rmSync(join(dir, `.scratch/${FEATURE}/issues`), { recursive: true });
    commitAll("drop the ticket");
    expect((await planFeature()).titles).toEqual([`${FEATURE}: tickets`]);
  });
});

describe("ticketKey: refused when the config loads", () => {
  const cases: [string, unknown, RegExp][] = [
    ["an invalid expression", "PRJ-(", /"ticketKey" is not a valid regular expression/],
    ["a pattern that matches empty text", "\\d*", /"ticketKey" matches empty text/],
    ["an empty string", "", /"ticketKey" must be a non-empty string/],
    ["a non-string", 123, /"ticketKey" must be a non-empty string/],
  ];
  for (const [name, ticketKey, message] of cases) {
    it(`refuses ${name} through run and plan`, async () => {
      writeConfig({ ticketKey });
      writeTicket();
      await expect(runTicket(markDone, true)).rejects.toThrow(message);
      await expect(planFeature()).rejects.toThrow(message);
    });
  }
});
