import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { answer } from "../src/answer.ts";
import { plan } from "../src/plan.ts";
import type { PullRequestOpener, PullRequestRequest } from "../src/publisher.ts";
import { run } from "../src/session.ts";

const FEATURE = "prj-123-export";
const TICKET = `.scratch/${FEATURE}/issues/01-csv.md`;
const SPEC = `.scratch/${FEATURE}/spec.md`;
const BRANCH = `sandcastle/${FEATURE}/01-csv`;
const PLAN_BRANCH = `sandcastle/${FEATURE}/plan`;
const KEY_LINE =
  "Start every commit message on this branch with `PRJ-123: `, retro commits included.";
const NO_KEY_LINE = "Start every commit message";

let dir: string;
let remote: string;
let home: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

interface Seen {
  role: string;
  prompt: string;
}

const fakeAgent = (role: string, script: string, seen: Seen[]): AgentProvider => ({
  name: "fake",
  env: {},
  captureSessions: false,
  buildPrintCommand: ({ prompt }) => {
    seen.push({ role, prompt });
    return { command: `sh -c '${script.replaceAll("'", "'\\''")}'` };
  },
  parseStreamLine: () => [],
});

const setStatus = (path: string, status: string) =>
  `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** ${status}/' ${path}`;
const commitAs = (message: string) => `git add -A && git commit -qm '${message}'`;
const ASK = (path: string) =>
  `printf '\\n## Questions\\n\\n### Question 1\\n\\n**What**: x\\n' >> ${path} && ${setStatus(path, "needs-info")} && ${commitAs("PRJ-123: Ask question 1")}`;
const PLANNER = [
  `mkdir -p .scratch/${FEATURE}/issues`,
  `printf '# 01: Export as CSV\\n\\n**Blocked by:** None\\n\\n**Status:** ready-for-agent\\n' > ${TICKET}`,
  setStatus(SPEC, "planned"),
  commitAs("tickets"),
].join(" && ");

function fakePublisher(): PullRequestOpener {
  return {
    openPullRequest(request: PullRequestRequest) {
      git(request.cwd, "push", "-u", "origin", request.branch);
      return Promise.resolve("https://example.test/pull/1");
    },
  };
}

function writeConfig(config: Record<string, unknown>): void {
  mkdirSync(join(dir, ".isengard"), { recursive: true });
  writeFileSync(join(dir, ".isengard/config.json"), JSON.stringify(config));
}

function writeTicket(): void {
  mkdirSync(join(dir, `.scratch/${FEATURE}/issues`), { recursive: true });
  writeFileSync(
    join(dir, TICKET),
    "# 01: Export as CSV\n\n**Blocked by:** None\n\n**Status:** ready-for-agent\n",
  );
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "ticket");
}

type Scripts = Partial<Record<string, string>>;

const scriptFor = (scripts: Scripts, role: string): string => scripts[role] ?? "true";

async function runWith(scripts: Scripts) {
  const seen: Seen[] = [];
  const warnings: string[] = [];
  const result = await run({
    cwd: dir,
    dryRun: false,
    log: (): void => undefined,
    warn: (line) => warnings.push(line),
    agent: (role) => fakeAgent(role, scriptFor(scripts, role), seen),
    sandbox: noSandbox(),
    publisher: fakePublisher(),
  });
  return { seen, warnings, result };
}

async function planWith(script: string) {
  const seen: Seen[] = [];
  const warnings: string[] = [];
  await plan({
    cwd: dir,
    feature: FEATURE,
    log: (): void => undefined,
    warn: (line) => warnings.push(line),
    agent: (role) => fakeAgent(role, role === "planner" ? script : "true", seen),
    sandbox: noSandbox(),
    publisher: fakePublisher(),
  });
  return { seen, warnings };
}

const commitWarnings = (warnings: string[]) =>
  warnings.filter((w) => w.includes("do not start with") || w.includes("does not start with"));
const promptOf = (seen: Seen[], role: string): string =>
  seen.find((s) => s.role === role)?.prompt ?? "";
const sha = (branch: string, subject: string) =>
  git(dir, "log", "-1", "--format=%H", `--grep=^${subject}$`, branch);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "isengard-key-commits-"));
  remote = mkdtempSync(join(tmpdir(), "isengard-key-commits-remote-"));
  home = mkdtempSync(join(tmpdir(), "isengard-key-commits-home-"));
  process.env.ISENGARD_HOME = home;
  git(remote, "init", "-q", "--bare", "-b", "main");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.test");
  git(dir, "config", "user.name", "Test");
  git(dir, "remote", "add", "origin", remote);
  mkdirSync(join(dir, `.scratch/${FEATURE}`), { recursive: true });
  writeFileSync(join(dir, SPEC), "# Spec\n\n**Status:** ready-for-planner\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "spec");
});

afterEach(() => {
  delete process.env.ISENGARD_HOME;
  for (const path of [dir, remote, home]) rmSync(path, { recursive: true, force: true });
});

const DONE_UNKEYED = `${setStatus(TICKET, "done")} && ${commitAs("01: Export as CSV")}`;
const DONE_KEYED = `${setStatus(TICKET, "done")} && ${commitAs("PRJ-123: 01: Export as CSV")}`;

