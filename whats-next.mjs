// Read-only data collection for Palantír's "What's next" view (ADR 0032).
// Zero dependencies. Never modifies any repository, never runs `git fetch`, and never writes to GitHub.

import { spawn } from "node:child_process";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";

export const DEFAULT_CONCURRENCY = 5;
export const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_TICKETS_NEEDS = "0.6.0";
const GH_LIST_LIMIT = 200;
const GH_PR_LIST_ARGS = [
  "pr", "list", "--state", "open", "--limit", String(GH_LIST_LIMIT),
  "--json", "number,title,body,createdAt,updatedAt,url,headRefName,isCrossRepository,isDraft,statusCheckRollup,comments",
];
const GH_ISSUE_LIST_ARGS = [
  "issue", "list", "--state", "open", "--limit", String(GH_LIST_LIMIT),
  "--json", "number,title,body,createdAt,updatedAt,url,labels,comments",
];
const WAITING_PLAN_STATES = new Set(["ready", "waiting-for-answer", "awaiting-review"]);
const FAILING_CHECK_CONCLUSIONS = new Set([
  "FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE", "STALE",
]);
const FAILING_STATUS_STATES = new Set(["FAILURE", "ERROR"]);
const PENDING_STATUS_STATES = new Set(["PENDING", "EXPECTED"]);
const PRIORITY_RANK = { high: 0, normal: 1, low: 2 };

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

function firstLine(text, maxLen = 200) {
  return String(text ?? "").trim().split("\n")[0]?.trim().slice(0, maxLen) ?? "";
}

function ensureSentence(text) {
  const s = String(text ?? "").trim();
  if (!s) return "";
  return /[.!?]$/.test(s) ? s : `${s}.`;
}

function defaultVersionAtLeast(v, min) {
  const a = String(v ?? "").match(/^(\d+)\.(\d+)\.(\d+)/);
  const b = String(min ?? "").split(".").map(Number);
  if (!a) return false;
  for (let i = 0; i < 3; i++) {
    if (Number(a[i + 1]) !== b[i]) return Number(a[i + 1]) > b[i];
  }
  return true;
}

async function defaultInstalledVersionAt(projectPath) {
  const modules = join(projectPath, "node_modules");
  let dir;
  try { dir = dirname(await realpath(join(modules, ".bin", "isengard"))); } catch { return null; }
  if (basename(dir) === ".bin") dir = join(modules, "@fredericogon", "isengard");
  for (let i = 0; i < 3; i++, dir = dirname(dir)) {
    try { return JSON.parse(await readFile(join(dir, "package.json"), "utf8")).version ?? null; } catch {}
  }
  return null;
}

async function defaultReadRecords(filePath) {
  let text;
  try { text = await readFile(filePath, "utf8"); } catch { return []; }
  const records = [];
  for (const line of text.split("\n")) {
    try { const r = JSON.parse(line); if (r && typeof r === "object") records.push(r); } catch {}
  }
  return records;
}

function defaultBuildTickets(records) {
  const byTicket = new Map();
  for (const r of records) {
    if (typeof r.ticket !== "string" || r.kind === "answer" || r.kind === "retry") continue;
    let t = byTicket.get(r.ticket);
    if (!t) {
      t = { id: r.ticket, plan: /^[^/]+\/plan$/.test(r.ticket), ticketPath: r.ticketPath ?? null, branch: null, outcome: null, outcomeAt: "" };
      byTicket.set(r.ticket, t);
    }
    t.branch ??= r.branch ?? null;
    if (r.kind === "ticket") {
      if (!t.outcomeAt || (r.endedAt ?? "") >= t.outcomeAt) {
        t.outcome = r.outcome ?? null;
        t.outcomeAt = r.endedAt ?? "";
      }
    } else if (r.kind !== "run" && !t.outcomeAt) {
      t.outcome = r.outcome ?? t.outcome;
    }
  }
  return [...byTicket.values()];
}

function defaultWaitingOf(list) {
  return (Array.isArray(list?.waitingForYou) ? list.waitingForYou : [])
    .filter((w) => typeof w?.id === "string")
    .map((w) => ({ id: w.id, holdsUp: Array.isArray(w.holdsUp) ? w.holdsUp.filter((x) => typeof x === "string") : [] }));
}

