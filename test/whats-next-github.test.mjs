import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readWhatsNext } from "../whats-next.mjs";
import { serverPort } from "./server-ready.mjs";

const SERVER = fileURLToPath(new URL("../server.mjs", import.meta.url));
const REAL_GIT = execFileSync("which", ["git"], { encoding: "utf8" }).trim();

function send(port, path) {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method: "GET" }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { text += chunk; });
      res.on("error", reject);
      res.on("end", () => resolve({ status: res.statusCode, text, json: () => JSON.parse(text) }));
    });
    req.on("error", reject);
    req.end();
  });
}

async function stopServer(child) {
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, "exit");
    child.kill();
    await exited;
  }
}

async function initGitRepo(repoPath, originUrl) {
  await mkdir(repoPath, { recursive: true });
  execFileSync(REAL_GIT, ["init", "-q", "-b", "main"], { cwd: repoPath });
  if (originUrl) {
    execFileSync(REAL_GIT, ["remote", "add", "origin", originUrl], { cwd: repoPath });
  }
}

async function installFakeIsengard(repoPath, { version = "0.27.0", script }) {
  const pkg = join(repoPath, "node_modules", "@fredericogon", "isengard");
  await mkdir(join(pkg, "dist"), { recursive: true });
  await mkdir(join(repoPath, "node_modules", ".bin"), { recursive: true });
  if (version !== null) {
    await writeFile(join(pkg, "package.json"), JSON.stringify({ name: "@fredericogon/isengard", version }));
  }
  const cli = join(pkg, "dist", "cli.js");
  await writeFile(cli, script, { mode: 0o755 });
  await symlink("../@fredericogon/isengard/dist/cli.js", join(repoPath, "node_modules", ".bin", "isengard"));
  await writeFile(join(repoPath, ".git", "info", "exclude"), "node_modules/\n");
}

function ghPr({
  number,
  title = `PR ${number}`,
  body = `Body of PR ${number}`,
  createdAt = `2026-04-${String(Math.min(28, number)).padStart(2, "0")}T10:00:00Z`,
  updatedAt = `2026-04-${String(Math.min(28, number)).padStart(2, "0")}T12:00:00Z`,
  url = `https://github.com/dev-alder/repo/pull/${number}`,
  headRefName = `branch-${number}`,
  isCrossRepository = false,
  isDraft = false,
  statusCheckRollup = [],
  comments = [],
}) {
  return {
    number,
    title,
    body,
    createdAt,
    updatedAt,
    url,
    headRefName,
    isCrossRepository,
    isDraft,
    statusCheckRollup,
    comments,
  };
}

function ghIssue({
  number,
  title = `Issue ${number}`,
  body = `Body of issue ${number}`,
  createdAt = `2026-04-${String(Math.min(28, number)).padStart(2, "0")}T10:00:00Z`,
  updatedAt = `2026-04-${String(Math.min(28, number)).padStart(2, "0")}T12:00:00Z`,
  url = `https://github.com/dev-alder/repo/issues/${number}`,
  labels = [],
  comments = [],
}) {
  return {
    number,
    title,
    body,
    createdAt,
    updatedAt,
    url,
    labels: labels.map((name, i) => ({ id: `LA_${number}_${i}`, name, description: "", color: "ededed" })),
    comments,
  };
}

function makeComment(login, body, createdAt) {
  return {
    id: `IC_${login ?? "ghost"}_${createdAt ?? "nodate"}`,
    author: login === null ? null : { login },
    authorAssociation: "OWNER",
    body,
    createdAt,
    includesCreatedEdit: false,
    isMinimized: false,
    minimizedReason: "",
    reactionGroups: [],
    url: "https://github.com/dev-alder/repo/issues/1#issuecomment-1",
    viewerDidAuthor: true,
  };
}

