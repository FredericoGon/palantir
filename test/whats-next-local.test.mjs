import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parsePorcelainV1Z, parseUntickedSteps, readWhatsNext } from "../whats-next.mjs";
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

function gitSync(cwd, ...args) {
  return execFileSync(REAL_GIT, args, { cwd, encoding: "utf8" });
}

function gitCommit(cwd, msg) {
  gitSync(cwd, "-c", "user.name=Dev", "-c", "user.email=dev@example.test", "commit", "-q", "-m", msg);
}

async function makeBareRemote(remotePath) {
  await mkdir(remotePath, { recursive: true });
  gitSync(remotePath, "init", "-q", "--bare", "-b", "main");
}

async function createPushedRepo(repoPath, barePath, githubOrigin) {
  await mkdir(repoPath, { recursive: true });
  gitSync(repoPath, "init", "-q", "-b", "main");
  await writeFile(join(repoPath, "README.md"), "# repo\n");
  gitSync(repoPath, "add", "README.md");
  gitCommit(repoPath, "initial commit");
  gitSync(repoPath, "remote", "add", "origin", barePath);
  gitSync(repoPath, "push", "-q", "-u", "origin", "main");
  gitSync(repoPath, "remote", "set-url", "origin", githubOrigin);
}

async function installFakeIsengard(repoPath) {
  const pkg = join(repoPath, "node_modules", "@fredericogon", "isengard");
  await mkdir(join(pkg, "dist"), { recursive: true });
  await mkdir(join(repoPath, "node_modules", ".bin"), { recursive: true });
  await writeFile(join(pkg, "package.json"), JSON.stringify({ name: "@fredericogon/isengard", version: "0.27.0" }));
  const cli = join(pkg, "dist", "cli.js");
  await writeFile(
    cli,
    `#!/usr/bin/env node\nprocess.stdout.write(JSON.stringify({ schemaVersion: 10, base: "main", source: "local", providers: [], waitingForYou: [], features: [] }));\n`,
    { mode: 0o755 },
  );
  await symlink("../@fredericogon/isengard/dist/cli.js", join(repoPath, "node_modules", ".bin", "isengard"));
  // Ignore node_modules in git metadata so installing the stub doesn't dirty git status
  await writeFile(join(repoPath, ".git", "info", "exclude"), "node_modules/\n");
}