function defaultGhFailure(r) {
  if (r.timedOut || r.err === "timed out") return "gh timed out";
  const text = `${r.err}\n${r.out}`.trim();
  if (r.errorCode === "ENOENT" || /ENOENT/.test(text)) return "gh is not installed here";
  if (/gh auth login|not logged in|authentication|GH_TOKEN|HTTP 401/i.test(text)) return "gh is not signed in (run `gh auth login`)";
  if (/no git remotes|none of the git remotes|not a git repository|could not determine|Could not resolve to a Repository/i.test(text)) return "this project has no GitHub remote";
  const status = r.signal ? `killed by ${r.signal}` : `exit ${r.code}`;
  return `gh failed: ${(text.split("\n")[0] || status).slice(0, 200)}`;
}

function resolveHelpers(helpers = {}) {
  return {
    installedVersion: helpers.installedVersion
      ? (name) => helpers.installedVersion(name)
      : (_name, projectPath) => defaultInstalledVersionAt(projectPath),
    versionAtLeast: helpers.versionAtLeast ?? defaultVersionAtLeast,
    ticketsNeeds: helpers.TICKETS_NEEDS ?? DEFAULT_TICKETS_NEEDS,
    readRecords: helpers.readRecords ?? defaultReadRecords,
    buildTickets: helpers.buildTickets ?? defaultBuildTickets,
    waitingOf: helpers.waitingOf ?? defaultWaitingOf,
    ghFailure: helpers.ideasFailure ?? defaultGhFailure,
  };
}

// Matches `**Status:** x`, `Status: x` and `**Status**: x`, matching engine/src/tickets.ts.
export function parseMarkdownStatus(text) {
  const match = String(text ?? "").match(/^\*{0,2}Status(?::\*{0,2}|\*{1,2}:)[ \t]*(.*)$/im);
  return match?.[1]?.replace(/\*/g, "").trim().split(/\s/, 1)[0]?.toLowerCase() ?? "";
}

async function readLocalStatus(projectPath, relPath) {
  if (typeof relPath !== "string" || !relPath || isAbsolute(relPath)) return null;
  try {
    const realProject = await realpath(projectPath);
    const realFull = await realpath(resolve(realProject, relPath));
    if (realFull !== realProject && !realFull.startsWith(realProject + sep)) return null;
    return parseMarkdownStatus(await readFile(realFull, "utf8"));
  } catch {
    return null;
  }
}

async function fallbackBranchesFromRecords(projectPath, { readRecords, buildTickets }) {
  const records = await readRecords(join(projectPath, ".isengard", "runs.jsonl"));
  const tickets = buildTickets(records);
  const branches = new Set();
  for (const t of tickets) {
    if (typeof t.branch !== "string" || !t.branch) continue;
    if (t.outcome === "merged") continue;
    if (typeof t.ticketPath === "string" && t.ticketPath) {
      const status = await readLocalStatus(projectPath, t.ticketPath);
      if (t.plan && (status === "planned" || status === "wontfix")) continue;
      if (!t.plan && (status === "done" || status === "wontfix")) continue;
    }
    branches.add(t.branch);
  }
  return branches;
}

function isNormalIsengardRefusal(text) {
  return /no feature branch is checked out/i.test(text);
}