async function readJsonl(filePath) {
  const text = await readFile(filePath, "utf8").catch(() => "");
  return text.split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

// ---------- Suite 1: PR filtering, all 5 check tags, waiting counts, fallback, ideas/issues ----------
let dir, projects, bin, configPath, ghStatePath, ghCallsPath, isengardCallsPath, child, port;

async function writeGhState(state) {
  await writeFile(ghStatePath, JSON.stringify(state));
}

before(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "palantir-wn-github-")));
  projects = join(dir, "projects");
  bin = join(dir, "bin");
  configPath = join(dir, "palantir.config.json");
  ghStatePath = join(dir, "gh-state.json");
  ghCallsPath = join(dir, "gh-calls.jsonl");
  isengardCallsPath = join(dir, "isengard-calls.jsonl");
  await mkdir(projects);
  await mkdir(bin);
  await writeFile(configPath, JSON.stringify({ whatsNext: true }));
  await writeFile(ghCallsPath, "");
  await writeFile(isengardCallsPath, "");

  // 1. Project with current Isengard (schema 10): PR filtering, waiting count, plan states
  const pFull = join(projects, "alder-full");
  await initGitRepo(pFull, "https://github.com/dev-alder/alder-full.git");
  const fullTickets = {
    schemaVersion: 10,
    base: "main",
    source: "local",
    providers: ["claude-code"],
    featureBranch: null,
    waitingForYou: [
      { id: "feat-a/01", holdsUp: ["feat-a/02"] },
      { id: "feat-a/03", holdsUp: [] },
    ],
    features: [
      {
        slug: "feat-a",
        specPath: ".scratch/feat-a/spec.md",
        specStatus: "planned",
        plan: "planned",
        planPaused: null,
        planBranch: "sandcastle/feat-a/plan",
        tickets: [
          { id: "feat-a/01", branch: "sandcastle/feat-a/01-unfinished", status: "ready-for-agent", state: "awaiting-review" },
          { id: "feat-a/02", branch: "sandcastle/feat-a/02-done", status: "done", state: "done" },
          { id: "feat-a/03", branch: "sandcastle/feat-a/03-wontfix", status: "wontfix", state: "not-for-agent" },
          { id: "feat-a/04", branch: "sandcastle/feat-a/04-state-done", status: "ready-for-agent", state: "done" },
        ],
      },
      {
        slug: "feat-plan-review",
        specPath: ".scratch/feat-plan-review/spec.md",
        specStatus: "ready-for-planner",
        plan: "awaiting-review",
        planPaused: null,
        planBranch: "sandcastle/feat-plan-review/plan",
        tickets: [],
      },
      {
        slug: "feat-plan-ready",
        specPath: ".scratch/feat-plan-ready/spec.md",
        specStatus: "ready-for-planner",
        plan: "ready",
        planPaused: null,
        planBranch: "sandcastle/feat-plan-ready/plan",
        tickets: [],
      },
      {
        slug: "feat-plan-question",
        specPath: ".scratch/feat-plan-question/spec.md",
        specStatus: "needs-info",
        plan: "waiting-for-answer",
        planPaused: null,
        planBranch: "sandcastle/feat-plan-question/plan",
        tickets: [],
      },
      {
        slug: "feat-plan-answered",
        specPath: ".scratch/feat-plan-answered/spec.md",
        specStatus: "ready-for-planner",
        plan: "answered",
        planPaused: null,
        planBranch: "sandcastle/feat-plan-answered/plan",
        tickets: [],
      },
      {
        slug: "feat-plan-paused",
        specPath: ".scratch/feat-plan-paused/spec.md",
        specStatus: "ready-for-planner",
        plan: "paused",
        planPaused: { role: "planner", limit: null, resetsAt: null },
        planBranch: "sandcastle/feat-plan-paused/plan",
        tickets: [],
      },
    ],
  };
  await installFakeIsengard(pFull, {
    version: "0.27.0",
    script: `#!/usr/bin/env node
const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(isengardCallsPath)}, JSON.stringify({ project: "alder-full", args: process.argv.slice(2) }) + "\\n");
process.stdout.write(${JSON.stringify(JSON.stringify(fullTickets))});
`,
  });

  // 2. Older Isengard (schema 8, no waitingForYou): still filters branches, counts plans, adds note
  const pOldSchema = join(projects, "birch-schema8");
  await initGitRepo(pOldSchema, "https://github.com/dev-alder/birch-schema8.git");
  const schema8Tickets = {
    schemaVersion: 8,
    base: "main",
    source: "local",
    providers: ["claude-code"],
    features: [
      {
        slug: "old-feat",
        specPath: ".scratch/old-feat/spec.md",
        specStatus: "ready-for-planner",
        plan: "awaiting-review",
        planBranch: "sandcastle/old-feat/plan",
        tickets: [
          { id: "old-feat/01", branch: "sandcastle/old-feat/01-active", status: "ready-for-agent", state: "ready" },
        ],
      },
      {
        slug: "old-paused",
        specPath: ".scratch/old-paused/spec.md",
        specStatus: "ready-for-planner",
        plan: "paused",
        planBranch: "sandcastle/old-paused/plan",
        tickets: [],
      },
    ],
  };
  await installFakeIsengard(pOldSchema, {
    version: "0.21.0",
    script: `#!/usr/bin/env node
process.stdout.write(${JSON.stringify(JSON.stringify(schema8Tickets))});
`,
  });

  // 3. Isengard normal refusal ("No feature branch is checked out") -> note (not warning) + runs.jsonl fallback
  const pNormalRefusal = join(projects, "cedar-feature-branch");
  await initGitRepo(pNormalRefusal, "https://github.com/dev-alder/cedar-feature-branch.git");
  await mkdir(join(pNormalRefusal, ".isengard"), { recursive: true });
  await mkdir(join(pNormalRefusal, ".scratch", "fb", "issues"), { recursive: true });
  await mkdir(join(pNormalRefusal, ".scratch", "planned-feat"), { recursive: true });
  await mkdir(join(pNormalRefusal, ".scratch", "active-plan"), { recursive: true });
  await mkdir(join(pNormalRefusal, ".scratch", "dropped-plan"), { recursive: true });
  await writeFile(join(pNormalRefusal, ".scratch", "fb", "issues", "01-open.md"), "# 01\n\n**Status:** ready-for-agent\n");
  await writeFile(join(pNormalRefusal, ".scratch", "fb", "issues", "02-local-done.md"), "# 02\n\n**Status:** done\n");
  await writeFile(join(pNormalRefusal, ".scratch", "fb", "issues", "03-local-wontfix.md"), "# 03\n\nStatus: wontfix\n");
  await writeFile(join(pNormalRefusal, ".scratch", "fb", "issues", "04-merged.md"), "# 04\n\n**Status:** ready-for-agent\n");
  await writeFile(join(pNormalRefusal, ".scratch", "planned-feat", "spec.md"), "# Spec\n\n**Status:** planned\n");
  await writeFile(join(pNormalRefusal, ".scratch", "active-plan", "spec.md"), "# Spec\n\n**Status:** ready-for-planner\n");
  await writeFile(join(pNormalRefusal, ".scratch", "dropped-plan", "spec.md"), "# Spec\n\n**Status:** wontfix\n");
  const fallbackRecords = [
    { schemaVersion: 6, kind: "ticket", ticket: "fb/01", ticketPath: ".scratch/fb/issues/01-open.md", branch: "sandcastle/fb/01-open", endedAt: "2026-04-01T10:00:00Z", outcome: "done" },
    { schemaVersion: 6, kind: "ticket", ticket: "fb/02", ticketPath: ".scratch/fb/issues/02-local-done.md", branch: "sandcastle/fb/02-local-done", endedAt: "2026-04-01T11:00:00Z", outcome: "done" },
    { schemaVersion: 6, kind: "ticket", ticket: "fb/03", ticketPath: ".scratch/fb/issues/03-local-wontfix.md", branch: "sandcastle/fb/03-local-wontfix", endedAt: "2026-04-01T12:00:00Z", outcome: "failed" },
    { schemaVersion: 6, kind: "ticket", ticket: "fb/04", ticketPath: ".scratch/fb/issues/04-merged.md", branch: "sandcastle/fb/04-merged", endedAt: "2026-04-01T13:00:00Z", outcome: "merged" },
    { schemaVersion: 6, kind: "ticket", ticket: "planned-feat/plan", ticketPath: ".scratch/planned-feat/spec.md", branch: "sandcastle/planned-feat/plan", endedAt: "2026-04-01T14:00:00Z", outcome: "done" },
    { schemaVersion: 6, kind: "ticket", ticket: "active-plan/plan", ticketPath: ".scratch/active-plan/spec.md", branch: "sandcastle/active-plan/plan", endedAt: "2026-04-01T15:00:00Z", outcome: "done" },
    { schemaVersion: 6, kind: "ticket", ticket: "dropped-plan/plan", ticketPath: ".scratch/dropped-plan/spec.md", branch: "sandcastle/dropped-plan/plan", endedAt: "2026-04-01T16:00:00Z", outcome: "asked" },
  ];
  await writeFile(
    join(pNormalRefusal, ".isengard", "runs.jsonl"),
    fallbackRecords.map((r) => JSON.stringify(r)).join("\n") + "\n",
  );
  await installFakeIsengard(pNormalRefusal, {
    version: "0.27.0",
    script: `#!/usr/bin/env node
console.error("No feature branch is checked out: main doesn't match feat/*. Check one out: git switch feat/<feature>.");
process.exit(1);
`,
  });

  // 4. Isengard unexpected crash -> warning + runs.jsonl fallback
  const pCrash = join(projects, "dogwood-isengard-error");
  await initGitRepo(pCrash, "https://github.com/dev-alder/dogwood-isengard-error.git");
  await mkdir(join(pCrash, ".isengard"), { recursive: true });
  await writeFile(
    join(pCrash, ".isengard", "runs.jsonl"),
    JSON.stringify({ schemaVersion: 6, kind: "ticket", ticket: "err/01", ticketPath: ".scratch/err/issues/01.md", branch: "sandcastle/err/01", endedAt: "2026-04-01T10:00:00Z", outcome: "done" }) + "\n",
  );
  await installFakeIsengard(pCrash, {
    version: "0.27.0",
    script: `#!/usr/bin/env node
console.error(".isengard/config.json: not valid JSON");
process.exit(1);
`,
  });

  // 5. Isengard too old (< 0.6.0) -> skips running CLI, falls back to runs.jsonl, adds note
  const pTooOld = join(projects, "elder-too-old");
  await initGitRepo(pTooOld, "https://github.com/dev-alder/elder-too-old.git");
  await mkdir(join(pTooOld, ".isengard"), { recursive: true });
  await writeFile(
    join(pTooOld, ".isengard", "runs.jsonl"),
    JSON.stringify({ schemaVersion: 5, kind: "ticket", ticket: "old/01", ticketPath: ".scratch/old/issues/01.md", branch: "sandcastle/old/01", endedAt: "2026-04-01T10:00:00Z", outcome: "done" }) + "\n",
  );
  await installFakeIsengard(pTooOld, {
    version: "0.5.0",
    script: `#!/usr/bin/env node
const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(isengardCallsPath)}, JSON.stringify({ project: "elder-too-old", args: process.argv.slice(2) }) + "\\n");
process.exit(99);
`,
  });

  // 6. Local-only Isengard project (no origin) -> never runs gh, still counts waitingForYou
  const pLocalIsengard = join(projects, "fir-local-isengard");
  await initGitRepo(pLocalIsengard, null);
  await installFakeIsengard(pLocalIsengard, {
    version: "0.27.0",
    script: `#!/usr/bin/env node
process.stdout.write(${JSON.stringify(JSON.stringify({
      schemaVersion: 10,
      base: "main",
      source: "local",
      providers: [],
      waitingForYou: [{ id: "local/01", holdsUp: [] }],
      features: [],
    }))});
`,
  });

  // 7. Non-Isengard GitHub repo for all 5 check tags, ideas sorting, unfinished issues, comments
  const pChecksAndIssues = join(projects, "gorse-checks-and-ideas");
  await initGitRepo(pChecksAndIssues, "https://github.com/dev-alder/gorse-checks-and-ideas.git");

  // 8. Truncation repo (200 PRs and 200 issues)
  const pTruncated = join(projects, "hazel-truncated");
  await initGitRepo(pTruncated, "https://github.com/dev-alder/hazel-truncated.git");
  await installFakeIsengard(pTruncated, {
    version: "0.27.0",
    script: `#!/usr/bin/env node
process.stdout.write(${JSON.stringify(JSON.stringify({
      schemaVersion: 10,
      base: "main",
      source: "local",
      providers: [],
      waitingForYou: [],
      features: [{
        slug: "bulk",
        plan: "planned",
        planBranch: "sandcastle/bulk/plan",
        tickets: [{ id: "bulk/01", branch: "sandcastle/bulk/01-hidden", status: "ready-for-agent", state: "awaiting-review" }],
      }],
    }))});
`,
  });

  // 9. Failing gh repo & hanging gh repo (per-project failure/timeout isolation)
  const pGhFail = join(projects, "ivy-gh-fail");
  await initGitRepo(pGhFail, "https://github.com/dev-alder/ivy-gh-fail.git");
  const pGhTimeout = join(projects, "juniper-gh-timeout");
  await initGitRepo(pGhTimeout, "https://github.com/dev-alder/juniper-gh-timeout.git");

  const ghStub = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const project = path.basename(process.cwd());
