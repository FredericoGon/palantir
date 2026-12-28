import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { claudeCode, type AgentProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fix } from "../src/adapters/fix.ts";
import { GlossaryNotReadyError } from "../src/adapters/glossary.ts";
import { buildSandbox } from "../src/agents.ts";
import { answer } from "../src/answer.ts";
import { CONTAINER_GLOSSARY_PATH, glossaryContext } from "../src/core/glossary.ts";
import { merge } from "../src/merge.ts";
import { plan } from "../src/plan.ts";
import type { OpenPullRequest, Publisher } from "../src/publisher.ts";
import { RECORDS_DIR, RECORDS_FILE, watchStartsOnDay } from "../src/records.ts";
import { buildAnswerPrompt, buildPrompt } from "../src/roles.ts";
import { run } from "../src/session.ts";
import type { Ticket } from "../src/tickets.ts";
import { watch } from "../src/watch.ts";
import { declareClaudeToken } from "./claude-token-fixture.ts";

vi.mock(import("../src/agents.ts"), { spy: true });

let root: string;
let project: string;
let remote: string;
let refRepo: string;
let home: string;

const T1 = ".scratch/f/issues/01-a.md";
const B1 = "sandcastle/f/01-a";
const PLAN_BRANCH = "sandcastle/f/plan";
const SESSION = "6f1c0d0e-52d1-4a4e-9a57-3c2f4c1d9b10";
const INIT_LINE = JSON.stringify({
  type: "system",
  subtype: "init",
  cwd: "/work",
  session_id: SESSION,
  model: "claude-sonnet-5-5",
  permissionMode: "default",
});
const resultLines = (text: string): string =>
  [
    INIT_LINE,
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
const quiet = (): void => undefined;

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const writeConfig = (content: Record<string, unknown>): void => {
  mkdirSync(join(project, ".isengard"), { recursive: true });
  writeFileSync(join(project, ".isengard/config.json"), JSON.stringify(content));
};

const hasRecords = (): boolean => existsSync(join(project, RECORDS_DIR, RECORDS_FILE));

const records = (): { kind: string; resumed?: boolean }[] => {
  const file = join(project, RECORDS_DIR, RECORDS_FILE);
  return existsSync(file)
    ? readFileSync(file, "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as { kind: string; resumed?: boolean })
    : [];
};

function fakePublisher(pr: OpenPullRequest | null = null) {
  const calls: string[] = [];
  const publisher: Publisher = {
    openPullRequest: (req) => {
      calls.push("open");
      git(req.cwd, "push", "-q", "-u", "origin", req.branch);
      return Promise.resolve("https://example.test/pull/1");
    },
    findOpenPullRequest: ({ cwd, branch }) =>
      Promise.resolve(
        pr === null ? null : { ...pr, head: git(cwd, "rev-parse", `origin/${branch}`) },
      ),
    mergePullRequest: () => {
      calls.push("merge");
      return Promise.resolve();
    },
    commentOnPullRequest: () => {
      calls.push("comment");
      return Promise.resolve("https://example.test/pull/7#issuecomment-1");
    },
    markPullRequestReady: () => Promise.resolve(),
    readReviewComments: () =>
      Promise.resolve({ account: "dev", threads: [], reviews: [], comments: [] }),
    convertToDraft: () => Promise.resolve(),
    readPullRequestBody: () => Promise.resolve(""),
    updatePullRequestBody: () => Promise.resolve(),
    readEarlierChecks: () => Promise.resolve([]),
    readVisibility: () => Promise.resolve("public"),
  };
  return { calls, publisher };
}

function setUpGitProject(config: Record<string, unknown>, specStatus = "ready-for-planner"): void {
  git(remote, "init", "-q", "--bare", "-b", "main");
  git(project, "init", "-q", "-b", "main");
  declareClaudeToken(project);
  git(project, "config", "user.email", "t@example.com");
  git(project, "config", "user.name", "Test");
  git(project, "remote", "add", "origin", remote);
  mkdirSync(join(project, ".scratch/f"), { recursive: true });
  writeFileSync(join(project, ".scratch/f/spec.md"), `# Spec\n\n**Status:** ${specStatus}\n`);
  writeConfig(config);
  git(project, "add", "-A");
  git(project, "commit", "-qm", "init");
  git(project, "push", "-q", "-u", "origin", "main");
}

function addTicket(status = "ready-for-agent"): void {
  mkdirSync(join(project, ".scratch/f/issues"), { recursive: true });
  writeFileSync(join(project, T1), `# 01: A\n\n**Blocked by:** None\n\n**Status:** ${status}\n`);
  git(project, "add", "-A");
  git(project, "commit", "-qm", "add ticket");
  git(project, "push", "-q", "origin", "main");
}

function pushTicketBranch(behind: boolean): OpenPullRequest {
  if (!existsSync(join(project, T1))) addTicket();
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
    writeFileSync(join(project, "base.txt"), `base-${String(Date.now())}\n`);
    git(project, "add", "-A");
    git(project, "commit", "-qm", "advance main");
    git(project, "push", "-q", "origin", "main");
  }
  return { number: 7, url: "https://example.test/pull/7", head, draft: false, checks: [] };
}

function createGlossary(content = "# Shared Glossary\n"): string {
  const file = join(refRepo, "glossary.md");
  writeFileSync(file, content);
  return realpathSync(file);
}

function shellAgent(
  prompts: { role: string; prompt: string; resumed: boolean }[],
  role: string,
  shell: string,
  resumable = true,
  reply = "ok",
): AgentProvider {
  const streamFile = join(
    root,
    `stream-${role}-${String(prompts.length)}-${String(Math.random())}`,
  );
  writeFileSync(streamFile, `${resultLines(reply)}\n`);
  const command = `${shell}; cat '${streamFile}'`;
  const base: AgentProvider = {
    ...claudeCode("sonnet"),
    name: "claude-code",
    env: {},
    captureSessions: false,
    buildPrintCommand: (options) => {
      prompts.push({ role, prompt: options.prompt, resumed: options.resumeSession !== undefined });
      return { command: `sh -c '${command.replaceAll("'", "'\\''")}'` };
    },
  };
  if (resumable) {
    return {
      ...base,
      sessionStorage: {
        captureToHost: () => Promise.resolve(),
        resumeIntoSandbox: () => Promise.resolve(),
        readHostSession: () => Promise.resolve(undefined),
        existsOnHost: () => Promise.resolve(true),
        hostSessionFilePath: () => undefined,
        findByIdOnHost: () => Promise.resolve({ path: "/fake", searchedRoot: "/fake" }),
      },
    };
  }
  const plain: { sessionStorage?: AgentProvider["sessionStorage"] | undefined } = { ...base };
  plain.sessionStorage = undefined;
  return plain as AgentProvider;
}

const FIX_REPLY = `<fix-report>{"N":{"result":"changed","explanation":"Done."}}</fix-report>`;
const FIX_WORK = `echo fixed >> work.txt && git add work.txt && git commit -qm fix`;
const MERGE_WORK = `git merge --no-edit origin/main`;
const ASK_TICKET = `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** needs-info/' ${T1} && printf '\\n## Questions\\n\\n### Question 1\\n\\n**What:** Which term?\\n' >> ${T1} && git add -A && git commit -qm "Ask question 1"`;
const DONE_TICKET = `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** done/' ${T1} && git add -A && git commit -qm done`;
const ASK_SPEC = `perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** needs-info/' .scratch/f/spec.md && printf '\\n## Questions\\n\\n### Question 1\\n\\n**What:** Split?\\n' >> .scratch/f/spec.md && git add -A && git commit -qm "Ask question 1"`;
const PLAN_WORK = `mkdir -p .scratch/f/issues && printf '# 01: A\\n\\n**Blocked by:** None\\n\\n**Status:** ready-for-agent\\n' > ${T1} && perl -pi -e 's/^\\*\\*Status:\\*\\* .*/**Status:** planned/' .scratch/f/spec.md && git add -A && git commit -qm plan`;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "isengard-glossary-cmds-"));
  project = join(root, "project");
  remote = join(root, "remote");
  refRepo = join(root, "reference-repo");
  home = join(root, "home");
  for (const dir of [project, remote, refRepo, home]) mkdirSync(dir, { recursive: true });
  process.env.ISENGARD_HOME = home;
  vi.mocked(buildSandbox).mockReset();
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("buildPrompt and buildAnswerPrompt with a shared glossary", () => {
  const ticket = (planFlag = false): Ticket => ({
    id: planFlag ? "f/plan" : "f/01",
    feature: "f",
    number: planFlag ? "plan" : "01",
    name: planFlag ? "plan" : "01-a",
    path: planFlag ? ".scratch/f/spec.md" : T1,
    title: "A",
    branch: planFlag ? PLAN_BRANCH : B1,
    status: planFlag ? "ready-for-planner" : "ready-for-agent",
    blockedBy: [],
    ...(planFlag ? { plan: true as const } : {}),
  });

  it("adds the glossary lines for planner, merger and fixer, and keeps prompts unchanged without it", () => {
    const path = "/shared/glossary.md";
    const cases: { role: string; planFlag: boolean }[] = [
      { role: "planner", planFlag: true },
      { role: "merger", planFlag: false },
      { role: "fixer", planFlag: false },
    ];
    for (const { role, planFlag } of cases) {
      const base = {
        projectDir: project,
        ticketsDir: ".scratch",
        ticket: ticket(planFlag),
        baseBranch: "main",
        ticketText: "# Text\n",
      };
      const plain = buildPrompt(role, base);
      expect(buildPrompt(role, { ...base, glossary: undefined })).toBe(plain);
      const withGlossary = buildPrompt(role, { ...base, glossary: path });
      expect(withGlossary).toContain(glossaryContext(path));
      expect(withGlossary.replace(`\n\n${glossaryContext(path)}`, "")).toBe(plain);
    }
  });

  it("adds the glossary lines to buildAnswerPrompt for ticket and plan, unchanged without it", () => {
    const path = "/shared/glossary.md";
    for (const t of [ticket(false), ticket(true)]) {
      const plain = buildAnswerPrompt(t, 1);
      expect(buildAnswerPrompt(t, 1, undefined)).toBe(plain);
      const withGlossary = buildAnswerPrompt(t, 1, path);
      expect(withGlossary).toBe(`${plain}\n\n${glossaryContext(path)}`);
    }
  });
});