async function readJsonl(filePath) {
  const text = await readFile(filePath, "utf8").catch(() => "");
  return text.split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

// ---------- Suite 1: real Git repos (pushed/unpushed/uncommitted/index/tickets/specs/Isengard exclusion) ----------
let dir, projects, remotes, bin, configPath, gitCallsPath, ghStatePath, child, port;
let indexRepoPath, indexPath, indexBeforeBytes, indexBeforeMtime, indexBeforeIno;

before(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "palantir-wn-local-")));
  projects = join(dir, "projects");
  remotes = join(dir, "remotes");
  bin = join(dir, "bin");
  configPath = join(dir, "palantir.config.json");
  gitCallsPath = join(dir, "git-calls.jsonl");
  ghStatePath = join(dir, "gh-state.json");
  await mkdir(projects);
  await mkdir(remotes);
  await mkdir(bin);
  await writeFile(configPath, JSON.stringify({ whatsNext: true }));
  await writeFile(gitCallsPath, "");

  // 1. Clean, fully pushed repo (also tests .git/index preservation with mtime-touched tracked file)
  const bareClean = join(remotes, "clean.git");
  await makeBareRemote(bareClean);
  indexRepoPath = join(projects, "alder-clean");
  await createPushedRepo(indexRepoPath, bareClean, "https://github.com/dev-alder/alder-clean.git");
  // Touch tracked file mtime without changing its content
  const future = new Date(Date.now() + 60_000);
  await utimes(join(indexRepoPath, "README.md"), future, future);
  indexPath = join(indexRepoPath, ".git", "index");
  const idxStat = await stat(indexPath);
  indexBeforeBytes = await readFile(indexPath);
  indexBeforeMtime = idxStat.mtimeMs;
  indexBeforeIno = idxStat.ino;

  // 2. Unborn repo (git init, 0 commits, 0 files) -> clean, no error
  const pUnborn = join(projects, "ash-unborn");
  await mkdir(pUnborn);
  gitSync(pUnborn, "init", "-q", "-b", "main");
  gitSync(pUnborn, "remote", "add", "origin", "https://github.com/dev-alder/ash-unborn.git");

  // 3. Behind remote + unpushed commits ONLY on another branch -> current branch clean
  const bareBehind = join(remotes, "behind.git");
  await makeBareRemote(bareBehind);
  const pBehind = join(projects, "birch-other-branch");
  await createPushedRepo(pBehind, bareBehind, "https://github.com/dev-alder/birch-other-branch.git");
  // Advance origin/main from a second clone and fetch it into birch-other-branch so main is behind origin/main
  const peerClone = join(dir, "peer-clone");
  gitSync(dir, "clone", "-q", bareBehind, peerClone);
  await writeFile(join(peerClone, "remote-only.txt"), "from remote\n");
  gitSync(peerClone, "add", "remote-only.txt");
  gitCommit(peerClone, "remote ahead commit");
  gitSync(peerClone, "push", "-q", "origin", "main");
  gitSync(pBehind, "remote", "set-url", "origin", bareBehind);
  gitSync(pBehind, "fetch", "-q", "origin");
  gitSync(pBehind, "remote", "set-url", "origin", "https://github.com/dev-alder/birch-other-branch.git");
  // Create another branch with an unpushed commit, then switch back to pushed (behind) main
  gitSync(pBehind, "checkout", "-q", "-b", "side-work");
  await writeFile(join(pBehind, "side.txt"), "side\n");
  gitSync(pBehind, "add", "side.txt");
  gitCommit(pBehind, "unpushed on side branch");
  gitSync(pBehind, "checkout", "-q", "main");

  // 4. Uncommitted files (> 6 files: modified unstaged, staged added, staged rename, untracked nested, UTF-8 + spaces)
  const bareDirty = join(remotes, "dirty.git");
  await makeBareRemote(bareDirty);
  const pDirty = join(projects, "cedar-uncommitted");
  await createPushedRepo(pDirty, bareDirty, "https://github.com/dev-alder/cedar-uncommitted.git");
  await writeFile(join(pDirty, "orig.txt"), "rename me\n");
  gitSync(pDirty, "add", "orig.txt");
  gitCommit(pDirty, "add orig for rename");
  gitSync(pDirty, "remote", "set-url", "origin", bareDirty);
  gitSync(pDirty, "push", "-q", "origin", "main");
  gitSync(pDirty, "remote", "set-url", "origin", "https://github.com/dev-alder/cedar-uncommitted.git");
  gitSync(pDirty, "mv", "orig.txt", "z-renamed.txt");
  await writeFile(join(pDirty, "README.md"), "# modified unstaged\n"); // leading-space " M README.md"
  await writeFile(join(pDirty, "a-staged.txt"), "staged\n");
  gitSync(pDirty, "add", "a-staged.txt");
  await writeFile(join(pDirty, "b-untracked.txt"), "u1\n");
  await mkdir(join(pDirty, "nested", "deep"), { recursive: true });
  await writeFile(join(pDirty, "nested", "c-one.txt"), "u2\n");
  await writeFile(join(pDirty, "nested", "deep", "d-two.txt"), "u3\n");
  await writeFile(join(pDirty, "e with space.txt"), "u4\n");
  await writeFile(join(pDirty, "f-café.txt"), "u5\n");
  await writeFile(join(pDirty, "g-eighth.txt"), "u6\n");

  // 5. Ahead of remote branch (2 unpushed commits on main)
  const bareAhead = join(remotes, "ahead.git");
  await makeBareRemote(bareAhead);
  const pAhead = join(projects, "dogwood-ahead");
  await createPushedRepo(pAhead, bareAhead, "https://github.com/dev-alder/dogwood-ahead.git");
  await writeFile(join(pAhead, "one.txt"), "1\n");
  gitSync(pAhead, "add", "one.txt");
  gitCommit(pAhead, "first ahead");
  await writeFile(join(pAhead, "two.txt"), "2\n");
  gitSync(pAhead, "add", "two.txt");
  gitCommit(pAhead, "second ahead");

  // 6. Local branch with NO remote branch (3 commits ahead of origin/main)
  const bareNoRemote = join(remotes, "no-remote-branch.git");
  await makeBareRemote(bareNoRemote);
  const pNoRemote = join(projects, "elder-local-branch");
  await createPushedRepo(pNoRemote, bareNoRemote, "https://github.com/dev-alder/elder-local-branch.git");
  gitSync(pNoRemote, "checkout", "-q", "-b", "feat/local-only");
  for (let i = 1; i <= 3; i += 1) {
    await writeFile(join(pNoRemote, `c${i}.txt`), `${i}\n`);
    gitSync(pNoRemote, "add", `c${i}.txt`);
    gitCommit(pNoRemote, `local commit ${i}`);
  }

  // 7. Local branch with NO remote branch but 0 commits ahead of origin/main -> no unpushed item
  const bareLocalZero = join(remotes, "local-zero.git");
  await makeBareRemote(bareLocalZero);
  const pLocalZero = join(projects, "elm-local-zero");
  await createPushedRepo(pLocalZero, bareLocalZero, "https://github.com/dev-alder/elm-local-zero.git");
  gitSync(pLocalZero, "checkout", "-q", "-b", "feat/empty-branch");

  // 7b. Detached HEAD with 1 unpushed commit -> branch: null
  const bareDetached = join(remotes, "detached.git");
  await makeBareRemote(bareDetached);
  const pDetached = join(projects, "elm-detached");
  await createPushedRepo(pDetached, bareDetached, "https://github.com/dev-alder/elm-detached.git");
  gitSync(pDetached, "checkout", "-q", "--detach", "HEAD");
  await writeFile(join(pDetached, "detached.txt"), "d\n");
  gitSync(pDetached, "add", "detached.txt");
  gitCommit(pDetached, "detached unpushed commit");

  // 8. Non-Isengard project with tickets, specs, blockers, steps, and dated GitHub items for ordering
  const bareTickets = join(remotes, "tickets.git");
  await makeBareRemote(bareTickets);
  const pTickets = join(projects, "fir-non-isengard-tickets");
  await createPushedRepo(pTickets, bareTickets, "https://github.com/dev-alder/fir-non-isengard-tickets.git");
  await mkdir(join(pTickets, ".scratch", "alpha", "issues"), { recursive: true });
  await mkdir(join(pTickets, ".scratch", "beta", "issues"), { recursive: true });
  await mkdir(join(pTickets, ".scratch", "gamma-done-only", "issues"), { recursive: true });
  await mkdir(join(pTickets, ".scratch", "delta-unplanned"), { recursive: true });
  await mkdir(join(pTickets, ".scratch", "epsilon-empty-issues", "issues"), { recursive: true });
  await mkdir(join(pTickets, ".scratch", "zeta-planned-spec"), { recursive: true });
  await mkdir(join(pTickets, ".scratch", "eta-done-spec"), { recursive: true });
  await mkdir(join(pTickets, ".scratch", "theta-wontfix-spec"), { recursive: true });

  await writeFile(
    join(pTickets, ".scratch", "alpha", "issues", "01-done-blocker.md"),
    "# 01: Done blocker\n\n**Status:** done\n",
  );
  await writeFile(
    join(pTickets, ".scratch", "alpha", "issues", "02-wontfix.md"),
    "# 02: Wontfix ticket\n\nStatus: Wontfix\n",
  );
  await writeFile(
    join(pTickets, ".scratch", "alpha", "issues", "03-human-ready.md"),
    [
      "# 03: Check layout by eye",
      "",
      "**Blocked by:** 01",
      "**Status:** Ready-For-Human",
      "",
      "- [x] Automated tests pass",
      "- [ ] Inspect page at 375px width",
      "* [ ] Try keyboard navigation",
      "",
      "```markdown",
      "- [ ] Example inside code fence must be ignored",
      "```",
      "",
    ].join("\n"),
  );
  await writeFile(
    join(pTickets, ".scratch", "alpha", "issues", "04-needs-info.md"),
    [
      "# 04: Pick retention window",
      "",
      "**Blocked by:** None (can start immediately)",
      "**Status**: NEEDS-INFO",
      "",
      "- [ ] Confirm retention days",
      "",
    ].join("\n"),
  );
  await writeFile(
    join(pTickets, ".scratch", "alpha", "issues", "05-blocked-human.md"),
    [
      "# 05: Waiting on two blockers",
      "",
      "**Blocked by:** 06, beta/1",
      "**Status:** ready-for-human",
      "",
      "- [ ] Final verification",
      "",
    ].join("\n"),
  );
  await writeFile(
    join(pTickets, ".scratch", "alpha", "issues", "06-agent-ready.md"),
    [
      "# 06: Build worker",
      "",
      "Blocked by: 02, alpha/99",
      "Status: ready-for-agent",
      "",
    ].join("\n"),
  );
  await writeFile(
    join(pTickets, ".scratch", "alpha", "issues", "07-triage.md"),
    "# 07: Triage crash report\n\nStatus: needs-triage\n",
  );
  await writeFile(
    join(pTickets, ".scratch", "alpha", "issues", "08-cross-done.md"),
    "No H1 heading here\n\n**Blocked by:** beta/2\n**Status:** ready-for-human\n\n- [ ] Cross-feature done unblocks\n",
  );
  await writeFile(
    join(pTickets, ".scratch", "beta", "issues", "01-cross.md"),
    "# 01: Cross-feature ticket\n\n**Status:** ready-for-agent\n",
  );
  await writeFile(
    join(pTickets, ".scratch", "beta", "issues", "02-cross-done.md"),
    "# 02: Cross-feature done\n\n**Status:** done\n",
  );
  // Outside file linked into .scratch/ must be ignored (symlink traversal protection)
  const outsideSecret = join(dir, "outside-secret.md");
  await writeFile(outsideSecret, "# Secret\n\n**Status:** ready-for-human\n\n- [ ] Must never appear\n");
  await symlink(outsideSecret, join(pTickets, ".scratch", "alpha", "issues", "09-symlink-escape.md"));
  await writeFile(
    join(pTickets, ".scratch", "beta", "spec.md"),
    "# Beta spec has tickets so omitted\n\n**Status:** ready-for-planner\n",
  );
  await writeFile(
    join(pTickets, ".scratch", "gamma-done-only", "issues", "01-finished.md"),
    "# 01: Finished\n\n**Status:** done\n",
  );
  await writeFile(
    join(pTickets, ".scratch", "gamma-done-only", "spec.md"),
    "# Gamma spec has done ticket so omitted\n\n**Status:** draft\n",
  );
  await writeFile(
    join(pTickets, ".scratch", "delta-unplanned", "spec.md"),
    "# Delta unplanned spec\n\n**Status:** ready-for-planner\n\nNeeds splitting.\n",
  );
  await writeFile(
    join(pTickets, ".scratch", "epsilon-empty-issues", "issues", "README.md"),
    "Not a ticket file.\n",
  );
  await writeFile(
    join(pTickets, ".scratch", "epsilon-empty-issues", "spec.md"),
    "Spec with no heading and no status line.\n",
  );
  await writeFile(
    join(pTickets, ".scratch", "zeta-planned-spec", "spec.md"),
    "# Planned spec\n\n**Status:** planned\n",
  );
  await writeFile(
    join(pTickets, ".scratch", "eta-done-spec", "spec.md"),
    "# Done spec\n\n**Status:** done\n",
  );
  await writeFile(
    join(pTickets, ".scratch", "theta-wontfix-spec", "spec.md"),
    "# Wontfix spec\n\n**Status:** wontfix\n",
  );
  // Ignore .scratch/ via git exclude so uncommitted work doesn't clutter this repo's test
  await writeFile(join(pTickets, ".git", "info", "exclude"), ".scratch/\n");

  // 9. Non-Isengard project with custom ticketsDir
  const bareCustom = join(remotes, "custom-dir.git");
  await makeBareRemote(bareCustom);
  const pCustom = join(projects, "gorse-custom-tickets-dir");
  await createPushedRepo(pCustom, bareCustom, "https://github.com/dev-alder/gorse-custom-tickets-dir.git");
  await mkdir(join(pCustom, ".isengard"), { recursive: true });
  await writeFile(join(pCustom, ".isengard", "config.json"), JSON.stringify({ ticketsDir: "docs/work" }));
  await mkdir(join(pCustom, "docs", "work", "custom-feat", "issues"), { recursive: true });
  await writeFile(
    join(pCustom, "docs", "work", "custom-feat", "issues", "01-custom.md"),
    "# 01: Custom dir ticket\n\n**Status:** ready-for-human\n\n- [ ] Check custom dir\n",
  );
  await mkdir(join(pCustom, ".scratch", "ignored-feat"), { recursive: true });
  await writeFile(join(pCustom, ".scratch", "ignored-feat", "spec.md"), "# Should not be read\n");
  await writeFile(join(pCustom, ".git", "info", "exclude"), ".isengard/\ndocs/\n.scratch/\n");

  // 10. Non-Isengard project with invalid ticketsDir -> warning, skips ticket reading
  const bareBadDir = join(remotes, "bad-dir.git");
  await makeBareRemote(bareBadDir);
  const pBadDir = join(projects, "hazel-bad-tickets-dir");
  await createPushedRepo(pBadDir, bareBadDir, "https://github.com/dev-alder/hazel-bad-tickets-dir.git");
  await mkdir(join(pBadDir, ".isengard"), { recursive: true });
  await writeFile(join(pBadDir, ".isengard", "config.json"), JSON.stringify({ ticketsDir: "../outside" }));
  await writeFile(join(pBadDir, ".git", "info", "exclude"), ".isengard/\n");

  // 11. Isengard-installed project: MUST exclude .scratch/ tickets & specs (ADR 0032), while still collecting git work
  const bareIsengard = join(remotes, "isengard.git");
  await makeBareRemote(bareIsengard);
  const pIsengard = join(projects, "ivy-isengard-installed");
  await createPushedRepo(pIsengard, bareIsengard, "https://github.com/dev-alder/ivy-isengard-installed.git");
  await installFakeIsengard(pIsengard);
  await mkdir(join(pIsengard, ".scratch", "secret", "issues"), { recursive: true });
  await mkdir(join(pIsengard, ".scratch", "unplanned"), { recursive: true });
  await writeFile(
    join(pIsengard, ".scratch", "secret", "issues", "01-human.md"),
    "# 01: Must stay in main views\n\n**Status:** ready-for-human\n\n- [ ] Hidden\n",
  );
  await writeFile(
    join(pIsengard, ".scratch", "secret", "issues", "02-agent.md"),
    "# 02: Also excluded\n\n**Status:** ready-for-agent\n",
  );
  await writeFile(
    join(pIsengard, ".scratch", "unplanned", "spec.md"),
    "# Excluded spec\n\n**Status:** ready-for-planner\n",
  );
  await writeFile(join(pIsengard, ".git", "info", "exclude"), "node_modules/\n.scratch/\n");
  // Add 1 uncommitted file and 1 unpushed commit to confirm local git work still runs on Isengard projects
  await writeFile(join(pIsengard, "committed.txt"), "c\n");
  gitSync(pIsengard, "add", "committed.txt");
  gitCommit(pIsengard, "unpushed in isengard repo");
  await writeFile(join(pIsengard, "wip.txt"), "wip\n");

  // Fake gh serving dated PRs & issues for fir-non-isengard-tickets so we verify sorting
  await writeFile(ghStatePath, JSON.stringify({
    login: "dev-alder",
    projects: {
      "fir-non-isengard-tickets": {
        prs: [
          {
            number: 10,
            title: "Dated PR newer",
            body: "PR body",
            createdAt: "2026-04-05T10:00:00Z",
            updatedAt: "2026-04-05T12:00:00Z",
            url: "https://github.com/dev-alder/fir-non-isengard-tickets/pull/10",
            headRefName: "manual-10",
            isCrossRepository: false,
            isDraft: false,
            statusCheckRollup: [],
            comments: [],
          },
          {
            number: 9,
            title: "Dated PR older",
            body: "PR body",
            createdAt: "2026-04-01T10:00:00Z",
            updatedAt: "2026-04-01T12:00:00Z",
            url: "https://github.com/dev-alder/fir-non-isengard-tickets/pull/9",
            headRefName: "manual-9",
            isCrossRepository: false,
            isDraft: false,
            statusCheckRollup: [],
            comments: [],
          },
        ],
        issues: [
          {
            number: 20,
            title: "Dated issue",
            body: "Issue body",
            createdAt: "2026-04-02T10:00:00Z",
            updatedAt: "2026-04-02T12:00:00Z",
            url: "https://github.com/dev-alder/fir-non-isengard-tickets/issues/20",
            labels: [],
            comments: [],
          },
        ],
      },
    },
  }));

  const ghStub = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const state = JSON.parse(fs.readFileSync(${JSON.stringify(ghStatePath)}, "utf8"));
