// Read-only data collection for Palantír's "What's next" view (ADR 0032).
// Zero dependencies. Never modifies any repository, never runs `git fetch`, and never writes to GitHub.

import { spawn } from "node:child_process";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, resolve, sep } from "node:path";
import { readLessons } from "./whats-next-lessons.mjs";

export const DEFAULT_CONCURRENCY = 5;
export const DEFAULT_TIMEOUT_MS = 15_000;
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
const GIT_ENV = { GIT_NO_LAZY_FETCH: "1" };
const GIT_REMOTE_URL_ARGS = ["--no-optional-locks", "remote", "get-url", "origin"];
const GIT_STATUS_ARGS = [
  "--no-optional-locks", "-c", "core.quotePath=false", "-c", "core.fsmonitor=false",
  "status", "--porcelain=v1", "-z", "-uall",
];
const GIT_UNPUSHED_ARGS = ["--no-optional-locks", "rev-list", "--count", "HEAD", "--not", "--remotes"];
const GIT_BRANCH_ARGS = ["--no-optional-locks", "branch", "--show-current"];
const GIT_SYMBOLIC_HEAD_ARGS = ["--no-optional-locks", "symbolic-ref", "-q", "HEAD"];
const GIT_VERIFY_HEAD_ARGS = ["--no-optional-locks", "rev-parse", "--verify", "--quiet", "HEAD"];
const UNCOMMITTED_PREVIEW_LIMIT = 6;
const FINISHED_TICKET_STATUSES = new Set(["done", "wontfix"]);
const WAITING_TICKET_STATUSES = new Set(["ready-for-human", "needs-info"]);
const FINISHED_SPEC_STATUSES = new Set(["planned", "done", "wontfix"]);

const isPlainObject = (x) => Boolean(x) && typeof x === "object" && !Array.isArray(x);
const isInside = (parent, child) => child.startsWith(parent + sep);
const isWithin = (parent, child) => child === parent || isInside(parent, child);