async function readIsengardProject({ name, path, runCmd, timeoutMs, helpers }) {
  const { installedVersion, versionAtLeast, ticketsNeeds, readRecords, buildTickets, waitingOf } = helpers;
  const version = await installedVersion(name, path);
  if (!versionAtLeast(version, ticketsNeeds)) {
    const hiddenBranches = await fallbackBranchesFromRecords(path, { readRecords, buildTickets });
    if (version) {
      return {
        hiddenBranches,
        waitingCount: 0,
        warnings: [],
        notes: [`Isengard tickets were not counted: Isengard ${version} is too old (needs ${ticketsNeeds}).`],
      };
    }
    return {
      hiddenBranches,
      waitingCount: 0,
      warnings: [`Isengard tickets were not counted: could not determine installed Isengard version (needs ${ticketsNeeds}).`],
      notes: [],
    };
  }

  const bin = join(path, "node_modules", ".bin", "isengard");
  const r = await runCmd(bin, ["tickets", "--json"], { cwd: path, timeoutMs });
  if (r.timedOut) {
    const hiddenBranches = await fallbackBranchesFromRecords(path, { readRecords, buildTickets });
    return {
      hiddenBranches,
      waitingCount: 0,
      warnings: ["Isengard tickets were not counted: isengard tickets timed out."],
      notes: [],
    };
  }

  let list = null;
  if (r.code === 0) {
    try {
      const parsed = JSON.parse(r.out);
      if (parsed && typeof parsed === "object" && Array.isArray(parsed.features)) list = parsed;
    } catch {}
  }

  if (!list) {
    const hiddenBranches = await fallbackBranchesFromRecords(path, { readRecords, buildTickets });
    if (r.code === 0) {
      return {
        hiddenBranches,
        waitingCount: 0,
        warnings: ["Isengard tickets were not counted: isengard tickets returned unreadable output."],
        notes: [],
      };
    }
    const rawText = `${r.err}\n${r.out}`.trim();
    const detail = firstLine(r.err || r.out, 300);
    const status = r.signal ? `killed by ${r.signal}` : `exit ${r.code}`;
    const reason = ensureSentence(detail || status);
    if (isNormalIsengardRefusal(rawText)) {
      return {
        hiddenBranches,
        waitingCount: 0,
        warnings: [],
        notes: [`Isengard tickets were not counted: ${reason}`],
      };
    }
    return {
      hiddenBranches,
      waitingCount: 0,
      warnings: [`Isengard tickets were not counted: ${reason}`],
      notes: [],
    };
  }

  const hiddenBranches = new Set();
  let waitingPlans = 0;
  for (const feature of list.features) {
    if (!feature || typeof feature !== "object") continue;
    if (feature.plan != null && feature.plan !== "planned") {
      if (typeof feature.planBranch === "string" && feature.planBranch) {
        hiddenBranches.add(feature.planBranch);
      }
      if (WAITING_PLAN_STATES.has(feature.plan)) {
        waitingPlans += 1;
      }
    }
    for (const ticket of Array.isArray(feature.tickets) ? feature.tickets : []) {
      if (!ticket || typeof ticket !== "object") continue;
      const tStatus = typeof ticket.status === "string" ? ticket.status.toLowerCase() : "";
      const tState = typeof ticket.state === "string" ? ticket.state.toLowerCase() : "";
      if (tStatus === "done" || tStatus === "wontfix" || tState === "done") continue;
      if (typeof ticket.branch === "string" && ticket.branch) {
        hiddenBranches.add(ticket.branch);
      }
    }
  }

  const notes = [];
  let waitingTickets = 0;
  if (Array.isArray(list.waitingForYou)) {
    waitingTickets = waitingOf(list).length;
  } else {
    notes.push("Waiting tickets were not counted because this project's Isengard is too old.");
  }

  return {
    hiddenBranches,
    waitingCount: waitingTickets + waitingPlans,
    warnings: [],
    notes,
  };
}

function isStatusContext(item) {
  if (item.__typename === "StatusContext") return true;
  if (item.__typename === "CheckRun") return false;
  return item.context !== undefined
    || (item.state !== undefined && item.status === undefined && item.conclusion === undefined);
}

export function prCheckTag(pr) {
  if (pr?.isDraft === true) return "Draft";
  const checks = Array.isArray(pr?.statusCheckRollup)
    ? pr.statusCheckRollup.filter((c) => c && typeof c === "object")
    : [];
  if (checks.length === 0) return "No checks";
  for (const item of checks) {
    if (isStatusContext(item)) {
      if (FAILING_STATUS_STATES.has(String(item.state ?? "").toUpperCase())) return "Checks failed";
    } else if (FAILING_CHECK_CONCLUSIONS.has(String(item.conclusion ?? "").toUpperCase())) {
      return "Checks failed";
    }
  }
  for (const item of checks) {
    if (isStatusContext(item)) {
      if (PENDING_STATUS_STATES.has(String(item.state ?? "").toUpperCase())) return "Checks running";
    } else if (String(item.status ?? "").toUpperCase() !== "COMPLETED") {
      return "Checks running";
    }
  }
  return "Ready to review";
}