fs.appendFileSync(${JSON.stringify(ghCallsPath)}, JSON.stringify({ project, args }) + "\\n");
const state = JSON.parse(fs.readFileSync(${JSON.stringify(ghStatePath)}, "utf8"));
if (args[0] === "api" && args[1] === "user") {
  process.stdout.write((state.login || "dev-alder") + "\\n");
  process.exit(0);
}
const kind = args[0] === "pr" ? "prs" : args[0] === "issue" ? "issues" : null;
const entry = state.projects?.[project]?.[kind];
if (!entry) {
  process.stdout.write("[]\\n");
  process.exit(0);
}
if (entry.mode === "hang") {
  if (entry.stdout) process.stdout.write(entry.stdout);
  setTimeout(() => {}, 30000);
  return;
}
if (entry.mode === "fail") {
  console.error(entry.stderr || "HTTP 502: Bad Gateway");
  process.exit(1);
}
if (entry.mode === "invalid-json") {
  process.stdout.write("not json at all");
  process.exit(0);
}
process.stdout.write(JSON.stringify(entry));
`;
  await writeFile(join(bin, "gh"), ghStub, { mode: 0o755 });
  await symlink(REAL_GIT, join(bin, "git"));
  await symlink(process.execPath, join(bin, "node"));

  // Build 200 PRs (with 1 on hidden Isengard branch -> 199 remaining, still truncated: true!) and 200 issues
  const bulkPrs = Array.from({ length: 200 }, (_, i) => ghPr({
    number: i + 1,
    headRefName: i === 0 ? "sandcastle/bulk/01-hidden" : `bulk-branch-${i + 1}`,
    createdAt: "2026-04-01T10:00:00Z",
    statusCheckRollup: [{ __typename: "CheckRun", name: "ci", status: "COMPLETED", conclusion: "SUCCESS" }],
  }));
  const bulkIssues = Array.from({ length: 200 }, (_, i) => ghIssue({
    number: i + 1,
    labels: i % 2 === 0 ? ["idea"] : [],
    createdAt: "2026-04-01T10:00:00Z",
  }));

  await writeGhState({
    login: "dev-alder",
    projects: {
      "alder-full": {
        prs: [
          ghPr({ number: 1, headRefName: "sandcastle/feat-a/01-unfinished" }),
          ghPr({ number: 2, headRefName: "sandcastle/feat-a/02-done", createdAt: "2026-04-02T10:00:00Z" }),
          ghPr({ number: 3, headRefName: "sandcastle/feat-a/03-wontfix", createdAt: "2026-04-03T10:00:00Z" }),
          ghPr({ number: 4, headRefName: "sandcastle/feat-a/04-state-done", createdAt: "2026-04-04T10:00:00Z" }),
          ghPr({ number: 5, headRefName: "sandcastle/feat-plan-review/plan" }),
          ghPr({ number: 6, headRefName: "sandcastle/feat-plan-paused/plan" }),
          ghPr({ number: 7, headRefName: "sandcastle/feat-a/plan", createdAt: "2026-04-05T10:00:00Z" }),
          ghPr({ number: 8, headRefName: "manual-branch", createdAt: "2026-04-01T10:00:00Z" }),
          ghPr({
            number: 9,
            headRefName: "sandcastle/feat-a/01-unfinished",
            isCrossRepository: true,
            createdAt: "2026-04-06T10:00:00Z",
          }),
          ghPr({
            number: 10,
            headRefName: "sandcastle/feat-plan-review/plan",
            isCrossRepository: true,
            createdAt: "2026-04-07T10:00:00Z",
          }),
        ],
        issues: [],
      },
      "birch-schema8": {
        prs: [
          ghPr({ number: 11, headRefName: "sandcastle/old-feat/01-active" }),
          ghPr({ number: 12, headRefName: "sandcastle/old-feat/plan" }),
          ghPr({ number: 13, headRefName: "sandcastle/old-paused/plan" }),
          ghPr({ number: 14, headRefName: "untracked-pr" }),
        ],
        issues: [],
      },
      "cedar-feature-branch": {
        prs: [
          ghPr({ number: 21, headRefName: "sandcastle/fb/01-open" }),
          ghPr({ number: 22, headRefName: "sandcastle/fb/02-local-done", createdAt: "2026-04-02T10:00:00Z" }),
          ghPr({ number: 23, headRefName: "sandcastle/fb/03-local-wontfix", createdAt: "2026-04-03T10:00:00Z" }),
          ghPr({ number: 24, headRefName: "sandcastle/fb/04-merged", createdAt: "2026-04-01T10:00:00Z" }),
          ghPr({ number: 25, headRefName: "sandcastle/planned-feat/plan", createdAt: "2026-04-04T10:00:00Z" }),
          ghPr({ number: 26, headRefName: "sandcastle/active-plan/plan" }),
          ghPr({ number: 27, headRefName: "sandcastle/dropped-plan/plan", createdAt: "2026-04-05T10:00:00Z" }),
          ghPr({ number: 28, headRefName: "sandcastle/fb/01-open", isCrossRepository: true, createdAt: "2026-04-06T10:00:00Z" }),
        ],
        issues: [],
      },
      "dogwood-isengard-error": {
        prs: [
          ghPr({ number: 31, headRefName: "sandcastle/err/01" }),
          ghPr({ number: 32, headRefName: "manual-err-pr" }),
        ],
        issues: [],
      },
      "elder-too-old": {
        prs: [
          ghPr({ number: 41, headRefName: "sandcastle/old/01" }),
          ghPr({ number: 42, headRefName: "manual-old-pr" }),
        ],
        issues: [],
      },
      "gorse-checks-and-ideas": {
        prs: [
          // Draft overrides failing checks
          ghPr({
            number: 101,
            title: "Draft PR with failure",
            body: "Full **markdown** body",
            createdAt: "2026-04-10T10:00:00Z",
            updatedAt: "2026-04-11T10:00:00Z",
            isDraft: true,
            statusCheckRollup: [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "FAILURE" }],
            comments: [
              makeComment("dev-birch", "First comment", "2026-04-10T12:00:00Z"),
              makeComment(null, "Ghost comment", "2026-04-10T13:00:00Z"),
            ],
          }),
          // No checks (empty array)
          ghPr({ number: 102, createdAt: "2026-04-02T10:00:00Z", statusCheckRollup: [] }),
          // No checks (null/absent)
          ghPr({ number: 103, createdAt: null, statusCheckRollup: null }),
          // Checks failed (FAILURE beats IN_PROGRESS)
          ghPr({
            number: 104,
            createdAt: "2026-04-03T10:00:00Z",
            statusCheckRollup: [
              { __typename: "CheckRun", name: "lint", status: "IN_PROGRESS", conclusion: "" },
              { __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "FAILURE" },
            ],
          }),
          // Checks failed (TIMED_OUT, CANCELLED, ACTION_REQUIRED, STARTUP_FAILURE, STALE)
          ghPr({ number: 105, createdAt: "2026-04-04T10:00:00Z", statusCheckRollup: [{ __typename: "CheckRun", name: "a", status: "COMPLETED", conclusion: "TIMED_OUT" }] }),
          ghPr({ number: 106, createdAt: "2026-04-05T10:00:00Z", statusCheckRollup: [{ __typename: "CheckRun", name: "a", status: "COMPLETED", conclusion: "CANCELLED" }] }),
          ghPr({ number: 107, createdAt: "2026-04-06T10:00:00Z", statusCheckRollup: [{ __typename: "CheckRun", name: "a", status: "COMPLETED", conclusion: "ACTION_REQUIRED" }] }),
          ghPr({ number: 108, createdAt: "2026-04-07T10:00:00Z", statusCheckRollup: [{ __typename: "CheckRun", name: "a", status: "COMPLETED", conclusion: "STARTUP_FAILURE" }] }),
          ghPr({ number: 109, createdAt: "2026-04-08T10:00:00Z", statusCheckRollup: [{ __typename: "CheckRun", name: "a", status: "COMPLETED", conclusion: "STALE" }] }),
          // Checks failed (StatusContext FAILURE and ERROR)
          ghPr({ number: 110, createdAt: "2026-04-09T10:00:00Z", statusCheckRollup: [{ __typename: "StatusContext", context: "ci/build", state: "FAILURE" }] }),
          ghPr({ number: 111, createdAt: "2026-04-09T11:00:00Z", statusCheckRollup: [{ __typename: "StatusContext", context: "ci/deploy", state: "ERROR" }] }),
          // Checks running (CheckRun not COMPLETED, StatusContext PENDING and EXPECTED)
          ghPr({
            number: 112,
            createdAt: "2026-04-12T10:00:00Z",
            statusCheckRollup: [
              { __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" },
              { __typename: "CheckRun", name: "build", status: "QUEUED", conclusion: "" },
            ],
          }),
          ghPr({ number: 113, createdAt: "2026-04-13T10:00:00Z", statusCheckRollup: [{ __typename: "StatusContext", context: "ci/lint", state: "PENDING" }] }),
          ghPr({ number: 114, createdAt: "2026-04-14T10:00:00Z", statusCheckRollup: [{ __typename: "StatusContext", context: "ci/gate", state: "EXPECTED" }] }),
          // Ready to review (SUCCESS, NEUTRAL, SKIPPED, StatusContext SUCCESS)
          ghPr({
            number: 115,
            createdAt: "2026-04-01T10:00:00Z",
            statusCheckRollup: [
              { __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" },
              { __typename: "CheckRun", name: "opt", status: "COMPLETED", conclusion: "NEUTRAL" },
              { __typename: "CheckRun", name: "skip", status: "COMPLETED", conclusion: "SKIPPED" },
              { __typename: "StatusContext", context: "ci/ext", state: "SUCCESS" },
            ],
          }),
        ],
        issues: [
          // Unfinished issues (no idea label)
          ghIssue({
            number: 201,
            title: "Newer bug",
            body: "Steps to reproduce",
            createdAt: "2026-04-10T10:00:00Z",
            updatedAt: "2026-04-12T10:00:00Z",
            labels: ["bug"],
            comments: [makeComment("dev-cedar", "Confirmed", "2026-04-11T09:00:00Z")],
          }),
          ghIssue({ number: 202, title: "Undated bug", createdAt: null, labels: [] }),
          ghIssue({ number: 203, title: "Oldest bug", createdAt: "2026-04-01T10:00:00Z", labels: ["high priority"] }),
          // Ideas (case-insensitive idea label)
          ghIssue({ number: 301, title: "Low newer", createdAt: "2026-04-05T10:00:00Z", labels: ["idea", "Low Priority"] }),
          ghIssue({ number: 302, title: "Normal newer", createdAt: "2026-04-06T10:00:00Z", labels: ["IDEA"] }),
          ghIssue({ number: 303, title: "High newer", createdAt: "2026-04-04T10:00:00Z", labels: ["Idea", "high priority"] }),
          ghIssue({
            number: 304,
            title: "Both labels = high oldest",
            body: "Idea details",
            createdAt: "2026-04-02T10:00:00Z",
            updatedAt: "2026-04-08T10:00:00Z",
            labels: ["idea", "low priority", "HIGH PRIORITY"],
            comments: [makeComment("dev-alder", "Worth grilling", "2026-04-03T08:00:00Z")],
          }),
          ghIssue({ number: 305, title: "Normal oldest", createdAt: "2026-04-01T10:00:00Z", labels: ["idea"] }),
          ghIssue({ number: 306, title: "Normal undated", createdAt: null, labels: ["idea"] }),
          ghIssue({ number: 307, title: "Low oldest", createdAt: "2026-04-03T10:00:00Z", labels: ["idea", "low priority"] }),
        ],
      },
      "hazel-truncated": {
        prs: bulkPrs,
        issues: bulkIssues,
      },
      "ivy-gh-fail": {
        prs: { mode: "fail", stderr: "HTTP 502: Bad Gateway" },
        issues: { mode: "invalid-json" },
      },
      "juniper-gh-timeout": {
        prs: { mode: "hang", stdout: '[{"title":"Fix authentication flow"' },
        issues: [ghIssue({ number: 401, title: "Still readable issue", createdAt: "2026-04-01T10:00:00Z" })],
      },
    },
  });

  child = spawn(process.execPath, [SERVER], {
    env: {
      ...process.env,
      PATH: `${bin}${delimiter}${process.env.PATH}`,
      PORT: "0",
      PROJECTS_DIR: projects,
      PALANTIR_CONFIG: configPath,
      ISENGARD_HOME: join(dir, "isengard-home"),
      PALANTIR_WHATS_NEXT_TIMEOUT_MS: "700",
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  port = await serverPort(child);
});

after(async () => {
  await stopServer(child);
  if (dir) await rm(dir, { recursive: true, force: true });
});

test("GET /whats-next filters PRs by Isengard branches, respects forks and done/wontfix, and sums waitingOnMainPage", async () => {
  const res = await send(port, "/whats-next");
  assert.equal(res.status, 200);
  const body = res.json();
  const byName = new Map(body.projects.map((p) => [p.name, p]));

  // alder-full: waitingForYou (2) + ready (1) + waiting-for-answer (1) + awaiting-review (1) = 5
  // birch-schema8: waitingForYou missing (0 + note) + awaiting-review (1) = 1
  // fir-local-isengard: waitingForYou (1) + 0 plans = 1
  // Total = 7
  assert.equal(body.waitingOnMainPage, 7);

  // alder-full PR filtering:
  // Excluded: #1 (unfinished ticket), #5 (plan awaiting-review), #6 (plan paused)
  // Included (oldest first): #8 (manual), #2 (done ticket), #3 (wontfix ticket), #4 (state done),
  //                          #7 (planned plan), #9 (fork with ticket branch), #10 (fork with plan branch)
  const full = byName.get("alder-full");
  assert.deepEqual(full.warnings, []);
  assert.deepEqual(full.notes, []);
  assert.deepEqual(full.waiting.map((w) => w.number), [8, 2, 3, 4, 7, 9, 10]);

  // birch-schema8: hides unfinished ticket (#11) and unfinished plans (#12, #13), keeps #14, adds note (no warning)
  const oldSchema = byName.get("birch-schema8");
  assert.deepEqual(oldSchema.waiting.map((w) => w.number), [14]);
  assert.deepEqual(oldSchema.warnings, []);
  assert.equal(oldSchema.notes.length, 1);
  assert.match(oldSchema.notes[0], /waiting tickets.*not counted|not counted.*too old/i);

  // fir-local-isengard: never runs gh, no warnings
  const local = byName.get("fir-local-isengard");
  assert.equal(local.hasGitHubOrigin, false);
  assert.deepEqual(local.warnings, []);
  assert.deepEqual(local.notes, []);

  const ghCalls = await readJsonl(ghCallsPath);
  assert.equal(ghCalls.some((c) => c.project === "fir-local-isengard"), false);

  // Verify exact gh pr list and gh issue list arguments
  const prCall = ghCalls.find((c) => c.project === "alder-full" && c.args[0] === "pr");
  assert.deepEqual(prCall.args, [
    "pr", "list", "--state", "open", "--limit", "200", "--json",
    "number,title,body,createdAt,updatedAt,url,headRefName,isCrossRepository,isDraft,statusCheckRollup,comments",
    "--repo", "dev-alder/alder-full",
  ]);
  const issueCall = ghCalls.find((c) => c.project === "alder-full" && c.args[0] === "issue");
  assert.deepEqual(issueCall.args, [
    "issue", "list", "--state", "open", "--limit", "200", "--json",
    "number,title,body,createdAt,updatedAt,url,labels,comments",
    "--repo", "dev-alder/alder-full",
  ]);
});

test("GET /whats-next falls back to runs.jsonl on Isengard failure/old version and separates normal refusals from errors", async () => {
  const res = await send(port, "/whats-next");
  assert.equal(res.status, 200);
  const byName = new Map(res.json().projects.map((p) => [p.name, p]));

  // cedar-feature-branch: normal refusal goes into notes (not warnings); fallback hides fb/01 (#21) & active-plan (#26)
  // Included (oldest first): #24 (merged), #22 (local done), #23 (local wontfix),
  //                          #25 (local spec planned), #27 (local spec wontfix), #28 (fork of fb/01)
  const cedar = byName.get("cedar-feature-branch");
  assert.deepEqual(cedar.warnings, []);
  assert.equal(cedar.notes.length, 1);
  assert.match(cedar.notes[0], /No feature branch is checked out/);
  assert.deepEqual(cedar.waiting.map((w) => w.number), [24, 22, 23, 25, 27, 28]);

  // dogwood-isengard-error: unexpected failure goes into warnings; fallback hides err/01 (#31), keeps #32
  const dogwood = byName.get("dogwood-isengard-error");
  assert.deepEqual(dogwood.notes, []);
  assert.equal(dogwood.warnings.length, 1);
  assert.match(dogwood.warnings[0], /not valid JSON/);
  assert.deepEqual(dogwood.waiting.map((w) => w.number), [32]);

  // elder-too-old: version 0.5.0 < 0.6.0 skips invoking isengard, falls back to runs.jsonl (#41 hidden, #42 shown), adds note
  const elder = byName.get("elder-too-old");
  assert.deepEqual(elder.warnings, []);
  assert.equal(elder.notes.length, 1);
  assert.match(elder.notes[0], /0\.5\.0/);
  assert.deepEqual(elder.waiting.map((w) => w.number), [42]);
  const isengardCalls = await readJsonl(isengardCallsPath);
  assert.equal(isengardCalls.some((c) => c.project === "elder-too-old"), false);
});

test("GET /whats-next assigns all 5 PR check tags, forwards body/comments, splits/sorts issues and ideas", async () => {
  const res = await send(port, "/whats-next");
  assert.equal(res.status, 200);
  const gorse = res.json().projects.find((p) => p.name === "gorse-checks-and-ideas");
  assert.deepEqual(gorse.warnings, []);

  // Waiting PRs sorted oldest first, undated (#103) last
  assert.deepEqual(
    gorse.waiting.map((w) => w.number),
    [115, 102, 104, 105, 106, 107, 108, 109, 110, 111, 101, 112, 113, 114, 103],
  );
  const prByNum = new Map(gorse.waiting.map((w) => [w.number, w]));
  assert.equal(prByNum.get(101).tag, "Draft");
  assert.equal(prByNum.get(102).tag, "No checks");
  assert.equal(prByNum.get(103).tag, "No checks");
  for (const n of [104, 105, 106, 107, 108, 109, 110, 111]) {
    assert.equal(prByNum.get(n).tag, "Checks failed", `PR ${n}`);
  }
  for (const n of [112, 113, 114]) {
    assert.equal(prByNum.get(n).tag, "Checks running", `PR ${n}`);
  }
  assert.equal(prByNum.get(115).tag, "Ready to review");

  // Full PR shape including body and comments
  assert.deepEqual(prByNum.get(101), {
    id: "pr:101",
    kind: "pr",
    ref: "PR 101",
    number: 101,
    title: "Draft PR with failure",
    tag: "Draft",
    createdAt: "2026-04-10T10:00:00Z",
    updatedAt: "2026-04-11T10:00:00Z",
    url: "https://github.com/dev-alder/repo/pull/101",
    body: "Full **markdown** body",
    comments: [
      { author: "dev-birch", body: "First comment", createdAt: "2026-04-10T12:00:00Z" },
      { author: null, body: "Ghost comment", createdAt: "2026-04-10T13:00:00Z" },
    ],
  });

  // Unfinished issues (no idea label): oldest first, undated (#202) last
  assert.deepEqual(gorse.unfinished.map((i) => i.number), [203, 201, 202]);
  assert.deepEqual(gorse.unfinished[1], {
    id: "issue:201",
    kind: "issue",
    ref: "#201",
    number: 201,
    title: "Newer bug",
    createdAt: "2026-04-10T10:00:00Z",
    updatedAt: "2026-04-12T10:00:00Z",
    url: "https://github.com/dev-alder/repo/issues/201",
    body: "Steps to reproduce",
    comments: [{ author: "dev-cedar", body: "Confirmed", createdAt: "2026-04-11T09:00:00Z" }],
  });

  // Ideas: high (#304 both labels oldest, #303 high newer), normal (#305 oldest, #302 newer, #306 undated), low (#307 oldest, #301 newer)
  assert.deepEqual(
    gorse.ideas.map((i) => [i.number, i.priority]),
    [
      [304, "high"],
      [303, "high"],
      [305, "normal"],
      [302, "normal"],
      [306, "normal"],
      [307, "low"],
      [301, "low"],
    ],
  );
  assert.deepEqual(gorse.ideas[0], {
    id: "idea:304",
    kind: "idea",
    ref: "#304",
    number: 304,
    title: "Both labels = high oldest",
    priority: "high",
    createdAt: "2026-04-02T10:00:00Z",
    updatedAt: "2026-04-08T10:00:00Z",
    url: "https://github.com/dev-alder/repo/issues/304",
    body: "Idea details",
    comments: [{ author: "dev-alder", body: "Worth grilling", createdAt: "2026-04-03T08:00:00Z" }],
  });
});

test("GET /whats-next marks 200-entry truncation before filtering and isolates per-project gh failures and timeouts", async () => {
  const res = await send(port, "/whats-next");
  assert.equal(res.status, 200);
  const byName = new Map(res.json().projects.map((p) => [p.name, p]));

  // hazel-truncated: 200 raw PRs -> 199 after filtering Isengard branch, still truncated.prs === true; 200 raw issues -> truncated.issues === true
  const hazel = byName.get("hazel-truncated");
  assert.equal(hazel.waiting.length, 199);
  assert.equal(hazel.unfinished.length, 100);
  assert.equal(hazel.ideas.length, 100);
  assert.deepEqual(hazel.truncated, { prs: true, issues: true });

  // Non-truncated project keeps false
  const gorse = byName.get("gorse-checks-and-ideas");
  assert.deepEqual(gorse.truncated, { prs: false, issues: false });

  // ivy-gh-fail: both gh failures recorded as warnings without breaking other projects
  const ivy = byName.get("ivy-gh-fail");
  assert.equal(ivy.warnings.length, 2);
  assert.ok(ivy.warnings.some((w) => /pull requests.*502/i.test(w)), JSON.stringify(ivy.warnings));
  assert.ok(ivy.warnings.some((w) => /issues.*could not read/i.test(w)), JSON.stringify(ivy.warnings));

  // juniper-gh-timeout: PRs timed out even after partial stdout mentioning "authentication" -> timeout warning, issues still collected
  const juniper = byName.get("juniper-gh-timeout");
  assert.equal(juniper.warnings.length, 1);
  assert.match(juniper.warnings[0], /pull requests.*timed out/i);
  assert.doesNotMatch(juniper.warnings[0], /not signed in/i);
  assert.deepEqual(juniper.unfinished.map((i) => i.number), [401]);
});

test("GET /whats-next handles unreadable or timed-out isengard output, unknown version, path traversal in runs.jsonl, and 199 non-truncated boundary", async () => {
  const edgeDir = await realpath(await mkdtemp(join(tmpdir(), "palantir-wn-gh-edge-")));
  const edgeProjects = join(edgeDir, "projects");
  const edgeBin = join(edgeDir, "bin");
  const edgeConfig = join(edgeDir, "palantir.config.json");
  const edgeGhState = join(edgeDir, "gh-state.json");
  let edgeServer;

  try {
    await mkdir(edgeProjects);
    await mkdir(edgeBin);
    await writeFile(edgeConfig, JSON.stringify({ whatsNext: true }));
    // Secret file outside any project with Status: done — path traversal in runs.jsonl must never read it
    await writeFile(join(edgeDir, "outside-done.md"), "# Outside\n\n**Status:** done\n");

    // 1. isengard returns exit 0 with unreadable output -> warning + runs.jsonl fallback (and ignores traversal)
    const pBadJson = join(edgeProjects, "larch-bad-json");
    await initGitRepo(pBadJson, "https://github.com/dev-alder/larch-bad-json.git");
    await mkdir(join(pBadJson, ".isengard"), { recursive: true });
    await writeFile(
      join(pBadJson, ".isengard", "runs.jsonl"),
      JSON.stringify({
        schemaVersion: 6,
        kind: "ticket",
        ticket: "trav/01",
        ticketPath: "../../outside-done.md",
        branch: "sandcastle/trav/01",
        endedAt: "2026-04-01T10:00:00Z",
        outcome: "done",
      }) + "\n",
    );
    await installFakeIsengard(pBadJson, {
      version: "0.27.0",
      script: `#!/usr/bin/env node\nprocess.stdout.write("not valid json");\n`,
    });

    // 2. isengard times out -> warning + runs.jsonl fallback
    const pHangIsengard = join(edgeProjects, "maple-isengard-timeout");
    await initGitRepo(pHangIsengard, "https://github.com/dev-alder/maple-isengard-timeout.git");
    await mkdir(join(pHangIsengard, ".isengard"), { recursive: true });
    await writeFile(
      join(pHangIsengard, ".isengard", "runs.jsonl"),
      JSON.stringify({
        schemaVersion: 6,
        kind: "ticket",
        ticket: "hang/01",
        ticketPath: ".scratch/hang/issues/01.md",
        branch: "sandcastle/hang/01",
        endedAt: "2026-04-01T10:00:00Z",
        outcome: "done",
      }) + "\n",
    );
    await installFakeIsengard(pHangIsengard, {
      version: "0.27.0",
      script: `#!/usr/bin/env node\nsetTimeout(() => {}, 30000);\n`,
    });

    // 3. isengard binary present without package.json (unknown version) -> warning + runs.jsonl fallback
    const pUnknownVer = join(edgeProjects, "oak-unknown-version");
    await initGitRepo(pUnknownVer, "https://github.com/dev-alder/oak-unknown-version.git");
    await mkdir(join(pUnknownVer, ".isengard"), { recursive: true });
    await writeFile(
      join(pUnknownVer, ".isengard", "runs.jsonl"),
      JSON.stringify({
        schemaVersion: 6,
        kind: "ticket",
        ticket: "unk/01",
        ticketPath: ".scratch/unk/issues/01.md",
        branch: "sandcastle/unk/01",
        endedAt: "2026-04-01T10:00:00Z",
        outcome: "done",
      }) + "\n",
    );
    await installFakeIsengard(pUnknownVer, {
      version: null,
      script: `#!/usr/bin/env node\nprocess.exit(99);\n`,
    });

    // 4. 199 PRs and 199 issues (one below the 200 truncation threshold)
    const p199 = join(edgeProjects, "pine-199");
    await initGitRepo(p199, "https://github.com/dev-alder/pine-199.git");

    // 5. gh killed by signal with empty output reports signal rather than "exit null"
    const pSignal = join(edgeProjects, "rowan-gh-signal");
    await initGitRepo(pSignal, "https://github.com/dev-alder/rowan-gh-signal.git");

    const prs199 = Array.from({ length: 199 }, (_, i) => ghPr({ number: i + 1, createdAt: "2026-04-01T10:00:00Z" }));
    const issues199 = Array.from({ length: 199 }, (_, i) => ghIssue({ number: i + 1, createdAt: "2026-04-01T10:00:00Z" }));

    await writeFile(edgeGhState, JSON.stringify({
      login: "dev-alder",
      projects: {
        "larch-bad-json": {
          prs: [ghPr({ number: 1, headRefName: "sandcastle/trav/01" }), ghPr({ number: 2, headRefName: "other" })],
          issues: [],
        },
        "maple-isengard-timeout": {
          prs: [ghPr({ number: 3, headRefName: "sandcastle/hang/01" }), ghPr({ number: 4, headRefName: "manual" })],
          issues: [],
        },
        "oak-unknown-version": {
          prs: [ghPr({ number: 5, headRefName: "sandcastle/unk/01" }), ghPr({ number: 6, headRefName: "manual" })],
          issues: [],
        },
        "pine-199": { prs: prs199, issues: issues199 },
        "rowan-gh-signal": { prs: { mode: "signal", signal: "SIGKILL" }, issues: [] },
      },
    }));

    const ghStub = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const state = JSON.parse(fs.readFileSync(${JSON.stringify(edgeGhState)}, "utf8"));
