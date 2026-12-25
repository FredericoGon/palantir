import { execFileSync } from "node:child_process";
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
import { basename, join } from "node:path";
import { claudeCode, type AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fix } from "../src/adapters/fix.ts";
import { GLOSSARY_RETRO_EXTRA } from "../src/core/glossary.ts";
import { INBOX_RETRO_EXTRA, type ProjectLessons } from "../src/core/project-lessons.ts";
import { folderFor } from "../src/home.ts";
import { merge } from "../src/merge.ts";
import type { OpenPullRequest, Publisher } from "../src/publisher.ts";
import { RECORDS_DIR, RECORDS_FILE } from "../src/records.ts";
import { parseRetro } from "../src/retro.ts";
import { retroPrompt } from "../src/roles.ts";
import { run } from "../src/session.ts";

let root: string;
let project: string;
let remote: string;
let refRepo: string;
let home: string;
let streamCount = 0;

const T1 = ".scratch/f/issues/01-a.md";
const B1 = "sandcastle/f/01-a";
const SESSION = "6f1c0d0e-52d1-4a4e-9a57-3c2f4c1d9b10";
const quiet = (): void => undefined;

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const streamLines = (text: string): string =>
  [
    JSON.stringify({
      type: "system",
      subtype: "init",
      cwd: "/work",
      session_id: SESSION,
      model: "claude-sonnet-5-5",
      permissionMode: "default",
    }),
    JSON.stringify({
      type: "assistant",
      message: { role: "assistant", type: "message", content: [{ type: "text", text }] },
      parent_tool_use_id: null,
      session_id: SESSION,
    }),
    JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      session_id: SESSION,
      result: text,
    }),
  ].join("\n");

interface ScriptStep {
  readonly shell: string;
  readonly reply: string;
}

interface RecordedCall {
  readonly role: string;
  readonly prompt: string;
  readonly resumed: boolean;
}

const COMMIT_PROJECT_LESSON =
  'echo "Use npm test." >> CLAUDE.md && git add CLAUDE.md && git commit -qm "Retro: project lesson"';
const DONE_TICKET = `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** done/' ${T1} && git add -A && git commit -qm work`;
const MERGE_WORK = "git merge --no-edit origin/main";
const FIX_WORK = "echo fixed >> work.txt && git add work.txt && git commit -qm fix";
const FIX_REPLY = '<fix-report>{"N":{"result":"changed","explanation":"Done."}}</fix-report>';

const RETRO_BOTH = `<retro>${JSON.stringify({
  findings: [
    {
      kind: "project-lesson",
      summary: "Tests run with vitest",
      detail: "Use npm test to run the suite.",
    },
    {
      kind: "glossary-suggestion",
      summary: "parcel: missing term",
      detail: "Define parcel as a unit of work handed between services, matching CONTEXT.md.",
    },
  ],
  failedCommands: [],
})}</retro>`;

const RETRO_EMPTY = `<retro>${JSON.stringify({ findings: [], failedCommands: [] })}</retro>`;

function scriptedAgent(
  calls: RecordedCall[],
  role: string,
  steps: readonly ScriptStep[],
): AgentProvider {
  let index = 0;
  return {
    ...claudeCode("sonnet"),
    name: "claude-code",
    env: {},
    captureSessions: false,
    sessionStorage: {
      captureToHost: () => Promise.resolve(),
      resumeIntoSandbox: () => Promise.resolve(),
      readHostSession: () => Promise.resolve(undefined),
      existsOnHost: () => Promise.resolve(true),
      hostSessionFilePath: () => undefined,
      findByIdOnHost: () => Promise.resolve({ path: "/fake", searchedRoot: "/fake" }),
    },
    buildPrintCommand: (options) => {
      calls.push({ role, prompt: options.prompt, resumed: options.resumeSession !== undefined });
      const step = steps.at(index) ?? { shell: "true", reply: "ok" };
      index += 1;
      const file = join(root, `stream-${String(streamCount++)}`);
      writeFileSync(file, `${streamLines(step.reply)}\n`);
      const command = `${step.shell}; cat '${file}'`;
      return { command: `sh -c '${command.replaceAll("'", "'\\''")}'` };
    },
  };
}

