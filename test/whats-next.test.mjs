import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { chmod, copyFile, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { mapWithConcurrency, parseGitHubOrigin, readWhatsNext, runCommand } from "../whats-next.mjs";
import { serverPort } from "./server-ready.mjs";

const SERVER = fileURLToPath(new URL("../server.mjs", import.meta.url));
const EXAMPLE_CONFIG = fileURLToPath(new URL("../palantir.config.example.json", import.meta.url));
const REAL_GIT = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
const REMOTE_HOST = "stone.example:8443";

function send(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = request({
      host: "127.0.0.1",
      port,
      path,
      method: "GET",
      headers,
    }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { text += chunk; });
      res.on("error", reject);
      res.on("end", () => resolve({
        status: res.statusCode,
        type: res.headers["content-type"],
        text,
        json: () => JSON.parse(text),
      }));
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

async function initGitRepo(repoPath, originUrl, { isengard = false, commit = false } = {}) {
  await mkdir(repoPath, { recursive: true });
  execFileSync(REAL_GIT, ["init", "-q", "-b", "main"], { cwd: repoPath });
  if (originUrl) {
    execFileSync(REAL_GIT, ["remote", "add", "origin", originUrl], { cwd: repoPath });
  }
  if (commit) {
    await writeFile(join(repoPath, "README.md"), "# temp\n");
    execFileSync(REAL_GIT, ["add", "README.md"], { cwd: repoPath });
    execFileSync(
      REAL_GIT,
      ["-c", "user.name=Dev", "-c", "user.email=dev@example.test", "commit", "-q", "-m", "init"],
      { cwd: repoPath },
    );
  }
  if (isengard) {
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
    await writeFile(join(repoPath, ".git", "info", "exclude"), "node_modules/\n");
  }
}

// ---------- Suite 1: settings, access control, discovery, coalescing, gh failures ----------
let dir, projects, bin, configPath, ghControlPath, ghCallsPath, gitCallsPath, child, port;

async function setGhBehavior(behavior) {
  await writeFile(ghControlPath, JSON.stringify(behavior));
}

async function readJsonl(filePath) {
  const text = await readFile(filePath, "utf8").catch(() => "");
  return text.split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

async function clearLogs() {
  await writeFile(ghCallsPath, "");
  await writeFile(gitCallsPath, "");
}

before(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "palantir-whats-next-")));
  projects = join(dir, "projects");
  bin = join(dir, "bin");
  configPath = join(dir, "palantir.config.json");
  ghControlPath = join(dir, "gh-control.json");
  ghCallsPath = join(dir, "gh-calls.jsonl");
  gitCallsPath = join(dir, "git-calls.jsonl");
  await mkdir(projects);
  await mkdir(bin);
  await clearLogs();
  await setGhBehavior({ mode: "ok", login: "dev-alder", delayMs: 0 });

  // Eligible repos owned by dev-alder (SSH, ssh://, HTTPS with/without .git, worktree with .git file)
  await initGitRepo(join(projects, "alpha-https"), "https://github.com/Dev-Alder/alpha-https.git");
  await initGitRepo(join(projects, "beta-https-nogit"), "https://github.com/DEV-ALDER/beta-https-nogit");
  await initGitRepo(join(projects, "gamma-ssh"), "git@github.com:dev-alder/gamma-ssh.git");
  await initGitRepo(join(projects, "delta-ssh-url"), "ssh://git@github.com/Dev-Alder/delta-ssh-url.git");

  // Real git worktree directly inside PROJECTS_DIR (.git is a file, not a directory)
  const worktreeBase = join(dir, "worktree-source");
  await initGitRepo(worktreeBase, "git@github.com:Dev-Alder/epsilon-worktree.git", { commit: true });
  execFileSync(REAL_GIT, ["worktree", "add", "-q", join(projects, "epsilon-worktree"), "-b", "wt-branch"], {
    cwd: worktreeBase,
  });
  execFileSync(REAL_GIT, ["update-ref", "refs/remotes/origin/wt-branch", "HEAD"], { cwd: worktreeBase });

  // Eligible Isengard repos regardless of owner or remote
  await initGitRepo(join(projects, "zeta-isengard-other"), "https://github.com/other-org/zeta.git", { isengard: true });
  await initGitRepo(join(projects, "eta-isengard-local"), null, { isengard: true });
  await initGitRepo(join(projects, "theta-isengard-gitlab"), "git@gitlab.com:dev-alder/theta.git", { isengard: true });

  // Excluded folders and files (must be omitted silently with no warnings)
  await initGitRepo(join(projects, "ignored-other-owner"), "https://github.com/other-org/other.git");
  await initGitRepo(join(projects, "ignored-gitlab"), "https://gitlab.com/dev-alder/other.git");
  await initGitRepo(join(projects, "ignored-spoof-host"), "https://github.com.example.test/dev-alder/spoof.git");
  await initGitRepo(join(projects, "ignored-no-remote"), null);
  await mkdir(join(projects, "ignored-not-git", "node_modules", ".bin"), { recursive: true });
  await writeFile(join(projects, "ignored-not-git", "node_modules", ".bin", "isengard"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  await writeFile(join(projects, "ignored-file.txt"), "not a directory\n");

  const ghStub = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(ghCallsPath)}, JSON.stringify({ args, cwd: process.cwd() }) + "\\n");
const cfg = JSON.parse(fs.readFileSync(${JSON.stringify(ghControlPath)}, "utf8"));
const run = () => {
  if (cfg.mode === "hang") { setTimeout(() => {}, 60000); return; }
  if (cfg.mode === "signed-out") {
    console.error("To get started with GitHub CLI, please run:  gh auth login\\nAlternatively, populate the GH_TOKEN environment variable with a GitHub API authentication token.");
    process.exit(4);
  }
  if (cfg.mode === "fail") {
    console.error(cfg.stderr || "HTTP 500: Internal Server Error");
    process.exit(1);
  }
  if (args[0] === "pr" || args[0] === "issue") {
    process.stdout.write("[]\\n");
    return;
  }
  process.stdout.write((cfg.login ?? "") + "\\n");
};
if (cfg.delayMs > 0) setTimeout(run, cfg.delayMs);
else run();
`;
  await writeFile(join(bin, "gh"), ghStub);
  await chmod(join(bin, "gh"), 0o755);

  // Wrapper around real git that logs every call so tests verify no `git fetch` or mutations run
  const gitWrapper = `#!/usr/bin/env node
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(gitCallsPath)}, JSON.stringify({ args, cwd: process.cwd() }) + "\\n");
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
      PALANTIR_WHATS_NEXT_TIMEOUT_MS: "800",
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  port = await serverPort(child);
});