function normalizeComments(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const c of raw) {
    if (!c || typeof c !== "object") continue;
    let author = null;
    if (typeof c.author === "string") {
      author = c.author || null;
    } else if (c.author && typeof c.author === "object") {
      if (typeof c.author.login === "string" && c.author.login) author = c.author.login;
      else if (typeof c.author.name === "string" && c.author.name) author = c.author.name;
    }
    out.push({
      author,
      body: typeof c.body === "string" ? c.body : "",
      createdAt: typeof c.createdAt === "string" && c.createdAt ? c.createdAt : null,
    });
  }
  return out;
}

function parsedTime(value) {
  if (typeof value !== "string" || !value) return Number.NaN;
  return Date.parse(value);
}

export function compareCreatedAtAsc(a, b) {
  const ta = parsedTime(a?.createdAt);
  const tb = parsedTime(b?.createdAt);
  const aValid = Number.isFinite(ta);
  const bValid = Number.isFinite(tb);
  if (aValid && bValid && ta !== tb) return ta - tb;
  if (aValid !== bValid) return aValid ? -1 : 1;
  const na = typeof a?.number === "number" ? a.number : Number.POSITIVE_INFINITY;
  const nb = typeof b?.number === "number" ? b.number : Number.POSITIVE_INFINITY;
  if (na !== nb) return na - nb;
  return 0;
}

function compareIdeas(a, b) {
  const pa = PRIORITY_RANK[a.priority] ?? 1;
  const pb = PRIORITY_RANK[b.priority] ?? 1;
  if (pa !== pb) return pa - pb;
  return compareCreatedAtAsc(a, b);
}

async function readGitHubList({ path, args, label, runCmd, timeoutMs, ghFailure }) {
  const r = await runCmd("gh", args, { cwd: path, timeoutMs });
  if (r.timedOut) {
    return { items: null, warning: `Could not read ${label}: gh timed out.` };
  }
  if (r.code !== 0) {
    const normalized = !r.err && !r.out && r.signal ? { ...r, err: `killed by ${r.signal}` } : r;
    return { items: null, warning: `Could not read ${label}: ${ensureSentence(ghFailure(normalized))}` };
  }
  try {
    const parsed = JSON.parse(r.out);
    if (Array.isArray(parsed)) return { items: parsed, warning: null };
  } catch {}
  return { items: null, warning: `Could not read ${label}: gh gave an answer Palantír could not read.` };
}

function populatePullRequests(project, prsRes, hiddenBranches) {
  if (prsRes.warning) {
    project.warnings.push(prsRes.warning);
    return;
  }
  if (prsRes.items.length >= GH_LIST_LIMIT) project.truncated.prs = true;
  for (const pr of prsRes.items) {
    if (!pr || typeof pr !== "object" || typeof pr.number !== "number") continue;
    const isFromFork = pr.isCrossRepository === true;
    const branch = typeof pr.headRefName === "string" ? pr.headRefName : "";
    if (!isFromFork && branch && hiddenBranches.has(branch)) continue;
    project.waiting.push({
      id: `pr:${pr.number}`,
      kind: "pr",
      ref: `PR ${pr.number}`,
      number: pr.number,
      title: String(pr.title ?? ""),
      tag: prCheckTag(pr),
      createdAt: typeof pr.createdAt === "string" && pr.createdAt ? pr.createdAt : null,
      updatedAt: typeof pr.updatedAt === "string" && pr.updatedAt ? pr.updatedAt : null,
      url: typeof pr.url === "string" && pr.url ? pr.url : null,
      body: typeof pr.body === "string" ? pr.body : "",
      comments: normalizeComments(pr.comments),
    });
  }
}