describe("plan, merge and fix prompts and sandbox mounts", () => {
  it("gives planner, merger and fixer the glossary prompt lines and passes glossary to buildSandbox", async () => {
    const real = createGlossary();
    setUpGitProject({ sandbox: "bwrap", retro: false, glossary: "../reference-repo/glossary.md" });
    vi.mocked(buildSandbox).mockResolvedValue(noSandbox());
    const prompts: { role: string; prompt: string; resumed: boolean }[] = [];
    const { publisher } = fakePublisher();

    await plan({
      cwd: project,
      feature: "f",
      log: quiet,
      warn: quiet,
      publisher,
      agent: (role) => shellAgent(prompts, role, role === "planner" ? PLAN_WORK : "true"),
    });
    expect(prompts.find((p) => p.role === "planner")?.prompt).toContain(glossaryContext(real));
    expect(vi.mocked(buildSandbox)).toHaveBeenCalledWith("bwrap", "claude-code", real);

    vi.mocked(buildSandbox).mockClear();
    const pr = pushTicketBranch(true);
    const prPub = fakePublisher(pr).publisher;
    await merge({
      cwd: project,
      ticket: "f/01",
      log: quiet,
      warn: quiet,
      publisher: prPub,
      agent: (role) => shellAgent(prompts, role, MERGE_WORK),
    });
    expect(prompts.find((p) => p.role === "merger")?.prompt).toContain(glossaryContext(real));
    expect(vi.mocked(buildSandbox)).toHaveBeenCalledWith(
      "bwrap",
      "claude-code",
      real,
      undefined,
      undefined,
    );

    vi.mocked(buildSandbox).mockClear();
    const pr2 = pushTicketBranch(true);
    await fix({
      cwd: project,
      ticket: "f/01",
      note: "Rename it",
      log: quiet,
      warn: quiet,
      publisher: fakePublisher(pr2).publisher,
      agent: (role) => shellAgent(prompts, role, FIX_WORK, true, FIX_REPLY),
    });
    expect(prompts.find((p) => p.role === "fixer")?.prompt).toContain(glossaryContext(real));
    expect(vi.mocked(buildSandbox)).toHaveBeenCalledWith("bwrap", "claude-code", real);
  });

  it("uses the container glossary path in merger and fixer prompts for docker and podman", async () => {
    const real = createGlossary();
    setUpGitProject({ sandbox: "podman", retro: false, glossary: "../reference-repo/glossary.md" });
    const pr = pushTicketBranch(true);
    const prompts: { role: string; prompt: string; resumed: boolean }[] = [];

    await fix({
      cwd: project,
      ticket: "f/01",
      note: "Rename it",
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher: fakePublisher(pr).publisher,
      agent: (role) => shellAgent(prompts, role, FIX_WORK, true, FIX_REPLY),
    });
    const fixerPrompt = prompts.find((p) => p.role === "fixer")?.prompt ?? "";
    expect(fixerPrompt).toContain(glossaryContext(CONTAINER_GLOSSARY_PATH));
    expect(fixerPrompt).not.toContain(real);
  });
});