after(async () => {
  await stopServer(child);
  if (dir) await rm(dir, { recursive: true, force: true });
});

test("whatsNext config is re-read on each request, gates /whats-next with 404 when off, and reports errors in /state", async () => {
  // Missing config file
  await clearLogs();
  let st = await send(port, "/state");
  assert.equal(st.status, 200);
  assert.equal(st.json().config.whatsNext, false);
  assert.equal(st.json().config.whatsNextError, null);
  let wn = await send(port, "/whats-next");
  assert.equal(wn.status, 404);
  assert.match(wn.type, /^application\/json/);
  assert.equal(typeof wn.json().error, "string");
  assert.deepEqual(await readJsonl(ghCallsPath), []);
  assert.deepEqual(await readJsonl(gitCallsPath), []);

  // palantir.config.example.json stays valid without whatsNext
  await copyFile(EXAMPLE_CONFIG, configPath);
  st = await send(port, "/state");
  assert.equal(st.json().config.whatsNext, false);
  assert.equal(st.json().config.whatsNextError, null);

  // Omitted and false leave it off with no error
  for (const cfg of [{}, { whatsNext: false }]) {
    await clearLogs();
    await writeFile(configPath, JSON.stringify(cfg));
    st = await send(port, "/state");
    assert.equal(st.json().config.whatsNext, false);
    assert.equal(st.json().config.whatsNextError, null);
    wn = await send(port, "/whats-next");
    assert.equal(wn.status, 404);
    assert.equal(typeof wn.json().error, "string");
    assert.deepEqual(await readJsonl(ghCallsPath), []);
    assert.deepEqual(await readJsonl(gitCallsPath), []);
  }

  // Invalid values leave it off with an actionable error string
  for (const bad of [null, "true", "false", 1, 0, {}, []]) {
    await clearLogs();
    await writeFile(configPath, JSON.stringify({ whatsNext: bad }));
    st = await send(port, "/state");
    assert.equal(st.json().config.whatsNext, false, JSON.stringify(bad));
    assert.match(st.json().config.whatsNextError, /whatsNext.*palantir\.config\.json/, JSON.stringify(bad));
    wn = await send(port, "/whats-next");
    assert.equal(wn.status, 404, JSON.stringify(bad));
    assert.equal(typeof wn.json().error, "string");
    assert.deepEqual(await readJsonl(ghCallsPath), []);
    assert.deepEqual(await readJsonl(gitCallsPath), []);
  }

  // Malformed JSON preserves allowedAddressesError wording and disables whatsNext
  await clearLogs();
  await writeFile(configPath, '{"whatsNext":');
  st = await send(port, "/state");
  assert.equal(st.json().config.whatsNext, false);
  assert.match(st.json().config.allowedAddressesError, /valid JSON object/);
  assert.equal((await send(port, "/whats-next")).status, 404);
  assert.deepEqual(await readJsonl(ghCallsPath), []);
  assert.deepEqual(await readJsonl(gitCallsPath), []);

  // Turning whatsNext on takes effect immediately without restarting
  await writeFile(configPath, JSON.stringify({ whatsNext: true }));
  st = await send(port, "/state");
  assert.equal(st.json().config.whatsNext, true);
  assert.equal(st.json().config.whatsNextError, null);
  wn = await send(port, "/whats-next");
  assert.equal(wn.status, 200);

  // Turning it back off takes effect immediately without restarting
  await clearLogs();
  await writeFile(configPath, JSON.stringify({ whatsNext: false }));
  st = await send(port, "/state");
  assert.equal(st.json().config.whatsNext, false);
  assert.equal((await send(port, "/whats-next")).status, 404);
  // Disallowed callers still receive 403 JSON even when whatsNext is off
  const deniedWhileOff = await send(port, "/whats-next", { host: "unlisted.example" });
  assert.equal(deniedWhileOff.status, 403);
  assert.match(deniedWhileOff.type, /^application\/json/);
  assert.deepEqual(await readJsonl(ghCallsPath), []);
  assert.deepEqual(await readJsonl(gitCallsPath), []);
});