describe("ticketKey in the run's prompts and commit warnings", () => {
  it("tells every pipeline role to start its commits with the key", async () => {
    writeConfig({ ticketKey: "PRJ-\\d+" });
    writeTicket();
    const { seen, warnings } = await runWith({ implementer: DONE_KEYED });
    expect(promptOf(seen, "implementer")).toContain(KEY_LINE);
    expect(promptOf(seen, "reviewer")).toContain(KEY_LINE);
    expect(commitWarnings(warnings)).toEqual([]);
  });

  it("warns once naming a commit that misses the prefix, with the same outcome and commits", async () => {
    writeConfig({ ticketKey: "PRJ-\\d+" });
    writeTicket();
    const { warnings, result } = await runWith({ implementer: DONE_UNKEYED });
    const commit = sha(BRANCH, "01: Export as CSV");
    expect(commit).not.toBe("");
    expect(commitWarnings(warnings)).toHaveLength(1);
    expect(commitWarnings(warnings).at(0)).toContain(`${commit.slice(0, 12)} 01: Export as CSV`);
    expect(commitWarnings(warnings).at(0)).toContain(BRANCH);
    expect(result.results.map((r) => r.outcome)).toEqual(["done"]);
    expect(git(dir, "log", "--format=%s", `origin/${BRANCH}`).split("\n").at(0)).toBe(
      "01: Export as CSV",
    );
  });

  it("does not name a merge commit", async () => {
    writeConfig({ ticketKey: "PRJ-\\d+" });
    writeTicket();
    const merging = [
      "git checkout -q -b side",
      "echo side > side.txt",
      commitAs("PRJ-123: Side"),
      "git checkout -q -",
      "echo main > main.txt",
      commitAs("PRJ-123: Main"),
      "git merge -q --no-ff --no-edit side",
      "git branch -q -D side",
      DONE_KEYED,
    ].join(" && ");
    const { warnings } = await runWith({ implementer: merging });
    expect(git(dir, "log", "--merges", "--format=%s", `origin/${BRANCH}`)).not.toBe("");
    expect(commitWarnings(warnings)).toEqual([]);
  });

  it("asks the check fix-up for the key and warns about its commit", async () => {
    writeConfig({ ticketKey: "PRJ-\\d+", check: ["test -f ok.txt"] });
    writeTicket();
    const mark = join(home, "reviewed");
    const reviewer = `if [ -e '${mark}' ]; then touch ok.txt && ${commitAs("Make the check pass")}; else touch '${mark}'; fi`;
    const { seen, warnings, result } = await runWith({ implementer: DONE_KEYED, reviewer });
    const prompts = seen.filter((s) => s.role === "reviewer").map((s) => s.prompt);
    expect(prompts).toHaveLength(2);
    expect(prompts.at(1)).toContain("Isengard ran the project's check");
    expect(prompts.at(1)).toContain(KEY_LINE);
    expect(commitWarnings(warnings)).toHaveLength(1);
    expect(commitWarnings(warnings).at(0)).toContain("Make the check pass");
    expect(result.results.map((r) => r.outcome)).toEqual(["done"]);
  });
});

describe("ticketKey in the planner's prompt and the answer commit", () => {
  it("tells the planner to start its commits with the key, and warns about one that misses it", async () => {
    writeConfig({ ticketKey: "PRJ-\\d+" });
    const { seen, warnings } = await planWith(PLANNER);
    expect(promptOf(seen, "planner")).toContain(KEY_LINE);
    expect(commitWarnings(warnings)).toHaveLength(1);
    expect(commitWarnings(warnings).at(0)).toContain(
      `${sha(PLAN_BRANCH, "tickets").slice(0, 12)} tickets`,
    );
  });

  it("starts the answer commit on a ticket with the key", async () => {
    writeConfig({ ticketKey: "PRJ-\\d+" });
    writeTicket();
    await runWith({ implementer: ASK(TICKET) });
    await answer({
      cwd: dir,
      ticket: `${FEATURE}/01`,
      text: "Use memory.",
      noResume: true,
      log: (): void => undefined,
    });
    expect(git(dir, "log", "-1", "--format=%s", BRANCH)).toBe(
      `PRJ-123: Answer question 1 on ${FEATURE}/01`,
    );
  });

  it("starts the answer commit on a spec with the key", async () => {
    writeConfig({ ticketKey: "PRJ-\\d+" });
    await planWith(ASK(SPEC));
    await answer({
      cwd: dir,
      ticket: FEATURE,
      text: "Use X.",
      noResume: true,
      log: (): void => undefined,
    });
    expect(git(dir, "log", "-1", "--format=%s", PLAN_BRANCH)).toBe(
      `PRJ-123: Answer question 1 on ${FEATURE}/plan`,
    );
  });
});

describe("ticketKey unset or not matching", () => {
  for (const [name, config] of [
    ["without ticketKey", {}],
    ["when the pattern does not match", { ticketKey: "ABC-\\d+" }],
  ] as const) {
    it(`leaves the prompts, the answer commit and the warnings as they are ${name}`, async () => {
      writeConfig(config);
      writeTicket();
      const ran = await runWith({ implementer: ASK(TICKET) });
      expect(ran.seen.map((s) => s.prompt).join("\n")).not.toContain(NO_KEY_LINE);
      await answer({
        cwd: dir,
        ticket: `${FEATURE}/01`,
        text: "Use memory.",
        noResume: true,
        log: (): void => undefined,
      });
      expect(git(dir, "log", "-1", "--format=%s", BRANCH)).toBe(
        `Answer question 1 on ${FEATURE}/01`,
      );
      rmSync(join(dir, `.scratch/${FEATURE}/issues`), { recursive: true });
      git(dir, "add", "-A");
      git(dir, "commit", "-qm", "drop the ticket");
      const planned = await planWith(PLANNER);
      expect(promptOf(planned.seen, "planner")).not.toContain(NO_KEY_LINE);
      expect(commitWarnings([...ran.warnings, ...planned.warnings])).toEqual([]);
    });
  }
});