function populateIssuesAndIdeas(project, issuesRes) {
  if (issuesRes.warning) {
    project.warnings.push(issuesRes.warning);
    return;
  }
  if (issuesRes.items.length >= GH_LIST_LIMIT) project.truncated.issues = true;
  for (const issue of issuesRes.items) {
    if (!issue || typeof issue !== "object" || typeof issue.number !== "number") continue;
    const labelSet = new Set();
    for (const l of Array.isArray(issue.labels) ? issue.labels : []) {
      const labelName = typeof l === "string" ? l : typeof l?.name === "string" ? l.name : "";
      const norm = labelName.trim().toLowerCase();
      if (norm) labelSet.add(norm);
    }
    const base = {
      number: issue.number,
      title: String(issue.title ?? ""),
      createdAt: typeof issue.createdAt === "string" && issue.createdAt ? issue.createdAt : null,
      updatedAt: typeof issue.updatedAt === "string" && issue.updatedAt ? issue.updatedAt : null,
      url: typeof issue.url === "string" && issue.url ? issue.url : null,
      body: typeof issue.body === "string" ? issue.body : "",
      comments: normalizeComments(issue.comments),
    };
    if (labelSet.has("idea")) {
      const priority = labelSet.has("high priority") ? "high" : labelSet.has("low priority") ? "low" : "normal";
      project.ideas.push({
        id: `idea:${issue.number}`,
        kind: "idea",
        ref: `#${issue.number}`,
        number: base.number,
        title: base.title,
        priority,
        createdAt: base.createdAt,
        updatedAt: base.updatedAt,
        url: base.url,
        body: base.body,
        comments: base.comments,
      });
    } else {
      project.unfinished.push({
        id: `issue:${issue.number}`,
        kind: "issue",
        ref: `#${issue.number}`,
        ...base,
      });
    }
  }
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

async function inspectProject(candidate, { ghLogin, runCmd, timeoutMs, readProject, helpers }) {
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

  const [isengardRes, prsRes, issuesRes] = await Promise.all([
    isengardInstalled
      ? readIsengardProject({ name, path, runCmd, timeoutMs, helpers })
      : Promise.resolve({ hiddenBranches: new Set(), waitingCount: 0, warnings: [], notes: [] }),
    hasGitHubOrigin
      ? readGitHubList({ path, args: GH_PR_LIST_ARGS, label: "pull requests", runCmd, timeoutMs, ghFailure: helpers.ghFailure })
      : Promise.resolve(null),
    hasGitHubOrigin
      ? readGitHubList({ path, args: GH_ISSUE_LIST_ARGS, label: "issues", runCmd, timeoutMs, ghFailure: helpers.ghFailure })
      : Promise.resolve(null),
  ]);

  project.warnings.push(...isengardRes.warnings);
  project.notes.push(...isengardRes.notes);
  if (prsRes) populatePullRequests(project, prsRes, isengardRes.hiddenBranches);
  if (issuesRes) populateIssuesAndIdeas(project, issuesRes);

  if (readProject) {
    try {
      await readProject(project, { path, ghLogin, runCmd, timeoutMs });
    } catch (e) {
      project.warnings.push(`Could not read project: ${firstLine(e?.message) || "unexpected error"}.`);
    }
  }

  project.waiting.sort(compareCreatedAtAsc);
  project.unfinished.sort(compareCreatedAtAsc);
  project.ideas.sort(compareIdeas);

  return { project, waitingCount: isengardRes.waitingCount };
}

export async function readWhatsNext({
  root,
  places = {},
  concurrency = DEFAULT_CONCURRENCY,
  timeoutMs = whatsNextTimeoutMs(),
  runCmd = runCommand,
  readProject = null,
  helpers = {},
} = {}) {
  const resolvedHelpers = resolveHelpers(helpers);
  const [candidates, ghUser] = await Promise.all([
    listGitCandidates(root),
    readSignedInGitHubUser({ runCmd, timeoutMs }),
  ]);

  const warnings = [];
  if (ghUser.warning) warnings.push(ghUser.warning);

  const inspected = await mapWithConcurrency(
    candidates,
    concurrency,
    (candidate) => inspectProject(candidate, {
      ghLogin: ghUser.login,
      runCmd,
      timeoutMs,
      readProject,
      helpers: resolvedHelpers,
    }),
  );
  const entries = inspected.filter(Boolean);
  const projects = entries.map((entry) => entry.project);
  const waitingOnMainPage = entries.reduce((sum, entry) => sum + entry.waitingCount, 0);

  return {
    scannedAt: new Date().toISOString(),
    warnings,
    waitingOnMainPage,
    places: isPlainObject(places) ? places : {},
    lessons: null,
    projects,
  };
}