describe("prompts after an answer for merger and fixer", () => {
  it("includes the glossary lines after an answer on a merger Question", async () => {
    const real = createGlossary();
    setUpGitProject({
      sandbox: "no-sandbox",
      retro: false,
      glossary: "../reference-repo/glossary.md",
    });
    const pr = pushTicketBranch(true);
    const { publisher } = fakePublisher(pr);
    const prompts: { role: string; prompt: string; resumed: boolean }[] = [];
    await merge({
      cwd: project,
      ticket: "f/01",
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher,
      agent: (role) => shellAgent(prompts, role, ASK_TICKET, true),
    });
    prompts.length = 0;
    const res = await answer({
      cwd: project,
      ticket: "f/01",
      text: "Keep the base version.",
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher,
      agent: (role) => shellAgent(prompts, role, MERGE_WORK, true),
    });
    expect(res.resumed).toBe(true);
    expect(prompts.at(0)?.resumed).toBe(true);
    expect(prompts.at(0)?.prompt).toContain(glossaryContext(real));
  });

  it("includes the glossary lines after an answer on a fixer Question", async () => {
    const real = createGlossary();
    setUpGitProject({
      sandbox: "no-sandbox",
      retro: false,
      glossary: "../reference-repo/glossary.md",
    });
    const pr = pushTicketBranch(true);
    const { publisher } = fakePublisher(pr);
    const prompts: { role: string; prompt: string; resumed: boolean }[] = [];
    await fix({
      cwd: project,
      ticket: "f/01",
      note: "Rename it",
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher,
      agent: (role) => shellAgent(prompts, role, ASK_TICKET, true),
    });
    prompts.length = 0;
    const res = await answer({
      cwd: project,
      ticket: "f/01",
      text: "Rename to parseTerm.",
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher,
      agent: (role) => shellAgent(prompts, role, FIX_WORK, true, FIX_REPLY),
    });
    expect(res.resumed).toBe(true);
    expect(prompts.at(0)?.resumed).toBe(true);
    expect(prompts.at(0)?.prompt).toContain(glossaryContext(real));
  });
});