test("GET /whats-next enforces requestAccess for local, allowedAddresses, and denied callers (with or without query string)", async () => {
  await setGhBehavior({ mode: "ok", login: "dev-alder", delayMs: 0 });
  await writeFile(configPath, JSON.stringify({ whatsNext: true, allowedAddresses: [REMOTE_HOST] }));

  // Local access with and without query string
  const local = { host: `localhost:${port}`, origin: `http://127.0.0.1:${port}` };
  assert.equal((await send(port, "/whats-next", local)).status, 200);
  assert.equal((await send(port, "/whats-next?check=1", local)).status, 200);

  // Listed remote address with and without matching Origin
  assert.equal((await send(port, "/whats-next", { host: REMOTE_HOST })).status, 200);
  assert.equal((await send(port, "/whats-next?refresh=1", { host: REMOTE_HOST, origin: `https://${REMOTE_HOST}` })).status, 200);

  // Unlisted Host or disallowed Origin receives 403 JSON and runs no external commands
  await clearLogs();
  for (const [path, headers] of [
    ["/whats-next", { host: "unlisted.example" }],
    ["/whats-next?refresh=1", { host: "unlisted.example" }],
    ["/whats-next", { ...local, origin: "https://foreign.example" }],
    ["/whats-next", { host: REMOTE_HOST, origin: "https://foreign.example" }],
  ]) {
    const r = await send(port, path, headers);
    assert.equal(r.status, 403, `${path} ${JSON.stringify(headers)}`);
    assert.match(r.type, /^application\/json/);
    assert.equal(typeof r.json().error, "string");
  }
  assert.deepEqual(await readJsonl(ghCallsPath), []);
  assert.deepEqual(await readJsonl(gitCallsPath), []);
});

test("GET /whats-next discovers eligible repos, sets hasGitHubOrigin, forwards places, and never runs git fetch", async () => {
  await clearLogs();
  await setGhBehavior({ mode: "ok", login: "dev-alder", delayMs: 0 });
  const places = { "alpha-https": "shire", "zeta-isengard-other": "erebor" };
  await writeFile(configPath, JSON.stringify({ whatsNext: true, places }));

  const res = await send(port, "/whats-next");
  assert.equal(res.status, 200);
  const body = res.json();

  assert.ok(Number.isFinite(Date.parse(body.scannedAt)));
  assert.deepEqual(body.warnings, []);
  assert.equal(body.waitingOnMainPage, 0);
  assert.deepEqual(body.places, places);
  assert.equal(body.lessons.session, null);
  assert.equal(body.lessons.agent.count, 0);

  const byName = new Map(body.projects.map((p) => [p.name, p]));
  assert.deepEqual([...byName.keys()].sort(), [
    "alpha-https",
    "beta-https-nogit",
    "delta-ssh-url",
    "epsilon-worktree",
    "eta-isengard-local",
    "gamma-ssh",
    "theta-isengard-gitlab",
    "zeta-isengard-other",
  ]);

  const expectedFlags = {
    "alpha-https": { isengardInstalled: false, hasGitHubOrigin: true },
    "beta-https-nogit": { isengardInstalled: false, hasGitHubOrigin: true },
    "gamma-ssh": { isengardInstalled: false, hasGitHubOrigin: true },
    "delta-ssh-url": { isengardInstalled: false, hasGitHubOrigin: true },
    "epsilon-worktree": { isengardInstalled: false, hasGitHubOrigin: true },
    "zeta-isengard-other": { isengardInstalled: true, hasGitHubOrigin: true },
    "eta-isengard-local": { isengardInstalled: true, hasGitHubOrigin: false },
    "theta-isengard-gitlab": { isengardInstalled: true, hasGitHubOrigin: false },
  };

  for (const [name, flags] of Object.entries(expectedFlags)) {
    assert.deepEqual(byName.get(name), {
      name,
      ...flags,
      waiting: [],
      unfinished: [],
      ideas: [],
      warnings: [],
      notes: [],
      truncated: { prs: false, issues: false },
    });
  }

  // gh was called once for user lookup, plus pr/issue list only for repos with a GitHub origin; git never ran fetch
  const ghCalls = await readJsonl(ghCallsPath);
  const userCalls = ghCalls.filter((c) => c.args[0] === "api");
  assert.equal(userCalls.length, 1);
  assert.deepEqual(userCalls[0].args, ["api", "user", "--jq", ".login"]);
  const listCalls = ghCalls.filter((c) => c.args[0] === "pr" || c.args[0] === "issue");
  assert.equal(listCalls.length, 12);
  for (const call of listCalls) {
    assert.doesNotMatch(call.cwd, /eta-isengard-local|theta-isengard-gitlab/);
  }
  const gitCalls = await readJsonl(gitCallsPath);
  assert.ok(gitCalls.length > 0);
  const allowedGitCmds = new Set(["remote", "status", "rev-list", "symbolic-ref", "rev-parse", "branch"]);
  for (const call of gitCalls) {
    assert.ok(call.args.includes("--no-optional-locks"), JSON.stringify(call.args));
    assert.equal(call.args.includes("fetch"), false, JSON.stringify(call.args));
    const subcmd = call.args.find((arg, i) => !arg.startsWith("-") && call.args[i - 1] !== "-c");
    assert.ok(allowedGitCmds.has(subcmd), `unexpected git subcommand in ${JSON.stringify(call.args)}`);
  }

  // Omitted places forwards {}
  await writeFile(configPath, JSON.stringify({ whatsNext: true }));
  const resNoPlaces = await send(port, "/whats-next");
  assert.deepEqual(resNoPlaces.json().places, {});
});