if (args[0] === "api") { process.stdout.write(state.login + "\\n"); process.exit(0); }
const project = path.basename(process.cwd());
const kind = args[0] === "pr" ? "prs" : "issues";
process.stdout.write(JSON.stringify(state.projects?.[project]?.[kind] ?? []));
`;
  await writeFile(join(bin, "gh"), ghStub);
  await chmod(join(bin, "gh"), 0o755);

  const gitWrapper = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(gitCallsPath)}, JSON.stringify({
  project: path.basename(process.cwd()),
  args,
  noLazyFetch: process.env.GIT_NO_LAZY_FETCH ?? null,
}) + "\\n");
const r = spawnSync(${JSON.stringify(REAL_GIT)}, args, { stdio: "inherit" });
process.exit(r.status ?? 1);
`;
  await writeFile(join(bin, "git"), gitWrapper);
  await chmod(join(bin, "git"), 0o755);
  await symlink(process.execPath, join(bin, "node"));

  child = spawn(process.execPath, [SERVER], {
    env: {
      ...process.env,
      PATH: `${bin}${delimiter}${process.env.PATH}`,
      PORT: "0",
      PROJECTS_DIR: projects,
      PALANTIR_CONFIG: configPath,
      ISENGARD_HOME: join(dir, "isengard-home"),
      PALANTIR_WHATS_NEXT_TIMEOUT_MS: "2000",
      GIT_NO_LAZY_FETCH: "0",
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  port = await serverPort(child);
});

after(async () => {
  await stopServer(child);
  if (dir) await rm(dir, { recursive: true, force: true });
});

test("clean, pushed, unborn, and other-branch repos produce no uncommitted or unpushed items and leave .git/index untouched", async () => {
  await writeFile(gitCallsPath, "");
  const res = await send(port, "/whats-next");
  assert.equal(res.status, 200);
  const byName = new Map(res.json().projects.map((p) => [p.name, p]));

  for (const name of ["alder-clean", "ash-unborn", "birch-other-branch", "elm-local-zero"]) {
    const p = byName.get(name);
    assert.ok(p, `expected project ${name}`);
    assert.deepEqual(p.waiting, [], name);
    assert.deepEqual(p.unfinished, [], name);
    assert.deepEqual(p.warnings, [], name);
  }

  // Verify .git/index was not rewritten despite mtime change on README.md
  const idxStatAfter = await stat(indexPath);
  const idxBytesAfter = await readFile(indexPath);
  assert.equal(indexBeforeBytes.equals(idxBytesAfter), true, ".git/index bytes must remain identical");
  assert.equal(idxStatAfter.mtimeMs, indexBeforeMtime, ".git/index mtime must remain identical");
  assert.equal(idxStatAfter.ino, indexBeforeIno, ".git/index inode must remain identical");

  // Verify every git command used --no-optional-locks, set GIT_NO_LAZY_FETCH=1, and never ran git fetch
  const calls = await readJsonl(gitCallsPath);
  assert.ok(calls.length > 0);
  for (const call of calls) {
    assert.ok(call.args.includes("--no-optional-locks"), `missing --no-optional-locks in ${JSON.stringify(call)}`);
    assert.equal(call.noLazyFetch, "1", `missing GIT_NO_LAZY_FETCH=1 in ${JSON.stringify(call)}`);
    assert.equal(call.args.includes("fetch"), false, `git fetch must never run: ${JSON.stringify(call)}`);
  }
});

test("uncommitted files report exact count, first six names, and full list without trimming leading status spaces", async () => {
  const res = await send(port, "/whats-next");
  assert.equal(res.status, 200);
  const dirty = res.json().projects.find((p) => p.name === "cedar-uncommitted");
  assert.ok(dirty);
  assert.deepEqual(dirty.warnings, []);

  const item = dirty.unfinished.find((i) => i.kind === "uncommitted");
  assert.ok(item, "expected uncommitted item");
  assert.equal(item.id, "uncommitted");
  assert.equal(item.kind, "uncommitted");
  assert.equal(item.createdAt, null);

  const expectedAll = [
    "README.md",
    "a-staged.txt",
    "orig.txt -> z-renamed.txt",
    "b-untracked.txt",
    "e with space.txt",
    "f-café.txt",
    "g-eighth.txt",
    "nested/c-one.txt",
    "nested/deep/d-two.txt",
  ];
  assert.equal(item.count, expectedAll.length);
  assert.deepEqual(item.allFiles, expectedAll);
  assert.deepEqual(item.files, expectedAll.slice(0, 6));
  assert.equal(dirty.unfinished.filter((i) => i.kind === "unpushed").length, 0);
});

test("commits ahead of remote and commits on a local branch without a remote both produce unpushed items", async () => {
  const res = await send(port, "/whats-next");
  assert.equal(res.status, 200);
  const byName = new Map(res.json().projects.map((p) => [p.name, p]));

  const ahead = byName.get("dogwood-ahead");
  assert.deepEqual(ahead.warnings, []);
  assert.equal(ahead.unfinished.length, 1);
  assert.equal(ahead.unfinished[0].id, "unpushed");
  assert.equal(ahead.unfinished[0].kind, "unpushed");
  assert.equal(ahead.unfinished[0].count, 2);
  assert.equal(ahead.unfinished[0].branch, "main");
  assert.equal(ahead.unfinished[0].createdAt, null);

  const noRemote = byName.get("elder-local-branch");
  assert.deepEqual(noRemote.warnings, []);
  assert.equal(noRemote.unfinished.length, 1);
  assert.equal(noRemote.unfinished[0].id, "unpushed");
  assert.equal(noRemote.unfinished[0].kind, "unpushed");
  assert.equal(noRemote.unfinished[0].count, 3);
  assert.equal(noRemote.unfinished[0].branch, "feat/local-only");
  assert.equal(noRemote.unfinished[0].createdAt, null);

  const detached = byName.get("elm-detached");
  assert.deepEqual(detached.warnings, []);
  assert.equal(detached.unfinished.length, 1);
  assert.equal(detached.unfinished[0].id, "unpushed");
  assert.equal(detached.unfinished[0].count, 1);
  assert.equal(detached.unfinished[0].branch, null);
  assert.equal(detached.unfinished[0].title, "1 unpushed commit");
});

test("non-Isengard projects collect waiting/unfinished tickets, blockers, steps, and unplanned specs, sorted after dated GitHub items", async () => {
  const res = await send(port, "/whats-next");
  assert.equal(res.status, 200);
  const byName = new Map(res.json().projects.map((p) => [p.name, p]));

  const fir = byName.get("fir-non-isengard-tickets");
  assert.deepEqual(fir.warnings, []);

  // Waiting: dated PRs (#9 older, #10 newer) BEFORE undated waiting tickets (alpha/03, alpha/04, alpha/08)
  // Symlink escape alpha/09 must NOT appear
  assert.deepEqual(fir.waiting.map((i) => i.id), ["pr:9", "pr:10", "ticket:alpha/03", "ticket:alpha/04", "ticket:alpha/08"]);

  const t08 = fir.waiting[4];
  assert.equal(t08.title, "08-cross-done");
  assert.deepEqual(t08.steps, ["Cross-feature done unblocks"]);

  const t03 = fir.waiting[2];
  assert.equal(t03.kind, "ticket");
  assert.equal(t03.ref, "alpha/03");
  assert.equal(t03.title, "03: Check layout by eye");
  assert.equal(t03.status, "ready-for-human");
  assert.deepEqual(t03.steps, ["Inspect page at 375px width", "Try keyboard navigation"]);
  assert.match(t03.body, /Inspect page at 375px width/);
  assert.equal(t03.createdAt, null);

  const t04 = fir.waiting[3];
  assert.equal(t04.kind, "ticket");
  assert.equal(t04.ref, "alpha/04");
  assert.equal(t04.title, "04: Pick retention window");
  assert.equal(t04.status, "needs-info");
  assert.deepEqual(t04.steps, ["Confirm retention days"]);
  assert.equal(t04.createdAt, null);

  // Unfinished: dated issue (#20) BEFORE undated tickets (alpha/05, alpha/06, alpha/07, beta/01) and unplanned specs (delta-unplanned, epsilon-empty-issues)
  // Done (alpha/01, gamma-done-only/01), wontfix (alpha/02), specs with tickets (beta, gamma-done-only), and planned/done/wontfix specs are omitted
  assert.deepEqual(fir.unfinished.map((i) => i.id), [
    "issue:20",
    "ticket:alpha/05",
    "ticket:alpha/06",
    "ticket:alpha/07",
    "ticket:beta/01",
    "spec:delta-unplanned",
    "spec:epsilon-empty-issues",
  ]);

  const t05 = fir.unfinished.find((i) => i.id === "ticket:alpha/05");
  assert.equal(t05.kind, "ticket");
  assert.equal(t05.ref, "alpha/05");
  assert.equal(t05.status, "ready-for-human");
  assert.deepEqual(t05.blockedBy, ["alpha/06", "beta/01"]);
  assert.match(t05.body, /Final verification/);

  const t06 = fir.unfinished.find((i) => i.id === "ticket:alpha/06");
  assert.deepEqual(t06.blockedBy, ["alpha/02", "alpha/99"]);

  const t07 = fir.unfinished.find((i) => i.id === "ticket:alpha/07");
  assert.deepEqual(t07.blockedBy, []);

  const sDelta = fir.unfinished.find((i) => i.id === "spec:delta-unplanned");
  assert.equal(sDelta.kind, "spec");
  assert.equal(sDelta.ref, "delta-unplanned/spec");
  assert.equal(sDelta.title, "Delta unplanned spec");
  assert.match(sDelta.body, /Needs splitting\./);

  const sEpsilon = fir.unfinished.find((i) => i.id === "spec:epsilon-empty-issues");
  assert.equal(sEpsilon.kind, "spec");
  assert.equal(sEpsilon.ref, "epsilon-empty-issues/spec");
  assert.equal(sEpsilon.title, "epsilon-empty-issues");
  assert.match(sEpsilon.body, /Spec with no heading/);

  // Custom ticketsDir works and ignores .scratch/
  const gorse = byName.get("gorse-custom-tickets-dir");
  assert.deepEqual(gorse.warnings, []);
  assert.deepEqual(gorse.waiting.map((i) => i.id), ["ticket:custom-feat/01"]);
  assert.deepEqual(gorse.waiting[0].steps, ["Check custom dir"]);
  assert.deepEqual(gorse.unfinished, []);

  // Invalid ticketsDir records warning and skips ticket/spec reading
  const hazel = byName.get("hazel-bad-tickets-dir");
  assert.equal(hazel.warnings.length, 1);
  assert.match(hazel.warnings[0], /ticketsDir/i);
  assert.deepEqual(hazel.waiting, []);
  assert.deepEqual(hazel.unfinished, []);
});

test("Isengard-installed projects exclude .scratch/ tickets and specs while still collecting local git work", async () => {
  const res = await send(port, "/whats-next");
  assert.equal(res.status, 200);
  const ivy = res.json().projects.find((p) => p.name === "ivy-isengard-installed");
  assert.ok(ivy);
  assert.equal(ivy.isengardInstalled, true);
  assert.deepEqual(ivy.warnings, []);
  assert.deepEqual(ivy.waiting, []);
  assert.deepEqual(ivy.unfinished.map((i) => i.id), ["uncommitted", "unpushed"]);
  assert.equal(ivy.unfinished[0].count, 1);
  assert.deepEqual(ivy.unfinished[0].files, ["wip.txt"]);
  assert.equal(ivy.unfinished[1].count, 1);
  assert.equal(ivy.unfinished[1].branch, "main");
});

test("a Git failure or timeout on one project records a warning without stopping other projects", async () => {
  const failDir = await realpath(await mkdtemp(join(tmpdir(), "palantir-wn-local-fail-")));
  const failProjects = join(failDir, "projects");
  const failRemotes = join(failDir, "remotes");
  const failBin = join(failDir, "bin");
  const failConfig = join(failDir, "palantir.config.json");
  let failServer;

  try {
    await mkdir(failProjects);
    await mkdir(failRemotes);
    await mkdir(failBin);
    await writeFile(failConfig, JSON.stringify({ whatsNext: true }));

    // 1. Project where git status fails
    const bareBadStatus = join(failRemotes, "bad-status.git");
    await makeBareRemote(bareBadStatus);
    const pBadStatus = join(failProjects, "juniper-status-fail");
    await createPushedRepo(pBadStatus, bareBadStatus, "https://github.com/dev-alder/juniper-status-fail.git");
    await writeFile(join(pBadStatus, "ahead.txt"), "1\n");
    gitSync(pBadStatus, "add", "ahead.txt");
    gitCommit(pBadStatus, "unpushed commit");

    // 2. Project where git rev-list times out
    const bareHangRev = join(failRemotes, "hang-rev.git");
    await makeBareRemote(bareHangRev);
    const pHangRev = join(failProjects, "larch-revlist-timeout");
    await createPushedRepo(pHangRev, bareHangRev, "https://github.com/dev-alder/larch-revlist-timeout.git");
    await writeFile(join(pHangRev, "dirty.txt"), "dirty\n");

    // 3. Healthy sibling project
    const bareHealthy = join(failRemotes, "healthy.git");
    await makeBareRemote(bareHealthy);
    const pHealthy = join(failProjects, "maple-healthy");
    await createPushedRepo(pHealthy, bareHealthy, "https://github.com/dev-alder/maple-healthy.git");
    await writeFile(join(pHealthy, "change.txt"), "x\n");

    await writeFile(
      join(failBin, "gh"),
      `#!/usr/bin/env node\nconst a = process.argv.slice(2);\nprocess.stdout.write(a[0] === "api" ? "dev-alder\\n" : "[]\\n");\n`,
      { mode: 0o755 },
    );
    const fakeGit = `#!/usr/bin/env node
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const args = process.argv.slice(2);
const project = path.basename(process.cwd());
if (project === "juniper-status-fail" && args.includes("status")) {
  console.error("fatal: unable to read index");
  process.exit(128);
}
if (project === "larch-revlist-timeout" && args.includes("rev-list")) {
  setTimeout(() => {}, 30000);
  return;
}
const r = spawnSync(${JSON.stringify(REAL_GIT)}, args, { stdio: "inherit" });
process.exit(r.status ?? 1);
`;
    await writeFile(join(failBin, "git"), fakeGit, { mode: 0o755 });
    await symlink(process.execPath, join(failBin, "node"));

    failServer = spawn(process.execPath, [SERVER], {
      env: {
        ...process.env,
        PATH: `${failBin}${delimiter}${process.env.PATH}`,
        PORT: "0",
        PROJECTS_DIR: failProjects,
        PALANTIR_CONFIG: failConfig,
        ISENGARD_HOME: join(failDir, "isengard-home"),
        PALANTIR_WHATS_NEXT_TIMEOUT_MS: "600",
      },
      stdio: ["ignore", "pipe", "inherit"],
    });
    const failPort = await serverPort(failServer);

    const res = await send(failPort, "/whats-next");
    assert.equal(res.status, 200);
    const byName = new Map(res.json().projects.map((p) => [p.name, p]));

    const juniper = byName.get("juniper-status-fail");
    assert.equal(juniper.warnings.length, 1);
    assert.match(juniper.warnings[0], /uncommitted.*unable to read index/i);
    // rev-list still succeeded!
    assert.deepEqual(juniper.unfinished.map((i) => i.id), ["unpushed"]);
    assert.equal(juniper.unfinished[0].count, 1);

    const larch = byName.get("larch-revlist-timeout");
    assert.equal(larch.warnings.length, 1);
    assert.match(larch.warnings[0], /unpushed.*timed out/i);
    // status still succeeded!
    assert.deepEqual(larch.unfinished.map((i) => i.id), ["uncommitted"]);
    assert.deepEqual(larch.unfinished[0].files, ["dirty.txt"]);

    const maple = byName.get("maple-healthy");
    assert.deepEqual(maple.warnings, []);
    assert.deepEqual(maple.unfinished.map((i) => i.id), ["uncommitted"]);
    assert.deepEqual(maple.unfinished[0].files, ["change.txt"]);
  } finally {
    await stopServer(failServer);
    await rm(failDir, { recursive: true, force: true });
  }
});

test("parsePorcelainV1Z and parseUntickedSteps handle leading spaces, renames/copies, CRLF, and fenced code blocks", () => {
  assert.deepEqual(parsePorcelainV1Z(""), []);
  assert.deepEqual(
    parsePorcelainV1Z(" M first.txt\0A  second file.txt\0R  new.txt\0old.txt\0C  copy.txt\0src.txt\0?? untracked.txt\0"),
    ["first.txt", "second file.txt", "old.txt -> new.txt", "src.txt -> copy.txt", "untracked.txt"],
  );
  assert.deepEqual(
    parseUntickedSteps([
      "- [x] Done step",
      "- [X] Also done",
      "```inline```",
      "- [ ] First open step\r",
      "  * [ ] Nested star step",
      "+ [ ] Plus step",
      "~~~md",
      "- [ ] Inside tilde fence",
      "~~~",
      "````markdown",
      "```",
      "- [ ] Inside four-backtick fence after inner triple",
      "```js",
      "- [ ] Still inside four-backtick fence",
      "````",
      "- [ ] After fences",
    ].join("\n")),
    ["First open step", "Nested star step", "Plus step", "After fences"],
  );
});

test("unreadable issues directory or ticket file records a warning without falling back to spec.md", async () => {
  if (typeof process.getuid === "function" && process.getuid() === 0) return;
  const errDir = await realpath(await mkdtemp(join(tmpdir(), "palantir-wn-local-perm-")));
  const errProjects = join(errDir, "projects");
  const repo = join(errProjects, "rowan-unreadable");
  const lockedIssuesDir = join(repo, ".scratch", "locked-dir", "issues");
  const lockedTicketFile = join(repo, ".scratch", "locked-file", "issues", "01-unreadable.md");
  try {
    await mkdir(lockedIssuesDir, { recursive: true });
    await writeFile(join(repo, ".scratch", "locked-dir", "spec.md"), "# Locked dir spec\n\n**Status:** ready-for-planner\n");
    await mkdir(join(repo, ".scratch", "locked-file", "issues"), { recursive: true });
    await writeFile(lockedTicketFile, "# 01: Unreadable\n\n**Status:** ready-for-human\n");
    await writeFile(join(repo, ".scratch", "locked-file", "spec.md"), "# Locked file spec\n\n**Status:** ready-for-planner\n");
    await mkdir(join(repo, ".git"), { recursive: true });
    await chmod(lockedIssuesDir, 0o000);
    await chmod(lockedTicketFile, 0o000);

    const data = await readWhatsNext({
      root: errProjects,
      runCmd: async (cmd, args) => {
        if (cmd === "gh" && args[0] === "api") {
          return { code: 0, signal: null, out: "dev-alder\n", err: "", timedOut: false, errorCode: null };
        }
        if (cmd === "gh") {
          return { code: 0, signal: null, out: "[]\n", err: "", timedOut: false, errorCode: null };
        }
        if (args.includes("status")) return { code: 0, signal: null, out: "", err: "", timedOut: false, errorCode: null };
        if (args.includes("rev-list")) return { code: 0, signal: null, out: "0\n", err: "", timedOut: false, errorCode: null };
        return { code: 0, signal: null, out: "https://github.com/dev-alder/rowan-unreadable.git\n", err: "", timedOut: false, errorCode: null };
      },
      helpers: {
        isengardHome: () => join(errDir, "isengard-home"),
        installedVersion: async () => null,
        versionAtLeast: () => false,
        TICKETS_NEEDS: "0.6.0",
        readRecords: async () => [],
        buildTickets: () => [],
        waitingOf: () => [],
        ideasFailure: (r) => `exit ${r.code}`,
        ticketsDirOf: async () => ({ dir: ".scratch" }),
      },
    });

    const p = data.projects.find((item) => item.name === "rowan-unreadable");
    assert.ok(p);
    assert.equal(p.warnings.length, 2, JSON.stringify(p.warnings));
    assert.ok(p.warnings.some((w) => /locked-dir\/issues/.test(w)), JSON.stringify(p.warnings));
    assert.ok(p.warnings.some((w) => /locked-file\/issues\/01-unreadable\.md/.test(w)), JSON.stringify(p.warnings));
    assert.deepEqual(p.waiting, []);
    assert.deepEqual(p.unfinished, []);
  } finally {
    await chmod(lockedIssuesDir, 0o755).catch(() => {});
    await chmod(lockedTicketFile, 0o644).catch(() => {});
    await rm(errDir, { recursive: true, force: true });
  }
});

test("GET /whats-next never runs a repository's core.fsmonitor script", async () => {
  const fsmDir = await realpath(await mkdtemp(join(tmpdir(), "palantir-wn-fsmonitor-")));
  const fsmProjects = join(fsmDir, "projects");
  const fsmRemotes = join(fsmDir, "remotes");
  const fsmBin = join(fsmDir, "bin");
  const fsmConfig = join(fsmDir, "palantir.config.json");
  const markerPath = join(fsmDir, "fsmonitor-ran.txt");
  const hookScript = join(fsmDir, "fsmonitor-hook.sh");
  let fsmServer;

  try {
    await mkdir(fsmProjects);
    await mkdir(fsmRemotes);
    await mkdir(fsmBin);
    await writeFile(fsmConfig, JSON.stringify({ whatsNext: true }));

    await writeFile(
      hookScript,
      `#!/bin/sh\necho "ran" >> ${JSON.stringify(markerPath)}\nexit 0\n`,
      { mode: 0o755 },
    );

    const bare = join(fsmRemotes, "monitored.git");
    await makeBareRemote(bare);
    const repo = join(fsmProjects, "oak-fsmonitor");
    await createPushedRepo(repo, bare, "https://github.com/dev-alder/oak-fsmonitor.git");
    gitSync(repo, "config", "core.fsmonitor", hookScript);
    await writeFile(join(repo, "dirty.txt"), "uncommitted\n");

    await writeFile(
      join(fsmBin, "gh"),
      `#!/usr/bin/env node\nconst a = process.argv.slice(2);\nprocess.stdout.write(a[0] === "api" ? "dev-alder\\n" : "[]\\n");\n`,
      { mode: 0o755 },
    );
    await symlink(process.execPath, join(fsmBin, "node"));

    fsmServer = spawn(process.execPath, [SERVER], {
      env: {
        ...process.env,
        PATH: `${fsmBin}${delimiter}${process.env.PATH}`,
        PORT: "0",
        PROJECTS_DIR: fsmProjects,
        PALANTIR_CONFIG: fsmConfig,
        ISENGARD_HOME: join(fsmDir, "isengard-home"),
        PALANTIR_WHATS_NEXT_TIMEOUT_MS: "2000",
      },
      stdio: ["ignore", "pipe", "inherit"],
    });
    const fsmPort = await serverPort(fsmServer);

    const res = await send(fsmPort, "/whats-next");
    assert.equal(res.status, 200);
    const oak = res.json().projects.find((p) => p.name === "oak-fsmonitor");
    assert.ok(oak);
    assert.deepEqual(oak.warnings, []);
    assert.deepEqual(oak.unfinished.map((i) => i.id), ["uncommitted"]);
    assert.deepEqual(oak.unfinished[0].files, ["dirty.txt"]);

    await assert.rejects(
      readFile(markerPath, "utf8"),
      { code: "ENOENT" },
      "core.fsmonitor script must never execute during GET /whats-next",
    );
  } finally {
    await stopServer(fsmServer);
    await rm(fsmDir, { recursive: true, force: true });
  }
});

test("Isengard projects still collect local Git work when reading origin remote fails or times out", async () => {
  const origDir = await realpath(await mkdtemp(join(tmpdir(), "palantir-wn-origin-fail-")));
  const origProjects = join(origDir, "projects");
  const origRemotes = join(origDir, "remotes");
  const origBin = join(origDir, "bin");
  const origConfig = join(origDir, "palantir.config.json");
  let origServer;

  try {
    await mkdir(origProjects);
    await mkdir(origRemotes);
    await mkdir(origBin);
    await writeFile(origConfig, JSON.stringify({ whatsNext: true }));

    // 1. Isengard repo where `git remote get-url origin` exits non-zero, but status and rev-list succeed
    const bareFail = join(origRemotes, "origin-fail.git");
    await makeBareRemote(bareFail);
    const pFail = join(origProjects, "pine-origin-fail");
    await createPushedRepo(pFail, bareFail, "https://github.com/dev-alder/pine-origin-fail.git");
    await installFakeIsengard(pFail);
    await writeFile(join(pFail, "ahead.txt"), "ahead\n");
    gitSync(pFail, "add", "ahead.txt");
    gitCommit(pFail, "unpushed commit");
    await writeFile(join(pFail, "wip.txt"), "wip\n");

    // 2. Isengard repo where `git remote get-url origin` times out, but status and rev-list succeed
    const bareTimeout = join(origRemotes, "origin-timeout.git");
    await makeBareRemote(bareTimeout);
    const pTimeout = join(origProjects, "poplar-origin-timeout");
    await createPushedRepo(pTimeout, bareTimeout, "https://github.com/dev-alder/poplar-origin-timeout.git");
    await installFakeIsengard(pTimeout);
    await writeFile(join(pTimeout, "draft.txt"), "draft\n");

    // 3. Isengard repo where both `git remote get-url origin` and `git status` fail -> both warnings recorded, rev-list still runs
    const bareBothFail = join(origRemotes, "origin-and-status-fail.git");
    await makeBareRemote(bareBothFail);
    const pBothFail = join(origProjects, "spruce-both-fail");
    await createPushedRepo(pBothFail, bareBothFail, "https://github.com/dev-alder/spruce-both-fail.git");
    await installFakeIsengard(pBothFail);
    await writeFile(join(pBothFail, "local.txt"), "local\n");
    gitSync(pBothFail, "add", "local.txt");
    gitCommit(pBothFail, "local unpushed");

    await writeFile(
      join(origBin, "gh"),
      `#!/usr/bin/env node\nconst a = process.argv.slice(2);\nprocess.stdout.write(a[0] === "api" ? "dev-alder\\n" : "[]\\n");\n`,
      { mode: 0o755 },
    );
    const fakeGit = `#!/usr/bin/env node
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const args = process.argv.slice(2);
const project = path.basename(process.cwd());
if (project === "pine-origin-fail" && args.includes("remote")) {
  console.error("fatal: unable to read config");
  process.exit(128);
}
if (project === "poplar-origin-timeout" && args.includes("remote")) {
  setTimeout(() => {}, 30000);
  return;
}
if (project === "spruce-both-fail" && args.includes("remote")) {
  console.error("fatal: remote config unreadable");
  process.exit(128);
}
if (project === "spruce-both-fail" && args.includes("status")) {
  console.error("fatal: index locked");
  process.exit(128);
}
const r = spawnSync(${JSON.stringify(REAL_GIT)}, args, { stdio: "inherit" });
process.exit(r.status ?? 1);
`;
    await writeFile(join(origBin, "git"), fakeGit, { mode: 0o755 });
    await symlink(process.execPath, join(origBin, "node"));

    origServer = spawn(process.execPath, [SERVER], {
      env: {
        ...process.env,
        PATH: `${origBin}${delimiter}${process.env.PATH}`,
        PORT: "0",
        PROJECTS_DIR: origProjects,
        PALANTIR_CONFIG: origConfig,
        ISENGARD_HOME: join(origDir, "isengard-home"),
        PALANTIR_WHATS_NEXT_TIMEOUT_MS: "600",
      },
      stdio: ["ignore", "pipe", "inherit"],
    });
    const origPort = await serverPort(origServer);

    const res = await send(origPort, "/whats-next");
    assert.equal(res.status, 200);
    const byName = new Map(res.json().projects.map((p) => [p.name, p]));

    const pine = byName.get("pine-origin-fail");
    assert.ok(pine);
    assert.equal(pine.hasGitHubOrigin, false);
    assert.equal(pine.warnings.length, 1);
    assert.match(pine.warnings[0], /origin remote.*unable to read config/i);
    assert.deepEqual(pine.unfinished.map((i) => i.id), ["uncommitted", "unpushed"]);
    assert.deepEqual(pine.unfinished[0].files, ["wip.txt"]);
    assert.equal(pine.unfinished[1].count, 1);

    const poplar = byName.get("poplar-origin-timeout");
    assert.ok(poplar);
    assert.equal(poplar.hasGitHubOrigin, false);
    assert.equal(poplar.warnings.length, 1);
    assert.match(poplar.warnings[0], /origin remote.*timed out/i);
    assert.deepEqual(poplar.unfinished.map((i) => i.id), ["uncommitted"]);
    assert.deepEqual(poplar.unfinished[0].files, ["draft.txt"]);

    const spruce = byName.get("spruce-both-fail");
    assert.ok(spruce);
    assert.equal(spruce.hasGitHubOrigin, false);
    assert.equal(spruce.warnings.length, 2, JSON.stringify(spruce.warnings));
    assert.ok(spruce.warnings.some((w) => /origin remote.*remote config unreadable/i.test(w)));
    assert.ok(spruce.warnings.some((w) => /uncommitted.*index locked/i.test(w)));
    assert.deepEqual(spruce.unfinished.map((i) => i.id), ["unpushed"]);
    assert.equal(spruce.unfinished[0].count, 1);
  } finally {
    await stopServer(origServer);
    await rm(origDir, { recursive: true, force: true });
  }
});