export function whatsNextTimeoutMs(env = process.env) {
  const raw = Number(env.PALANTIR_WHATS_NEXT_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_TIMEOUT_MS;
}

export function parseWhatsNext(raw) {
  if (raw === undefined || raw === false) return { enabled: false, error: null };
  if (raw === true) return { enabled: true, error: null };
  return { enabled: false, error: "Set whatsNext in palantir.config.json to true or false." };
}

export function runCommand(bin, args, { cwd, timeoutMs = whatsNextTimeoutMs(), env } = {}) {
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
    if (env !== undefined) options.env = { ...process.env, ...env };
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

function errorMessage(e) {
  return firstLine(typeof e === "string" ? e : e?.message) || "unexpected error";
}

// Matches `**Field:** x`, `Field: x` and `**Field**: x`, matching engine/src/tickets.ts.
function readMarkdownField(text, name) {
  const match = String(text ?? "").match(new RegExp(`^\\*{0,2}${name}(?::\\*{0,2}|\\*{1,2}:)[ \\t]*(.*)$`, "im"));
  return match?.[1]?.replace(/\*/g, "").trim();
}

export function parseMarkdownStatus(text) {
  return readMarkdownField(text, "Status")?.split(/\s/, 1)[0]?.toLowerCase() ?? "";
}

function parseMarkdownTitle(text, fallback) {
  return /^#[ \t]+(.+)$/m.exec(String(text ?? ""))?.[1]?.trim() || fallback;
}

function normalizeTicketId(id) {
  const trimmed = id.trim();
  const match = trimmed.match(/^(.+)\/(\d+)$/);
  return match ? `${match[1]}/${match[2].padStart(2, "0")}` : trimmed;
}

function parseBlockedBy(value, feature) {
  if (!value || /^none\b(?![\p{L}\p{M}\p{N}_.-]*\/\d)/iu.test(value)) return [];
  const seen = new Set();
  const ids = [];
  for (const [raw] of value.matchAll(/[\p{L}\p{M}\p{N}_.-]+\/\d+\b|\b\d{1,3}\b/gu)) {
    const id = normalizeTicketId(raw.includes("/") ? raw : `${feature}/${raw}`);
    if (!seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

function ticketNumber(file) {
  return /^(\d+)-.+\.md$/.exec(file)?.[1]?.padStart(2, "0");
}

export function parseUntickedSteps(text) {
  const steps = [];
  let fence = null;
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const fenceMatch = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      const rest = fenceMatch[2];
      if (!fence) {
        if (marker[0] !== "`" || !rest.includes("`")) {
          fence = { char: marker[0], len: marker.length };
          continue;
        }
      } else if (marker[0] === fence.char && marker.length >= fence.len && /^\s*$/.test(rest)) {
        fence = null;
        continue;
      }
    }
    if (fence) continue;
    const stepMatch = /^\s*[-*+]\s+\[ \]\s+(.+)$/.exec(line);
    if (stepMatch) {
      const step = stepMatch[1].trim();
      if (step) steps.push(step);
    }
  }
  return steps;
}

export function parsePorcelainV1Z(out) {
  if (typeof out !== "string" || out.length === 0) return [];
  const parts = out.split("\0");
  const files = [];
  for (let i = 0; i < parts.length; i += 1) {
    const entry = parts[i];
    if (entry.length < 4 || entry[2] !== " ") continue;
    const x = entry[0];
    const y = entry[1];
    const filePath = entry.slice(3);
    if (!filePath) continue;
    if (x === "R" || x === "C" || y === "R" || y === "C") {
      const origPath = parts[i + 1];
      if (origPath !== undefined) i += 1;
      files.push(origPath ? `${origPath} -> ${filePath}` : filePath);
    } else {
      files.push(filePath);
    }
  }
  return files;
}

function runGit(runCmd, args, { cwd, timeoutMs }) {
  return runCmd("git", args, { cwd, timeoutMs, env: GIT_ENV });
}

async function isUnbornHead(path, runCmd, timeoutMs) {
  const sym = await runGit(runCmd, GIT_SYMBOLIC_HEAD_ARGS, { cwd: path, timeoutMs });
  if (sym.code !== 0 || !sym.out.trim()) return false;
  const verify = await runGit(runCmd, GIT_VERIFY_HEAD_ARGS, { cwd: path, timeoutMs });
  return !verify.timedOut && verify.errorCode === null && verify.code === 1;
}

async function readLocalGitWork({ path, runCmd, timeoutMs }) {
  const unfinished = [];
  const warnings = [];

  const statusRes = await runGit(runCmd, GIT_STATUS_ARGS, { cwd: path, timeoutMs });
  if (statusRes.code === 0) {
    const names = parsePorcelainV1Z(statusRes.out);
    if (names.length > 0) {
      unfinished.push({
        id: "uncommitted",
        kind: "uncommitted",
        title: `${names.length} uncommitted ${names.length === 1 ? "file" : "files"}`,
        count: names.length,
        files: names.slice(0, UNCOMMITTED_PREVIEW_LIMIT),
        allFiles: names,
        createdAt: null,
      });
    }
  } else {
    warnings.push(`Could not read uncommitted files: ${originFailureReason(statusRes)}.`);
  }

  const revList = await runGit(runCmd, GIT_UNPUSHED_ARGS, { cwd: path, timeoutMs });
  if (revList.code === 0) {
    const rawCount = revList.out.trim();
    const count = /^\d+$/.test(rawCount) ? Number(rawCount) : Number.NaN;
    if (!Number.isSafeInteger(count)) {
      warnings.push("Could not count unpushed commits: git returned an unreadable count.");
    } else if (count > 0) {
      let branch = null;
      const branchRes = await runGit(runCmd, GIT_BRANCH_ARGS, { cwd: path, timeoutMs });
      if (branchRes.code === 0) {
        branch = branchRes.out.trim() || null;
      } else {
        warnings.push(`Could not read current branch name: ${originFailureReason(branchRes)}.`);
      }
      unfinished.push({
        id: "unpushed",
        kind: "unpushed",
        title: branch
          ? `${count} unpushed ${count === 1 ? "commit" : "commits"} on ${branch}`
          : `${count} unpushed ${count === 1 ? "commit" : "commits"}`,
        count,
        branch,
        createdAt: null,
      });
    }
  } else {
    const unborn = !revList.timedOut && revList.errorCode === null && await isUnbornHead(path, runCmd, timeoutMs);
    if (!unborn) {
      warnings.push(`Could not count unpushed commits: ${originFailureReason(revList)}.`);
    }
  }

  return { unfinished, warnings };
}

async function resolveInside(root, target) {
  try {
    const real = await realpath(target);
    return isInside(root, real) ? real : null;
  } catch {
    return null;
  }
}

async function readLocalTicketsAndSpecs({ path, ticketsDirOf }) {
  const resolveDir = typeof ticketsDirOf === "function" ? ticketsDirOf : async () => ({ dir: ".scratch" });
  const found = await resolveDir(path);
  if (found?.error) {
    return { waiting: [], unfinished: [], warnings: [ensureSentence(found.error)] };
  }
  const ticketsDir = found?.dir || ".scratch";

  let realProject;
  try {
    realProject = await realpath(path);
  } catch (e) {
    return { waiting: [], unfinished: [], warnings: [`Could not read ${ticketsDir}: ${ensureSentence(errorMessage(e))}`] };
  }

  let realRoot;
  try {
    realRoot = await realpath(resolve(realProject, ticketsDir));
  } catch (e) {
    if (e?.code === "ENOENT" || e?.code === "ENOTDIR") {
      return { waiting: [], unfinished: [], warnings: [] };
    }
    return { waiting: [], unfinished: [], warnings: [`Could not read ${ticketsDir}: ${ensureSentence(errorMessage(e))}`] };
  }

  if (
    !isInside(realProject, realRoot)
    || isWithin(join(realProject, ".git"), realRoot)
    || isWithin(join(realProject, ".isengard"), realRoot)
  ) {
    return { waiting: [], unfinished: [], warnings: [`${ticketsDir}/ is not a folder inside the project.`] };
  }

  try {
    if (!(await stat(realRoot)).isDirectory()) return { waiting: [], unfinished: [], warnings: [] };
  } catch {
    return { waiting: [], unfinished: [], warnings: [] };
  }

  let featureNames;
  try {
    featureNames = (await readdir(realRoot)).sort((a, b) => a.localeCompare(b));
  } catch (e) {
    return { waiting: [], unfinished: [], warnings: [`Could not read ${ticketsDir}: ${ensureSentence(errorMessage(e))}`] };
  }

  const parsedTickets = [];
  const parsedSpecs = [];
  const statusById = new Map();
  const warnings = [];

  for (const feature of featureNames) {
    const realFeature = await resolveInside(realRoot, join(realRoot, feature));
    if (!realFeature) continue;
    let featureStat;
    try { featureStat = await stat(realFeature); } catch { continue; }
    if (!featureStat.isDirectory()) continue;

    let featureTicketCount = 0;
    let issuesReadFailed = false;
    const realIssues = await resolveInside(realRoot, join(realFeature, "issues"));
    if (realIssues) {
      let isIssuesDir = false;
      try { isIssuesDir = (await stat(realIssues)).isDirectory(); } catch {}
      if (isIssuesDir) {
        let issueFiles;
        try {
          issueFiles = (await readdir(realIssues)).sort();
        } catch (e) {
          warnings.push(`Could not read ${ticketsDir}/${feature}/issues: ${ensureSentence(errorMessage(e))}`);
          issuesReadFailed = true;
          issueFiles = [];
        }
        for (const file of issueFiles) {
          const number = ticketNumber(file);
          if (number === undefined) continue;
          const realFile = await resolveInside(realRoot, join(realIssues, file));
          if (!realFile) continue;
          let fileStat;
          try { fileStat = await stat(realFile); } catch { continue; }
          if (!fileStat.isFile()) continue;
          featureTicketCount += 1;
          let body;
          try {
            body = await readFile(realFile, "utf8");
          } catch (e) {
            warnings.push(`Could not read ${ticketsDir}/${feature}/issues/${file}: ${ensureSentence(errorMessage(e))}`);
            continue;
          }
          const name = file.replace(/\.md$/, "");
          const id = `${feature}/${number}`;
          const status = parseMarkdownStatus(body);
          statusById.set(id, status);
          parsedTickets.push({
            feature,
            number,
            id,
            title: parseMarkdownTitle(body, name),
            status,
            blockedBy: parseBlockedBy(readMarkdownField(body, "Blocked by"), feature),
            steps: parseUntickedSteps(body),
            body,
          });
        }
      }
    }

    if (!issuesReadFailed && featureTicketCount === 0) {
      const realSpec = await resolveInside(realRoot, join(realFeature, "spec.md"));
      if (realSpec) {
        let specStat;
        try { specStat = await stat(realSpec); } catch { specStat = null; }
        if (specStat?.isFile()) {
          try {
            const body = await readFile(realSpec, "utf8");
            const status = parseMarkdownStatus(body);
            if (!FINISHED_SPEC_STATUSES.has(status)) {
              parsedSpecs.push({
                id: `spec:${feature}`,
                kind: "spec",
                ref: `${feature}/spec`,
                title: parseMarkdownTitle(body, feature),
                status,
                body,
                createdAt: null,
              });
            }
          } catch (e) {
            warnings.push(`Could not read ${ticketsDir}/${feature}/spec.md: ${ensureSentence(errorMessage(e))}`);
          }
        }
      }
    }
  }

  parsedTickets.sort((a, b) => a.feature.localeCompare(b.feature) || Number(a.number) - Number(b.number));

  const waiting = [];
  const unfinished = [];
  for (const t of parsedTickets) {
    if (FINISHED_TICKET_STATUSES.has(t.status)) continue;
    const unfinishedBlockers = t.blockedBy.filter((bid) => statusById.get(bid) !== "done");
    if (WAITING_TICKET_STATUSES.has(t.status) && unfinishedBlockers.length === 0) {
      waiting.push({
        id: `ticket:${t.id}`,
        kind: "ticket",
        ref: t.id,
        title: t.title,
        status: t.status,
        steps: t.steps,
        body: t.body,
        createdAt: null,
      });
    } else {
      unfinished.push({
        id: `ticket:${t.id}`,
        kind: "ticket",
        ref: t.id,
        title: t.title,
        status: t.status,
        blockedBy: unfinishedBlockers,
        body: t.body,
        createdAt: null,
      });
    }
  }

  unfinished.push(...parsedSpecs);
  return { waiting, unfinished, warnings };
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
  try {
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
    return { branches, warning: null };
  } catch (e) {
    return {
      branches: new Set(),
      warning: `Could not read Isengard run records: ${ensureSentence(errorMessage(e))}`,
    };
  }
}

function isNormalIsengardRefusal(text) {
  return /no feature branch is checked out/i.test(text);
}

async function readIsengardProject({ name, path, runCmd, timeoutMs, helpers }) {
  const { installedVersion, versionAtLeast, TICKETS_NEEDS, readRecords, buildTickets, waitingOf } = helpers;
  const version = await installedVersion(name);
  if (!versionAtLeast(version, TICKETS_NEEDS)) {
    const fallback = await fallbackBranchesFromRecords(path, { readRecords, buildTickets });
    const fallbackWarnings = fallback.warning ? [fallback.warning] : [];
    if (version) {
      return {
        hiddenBranches: fallback.branches,
        waitingCount: 0,
        warnings: fallbackWarnings,
        notes: [`Isengard tickets were not counted: Isengard ${version} is too old (needs ${TICKETS_NEEDS}).`],
      };
    }
    return {
      hiddenBranches: fallback.branches,
      waitingCount: 0,
      warnings: [
        `Isengard tickets were not counted: could not determine installed Isengard version (needs ${TICKETS_NEEDS}).`,
        ...fallbackWarnings,
      ],
      notes: [],
    };
  }

  const bin = join(path, "node_modules", ".bin", "isengard");
  const r = await runCmd(bin, ["tickets", "--json"], { cwd: path, timeoutMs });
  if (r.timedOut) {
    const fallback = await fallbackBranchesFromRecords(path, { readRecords, buildTickets });
    const fallbackWarnings = fallback.warning ? [fallback.warning] : [];
    return {
      hiddenBranches: fallback.branches,
      waitingCount: 0,
      warnings: ["Isengard tickets were not counted: isengard tickets timed out.", ...fallbackWarnings],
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
    const fallback = await fallbackBranchesFromRecords(path, { readRecords, buildTickets });
    const fallbackWarnings = fallback.warning ? [fallback.warning] : [];
    if (r.code === 0) {
      return {
        hiddenBranches: fallback.branches,
        waitingCount: 0,
        warnings: ["Isengard tickets were not counted: isengard tickets returned unreadable output.", ...fallbackWarnings],
        notes: [],
      };
    }
    const rawText = `${r.err}\n${r.out}`.trim();
    const detail = firstLine(r.err || r.out, 300);
    const status = r.signal ? `killed by ${r.signal}` : `exit ${r.code}`;
    const reason = ensureSentence(detail || status);
    if (isNormalIsengardRefusal(rawText)) {
      return {
        hiddenBranches: fallback.branches,
        waitingCount: 0,
        warnings: fallbackWarnings,
        notes: [`Isengard tickets were not counted: ${reason}`],
      };
    }
    return {
      hiddenBranches: fallback.branches,
      waitingCount: 0,
      warnings: [`Isengard tickets were not counted: ${reason}`, ...fallbackWarnings],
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

async function readGitHubList({ path, repo, args, label, runCmd, timeoutMs, ideasFailure }) {
  const r = await runCmd("gh", [...args, "--repo", repo], { cwd: path, timeoutMs });
  if (r.timedOut) {
    return { items: null, warning: `Could not read ${label}: gh timed out.` };
  }
  if (r.code !== 0) {
    const normalized = !r.err && !r.out && r.signal ? { ...r, err: `killed by ${r.signal}` } : r;
    return { items: null, warning: `Could not read ${label}: ${ensureSentence(ideasFailure(normalized))}` };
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

  let project = null;
  let waitingCount = 0;
  try {
    const remote = await runGit(runCmd, GIT_REMOTE_URL_ARGS, { cwd: path, timeoutMs });
    let hasGitHubOrigin = false;
    let githubRepo = null;
    const warnings = [];

    if (remote.code === 0) {
      const parsed = parseGitHubOrigin(remote.out);
      if (parsed) {
        hasGitHubOrigin = true;
        githubRepo = `${parsed.owner}/${parsed.repo}`;
      }
      const ownedByUser = Boolean(parsed && ghLogin && parsed.owner.toLowerCase() === ghLogin.toLowerCase());
      if (!isengardInstalled && !ownedByUser) return null;
    } else {
      const noOrigin = !remote.timedOut && remote.errorCode === null
        && (remote.code === 2 || /No such remote 'origin'/i.test(`${remote.err}\n${remote.out}`));
      if (!isengardInstalled) return null;
      if (!noOrigin) warnings.push(`Could not read origin remote: ${originFailureReason(remote)}.`);
    }

    project = emptyProject({ name, isengardInstalled, hasGitHubOrigin, warnings });

    const [isengardRes, prsRes, issuesRes, localGitRes, localTicketsRes] = await Promise.all([
      isengardInstalled
        ? readIsengardProject({ name, path, runCmd, timeoutMs, helpers }).catch((e) => ({
          hiddenBranches: new Set(),
          waitingCount: 0,
          warnings: [`Isengard tickets were not counted: ${ensureSentence(errorMessage(e))}`],
          notes: [],
        }))
        : Promise.resolve({ hiddenBranches: new Set(), waitingCount: 0, warnings: [], notes: [] }),
      githubRepo
        ? readGitHubList({
          path,
          repo: githubRepo,
          args: GH_PR_LIST_ARGS,
          label: "pull requests",
          runCmd,
          timeoutMs,
          ideasFailure: helpers.ideasFailure,
        }).catch((e) => ({
          items: null,
          warning: `Could not read pull requests: ${ensureSentence(errorMessage(e))}`,
        }))
        : Promise.resolve(null),
      githubRepo
        ? readGitHubList({
          path,
          repo: githubRepo,
          args: GH_ISSUE_LIST_ARGS,
          label: "issues",
          runCmd,
          timeoutMs,
          ideasFailure: helpers.ideasFailure,
        }).catch((e) => ({
          items: null,
          warning: `Could not read issues: ${ensureSentence(errorMessage(e))}`,
        }))
        : Promise.resolve(null),
      readLocalGitWork({ path, runCmd, timeoutMs }).catch((e) => ({
        unfinished: [],
        warnings: [`Could not read local Git work: ${ensureSentence(errorMessage(e))}`],
      })),
      !isengardInstalled
        ? readLocalTicketsAndSpecs({ path, ticketsDirOf: helpers.ticketsDirOf }).catch((e) => ({
          waiting: [],
          unfinished: [],
          warnings: [`Could not read local tickets: ${ensureSentence(errorMessage(e))}`],
        }))
        : Promise.resolve({ waiting: [], unfinished: [], warnings: [] }),
    ]);

    waitingCount = isengardRes.waitingCount;
    project.warnings.push(...isengardRes.warnings);
    project.notes.push(...isengardRes.notes);
    if (prsRes) populatePullRequests(project, prsRes, isengardRes.hiddenBranches);
    if (issuesRes) populateIssuesAndIdeas(project, issuesRes);
    project.warnings.push(...localGitRes.warnings, ...localTicketsRes.warnings);
    project.waiting.push(...localTicketsRes.waiting);
    project.unfinished.push(...localGitRes.unfinished, ...localTicketsRes.unfinished);

    if (readProject) {
      try {
        await readProject(project, { path, ghLogin, runCmd, timeoutMs });
      } catch (e) {
        project.warnings.push(`Could not read project: ${ensureSentence(errorMessage(e))}`);
      }
    }

    project.waiting.sort(compareCreatedAtAsc);
    project.unfinished.sort(compareCreatedAtAsc);
    project.ideas.sort(compareIdeas);

    return { project, waitingCount };
  } catch (e) {
    const msg = `Could not read project: ${ensureSentence(errorMessage(e))}`;
    if (project) {
      project.warnings.push(msg);
      return { project, waitingCount };
    }
    return {
      project: emptyProject({ name, isengardInstalled, hasGitHubOrigin: false, warnings: [msg] }),
      waitingCount: 0,
    };
  }
}

export async function readWhatsNext({
  root,
  places = {},
  sessionLessons,
  concurrency = DEFAULT_CONCURRENCY,
  timeoutMs = whatsNextTimeoutMs(),
  runCmd = runCommand,
  readProject = null,
  helpers,
} = {}) {
  if (!isPlainObject(helpers)) {
    throw new TypeError("readWhatsNext requires helpers");
  }
  const [candidates, ghUser, lessons] = await Promise.all([
    listGitCandidates(root),
    readSignedInGitHubUser({ runCmd, timeoutMs }),
    readLessons(sessionLessons, helpers),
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
      helpers,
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
    lessons,
    projects,
  };
}