test("concurrent GET /whats-next requests coalesce into one reading, while a later request reads fresh data with no cache", async () => {
  await clearLogs();
  await setGhBehavior({ mode: "ok", login: "dev-alder", delayMs: 180 });
  await writeFile(configPath, JSON.stringify({ whatsNext: true }));

  const [first, second] = await Promise.all([
    send(port, "/whats-next"),
    send(port, "/whats-next"),
  ]);
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.deepEqual(first.json(), second.json());

  const ghAfterConcurrent = await readJsonl(ghCallsPath);
  const gitAfterConcurrent = await readJsonl(gitCallsPath);
  assert.equal(ghAfterConcurrent.filter((c) => c.args[0] === "api").length, 1);
  assert.equal(ghAfterConcurrent.length, 13);
  const gitCountFirstWave = gitAfterConcurrent.length;
  assert.ok(gitCountFirstWave > 0);

  // Subsequent request runs a brand-new reading with no caching (and observes new repos)
  await setGhBehavior({ mode: "ok", login: "dev-alder", delayMs: 0 });
  const freshRepo = join(projects, "fresh-after-coalesce");
  await initGitRepo(freshRepo, "https://github.com/dev-alder/fresh-after-coalesce.git");
  try {
    const third = await send(port, "/whats-next");
    assert.equal(third.status, 200);
    assert.ok(third.json().projects.some((p) => p.name === "fresh-after-coalesce"));
    const ghAfterSecond = await readJsonl(ghCallsPath);
    assert.equal(ghAfterSecond.filter((c) => c.args[0] === "api").length, 2);
    assert.equal(ghAfterSecond.length, 13 + 15);
    assert.equal((await readJsonl(gitCallsPath)).length, gitCountFirstWave * 2 + 5);
  } finally {
    await rm(freshRepo, { recursive: true, force: true });
  }
});