function fakePublisher(pr: OpenPullRequest | null = null): Publisher {
  return {
    openPullRequest: (req) => {
      git(req.cwd, "push", "-q", "-u", "origin", req.branch);
      return Promise.resolve("https://example.test/pull/1");
    },
    findOpenPullRequest: ({ cwd, branch }) =>
      Promise.resolve(
        pr === null ? null : { ...pr, head: git(cwd, "rev-parse", `origin/${branch}`) },
      ),
    mergePullRequest: () => Promise.resolve(),
    commentOnPullRequest: () => Promise.resolve("https://example.test/pull/7#issuecomment-1"),
    markPullRequestReady: () => Promise.resolve(),
    readReviewComments: () =>
      Promise.resolve({ account: "dev", threads: [], reviews: [], comments: [] }),
    convertToDraft: () => Promise.resolve(),
    readPullRequestBody: () => Promise.resolve(""),
    updatePullRequestBody: () => Promise.resolve(),
    readEarlierChecks: () => Promise.resolve([]),
    readVisibility: () => Promise.resolve("public"),
  };
}

function setUpProject(config: Record<string, unknown>): void {
  writeFileSync(join(refRepo, "glossary.md"), "# Shared Glossary\n");
  git(remote, "init", "-q", "--bare", "-b", "main");
  git(project, "init", "-q", "-b", "main");
  git(project, "config", "user.email", "t@example.com");
  git(project, "config", "user.name", "Test");
  git(project, "remote", "add", "origin", remote);
  mkdirSync(join(project, ".scratch/f/issues"), { recursive: true });
  writeFileSync(join(project, ".scratch/f/spec.md"), "# Spec\n\n**Status:** planned\n");
  writeFileSync(
    join(project, T1),
    "# 01: A\n\n**Blocked by:** None\n\n**Status:** ready-for-agent\n",
  );
  mkdirSync(join(project, ".isengard"), { recursive: true });
  writeFileSync(join(project, ".isengard/config.json"), JSON.stringify(config));
  git(project, "add", "-A");
  git(project, "commit", "-qm", "init");
  git(project, "push", "-q", "-u", "origin", "main");
}

function pushTicketBranch(behind: boolean): OpenPullRequest {
  git(project, "checkout", "-q", "-B", B1);
  writeFileSync(join(project, T1), "# 01: A\n\n**Blocked by:** None\n\n**Status:** done\n");
  writeFileSync(join(project, "work.txt"), "work\n");
  git(project, "add", "-A");
  git(project, "commit", "-qm", "work");
  git(project, "push", "-q", "-f", "origin", B1);
  const head = git(project, "rev-parse", "HEAD");
  git(project, "checkout", "-q", "main");
  git(project, "branch", "-q", "-D", B1);
  if (behind) {
    writeFileSync(join(project, "base.txt"), "advance\n");
    git(project, "add", "-A");
    git(project, "commit", "-qm", "advance main");
    git(project, "push", "-q", "origin", "main");
  }
  return { number: 7, url: "https://example.test/pull/7", head, draft: false, checks: [] };
}

const inboxFiles = (): string[] => {
  const dir = join(home, "lessons/inbox");
  return existsSync(dir) ? readdirSync(dir).sort() : [];
};

const inboxContents = (): { file: string; text: string }[] =>
  inboxFiles().map((file) => ({
    file,
    text: readFileSync(join(home, "lessons/inbox", file), "utf8"),
  }));

interface RunRecordLike {
  readonly kind: string;
  readonly role?: string;
  readonly session?: string;
  readonly ticket?: string;
  readonly startedAt?: string;
  readonly retro?: { readonly findings?: { readonly kind: string; readonly summary: string }[] };
}