if (args[0] === "api") { process.stdout.write(state.login + "\\n"); process.exit(0); }
const project = path.basename(process.cwd());
const kind = args[0] === "pr" ? "prs" : "issues";
const entry = state.projects?.[project]?.[kind] ?? [];
if (entry && entry.mode === "signal") { process.kill(process.pid, entry.signal || "SIGKILL"); return; }
process.stdout.write(JSON.stringify(entry));
`;
    await writeFile(join(edgeBin, "gh"), ghStub, { mode: 0o755 });
    await symlink(REAL_GIT, join(edgeBin, "git"));
    await symlink(process.execPath, join(edgeBin, "node"));

    edgeServer = spawn(process.execPath, [SERVER], {
      env: {
        ...process.env,
        PATH: `${edgeBin}${delimiter}${process.env.PATH}`,
        PORT: "0",
        PROJECTS_DIR: edgeProjects,
        PALANTIR_CONFIG: edgeConfig,
        ISENGARD_HOME: join(edgeDir, "isengard-home"),
        PALANTIR_WHATS_NEXT_TIMEOUT_MS: "600",
      },
      stdio: ["ignore", "pipe", "inherit"],
    });
    const edgePort = await serverPort(edgeServer);
    const res = await send(edgePort, "/whats-next");
    assert.equal(res.status, 200);
    const byName = new Map(res.json().projects.map((p) => [p.name, p]));

    const larch = byName.get("larch-bad-json");
    assert.deepEqual(larch.notes, []);
    assert.equal(larch.warnings.length, 1);
    assert.match(larch.warnings[0], /unreadable output/i);
    // ../../outside-done.md must NOT be read, so sandcastle/trav/01 stays hidden!
    assert.deepEqual(larch.waiting.map((w) => w.number), [2]);

    const maple = byName.get("maple-isengard-timeout");
    assert.deepEqual(maple.notes, []);
    assert.equal(maple.warnings.length, 1);
    assert.match(maple.warnings[0], /timed out/i);
    assert.deepEqual(maple.waiting.map((w) => w.number), [4]);

    const oak = byName.get("oak-unknown-version");
    assert.deepEqual(oak.notes, []);
    assert.equal(oak.warnings.length, 1);
    assert.match(oak.warnings[0], /version/i);
    assert.deepEqual(oak.waiting.map((w) => w.number), [6]);

    const pine = byName.get("pine-199");
    assert.equal(pine.waiting.length, 199);
    assert.equal(pine.unfinished.length, 199);
    assert.deepEqual(pine.truncated, { prs: false, issues: false });

    const rowan = byName.get("rowan-gh-signal");
    assert.equal(rowan.warnings.length, 1);
    assert.match(rowan.warnings[0], /pull requests.*killed by SIGKILL/i);
    assert.doesNotMatch(rowan.warnings[0], /exit null/i);
  } finally {
    await stopServer(edgeServer);
    await rm(edgeDir, { recursive: true, force: true });
  }
});

test("GET /whats-next isolates unexpected per-project errors such as EISDIR on runs.jsonl without failing the request or hiding GitHub results", async () => {
  const errDir = await realpath(await mkdtemp(join(tmpdir(), "palantir-wn-gh-err-")));
  const errProjects = join(errDir, "projects");
  const errBin = join(errDir, "bin");
  const errConfig = join(errDir, "palantir.config.json");
  let errServer;

  try {
    await mkdir(errProjects);
    await mkdir(errBin);
    await writeFile(errConfig, JSON.stringify({ whatsNext: true }));

    // Project where isengard fails and .isengard/runs.jsonl is a directory -> readRecords throws EISDIR
    const pEisdir = join(errProjects, "spruce-eisdir");
    await initGitRepo(pEisdir, "https://github.com/dev-alder/spruce-eisdir.git");
    await mkdir(join(pEisdir, ".isengard", "runs.jsonl"), { recursive: true });
    await installFakeIsengard(pEisdir, {
      version: "0.27.0",
      script: `#!/usr/bin/env node\nconsole.error("No feature branch is checked out.");\nprocess.exit(1);\n`,
    });

    // Healthy sibling project that must still be returned normally
    const pHealthy = join(errProjects, "willow-healthy");
    await initGitRepo(pHealthy, "https://github.com/dev-alder/willow-healthy.git");

    const ghData = {
      "spruce-eisdir": {
        prs: [ghPr({ number: 51, title: "Spruce PR" })],
        issues: [
          ghIssue({ number: 52, title: "Spruce issue" }),
          ghIssue({ number: 53, title: "Spruce idea", labels: ["idea"] }),
        ],
      },
      "willow-healthy": {
        prs: [ghPr({ number: 61, title: "Willow PR" })],
        issues: [ghIssue({ number: 62, title: "Willow issue" })],
      },
    };
    const ghStub = `#!/usr/bin/env node
const path = require("node:path");
const args = process.argv.slice(2);
if (args[0] === "api") { process.stdout.write("dev-alder\\n"); process.exit(0); }
const data = ${JSON.stringify(ghData)};
const project = path.basename(process.cwd());
const kind = args[0] === "pr" ? "prs" : "issues";
process.stdout.write(JSON.stringify(data[project]?.[kind] ?? []));
`;
    await writeFile(join(errBin, "gh"), ghStub, { mode: 0o755 });
    await symlink(REAL_GIT, join(errBin, "git"));
    await symlink(process.execPath, join(errBin, "node"));

    errServer = spawn(process.execPath, [SERVER], {
      env: {
        ...process.env,
        PATH: `${errBin}${delimiter}${process.env.PATH}`,
        PORT: "0",
        PROJECTS_DIR: errProjects,
        PALANTIR_CONFIG: errConfig,
        ISENGARD_HOME: join(errDir, "isengard-home"),
        PALANTIR_WHATS_NEXT_TIMEOUT_MS: "1000",
      },
      stdio: ["ignore", "pipe", "inherit"],
    });
    const errPort = await serverPort(errServer);

    const res = await send(errPort, "/whats-next");
    assert.equal(res.status, 200);
    const byName = new Map(res.json().projects.map((p) => [p.name, p]));

    const spruce = byName.get("spruce-eisdir");
    assert.ok(spruce, "spruce-eisdir should be present");
    assert.ok(spruce.warnings.some((w) => /EISDIR/i.test(w)), JSON.stringify(spruce.warnings));
    assert.ok(spruce.notes.some((n) => /No feature branch is checked out/i.test(n)), JSON.stringify(spruce.notes));
    assert.deepEqual(spruce.waiting.map((w) => w.number), [51]);
    assert.deepEqual(spruce.unfinished.map((i) => i.number), [52]);
    assert.deepEqual(spruce.ideas.map((i) => i.number), [53]);

    const willow = byName.get("willow-healthy");
    assert.ok(willow, "willow-healthy should be present");
    assert.deepEqual(willow.warnings, []);
    assert.deepEqual(willow.waiting.map((w) => w.number), [61]);
    assert.deepEqual(willow.unfinished.map((i) => i.number), [62]);

    // Also verify an unexpected throw from another per-project step (e.g., installedVersion or runCmd rejecting)
    // is isolated to that project while GitHub results and sibling projects still return normally.
    const direct = await readWhatsNext({
      root: errProjects,
      runCmd: async (cmd, args, opts) => {
        if (cmd === "gh" && args[0] === "api") {
          return { code: 0, signal: null, out: "dev-alder\n", err: "", timedOut: false, errorCode: null };
        }
        if (cmd === "git") {
          if (args.includes("status")) return { code: 0, signal: null, out: "", err: "", timedOut: false, errorCode: null };
          if (args.includes("rev-list")) return { code: 0, signal: null, out: "0\n", err: "", timedOut: false, errorCode: null };
          const name = opts.cwd.endsWith("spruce-eisdir") ? "spruce-eisdir" : "willow-healthy";
          return { code: 0, signal: null, out: `https://github.com/dev-alder/${name}.git\n`, err: "", timedOut: false, errorCode: null };
        }
        if (cmd === "gh") {
          const name = opts.cwd.endsWith("spruce-eisdir") ? "spruce-eisdir" : "willow-healthy";
          const kind = args[0] === "pr" ? "prs" : "issues";
          return { code: 0, signal: null, out: JSON.stringify(ghData[name][kind]), err: "", timedOut: false, errorCode: null };
        }
        throw new Error("unexpected command");
      },
      helpers: {
        isengardHome: () => join(errDir, "isengard-home"),
        installedVersion: async (name) => {
          if (name === "spruce-eisdir") throw new Error("boom reading package metadata");
          return "0.27.0";
        },
        versionAtLeast: () => true,
        TICKETS_NEEDS: "0.6.0",
        readRecords: async () => [],
        buildTickets: () => [],
        waitingOf: () => [],
        ideasFailure: (r) => `gh failed: exit ${r.code}`,
      },
    });
    const directByName = new Map(direct.projects.map((p) => [p.name, p]));
    assert.ok(directByName.get("spruce-eisdir").warnings.some((w) => /boom reading package metadata/.test(w)));
    assert.deepEqual(directByName.get("spruce-eisdir").waiting.map((w) => w.number), [51]);
    assert.deepEqual(directByName.get("willow-healthy").waiting.map((w) => w.number), [61]);

    // And a rejection before GitHub/Isengard reads (e.g. git remote inspection throwing) never stops other projects.
    const directOuter = await readWhatsNext({
      root: errProjects,
      runCmd: async (cmd, args, opts) => {
        if (cmd === "gh" && args[0] === "api") {
          return { code: 0, signal: null, out: "dev-alder\n", err: "", timedOut: false, errorCode: null };
        }
        if (cmd === "git") {
          if (opts.cwd.endsWith("spruce-eisdir")) throw new Error("unexpected git failure");
          if (args.includes("status")) return { code: 0, signal: null, out: "", err: "", timedOut: false, errorCode: null };
          if (args.includes("rev-list")) return { code: 0, signal: null, out: "0\n", err: "", timedOut: false, errorCode: null };
          return { code: 0, signal: null, out: "https://github.com/dev-alder/willow-healthy.git\n", err: "", timedOut: false, errorCode: null };
        }
        const kind = args[0] === "pr" ? "prs" : "issues";
        return { code: 0, signal: null, out: JSON.stringify(ghData["willow-healthy"][kind]), err: "", timedOut: false, errorCode: null };
      },
      helpers: {
        isengardHome: () => join(errDir, "isengard-home"),
        installedVersion: async () => "0.27.0",
        versionAtLeast: () => true,
        TICKETS_NEEDS: "0.6.0",
        readRecords: async () => [],
        buildTickets: () => [],
        waitingOf: () => [],
        ideasFailure: (r) => `gh failed: exit ${r.code}`,
      },
    });
    const outerByName = new Map(directOuter.projects.map((p) => [p.name, p]));
    assert.ok(outerByName.get("spruce-eisdir").warnings.some((w) => /unexpected git failure/.test(w)));
    assert.deepEqual(outerByName.get("willow-healthy").waiting.map((w) => w.number), [61]);
  } finally {
    await stopServer(errServer);
    await rm(errDir, { recursive: true, force: true });
  }
});