test("when gh fails, times out, or is not installed, Isengard projects are still returned with a top-level warning", async () => {
  await writeFile(configPath, JSON.stringify({ whatsNext: true }));
  const expectedIsengard = [
    { name: "eta-isengard-local", hasGitHubOrigin: false },
    { name: "theta-isengard-gitlab", hasGitHubOrigin: false },
    { name: "zeta-isengard-other", hasGitHubOrigin: true },
  ];

  // Signed out
  await setGhBehavior({ mode: "signed-out", delayMs: 0 });
  let body = (await send(port, "/whats-next")).json();
  assert.deepEqual(
    body.projects.map(({ name, hasGitHubOrigin }) => ({ name, hasGitHubOrigin })).sort((a, b) => a.name.localeCompare(b.name)),
    expectedIsengard,
  );
  assert.equal(body.warnings.length, 1);
  assert.match(body.warnings[0], /other repositories/i);
  assert.match(body.warnings[0], /not signed in/i);

  // Generic gh failure
  await setGhBehavior({ mode: "fail", stderr: "HTTP 500: Internal Server Error", delayMs: 0 });
  body = (await send(port, "/whats-next")).json();
  assert.deepEqual(
    body.projects.map(({ name, hasGitHubOrigin }) => ({ name, hasGitHubOrigin })).sort((a, b) => a.name.localeCompare(b.name)),
    expectedIsengard,
  );
  assert.equal(body.warnings.length, 1);
  assert.match(body.warnings[0], /other repositories/i);
  assert.match(body.warnings[0], /HTTP 500/);

  // Timed out
  await setGhBehavior({ mode: "hang", delayMs: 0 });
  body = (await send(port, "/whats-next")).json();
  assert.deepEqual(
    body.projects.map(({ name, hasGitHubOrigin }) => ({ name, hasGitHubOrigin })).sort((a, b) => a.name.localeCompare(b.name)),
    expectedIsengard,
  );
  assert.equal(body.warnings.length, 1);
  assert.match(body.warnings[0], /other repositories/i);
  assert.match(body.warnings[0], /timed out/i);

  // gh not installed (PATH contains only node and git wrapper, no gh)
  const noGhBin = join(dir, "bin-no-gh");
  await mkdir(noGhBin);
  await symlink(process.execPath, join(noGhBin, "node"));
  await symlink(REAL_GIT, join(noGhBin, "git"));
  const bare = spawn(process.execPath, [SERVER], {
    env: {
      ...process.env,
      PATH: noGhBin,
      PORT: "0",
      PROJECTS_DIR: projects,
      PALANTIR_CONFIG: configPath,
      ISENGARD_HOME: join(dir, "isengard-home"),
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  try {
    const barePort = await serverPort(bare);
    body = (await send(barePort, "/whats-next")).json();
    assert.deepEqual(
      body.projects.map(({ name, hasGitHubOrigin }) => ({ name, hasGitHubOrigin })).sort((a, b) => a.name.localeCompare(b.name)),
      expectedIsengard,
    );
    assert.equal(body.warnings.length, 1);
    assert.match(body.warnings[0], /other repositories/i);
    assert.match(body.warnings[0], /not installed/i);
  } finally {
    await stopServer(bare);
  }
});

test("projects are read in parallel with bounded concurrency and isolate hanging or failing projects", async () => {
  const isoDir = await realpath(await mkdtemp(join(tmpdir(), "palantir-whats-next-iso-")));
  const isoProjects = join(isoDir, "projects");
  const isoBin = join(isoDir, "bin");
  const activeDir = join(isoDir, "active");
  const peaksPath = join(isoDir, "peaks.log");
  const isoConfig = join(isoDir, "palantir.config.json");
  let isoServer;

  try {
    await mkdir(isoProjects);
    await mkdir(isoBin);
    await mkdir(activeDir);
    await writeFile(peaksPath, "");
    await writeFile(isoConfig, JSON.stringify({ whatsNext: true }));

    // 10 healthy repos + 1 hanging Isengard repo + 1 failing Isengard repo
    for (let i = 1; i <= 10; i++) {
      const name = `repo-${String(i).padStart(2, "0")}`;
      await initGitRepo(join(isoProjects, name), `https://github.com/dev-alder/${name}.git`);
    }
    await initGitRepo(join(isoProjects, "hang-isengard"), "https://github.com/dev-alder/hang-isengard.git", { isengard: true });
    await initGitRepo(join(isoProjects, "fail-isengard"), "https://github.com/dev-alder/fail-isengard.git", { isengard: true });

    await writeFile(
      join(isoBin, "gh"),
      `#!/usr/bin/env node\nconst a = process.argv.slice(2);\nprocess.stdout.write(a[0] === "api" ? "dev-alder\\n" : "[]\\n");\n`,
      { mode: 0o755 },
    );
    const fakeGit = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const project = path.basename(process.cwd());
const activeFile = path.join(${JSON.stringify(activeDir)}, project + "-" + process.pid);
fs.writeFileSync(activeFile, "");
const count = fs.readdirSync(${JSON.stringify(activeDir)}).length;
fs.appendFileSync(${JSON.stringify(peaksPath)}, String(count) + "\\n");
const finish = (code, out = "", err = "") => {
  try { fs.unlinkSync(activeFile); } catch {}
  if (out) process.stdout.write(out);
  if (err) process.stderr.write(err);
  process.exit(code);
};
if (project === "hang-isengard") {
  process.on("SIGTERM", () => { try { fs.unlinkSync(activeFile); } catch {} process.exit(143); });
  setTimeout(() => finish(0), 15000);
} else if (project === "fail-isengard") {
  setTimeout(() => finish(128, "", "fatal: corrupt repository\\n"), 60);
} else {
  setTimeout(() => {
    const r = spawnSync(${JSON.stringify(REAL_GIT)}, process.argv.slice(2), { encoding: "utf8" });
    finish(r.status ?? 1, r.stdout, r.stderr);
  }, 120);
}
`;
    await writeFile(join(isoBin, "git"), fakeGit, { mode: 0o755 });
    await symlink(process.execPath, join(isoBin, "node"));

    isoServer = spawn(process.execPath, [SERVER], {
      env: {
        ...process.env,
        PATH: `${isoBin}${delimiter}${process.env.PATH}`,
        PORT: "0",
        PROJECTS_DIR: isoProjects,
        PALANTIR_CONFIG: isoConfig,
        ISENGARD_HOME: join(isoDir, "isengard-home"),
        PALANTIR_WHATS_NEXT_TIMEOUT_MS: "1000",
      },
      stdio: ["ignore", "pipe", "inherit"],
    });
    const isoPort = await serverPort(isoServer);

    const startedAt = Date.now();
    const res = await send(isoPort, "/whats-next");
    const elapsedMs = Date.now() - startedAt;
    assert.equal(res.status, 200);
    assert.ok(elapsedMs < 6000, `expected bounded timeout well under 15s, took ${elapsedMs}ms`);

    const body = res.json();
    const byName = new Map(body.projects.map((p) => [p.name, p]));
    assert.equal(byName.size, 12);

    for (let i = 1; i <= 10; i++) {
      const name = `repo-${String(i).padStart(2, "0")}`;
      assert.equal(byName.get(name).hasGitHubOrigin, true);
      assert.deepEqual(byName.get(name).warnings, []);
    }

    const hung = byName.get("hang-isengard");
    assert.equal(hung.isengardInstalled, true);
    assert.equal(hung.hasGitHubOrigin, false);
    assert.equal(hung.warnings.length, 3, JSON.stringify(hung.warnings));
    assert.ok(hung.warnings.every((w) => /timed out/i.test(w)), JSON.stringify(hung.warnings));

    const failed = byName.get("fail-isengard");
    assert.equal(failed.isengardInstalled, true);
    assert.equal(failed.hasGitHubOrigin, false);
    assert.equal(failed.warnings.length, 3, JSON.stringify(failed.warnings));
    assert.ok(failed.warnings.every((w) => /corrupt repository/i.test(w)), JSON.stringify(failed.warnings));

    const peaks = (await readFile(peaksPath, "utf8")).trim().split("\n").map(Number);
    const maxConcurrent = Math.max(...peaks);
    assert.ok(maxConcurrent > 1, `expected parallel execution (> 1), got peak ${maxConcurrent}`);
    assert.ok(maxConcurrent <= 6, `expected bounded concurrency (<= 6), got peak ${maxConcurrent}`);
  } finally {
    await stopServer(isoServer);
    await rm(isoDir, { recursive: true, force: true });
  }
});

const STUB_HELPERS = {
  installedVersion: async () => "0.27.0",
  versionAtLeast: () => true,
  TICKETS_NEEDS: "0.6.0",
  readRecords: async () => [],
  buildTickets: () => [],
  waitingOf: () => [],
  ideasFailure: (r) => `gh failed: exit ${r.code}`,
};

test("parseGitHubOrigin rejects malformed or non-GitHub URLs and readWhatsNext treats git exit code 2 as missing origin regardless of locale", async () => {
  assert.deepEqual(parseGitHubOrigin("git@github.com:Owner/my.repo.git"), { owner: "Owner", repo: "my.repo" });
  assert.deepEqual(parseGitHubOrigin("ssh://git@github.com:22/Owner/repo"), { owner: "Owner", repo: "repo" });
  assert.deepEqual(parseGitHubOrigin("https://github.com/Owner/repo/"), { owner: "Owner", repo: "repo" });
  for (const bad of [
    "",
    "http://github.com/Owner/repo.git",
    "https://github.com/Owner/.git",
    "https://github.com.example.test/Owner/repo.git",
    "git@github.com.example.test:Owner/repo.git",
    "git@github.com:22:Owner/repo.git",
    "https://github.com/Owner/repo?tab=readme",
  ]) {
    assert.equal(parseGitHubOrigin(bad), null, bad);
  }

  const localeDir = await realpath(await mkdtemp(join(tmpdir(), "palantir-whats-next-locale-")));
  try {
    const repo = join(localeDir, "local-isengard");
    await initGitRepo(repo, null, { isengard: true });
    const data = await readWhatsNext({
      root: localeDir,
      helpers: { ...STUB_HELPERS, isengardHome: () => join(localeDir, "isengard-home") },
      runCmd: async (bin, args) => {
        if (bin === "gh") return { code: 0, signal: null, out: "dev-alder\n", err: "", timedOut: false, errorCode: null };
        if (bin.endsWith("isengard")) {
          return { code: 0, signal: null, out: JSON.stringify({ schemaVersion: 10, waitingForYou: [], features: [] }), err: "", timedOut: false, errorCode: null };
        }
        if (args.includes("status")) return { code: 0, signal: null, out: "", err: "", timedOut: false, errorCode: null };
        if (args.includes("rev-list")) return { code: 0, signal: null, out: "0\n", err: "", timedOut: false, errorCode: null };
        return { code: 2, signal: null, out: "", err: "erreur: Aucun dépôt distant nommé 'origin'\n", timedOut: false, errorCode: null };
      },
    });
    assert.equal(data.projects.length, 1);
    assert.equal(data.projects[0].name, "local-isengard");
    assert.equal(data.projects[0].hasGitHubOrigin, false);
    assert.deepEqual(data.projects[0].warnings, []);
  } finally {
    await rm(localeDir, { recursive: true, force: true });
  }
});

test("parseGitHubOrigin and discovery accept userless github.com:owner/repo SSH origins and reject lookalike hosts", async () => {
  assert.deepEqual(parseGitHubOrigin("github.com:Dev-Alder/alpha.git"), { owner: "Dev-Alder", repo: "alpha" });
  assert.deepEqual(parseGitHubOrigin("github.com:Dev-Alder/alpha"), { owner: "Dev-Alder", repo: "alpha" });
  assert.deepEqual(parseGitHubOrigin("GITHUB.COM:Dev-Alder/alpha.git"), { owner: "Dev-Alder", repo: "alpha" });
  for (const bad of [
    "notgithub.com:Dev-Alder/alpha.git",
    "sub.github.com:Dev-Alder/alpha.git",
    "github.com.example:Dev-Alder/alpha.git",
    "github.com.example.test:Dev-Alder/alpha.git",
    "git@notgithub.com:Dev-Alder/alpha.git",
    "@github.com:Dev-Alder/alpha.git",
  ]) {
    assert.equal(parseGitHubOrigin(bad), null, bad);
  }

  const sshDir = await realpath(await mkdtemp(join(tmpdir(), "palantir-whats-next-ssh-")));
  try {
    await initGitRepo(join(sshDir, "owned-no-user"), "github.com:Dev-Alder/owned-no-user.git");
    await initGitRepo(join(sshDir, "isengard-no-user"), "github.com:other-org/isengard-no-user.git", { isengard: true });
    await initGitRepo(join(sshDir, "ignored-prefix-host"), "notgithub.com:Dev-Alder/ignored.git");
    await initGitRepo(join(sshDir, "ignored-suffix-host"), "github.com.example:Dev-Alder/ignored.git");
    await initGitRepo(join(sshDir, "isengard-prefix-host"), "notgithub.com:Dev-Alder/isengard-prefix.git", { isengard: true });
    await initGitRepo(join(sshDir, "isengard-suffix-host"), "github.com.example:Dev-Alder/isengard-suffix.git", { isengard: true });

    const data = await readWhatsNext({
      root: sshDir,
      helpers: { ...STUB_HELPERS, isengardHome: () => join(sshDir, "isengard-home") },
      runCmd: (cmd, args, opts) => {
        if (cmd === "gh") {
          const out = args[0] === "api" ? "dev-alder\n" : "[]\n";
          return Promise.resolve({ code: 0, signal: null, out, err: "", timedOut: false, errorCode: null });
        }
        if (cmd.endsWith("isengard")) {
          return Promise.resolve({ code: 0, signal: null, out: JSON.stringify({ schemaVersion: 10, waitingForYou: [], features: [] }), err: "", timedOut: false, errorCode: null });
        }
        return runCommand(REAL_GIT, args, opts);
      },
    });

    const byName = new Map(data.projects.map((p) => [p.name, p]));
    assert.deepEqual([...byName.keys()].sort(), [
      "isengard-no-user",
      "isengard-prefix-host",
      "isengard-suffix-host",
      "owned-no-user",
    ]);
    assert.equal(byName.get("owned-no-user").isengardInstalled, false);
    assert.equal(byName.get("owned-no-user").hasGitHubOrigin, true);
    assert.equal(byName.get("isengard-no-user").isengardInstalled, true);
    assert.equal(byName.get("isengard-no-user").hasGitHubOrigin, true);
    assert.equal(byName.get("isengard-prefix-host").hasGitHubOrigin, false);
    assert.equal(byName.get("isengard-suffix-host").hasGitHubOrigin, false);
  } finally {
    await rm(sshDir, { recursive: true, force: true });
  }
});

function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code !== "ESRCH";
  }
}

async function waitForPidExit(pid, limitMs = 2000) {
  const deadline = Date.now() + limitMs;
  while (isPidAlive(pid) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 20));
  }
}

test("runCommand waits for timed-out processes to exit before releasing concurrency slots and does not hang on grandchild pipes", async () => {
  const runDir = await realpath(await mkdtemp(join(tmpdir(), "palantir-whats-next-run-")));
  const pidsDir = join(runDir, "pids");
  const peaksPath = join(runDir, "peaks.log");
  const workerScript = join(runDir, "worker.cjs");
  const grandchildScript = join(runDir, "grandchild.cjs");
  const childPidPath = join(runDir, "child.pid");
  const gcPidPath = join(runDir, "grandchild.pid");
  const trackedPids = new Set();

  try {
    await mkdir(pidsDir);
    await writeFile(peaksPath, "");

    // Worker script that records its PID and counts currently live sibling PIDs
    await writeFile(workerScript, `
const fs = require("node:fs");
const path = require("node:path");
const [slot, mode] = process.argv.slice(2);
if (mode === "ignore-term") {
  process.on("SIGTERM", () => {});
}
fs.writeFileSync(path.join(${JSON.stringify(pidsDir)}, slot + ".pid"), String(process.pid));
let alive = 0;
for (const entry of fs.readdirSync(${JSON.stringify(pidsDir)})) {
  const p = Number(fs.readFileSync(path.join(${JSON.stringify(pidsDir)}, entry), "utf8").trim());
  if (!Number.isInteger(p) || p <= 0) continue;
  try {
    process.kill(p, 0);
    alive += 1;
  } catch (e) {
    if (e.code !== "ESRCH") alive += 1;
  }
}
fs.appendFileSync(${JSON.stringify(peaksPath)}, String(alive) + "\\n");
if (mode === "ignore-term") {
  setTimeout(() => {}, 15000);
} else {
  setTimeout(() => {
    process.stdout.write("done-" + slot + "\\n");
    process.stderr.write("err-" + slot + "\\n");
  }, 120);
}
`);

    const items = [
      { slot: "0", mode: "ignore-term" },
      { slot: "1", mode: "ignore-term" },
      { slot: "2", mode: "fast" },
      { slot: "3", mode: "fast" },
    ];
    const aliveAtResolve = [];
    const results = await mapWithConcurrency(items, 2, async ({ slot, mode }) => {
      const result = await runCommand(process.execPath, [workerScript, slot, mode], { timeoutMs: 350 });
      const pidText = await readFile(join(pidsDir, `${slot}.pid`), "utf8").catch(() => "");
      const pid = Number(pidText.trim());
      if (Number.isInteger(pid) && pid > 0) trackedPids.add(pid);
      if (mode === "ignore-term") {
        aliveAtResolve.push({ slot, pid, alive: Number.isInteger(pid) && pid > 0 ? isPidAlive(pid) : null });
      }
      return result;
    });

    for (const i of [0, 1]) {
      assert.equal(results[i].timedOut, true);
      assert.equal(results[i].code, null);
      assert.equal(results[i].signal, null);
      assert.equal(results[i].err, "timed out");
    }
    for (const entry of aliveAtResolve) {
      assert.ok(entry.pid > 0, `expected worker ${entry.slot} to record its PID`);
      assert.equal(entry.alive, false, `worker ${entry.slot} (pid ${entry.pid}) was still alive when runCommand resolved`);
    }
    for (const i of [2, 3]) {
      assert.equal(results[i].timedOut, false);
      assert.equal(results[i].code, 0);
      assert.equal(results[i].signal, null);
      assert.equal(results[i].out, `done-${i}\n`);
      assert.equal(results[i].err, `err-${i}\n`);
    }

    const peaks = (await readFile(peaksPath, "utf8")).trim().split("\n").map(Number);
    const maxLive = Math.max(...peaks);
    assert.ok(maxLive <= 2, `expected at most 2 concurrent live processes, saw ${maxLive} (${peaks.join(", ")})`);

    // Grandchild inheriting stdout/stderr must not prevent timeout resolution on child exit
    // nor keep the event loop alive via undestroyed output streams.
    await writeFile(grandchildScript, `
const fs = require("node:fs");
const { spawn } = require("node:child_process");
const gc = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], {
  stdio: ["ignore", 1, 2],
});
fs.writeFileSync(${JSON.stringify(childPidPath)}, String(process.pid));
fs.writeFileSync(${JSON.stringify(gcPidPath)}, String(gc.pid));
setTimeout(() => {}, 30000);
`);

    const probeScript = join(runDir, "probe.mjs");
    const whatsNextUrl = new URL("../whats-next.mjs", import.meta.url).href;
    await writeFile(probeScript, `
import { runCommand } from ${JSON.stringify(whatsNextUrl)};
const res = await runCommand(process.execPath, [${JSON.stringify(grandchildScript)}], { timeoutMs: 300 });
process.stdout.write(JSON.stringify(res));
`);

    const gcStart = Date.now();
    const probe = await runCommand(process.execPath, [probeScript], { timeoutMs: 4000 });
    const gcElapsed = Date.now() - gcStart;

    const childPid = Number((await readFile(childPidPath, "utf8")).trim());
    const gcPid = Number((await readFile(gcPidPath, "utf8")).trim());
    trackedPids.add(childPid);
    trackedPids.add(gcPid);

    assert.equal(probe.timedOut, false, `probe hung for ${gcElapsed}ms: ${probe.err}`);
    assert.equal(probe.code, 0, probe.err);
    const gcResult = JSON.parse(probe.out);
    assert.equal(gcResult.timedOut, true);
    assert.equal(gcResult.code, null);
    assert.equal(gcResult.signal, null);
    assert.equal(gcResult.err, "timed out");
    assert.ok(gcElapsed < 3000, `expected timeout to resolve on child exit, took ${gcElapsed}ms`);
    assert.equal(isPidAlive(childPid), false, "child should have exited before timeout resolved");
    assert.equal(isPidAlive(gcPid), true, "grandchild holding pipes should still be alive");
  } finally {
    for (const pid of trackedPids) {
      if (isPidAlive(pid)) {
        try { process.kill(pid, "SIGKILL"); } catch {}
      }
    }
    for (const pid of trackedPids) {
      await waitForPidExit(pid);
    }
    await rm(runDir, { recursive: true, force: true });
  }
});