describe("prompts after an answer include the glossary lines", () => {
  it.each([true, false])(
    "includes the glossary lines after an answer on a ticket (resumable=%s)",
    async (resumable) => {
      const real = createGlossary();
      setUpGitProject(
        {
          sandbox: "no-sandbox",
          pipeline: ["implementer"],
          retro: false,
          glossary: "../reference-repo/glossary.md",
        },
        "planned",
      );
      addTicket();
      const prompts: { role: string; prompt: string; resumed: boolean }[] = [];
      const { publisher } = fakePublisher();
      await run({
        cwd: project,
        dryRun: false,
        log: quiet,
        warn: quiet,
        sandbox: noSandbox(),
        publisher,
        agent: (role) => shellAgent(prompts, role, ASK_TICKET, resumable),
      });
      prompts.length = 0;
      const res = await answer({
        cwd: project,
        ticket: "f/01",
        text: "Use the shared term.",
        log: quiet,
        warn: quiet,
        sandbox: noSandbox(),
        publisher,
        agent: (role) => shellAgent(prompts, role, DONE_TICKET, resumable),
      });
      expect(res.resumed).toBe(true);
      expect(prompts.at(0)?.resumed).toBe(resumable);
      expect(prompts.at(0)?.prompt).toContain(glossaryContext(real));
    },
  );

  it("includes the glossary lines after an answer on a spec plan", async () => {
    const real = createGlossary();
    setUpGitProject({
      sandbox: "no-sandbox",
      retro: false,
      glossary: "../reference-repo/glossary.md",
    });
    const prompts: { role: string; prompt: string; resumed: boolean }[] = [];
    const { publisher } = fakePublisher();
    await plan({
      cwd: project,
      feature: "f",
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher,
      agent: (role) => shellAgent(prompts, role, ASK_SPEC, true),
    });
    prompts.length = 0;
    const res = await answer({
      cwd: project,
      ticket: "f",
      text: "One ticket.",
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher,
      agent: (role) => shellAgent(prompts, role, role === "planner" ? PLAN_WORK : "true", true),
    });
    expect(res.resumed).toBe(true);
    expect(prompts.at(0)?.resumed).toBe(true);
    expect(prompts.at(0)?.prompt).toContain(glossaryContext(real));
  });
});

