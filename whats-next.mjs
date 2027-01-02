// Read-only data collection for Palantír's "What's next" view (ADR 0032).
// Zero dependencies. Never modifies any repository, never runs `git fetch`, and never writes to GitHub.

import { spawn } from "node:child_process";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";

export const DEFAULT_CONCURRENCY = 5;
export const DEFAULT_TIMEOUT_MS = 15_000;

const isPlainObject = (x) => Boolean(x) && typeof x === "object" && !Array.isArray(x);

export function whatsNextTimeoutMs(env = process.env) {
  const raw = Number(env.PALANTIR_WHATS_NEXT_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_TIMEOUT_MS;
}

export function parseWhatsNext(raw) {
  if (raw === undefined || raw === false) return { enabled: false, error: null };
  if (raw === true) return { enabled: true, error: null };
  return { enabled: false, error: "Set whatsNext in palantir.config.json to true or false." };
}

export function runCommand(bin, args, { cwd, timeoutMs = whatsNextTimeoutMs() } = {}) {
  return new Promise((resolveRun) => {
    let out = "", err = "", done = false, timedOut = false, exited = false;
    let killTimer = null;
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(killTimer);
      resolveRun(result);
    };
    const finishTimedOut = () => {
      child.stdout?.destroy();
      child.stderr?.destroy();
      finish({ code: null, signal: null, out, err: "timed out", timedOut: true, errorCode: null });
    };
    const options = { shell: false, stdio: ["ignore", "pipe", "pipe"] };
    if (cwd !== undefined) options.cwd = cwd;
    let child;
    try {
      child = spawn(bin, args, options);
    } catch (e) {
      return resolveRun({ code: null, signal: null, out, err: e.message, timedOut: false, errorCode: e.code ?? null });
    }
    const timer = setTimeout(() => {
      timedOut = true;
      if (exited || child.exitCode !== null || child.signalCode !== null) {
        finishTimedOut();
        return;
      }
      try { child.kill("SIGTERM"); } catch {}
      killTimer = setTimeout(() => {
        try { child.kill("SIGKILL"); } catch {}
      }, 500);
      killTimer.unref?.();
    }, timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("error", (e) => {
      finish({ code: null, signal: null, out, err: e.message, timedOut: false, errorCode: e.code ?? null });
    });
    child.on("exit", () => {
      exited = true;
      if (timedOut) finishTimedOut();
    });
    child.on("close", (code, signal) => {
      if (timedOut) return finishTimedOut();
      finish({ code, signal: signal ?? null, out, err, timedOut: false, errorCode: null });
    });
  });
}

function parseOwnerRepo(path) {
  const cleaned = path.replace(/^\/+/, "").replace(/\/+$/, "");
  const parts = cleaned.split("/");
  if (parts.length !== 2) return null;
  const [owner, rawRepo] = parts;
  const repo = rawRepo.replace(/\.git$/i, "");
  if (!owner || !repo) return null;
  if (/[\s?#:]/.test(owner) || /[\s?#:]/.test(repo)) return null;
  if (owner === "." || owner === ".." || repo === "." || repo === "..") return null;
  return { owner, repo };
}

export function parseGitHubOrigin(rawUrl) {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  const scp = /^(?:[^@/\s:]+@)?github\.com:(.+)$/i.exec(trimmed);
  if (scp) return parseOwnerRepo(scp[1]);
  let parsed;
  try { parsed = new URL(trimmed); } catch { return null; }
  if (parsed.protocol !== "https:" && parsed.protocol !== "ssh:") return null;
  if (parsed.hostname.toLowerCase() !== "github.com") return null;
  if (parsed.search || parsed.hash) return null;
  return parseOwnerRepo(parsed.pathname);
}

export async function mapWithConcurrency(items, limit, worker) {
  if (items.length === 0) return [];
  const concurrency = Math.max(1, Math.min(limit, items.length));
  const results = new Array(items.length);
  let next = 0;
  async function runWorker() {
    while (next < items.length) {
      const index = next++;
      results[index] = await worker(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: concurrency }, runWorker));
  return results;
}

function firstLine(text) {
  return String(text ?? "").trim().split("\n")[0]?.trim().slice(0, 200) ?? "";
}

function ghLoginFailure(r) {
  if (r.timedOut) return "gh timed out";
  const text = `${r.err}\n${r.out}`.trim();
  if (r.errorCode === "ENOENT" || /ENOENT/.test(text)) return "gh is not installed";
  if (/gh auth login|not logged in|authentication|GH_TOKEN|HTTP 401/i.test(text)) {
    return "gh is not signed in (run `gh auth login`)";
  }
  const detail = firstLine(r.err || r.out);
  const status = r.signal ? `killed by ${r.signal}` : `exit ${r.code}`;
  return `gh failed (${detail || status})`;
}

export async function readSignedInGitHubUser({ runCmd = runCommand, timeoutMs = whatsNextTimeoutMs() } = {}) {
  const r = await runCmd("gh", ["api", "user", "--jq", ".login"], { timeoutMs });
  if (r.code !== 0) {
    return { login: null, warning: `Could not check other repositories: ${ghLoginFailure(r)}.` };
  }
  const login = r.out.trim();
  if (!login || /\s/.test(login) || login === "null") {
    return { login: null, warning: "Could not check other repositories: gh did not report a signed-in GitHub account." };
  }
  return { login, warning: null };
}

async function safeReaddir(p) {
  try { return await readdir(p); } catch { return []; }
}

async function isDirectory(p) {
  try { return (await stat(p)).isDirectory(); } catch { return false; }
}

async function isGitRepository(p) {
  try {
    const st = await stat(join(p, ".git"));
    return st.isDirectory() || st.isFile();
  } catch {
    return false;
  }
}

async function hasIsengardInstalled(p) {
  try {
    await stat(join(p, "node_modules", ".bin", "isengard"));
    return true;
  } catch {
    return false;
  }
}

async function listGitCandidates(root) {
  const names = (await safeReaddir(root)).sort();
  const candidates = [];
  for (const name of names) {
    const projectPath = join(root, name);
    if (!(await isDirectory(projectPath))) continue;
    if (!(await isGitRepository(projectPath))) continue;
    const isengardInstalled = await hasIsengardInstalled(projectPath);
    candidates.push({ name, path: projectPath, isengardInstalled });
  }
  return candidates;
}

function emptyProject({ name, isengardInstalled, hasGitHubOrigin, warnings = [] }) {
  return {
    name,
    isengardInstalled,
    hasGitHubOrigin,
    waiting: [],
    unfinished: [],
    ideas: [],
    warnings: [...warnings],
    notes: [],
    truncated: { prs: false, issues: false },
  };
}

function originFailureReason(r) {
  if (r.timedOut) return "git timed out";
  if (r.errorCode === "ENOENT" || /ENOENT/.test(r.err)) return "git is not installed";
  const detail = firstLine(r.err || r.out);
  if (detail) return detail;
  return r.signal ? `git killed by ${r.signal}` : `git exited with ${r.code}`;
}

async function inspectProject(candidate, { ghLogin, runCmd, timeoutMs, readProject }) {
  const { name, path, isengardInstalled } = candidate;
  if (!isengardInstalled && !ghLogin) return null;

  const remote = await runCmd("git", ["remote", "get-url", "origin"], { cwd: path, timeoutMs });
  let hasGitHubOrigin = false;
  const warnings = [];

  if (remote.code === 0) {
    const parsed = parseGitHubOrigin(remote.out);
    hasGitHubOrigin = parsed !== null;
    const ownedByUser = Boolean(parsed && ghLogin && parsed.owner.toLowerCase() === ghLogin.toLowerCase());
    if (!isengardInstalled && !ownedByUser) return null;
  } else {
    const noOrigin = !remote.timedOut && remote.errorCode === null
      && (remote.code === 2 || /No such remote 'origin'/i.test(`${remote.err}\n${remote.out}`));
    if (!isengardInstalled) return null;
    if (!noOrigin) warnings.push(`Could not read origin remote: ${originFailureReason(remote)}.`);
  }

  const project = emptyProject({ name, isengardInstalled, hasGitHubOrigin, warnings });
  if (readProject) {
    try {
      await readProject(project, { path, ghLogin, runCmd, timeoutMs });
    } catch (e) {
      project.warnings.push(`Could not read project: ${firstLine(e?.message) || "unexpected error"}.`);
    }
  }
  return project;
}

export async function readWhatsNext({
  root,
  places = {},
  concurrency = DEFAULT_CONCURRENCY,
  timeoutMs = whatsNextTimeoutMs(),
  runCmd = runCommand,
  readProject = null,
} = {}) {
  const [candidates, ghUser] = await Promise.all([
    listGitCandidates(root),
    readSignedInGitHubUser({ runCmd, timeoutMs }),
  ]);

  const warnings = [];
  if (ghUser.warning) warnings.push(ghUser.warning);

  const inspected = await mapWithConcurrency(
    candidates,
    concurrency,
    (candidate) => inspectProject(candidate, { ghLogin: ghUser.login, runCmd, timeoutMs, readProject }),
  );
  const projects = inspected.filter(Boolean);

  return {
    scannedAt: new Date().toISOString(),
    warnings,
    waitingOnMainPage: 0,
    places: isPlainObject(places) ? places : {},
    lessons: null,
    projects,
  };
}