test("GET /whats-next passes --repo <owner>/<repo> from origin to gh pr list and gh issue list even when an upstream remote exists", async () => {
  const forkDir = await realpath(await mkdtemp(join(tmpdir(), "palantir-wn-gh-repo-")));
  const forkProjects = join(forkDir, "projects");
  const forkBin = join(forkDir, "bin");
  const forkConfig = join(forkDir, "palantir.config.json");
  const callsPath = join(forkDir, "gh-calls.jsonl");
  let forkServer;

  try {
    await mkdir(forkProjects);
    await mkdir(forkBin);
    await writeFile(forkConfig, JSON.stringify({ whatsNext: true }));
    await writeFile(callsPath, "");

    const pFork = join(forkProjects, "yew-fork");
    await initGitRepo(pFork, "git@github.com:Dev-Alder/yew-fork.git");
    execFileSync(REAL_GIT, ["remote", "add", "upstream", "https://github.com/upstream-org/yew-fork.git"], { cwd: pFork });

    const byRepo = {
      "Dev-Alder/yew-fork": {
        prs: [ghPr({ number: 71, title: "Origin PR" })],
        issues: [ghIssue({ number: 72, title: "Origin issue" })],
      },
      "upstream-org/yew-fork": {
        prs: [ghPr({ number: 999, title: "Upstream PR" })],
        issues: [ghIssue({ number: 998, title: "Upstream issue" })],
      },
    };
    const ghStub = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(callsPath)}, JSON.stringify(args) + "\\n");
if (args[0] === "api") { process.stdout.write("dev-alder\\n"); process.exit(0); }
const repoFlagIdx = args.findIndex((a) => a === "--repo" || a === "-R");
const targetRepo = repoFlagIdx >= 0 ? args[repoFlagIdx + 1] : "upstream-org/yew-fork";
const data = ${JSON.stringify(byRepo)};
const kind = args[0] === "pr" ? "prs" : "issues";
process.stdout.write(JSON.stringify(data[targetRepo]?.[kind] ?? []));
`;
    await writeFile(join(forkBin, "gh"), ghStub, { mode: 0o755 });
    await symlink(REAL_GIT, join(forkBin, "git"));
    await symlink(process.execPath, join(forkBin, "node"));

    forkServer = spawn(process.execPath, [SERVER], {
      env: {
        ...process.env,
        PATH: `${forkBin}${delimiter}${process.env.PATH}`,
        PORT: "0",
        PROJECTS_DIR: forkProjects,
        PALANTIR_CONFIG: forkConfig,
        ISENGARD_HOME: join(forkDir, "isengard-home"),
        PALANTIR_WHATS_NEXT_TIMEOUT_MS: "1000",
      },
      stdio: ["ignore", "pipe", "inherit"],
    });
    const forkPort = await serverPort(forkServer);

    const res = await send(forkPort, "/whats-next");
    assert.equal(res.status, 200);
    const yew = res.json().projects.find((p) => p.name === "yew-fork");
    assert.ok(yew, "yew-fork should be present");
    assert.deepEqual(yew.waiting.map((w) => w.number), [71]);
    assert.deepEqual(yew.unfinished.map((i) => i.number), [72]);

    const calls = await readJsonl(callsPath);
    const prArgs = calls.find((a) => a[0] === "pr");
    const issueArgs = calls.find((a) => a[0] === "issue");
    assert.ok(prArgs && prArgs[prArgs.indexOf("--repo") + 1] === "Dev-Alder/yew-fork", JSON.stringify(prArgs));
    assert.ok(issueArgs && issueArgs[issueArgs.indexOf("--repo") + 1] === "Dev-Alder/yew-fork", JSON.stringify(issueArgs));
  } finally {
    await stopServer(forkServer);
    await rm(forkDir, { recursive: true, force: true });
  }
});