describe("missing glossary stops plan, merge and fix before Docker or agents", () => {
  it("stops plan, behind merge and fix without starting agents, Docker or writing records", async () => {
    setUpGitProject({ sandbox: "docker", glossary: "../reference-repo/missing.md" });
    const prompts: { role: string; prompt: string; resumed: boolean }[] = [];
    const dockerCalls: string[][] = [];
    const expectedFull = resolve(project, "../reference-repo/missing.md");
    const dockerRunner = (args: readonly string[]) => {
      dockerCalls.push([...args]);
      return Promise.resolve({ ok: false, timedOut: false, stdout: "" });
    };
    const { publisher } = fakePublisher();

    await expect(
      plan({
        cwd: project,
        feature: "f",
        log: quiet,
        warn: quiet,
        sandbox: noSandbox(),
        publisher,
        dockerRunner,
        agent: (role) => shellAgent(prompts, role, PLAN_WORK),
      }),
    ).rejects.toThrow(GlossaryNotReadyError);
    expect(git(project, "branch", "--list", PLAN_BRANCH)).toBe("");

    const pr = pushTicketBranch(true);
    const prPub = fakePublisher(pr).publisher;
    for (const attempt of [
      () =>
        merge({
          cwd: project,
          ticket: "f/01",
          log: quiet,
          warn: quiet,
          sandbox: noSandbox(),
          publisher: prPub,
          dockerRunner,
          agent: (role) => shellAgent(prompts, role, MERGE_WORK),
        }),
      () =>
        fix({
          cwd: project,
          ticket: "f/01",
          note: "Rename it",
          log: quiet,
          warn: quiet,
          sandbox: noSandbox(),
          publisher: prPub,
          dockerRunner,
          agent: (role) => shellAgent(prompts, role, FIX_WORK),
        }),
    ]) {
      await expect(attempt()).rejects.toThrow(expectedFull);
    }

    expect(prompts).toEqual([]);
    expect(dockerCalls).toEqual([]);
    expect(hasRecords()).toBe(false);
  });

  it("lets a merge that needs no agent succeed without the glossary file", async () => {
    setUpGitProject({ sandbox: "docker", glossary: "../reference-repo/missing.md" });
    const pr = pushTicketBranch(false);
    const dockerCalls: string[][] = [];
    const { calls, publisher } = fakePublisher(pr);

    const res = await merge({
      cwd: project,
      ticket: "f/01",
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher,
      dockerRunner: (args) => {
        dockerCalls.push([...args]);
        return Promise.resolve({ ok: false, timedOut: false, stdout: "" });
      },
    });
    expect(res.outcome).toBe("merged");
    expect(calls).toEqual(["merge"]);
    expect(dockerCalls).toEqual([]);
  });
});