const runRecordFor = (role: string): RunRecordLike => {
  const lines = readFileSync(join(project, RECORDS_DIR, RECORDS_FILE), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as RunRecordLike);
  const found = lines.find((line) => line.kind === "run" && line.role === role);
  if (!found) throw new Error(`missing run record for ${role}`);
  return found;
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "isengard-glossary-sugg-"));
  project = join(root, "project");
  remote = join(root, "remote");
  refRepo = join(root, "reference-repo");
  home = join(root, "home");
  for (const dir of [project, remote, refRepo, home]) mkdirSync(dir, { recursive: true });
  process.env.ISENGARD_HOME = home;
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("parseRetro and home folder for glossary-suggestion", () => {
  it("accepts glossary-suggestion as a finding kind and routes it to lessons/inbox", () => {
    const parsed = parseRetro(RETRO_BOTH);
    expect(parsed.findings).toEqual([
      {
        kind: "project-lesson",
        summary: "Tests run with vitest",
        detail: "Use npm test to run the suite.",
      },
      {
        kind: "glossary-suggestion",
        summary: "parcel: missing term",
        detail: "Define parcel as a unit of work handed between services, matching CONTEXT.md.",
      },
    ]);
    expect(folderFor("glossary-suggestion")).toBe(join("lessons", "inbox"));
  });

  it("refuses glossary-suggestion as a failed command verdict", () => {
    const bad = `<retro>${JSON.stringify({
      findings: [],
      failedCommands: [{ command: "npm test", cause: "mismatch", verdict: "glossary-suggestion" }],
    })}</retro>`;
    expect(() => parseRetro(bad)).toThrow(/failedCommands\[0\].*verdict/);
    expect(() => parseRetro(bad)).not.toThrow(/verdict \(.*glossary-suggestion/);
  });
});

const expectedSuggestionText = (rec: RunRecordLike): string =>
  [
    "---",
    "kind: glossary-suggestion",
    'role: "implementer"',
    `project: ${JSON.stringify(basename(project))}`,
    `ticket: ${JSON.stringify(rec.ticket)}`,
    `session: ${JSON.stringify(rec.session)}`,
    `started: ${JSON.stringify(rec.startedAt)}`,
    "---",
    "",
    "# parcel: missing term",
    "",
    "Define parcel as a unit of work handed between services, matching CONTEXT.md.",
    "",
  ].join("\n");

describe("pipeline role glossary suggestions", () => {
  it.each<ProjectLessons>(["commit", "inbox"])(
    "sends a glossary suggestion to the inbox when retro also committed a project lesson (projectLessons: %s)",
    async (mode) => {
      setUpProject({
        sandbox: "no-sandbox",
        pipeline: ["implementer"],
        projectLessons: mode,
        glossary: "../reference-repo/glossary.md",
      });
      const calls: RecordedCall[] = [];
      await run({
        cwd: project,
        dryRun: false,
        log: quiet,
        warn: quiet,
        sandbox: noSandbox(),
        publisher: fakePublisher(),
        agent: (role) =>
          scriptedAgent(calls, role, [
            { shell: DONE_TICKET, reply: "done" },
            { shell: COMMIT_PROJECT_LESSON, reply: RETRO_BOTH },
          ]),
      });

      const retroCall = calls.at(1)?.prompt ?? "";
      expect(retroCall).toContain(GLOSSARY_RETRO_EXTRA);
      expect(retroCall.includes(INBOX_RETRO_EXTRA)).toBe(mode === "inbox");

      const items = inboxContents();
      const suggestion = items.find((i) => i.text.includes("kind: glossary-suggestion"));
      expect(suggestion).toBeDefined();
      expect(items.some((i) => i.text.includes("kind: project-lesson"))).toBe(mode === "inbox");

      const rec = runRecordFor("implementer");
      expect(rec.retro?.findings).toContainEqual({
        kind: "glossary-suggestion",
        summary: "parcel: missing term",
      });
      expect(suggestion?.text).toBe(expectedSuggestionText(rec));
    },
  );

  it("leaves the retro prompt unchanged without glossary, and still accepts a suggestion", async () => {
    setUpProject({ sandbox: "no-sandbox", pipeline: ["implementer"], projectLessons: "commit" });
    const calls: RecordedCall[] = [];
    await run({
      cwd: project,
      dryRun: false,
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher: fakePublisher(),
      agent: (role) =>
        scriptedAgent(calls, role, [
          { shell: DONE_TICKET, reply: "done" },
          { shell: COMMIT_PROJECT_LESSON, reply: RETRO_BOTH },
        ]),
    });

    expect(calls.at(1)?.prompt).toBe(retroPrompt());
    const items = inboxContents();
    expect(items).toHaveLength(1);
    expect(items.at(0)?.text).toContain("kind: glossary-suggestion");
  });
});

describe("merger glossary suggestions", () => {
  it.each<ProjectLessons>(["commit", "inbox"])(
    "sends a suggestion to the inbox when merger retro commits a project lesson (projectLessons: %s)",
    async (mode) => {
      setUpProject({
        sandbox: "no-sandbox",
        projectLessons: mode,
        glossary: "../reference-repo/glossary.md",
      });
      const pr = pushTicketBranch(true);
      const calls: RecordedCall[] = [];
      await merge({
        cwd: project,
        ticket: "f/01",
        log: quiet,
        warn: quiet,
        sandbox: noSandbox(),
        publisher: fakePublisher(pr),
        agent: (role) =>
          scriptedAgent(calls, role, [
            { shell: MERGE_WORK, reply: "merged" },
            { shell: COMMIT_PROJECT_LESSON, reply: RETRO_BOTH },
          ]),
      });

      const retroCall = calls.at(1)?.prompt ?? "";
      expect(retroCall).toContain(GLOSSARY_RETRO_EXTRA);
      expect(retroCall.includes(INBOX_RETRO_EXTRA)).toBe(mode === "inbox");

      const items = inboxContents();
      const suggestion = items.find((i) => i.text.includes("kind: glossary-suggestion"));
      expect(suggestion?.text).toContain('role: "merger"');
      expect(items.some((i) => i.text.includes("kind: project-lesson"))).toBe(mode === "inbox");
    },
  );

  it("omits glossary retro text for merger when glossary is not set", async () => {
    setUpProject({ sandbox: "no-sandbox", projectLessons: "commit" });
    const pr = pushTicketBranch(true);
    const calls: RecordedCall[] = [];
    await merge({
      cwd: project,
      ticket: "f/01",
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher: fakePublisher(pr),
      agent: (role) =>
        scriptedAgent(calls, role, [
          { shell: MERGE_WORK, reply: "merged" },
          { shell: "true", reply: RETRO_EMPTY },
        ]),
    });
    expect(calls.at(1)?.prompt).toBe(retroPrompt());
  });
});

describe("fixer glossary suggestions", () => {
  it.each<ProjectLessons>(["commit", "inbox"])(
    "sends a suggestion to the inbox when fixer retro commits a project lesson (projectLessons: %s)",
    async (mode) => {
      setUpProject({
        sandbox: "no-sandbox",
        projectLessons: mode,
        glossary: "../reference-repo/glossary.md",
      });
      const pr = pushTicketBranch(false);
      const calls: RecordedCall[] = [];
      await fix({
        cwd: project,
        ticket: "f/01",
        note: "Rename it",
        log: quiet,
        warn: quiet,
        sandbox: noSandbox(),
        publisher: fakePublisher(pr),
        agent: (role) =>
          scriptedAgent(calls, role, [
            { shell: FIX_WORK, reply: FIX_REPLY },
            { shell: COMMIT_PROJECT_LESSON, reply: RETRO_BOTH },
          ]),
      });

      const retroCall = calls.at(1)?.prompt ?? "";
      expect(retroCall).toContain(GLOSSARY_RETRO_EXTRA);
      expect(retroCall.includes(INBOX_RETRO_EXTRA)).toBe(mode === "inbox");

      const items = inboxContents();
      const suggestion = items.find((i) => i.text.includes("kind: glossary-suggestion"));
      expect(suggestion?.text).toContain('role: "fixer"');
      expect(items.some((i) => i.text.includes("kind: project-lesson"))).toBe(mode === "inbox");
    },
  );

  it("omits glossary retro text for fixer when glossary is not set", async () => {
    setUpProject({ sandbox: "no-sandbox", projectLessons: "commit" });
    const pr = pushTicketBranch(false);
    const calls: RecordedCall[] = [];
    await fix({
      cwd: project,
      ticket: "f/01",
      note: "Rename it",
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher: fakePublisher(pr),
      agent: (role) =>
        scriptedAgent(calls, role, [
          { shell: FIX_WORK, reply: FIX_REPLY },
          { shell: "true", reply: RETRO_EMPTY },
        ]),
    });
    expect(calls.at(1)?.prompt).not.toContain(GLOSSARY_RETRO_EXTRA);
  });
});