describe("missing glossary with answer", () => {
  it("keeps the answer and says why nothing started when the glossary is missing", async () => {
    createGlossary();
    setUpGitProject(
      {
        sandbox: "docker",
        pipeline: ["implementer"],
        retro: false,
        glossary: "../reference-repo/glossary.md",
      },
      "planned",
    );
    mkdirSync(join(project, ".sandcastle"), { recursive: true });
    writeFileSync(join(project, ".sandcastle/.env"), "CLAUDE_CODE_OAUTH_TOKEN=test\n");
    addTicket();
    const prompts: { role: string; prompt: string; resumed: boolean }[] = [];
    const { publisher } = fakePublisher();
    await run({
      cwd: project,
      dryRun: false,
      log: quiet,
      warn: quiet,
      sandbox: noSandbox(),
      publisher,
      dockerRunner: () => Promise.resolve({ ok: true, timedOut: false, stdout: "" }),
      agent: (role) => shellAgent(prompts, role, ASK_TICKET),
    });

    rmSync(join(refRepo, "glossary.md"));
    const before = records().length;
    const lines: string[] = [];
    const dockerCalls: string[][] = [];
    prompts.length = 0;

    const res = await answer({
      cwd: project,
      ticket: "f/01",
      text: "Use the term.",
      log: (line) => lines.push(line),
      warn: quiet,
      sandbox: noSandbox(),
      publisher,
      dockerRunner: (args) => {
        dockerCalls.push([...args]);
        return Promise.resolve({ ok: false, timedOut: false, stdout: "" });
      },
      agent: (role) => shellAgent(prompts, role, DONE_TICKET),
    });

    expect(res.resumed).toBe(false);
    expect(git(project, "log", "-1", "--format=%s", B1)).toBe("Answer question 1 on f/01");
    expect(records().slice(before)).toMatchObject([{ kind: "answer", resumed: false }]);
    expect(prompts).toEqual([]);
    expect(dockerCalls).toEqual([]);
    const hold = lines.find((l) => l.startsWith("The answer is recorded but nothing was started:"));
    expect(hold).toContain("../reference-repo/glossary.md");
    expect(hold).toContain("config.local.json");
  });
});

describe("missing glossary with watch", () => {
  it("watch starts nothing while missing, then starts at the next check using the project folder's path", async () => {
    setUpGitProject(
      {
        sandbox: "no-sandbox",
        pipeline: ["implementer"],
        retro: false,
        glossary: "../reference-repo/glossary.md",
      },
      "planned",
    );
    addTicket();
    const prompts: { role: string; prompt: string; resumed: boolean }[] = [];
    const lines: string[] = [];
    const { publisher } = fakePublisher();
    let realPath = "";
    const atFirstSleep = { prompts: -1, records: -1, today: -1, branch: "x" };

    const res = await watch({
      cwd: project,
      maxChecks: 2,
      sleep: () => {
        Object.assign(atFirstSleep, {
          prompts: prompts.length,
          records: records().length,
          today: watchStartsOnDay(project, new Date()),
          branch: git(project, "branch", "--list", B1),
        });
        realPath = createGlossary();
        return Promise.resolve();
      },
      log: (line) => lines.push(line),
      warn: (line) => lines.push(line),
      sandbox: noSandbox(),
      publisher,
      agent: (role) => shellAgent(prompts, role, DONE_TICKET),
    });

    expect(atFirstSleep).toEqual({ prompts: 0, records: 0, today: 0, branch: "" });
    expect(lines.some((l) => l.startsWith("The check failed"))).toBe(false);
    expect(lines.some((l) => l.includes("../reference-repo/glossary.md"))).toBe(true);
    expect(res.checks).toBe(2);
    expect(res.sessions.at(-1)?.results.map((r) => [r.ticket.id, r.outcome])).toEqual([
      ["f/01", "done"],
    ]);
    expect(prompts.at(0)?.prompt).toContain(glossaryContext(realPath));
    expect(watchStartsOnDay(project, new Date())).toBe(1);
  });
});
