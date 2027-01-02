// Palantír: viewer for Sandcastle runs across a folder of projects. The only things it does to a project, answering a Question and starting, stopping or retrying work, are calls to the project's own Isengard (ADR 0003).
// Run: node server.mjs   (then open http://localhost:4321, ?variant=A|B|C, &demo=1 for fake live runs)
// Zero dependencies. Writes nothing itself apart from the console logs of the runs it starts; only reads .sandcastle/logs and .sandcastle/worktrees.

import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { mkdir, mkdtemp, open, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { isIP } from "node:net";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, isAbsolute, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseWhatsNext, readWhatsNext } from "./whats-next.mjs";

// Optional local settings, gitignored: see palantir.config.example.json.
const CONFIG_PATH = process.env.PALANTIR_CONFIG ?? fileURLToPath(new URL("./palantir.config.json", import.meta.url));
const isPlainObject = (x) => Boolean(x) && typeof x === "object" && !Array.isArray(x);
async function loadConfig() {
  try {
    const config = JSON.parse(await readFile(CONFIG_PATH, "utf8"));
    if (isPlainObject(config)) return { config, error: null };
  } catch (e) {
    if (e.code === "ENOENT") return { config: {}, error: null };
  }
  return { config: {}, error: "To set allowedAddresses, make sure palantir.config.json is readable and contains a valid JSON object." };
}
const expandHome = (p) => p.replace(/^~(?=$|[\\/])/, homedir());

const { config: START_CONFIG } = await loadConfig();
const ROOT = expandHome(process.env.PROJECTS_DIR ?? START_CONFIG.projectsDir ?? join(homedir(), "projects"));
// Isengard's home holds the developer's private lessons and setup issues. Palantír only reads it.
const isengardHome = () => expandHome(process.env.ISENGARD_HOME || join(homedir(), ".isengard"));
const PORT = Number(process.env.PORT ?? 4321);
const LIVE_WINDOW_MS = 90_000; // no end marker + log touched within this → "running"
const MAX_RUNS_PER_PROJECT = 12;
const MAX_ACTIVITY_BYTES = 2 * 1024 * 1024;
const TERMINAL_WAIT_MS = Number(process.env.PALANTIR_TERMINAL_WAIT_MS ?? 500);

function parseTerminalConfig(raw) {
  if (raw === undefined || raw === null) return { status: "unset", error: null };
  if (!Array.isArray(raw) || raw.length === 0 || !raw.every((x) => typeof x === "string") || !raw[0].trim()) {
    return { status: "invalid", error: "terminal in palantir.config.json must be a list of strings starting with a program name" };
  }
  const [cmd, ...args] = raw;
  if (raw.some((a) => a.includes("{log}"))) {
    return {
      status: "invalid",
      error: 'terminal in palantir.config.json still uses {log}. Replace the tail part and {log} with "{command}" as its own entry.',
    };
  }
  if (cmd.includes("{command}") || args.some((a) => a.includes("{command}") && a !== "{command}")) {
    return {
      status: "invalid",
      error: 'terminal in palantir.config.json must put "{command}" as its own entry in the arguments, not inside another text or as the program name.',
    };
  }
  if (args.filter((a) => a === "{command}").length !== 1) {
    return {
      status: "invalid",
      error: 'terminal in palantir.config.json must include "{command}" once as its own entry in its arguments.',
    };
  }
  return { status: "ok", error: null, cmd, args };
}

const PHASES = [
  "Copying to worktree",
  "Setting up sandbox",
  "Expanding shell expressions",
  "Agent started",
  "Agent stopped",
  "Capturing session",
  "Collecting commits",
];

const roleOf = (agent) => (agent ?? "agent").toLowerCase().split(/[-:_/ ]/)[0] || "agent";

const oneLine = (text, max) => text.slice(0, max).replace(/\s+/g, " ").trim();

// A run's summary for /state. parseActivity decides what each line of the log is, so both show a multi-line command the same way.
function parseRun(text) {
  const { entries, startedAt } = parseActivity(text);
  const run = {
    startedAt,
    agent: null, sandbox: null, branch: null, maxIter: null,
    iteration: 0, phase: "starting", ended: null, error: null,
    toolCalls: 0, contextWindow: null, provider: null, conversation: null, switchedFrom: null, actions: [],
  };
  let agentTalking = false;
  for (const { kind, tool, text } of entries) {
    if (kind === "tool") {
      run.toolCalls++;
      run.actions.push({ kind, tool, text: oneLine(text, 140) });
      continue;
    }
    if (kind === "message") {
      for (const line of text.split("\n")) {
        if (!line.trim()) continue;
        if (/<promise>COMPLETE<\/promise>/.test(line)) run.actions.push({ kind: "phase", text: "signalled COMPLETE" });
        else run.actions.push({ kind: "text", text: line.trim().slice(0, 200) });
      }
      continue;
    }
    if (kind === "error") {
      // Sandcastle's own failure markers count anywhere; a bare "error" line only outside agent chatter.
      if (/^(Agent invocation failed|Git sync failed|Run failed)/.test(text) || (!agentTalking && /^error\b/i.test(text))) {
        run.ended = "failed"; run.error = text; run.phase = "failed";
      } else if (agentTalking) run.actions.push({ kind: "text", text: text.slice(0, 200) });
      continue;
    }
    let m;
    if ((m = text.match(/^\s+Agent: (.+)/))) { run.agent = m[1]; continue; }
    if ((m = text.match(/^\s+Sandbox: (.+)/))) { run.sandbox = m[1]; continue; }
    if ((m = text.match(/^\s+Branch: (.+)/))) { run.branch = m[1]; continue; }
    if ((m = text.match(/^\s+Max iterations: (\d+)/))) { run.maxIter = +m[1]; continue; }
    if ((m = text.match(/^Context window: (.+)/))) { run.contextWindow = m[1]; continue; }
    if ((m = text.match(/^Iteration (\d+)\/(\d+)/))) {
      run.iteration = +m[1]; run.maxIter = +m[2]; run.phase = "preparing";
    } else if (/^Run complete/.test(text)) {
      run.ended = "done"; run.phase = "done";
    } else {
      const phase = PHASES.find((p) => text.startsWith(p));
      if (!phase) continue;
      if (phase === "Agent started") { agentTalking = true; run.phase = "working"; }
      else if (phase === "Agent stopped") { agentTalking = false; run.phase = "wrapping up"; }
      else if (!/done/.test(text)) run.phase = phase.toLowerCase();
    }
    run.actions.push({ kind: "phase", text });
  }
  run.actions = run.actions.slice(-8);
  return run;
}

// /state reads every log on each poll, so a log is parsed again only when its file changes. Kept as JSON: callers change the
// run they get, and its short texts must not keep the whole log in memory.
const runCache = new Map(); // path -> { mtimeMs, size, json }
async function readRun(path) {
  try {
    const st = await stat(path);
    if (!st.isFile()) return null;
    let hit = runCache.get(path);
    if (!hit || hit.mtimeMs !== st.mtimeMs || hit.size !== st.size) {
      hit = { mtimeMs: st.mtimeMs, size: st.size, json: JSON.stringify(parseRun(await readFile(path, "utf8"))) };
      runCache.set(path, hit);
    }
    return { run: JSON.parse(hit.json), mtime: st.mtime };
  } catch { runCache.delete(path); return null; } // unreadable, or deleted since it was listed
}

// ---------- Isengard's records (.isengard/runs.jsonl), re-read only when the file changes ----------
const recordCache = new Map(); // path -> { mtimeMs, size, records }
const tokenFigures = (t) => {
  const { input = null, output = null, cacheRead = null, cacheWrite = null } = t ?? {};
  const parts = [input, output, cacheRead, cacheWrite];
  return { input, output, cacheRead, cacheWrite, total: parts.every((n) => typeof n === "number") ? parts.reduce((a, b) => a + b, 0) : null };
};

async function readRecords(path) {
  let st;
  try { st = await stat(path); } catch { return []; }
  const hit = recordCache.get(path);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.records;
  const records = [];
  for (const line of (await readFile(path, "utf8")).split("\n")) {
    try { const r = JSON.parse(line); if (r && typeof r === "object") records.push(r); } catch {}
  }
  recordCache.set(path, { mtimeMs: st.mtimeMs, size: st.size, records });
  return records;
}

// A retro as /state shows it: version 1 and 2 records have none.
const retroOf = (r) => {
  const x = r.retro;
  if (!x || typeof x !== "object") return null;
  return {
    outcome: x.outcome ?? null, reason: x.reason ?? null, tokens: tokenFigures(x.tokens),
    commits: Array.isArray(x.commits) ? x.commits : [],
    findings: (Array.isArray(x.findings) ? x.findings : []).map((f) => ({ kind: f?.kind ?? null, summary: f?.summary ?? "" })),
  };
};
// Why a run or ticket failed: records before schema version 8 have none.
const failureOf = (r) => {
  const f = r?.failure;
  if (!f || typeof f !== "object" || typeof f.kind !== "string") return null;
  return {
    kind: f.kind,
    message: typeof f.message === "string" ? f.message : "",
    limit: typeof f.limit === "string" ? f.limit : null,
    resetsAt: typeof f.resetsAt === "string" ? f.resetsAt : null,
  };
};
// What a fix's ticket record tells the page, from schema 10: never the developer's note, which stays in the local records.
const fixOf = (r) => {
  const x = r?.fix;
  if (!x || typeof x !== "object") return null;
  return {
    comments: Array.isArray(x.comments) ? x.comments.length : 0,
    summaryComment: typeof x.summaryComment === "string" ? x.summaryComment : null,
    failedRef: typeof x.failedRef === "string" ? x.failedRef : null,
    warnings: Array.isArray(x.warnings) ? x.warnings.filter((w) => typeof w === "string") : [],
  };
};
// The low limit that paused a ticket before a later role started: records before schema version 8 have none.
const lowLimitOf = (r) => {
  const l = r?.lowLimit;
  if (!l || typeof l !== "object" || typeof l.limit !== "string") return null;
  return {
    limit: l.limit,
    remaining: typeof l.remaining === "number" ? l.remaining : null,
    remainingPercent: typeof l.remainingPercent === "number" ? l.remainingPercent : null,
    minQuotaPercent: typeof l.minQuotaPercent === "number" ? l.minQuotaPercent : null,
    resetsAt: typeof l.resetsAt === "string" ? l.resetsAt : null,
    reason: typeof l.reason === "string" ? l.reason : "",
  };
};
// Where a paused ticket continues from: records before schema version 8 have none.
const pauseOf = (r) => {
  const p = r?.pause;
  if (!p || typeof p !== "object" || typeof p.role !== "string") return null;
  return {
    role: p.role,
    provider: typeof p.provider === "string" ? p.provider : null,
    question: typeof p.question === "number" ? p.question : null,
  };
};
// The project check's outcome, never its attempts or command output: records before schema version 9 have none.
// A ticket record's `merge` object holds merge-check output too and is intentionally never forwarded to the page.
const CHECK_OUTCOMES = new Set(["passed", "fixed", "failed"]);
const checkOf = (r) => (CHECK_OUTCOMES.has(r?.check?.outcome) ? r.check.outcome : null);
// The reviewer's verdict and reason as the pull request's first line has them: records before schema version 11 have none, and an
// unknown verdict is no verdict.
const REVIEW_VERDICTS = new Set(["ready", "look-first", "none"]);
const reviewOf = (x) => (x && typeof x === "object" && REVIEW_VERDICTS.has(x.verdict)
  ? { verdict: x.verdict, reason: typeof x.reason === "string" && x.reason !== "" ? x.reason : null } : null);
// The usual model and why Antigravity ran the role on another one: null on runs that did not switch and on older records.
const switchedFromOf = (r) => {
  const s = r?.switchedFrom;
  return s && typeof s === "object" && typeof s.model === "string" && s.model !== "" && typeof s.reason === "string" ? { model: s.model, reason: s.reason } : null;
};
const providerOf = (r) => (typeof r?.provider === "string" && r.provider !== "" ? r.provider : null);
const conversationOf = (r) => (typeof r?.agentSession === "string" && r.agentSession !== "" ? r.agentSession : null);

// A Question is open from its `asked` ticket record until an `answer` record names the same ticket and number.
async function openQuestions(projectPath, records) {
  const answered = new Set(records.filter((r) => r.kind === "answer").map((r) => `${r.ticket}#${r.question}`));
  const open = [];
  for (const r of records) {
    if (r.kind !== "ticket" || r.outcome !== "asked" || !r.question || typeof r.ticket !== "string") continue;
    const q = r.question;
    if (answered.has(`${r.ticket}#${q.number}`)) continue;
    let title = null;
    if (typeof r.ticketPath === "string" && !r.ticketPath.startsWith("/") && !r.ticketPath.includes("..")) {
      try { title = (await readFile(join(projectPath, r.ticketPath), "utf8")).match(/^#\s+(.+)$/m)?.[1].trim() ?? null; } catch {}
    }
    open.push({
      ticket: r.ticket, title: title ?? r.ticket, role: q.role ?? null, number: q.number ?? null, text: q.text ?? "",
      branch: r.branch ?? null, ticketPath: r.ticketPath ?? null, askedAt: r.endedAt ?? null,
    });
  }
  return open.sort((a, b) => (a.askedAt ?? "").localeCompare(b.askedAt ?? ""));
}

// Answers no run has picked up yet, by ticket: an `answer` record with no `run` record for that ticket after it.
function waitingAnswers(records) {
  const waiting = new Map();
  for (const r of records) {
    if (typeof r.ticket !== "string") continue;
    if (r.kind === "answer") waiting.set(r.ticket, { number: r.question ?? null, answeredAt: r.answeredAt ?? null, resumed: r.resumed === true });
    else if (r.kind === "run") waiting.delete(r.ticket);
  }
  return waiting;
}

// A plan's runs and outcome are recorded under `<feature>/plan`, the same id form as a ticket's.
const isPlanId = (id) => typeof id === "string" && /^[^/]+\/plan$/.test(id);
const runNameOf = (r) => `${r.role}-${String(r.ticket).replace("/", "-")}`.toLowerCase();
const runOutcomeStatus = { committed: "done", "no-commits": "done", failed: "failed", asked: "asked" };

// The outcome a ticket stands at after one more record, as Isengard's own list derives it: an unsuccessful fix leaves the ticket as it
// was, and one that carried on after its own Question leaves it as it was before the fix that asked.
const standAt = (t, r) => {
  const fix = r.fix && typeof r.fix === "object" ? r.fix : null;
  if (r.outcome === "asked" && fix && fix.resumed !== true) t.beforeAsked = t.standing;
  if (r.outcome !== "not-fixed") t.standing = r.outcome ?? null;
  else if (fix?.resumed === true) t.standing = t.beforeAsked ?? null;
};
function buildTickets(records) {
  const byTicket = new Map();
  const entry = (r) => {
    if (!byTicket.has(r.ticket)) byTicket.set(r.ticket, { id: r.ticket, plan: isPlanId(r.ticket), ticketPath: r.ticketPath ?? null, branch: null, outcome: null, standing: null, reason: null, failure: null, lowLimit: null, pause: null, check: null, review: null, fix: null, startedBy: null, pullRequest: null, attempts: 0, runs: [], lastEnd: "" });
    return byTicket.get(r.ticket);
  };
  for (const r of records) {
    if (typeof r.ticket !== "string" || r.kind === "answer" || r.kind === "retry") continue;
    const t = entry(r);
    if ((r.endedAt ?? "") > t.lastEnd) t.lastEnd = r.endedAt;
    t.branch ??= r.branch ?? null;
    if (r.kind === "ticket") {
      t.attempts++;
      if (r.review !== undefined && (r.endedAt ?? "") >= (t.reviewAt ?? "")) { t.review = reviewOf(r.review); t.reviewAt = r.endedAt ?? ""; }
      if (r.outcome === "fixed" && (r.endedAt ?? "") > (t.fixedAt ?? "")) t.fixedAt = r.endedAt ?? "";
      if (!t.outcomeAt || (r.endedAt ?? "") >= t.outcomeAt) { t.outcome = r.outcome ?? null; standAt(t, r); t.reason = r.reason ?? null; t.failure = failureOf(r); t.lowLimit = lowLimitOf(r); t.pause = pauseOf(r); t.check = checkOf(r); t.fix = fixOf(r); t.outcomeSession = r.session ?? null; t.startedBy = r.startedBy ?? null; t.pullRequest = r.pullRequest ?? t.pullRequest; t.outcomeAt = r.endedAt ?? ""; }
      continue;
    }
    const v1 = r.kind !== "run";
    if (v1) {
      // Version 1 wrote one line per role, all at once when the attempt ended. A role that starts
      // exactly when the previous one ended belongs to the same attempt.
      if (r.startedAt !== t.lastV1End) t.attempts++;
      t.lastV1End = r.endedAt;
      // A version 1 line's outcome is its ticket's, so it stands in until a ticket record says otherwise.
      if (!t.outcomeAt) t.outcome = r.outcome ?? t.outcome;
      if (r.pullRequest && !t.outcomeAt) t.pullRequest = r.pullRequest;
    }
    const started = Date.parse(r.startedAt), ended = Date.parse(r.endedAt);
    t.runs.push({
      role: r.role ?? "agent", provider: v1 ? null : providerOf(r), model: r.model ?? null, switchedFrom: v1 ? null : switchedFromOf(r), outcome: r.outcome ?? null, failure: v1 ? null : failureOf(r), session: r.session ?? null,
      start: v1 ? null : r.start ?? null, startReason: r.startReason ?? null, question: r.question ?? null,
      roleHash: v1 ? null : r.roleHash ?? null,
      conversation: v1 ? null : conversationOf(r),
      schemaVersion: r.schemaVersion ?? 1, startedAt: r.startedAt ?? null, endedAt: r.endedAt ?? null,
      durationMs: Number.isFinite(started) && Number.isFinite(ended) ? ended - started : null,
      tokens: tokenFigures(v1 ? null : r.tokens),
      retro: v1 ? null : retroOf(r),
    });
  }
  return [...byTicket.values()].sort((a, b) => b.lastEnd.localeCompare(a.lastEnd)).map(({ lastEnd, outcomeAt, outcomeSession, lastV1End, beforeAsked, reviewAt, fixedAt, ...t }) => {
    // A fix that pushed after the review changed the code the review describes.
    if (t.review) t.review = { ...t.review, beforeFix: (fixedAt ?? "") > (reviewAt ?? "") };
    t.runs.sort((a, b) => (a.startedAt ?? "").localeCompare(b.startedAt ?? ""));
    // A failed merge or fix records `not-merged` or `not-fixed` on its ticket record and the failure on its own run record.
    if ((t.outcome === "failed" || t.outcome === "not-merged" || t.outcome === "not-fixed") && !t.failure && outcomeSession) {
      const failedRun = [...t.runs].reverse().find((r) => r.session === outcomeSession && r.outcome === "failed" && r.failure);
      if (failedRun) t.failure = failedRun.failure;
    }
    const known = t.runs.filter((r) => r.tokens.total !== null);
    const sum = (k) => (known.length ? known.reduce((n, r) => n + (r.tokens[k] ?? 0), 0) : null);
    t.tokens = { total: sum("total"), output: sum("output"), input: sum("input"), cacheRead: sum("cacheRead"), cacheWrite: sum("cacheWrite") };
    const retros = t.runs.filter((r) => r.retro && r.retro.tokens.total !== null);
    const rsum = (k) => (retros.length ? retros.reduce((n, r) => n + (r.retro.tokens[k] ?? 0), 0) : null);
    t.retroTokens = { total: rsum("total"), output: rsum("output"), input: rsum("input"), cacheRead: rsum("cacheRead"), cacheWrite: rsum("cacheWrite") };
    return t;
  });
}

// Strip a leading ticket number such as "03: Watch keeps…" -> "Watch keeps…".
const stripTicketNumber = (t) => {
  if (typeof t !== "string") return null;
  const s = t.trim().replace(/^\d+(?:\s*:\s*|\s*[-–—.]\s+)/, "").trim();
  return s || null;
};

// First heading of a ticket file under the project, with any leading ticket number removed; null when missing or unsafe.
async function readTicketTitle(projectPath, ticketPath) {
  if (typeof ticketPath !== "string" || !ticketPath || ticketPath.includes("\0") || isAbsolute(ticketPath) || ticketPath.split(/[\\/]/).includes("..")) return null;
  try {
    const text = await readFile(join(projectPath, ticketPath), "utf8");
    return stripTicketNumber(text.match(/^#[ \t]+(.+)$/m)?.[1]);
  } catch {
    return null;
  }
}

// Same rule as Isengard's pull request titles: first match in the feature name, ignoring case, in capitals.
// A missing, invalid or empty-matching pattern gives null and never fails the scan.
function compileTicketKey(pattern) {
  if (typeof pattern !== "string" || pattern === "") return null;
  try {
    const re = new RegExp(pattern, "i");
    return re.test("") ? null : re;
  } catch {
    return null;
  }
}
const ticketKeyOf = (re, ticket) => {
  if (!re || typeof ticket !== "string" || !ticket) return null;
  return re.exec(ticket.split("/")[0])?.[0]?.toUpperCase() ?? null;
};

const runLogSuffix = (role, ticket) => `${role}-${String(ticket).replace("/", "-")}.log`.toLowerCase();
const matchesRunLog = (file, suffix) => { const f = file.toLowerCase(); return f === suffix || f.endsWith(`-${suffix}`); };
async function findSessionLog(logDir, current) {
  if (!current?.role || !current?.ticket) return null;
  const suffix = runLogSuffix(current.role, current.ticket);
  let newest = null, newestAt = -1;
  for (const f of (await safeReaddir(logDir)).filter((f) => matchesRunLog(f, suffix))) {
    try { const at = (await stat(join(logDir, f))).mtimeMs; if (at > newestAt) { newest = f; newestAt = at; } } catch {}
  }
  return newest;
}

// A log's run takes role, outcome and duration from its record, when one was written for that attempt.
function applyRecord(run, records) {
  const name = (run.agent ?? "").toLowerCase();
  const file = (run.file ?? "").toLowerCase();
  // Isengard's runs log no "Agent:" line: their run name is only the end of the log's file name,
  // which Sandcastle writes as sandcastle-<branch>-<run name>.log.
  const matches = (r) => { const n = runNameOf(r); return n === name || file === `${n}.log` || file.endsWith(`-${n}.log`); };
  const started = Date.parse(run.startedAt);
  // Version 1 lines have no kind but are run records too; their tokens are unknown (see buildTickets).
  const isRun = (r) => r.kind === "run" || (r.kind === undefined && typeof r.role === "string");
  const rec = records.filter((r) => isRun(r) && matches(r) && (!Number.isFinite(started) || Date.parse(r.endedAt) >= started))
    .sort((a, b) => b.endedAt.localeCompare(a.endedAt))[0];
  if (!rec) return null;
  run.record = true;
  run.ticket = rec.ticket ?? null;
  run.plan = isPlanId(rec.ticket);
  run.agent ??= runNameOf(rec);
  run.branch ??= rec.branch ?? null;
  run.role = rec.role;
  run.outcome = rec.outcome;
  run.start = rec.kind === "run" ? rec.start ?? null : null;
  run.status = runOutcomeStatus[rec.outcome] ?? run.status;
  run.durationMs = Date.parse(rec.endedAt) - Date.parse(rec.startedAt);
  run.provider = rec.kind === "run" ? providerOf(rec) : null;
  run.model = rec.model ?? null;
  run.switchedFrom = rec.kind === "run" ? switchedFromOf(rec) : null;
  run.roleHash = rec.kind === "run" ? rec.roleHash ?? null : null;
  run.conversation = rec.kind === "run" ? conversationOf(rec) : null;
  run.tokens = tokenFigures(rec.kind === "run" ? rec.tokens : null);
  run.retro = rec.kind === "run" ? retroOf(rec) : null;
  run.failure = rec.kind === "run" ? failureOf(rec) : null;
  return rec;
}

// ---------- Isengard's live status (.isengard/status.json) ----------
const pidAlive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
};

// A running session is lost when its status went stale or its process is gone from this machine.
const sessionRoleWorking = (session) => {
  if (session?.state !== "running" || !session.current?.role) return false;
  const pipe = session.current.pipeline;
  if (!Array.isArray(pipe) || !pipe.length) return true;
  const step = pipe.find((p) => p.role === session.current.role);
  return !step || step.state === "working";
};
async function readSession(projectPath, logDir, { withActions = true } = {}) {
  let status;
  try { status = JSON.parse(await readFile(join(projectPath, ".isengard", "status.json"), "utf8")); } catch { return null; }
  // A watch that has run no session yet writes a placeholder with an empty session id: that is no session.
  if (!status || typeof status !== "object" || typeof status.session !== "string" || status.session === "") return null;
  const age = Date.now() - Date.parse(status.updatedAt);
  const lost = status.state === "running" && !(age <= LIVE_WINDOW_MS && pidAlive(status.pid));
  const state = lost ? "lost" : status.state === "running" ? "running" : "ended";
  const queue = status.queue ?? [], skipped = status.skipped ?? [], finished = status.finished ?? [];
  const current = status.current ?? null;
  let actions = [];
  if (withActions && current?.role && state === "running") {
    const newest = await findSessionLog(logDir, current);
    if (newest) actions = (await readRun(join(logDir, newest)))?.run.actions ?? [];
  }
  const total = finished.length + queue.length + (current ? 1 : 0);
  return {
    id: status.session, state, startedAt: status.startedAt ?? null, updatedAt: status.updatedAt ?? null,
    isengardVersion: status.isengardVersion ?? null, pid: status.pid ?? null,
    current: current && { ...current, position: finished.length + 1, actions },
    queue, skipped, finished, total, done: finished.length,
  };
}

// The watch section of the live status. A watch is alive while its own process is; a status without one, or
// with a process that is gone (a stopped or crashed watch), shows no watch.
async function readWatch(projectPath) {
  let status;
  try { status = JSON.parse(await readFile(join(projectPath, ".isengard", "status.json"), "utf8")); } catch { return null; }
  const w = status?.watch;
  if (!w || typeof w !== "object") return null;
  const startedToday = Number.isInteger(w.startedToday) ? w.startedToday : 0;
  const maxTicketsPerDay = Number.isInteger(w.maxTicketsPerDay) ? w.maxTicketsPerDay : null;
  const f = w.fetchFailure;
  return {
    alive: pidAlive(w.pid), pid: w.pid ?? null, startedAt: w.startedAt ?? null,
    lastCheckAt: w.lastCheckAt ?? null, nextCheckAt: w.nextCheckAt ?? null, intervalMinutes: w.intervalMinutes ?? null,
    startedToday, maxTicketsPerDay, capReached: maxTicketsPerDay !== null && startedToday >= maxTicketsPerDay,
    fetchFailure: f && typeof f === "object" ? { reason: String(f.reason ?? ""), since: f.since ?? null } : null,
    skipped: (Array.isArray(w.skipped) ? w.skipped : []).map((s) => ({ ticket: s?.ticket ?? null, reason: s?.reason ?? "" })),
  };
}

async function safeReaddir(p) { try { return await readdir(p); } catch { return []; } }

// Each file is markdown with a small front matter block (see Isengard's home.ts).
function parseHomeFile(file, text) {
  const m = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) return null;
  const front = {};
  for (const line of m[1].split("\n")) {
    const kv = line.match(/^([\w-]+):\s*(.*)$/);
    if (!kv) continue;
    try { front[kv[1]] = JSON.parse(kv[2]); } catch { front[kv[1]] = kv[2]; }
  }
  const title = m[2].match(/^#\s+(.+)$/m);
  return { file, kind: front.kind ?? null, role: front.role ?? null, project: front.project ?? null, ticket: front.ticket ?? null,
    session: front.session ?? null, startedAt: front.started ?? null, summary: title ? title[1].trim() : file.replace(/\.md$/, ""), detail: m[2].replace(/^#.*\n+/, "").trim() };
}

async function readHome() {
  const home = isengardHome();
  const markdown = async (dir) => (await safeReaddir(join(home, dir))).filter((f) => f.endsWith(".md")).sort();
  const setupIssues = [];
  for (const f of await markdown("setup-issues")) {
    try { const issue = parseHomeFile(f, await readFile(join(home, "setup-issues", f), "utf8")); if (issue) setupIssues.push(issue); } catch {}
  }
  return { setupIssues, lessonInbox: { count: (await markdown(join("lessons", "inbox"))).length } };
}

async function scan(config) {
  const home = await readHome();
  const projects = [];
  for (const name of (await safeReaddir(ROOT)).sort()) {
    const projectPath = join(ROOT, name);
    const sc = join(projectPath, ".sandcastle");
    const logDir = join(sc, "logs");
    const allLogs = (await safeReaddir(logDir)).filter((f) => f.endsWith(".log"));
    // A retro's log is named after its run's with "-retro" added; it belongs to that run, never a run of its own.
    const isRetroLog = (f) => f.endsWith("-retro.log");
    const logs = allLogs.filter((f) => !isRetroLog(f));
    const retroLogs = allLogs.filter(isRetroLog);
    const records = await readRecords(join(projectPath, ".isengard", "runs.jsonl"));
    const session = await readSession(projectPath, logDir);
    const watch = await readWatch(projectPath);
    const setupIssues = home.setupIssues.filter((i) => i.project === name);
    const isengardInstalled = await stat(join(projectPath, "node_modules", ".bin", "isengard")).then(() => true, () => false);
    if (!logs.length && !records.length && !session && !watch?.alive && !setupIssues.length && !isengardInstalled) continue;
    const projectConfig = await readProjectConfig(projectPath);
    const ticketKeyRe = compileTicketKey(projectConfig.ticketKey);
    const currentLog = session?.state === "running" ? await findSessionLog(logDir, session.current) : null;
    const titleCache = new Map();
    const titleOf = async (ticketPath) => {
      if (!titleCache.has(ticketPath)) titleCache.set(ticketPath, await readTicketTitle(projectPath, ticketPath));
      return titleCache.get(ticketPath);
    };
    const worktrees = await safeReaddir(join(sc, "worktrees"));
    const runs = [];
    for (const file of logs) {
      const read = await readRun(join(logDir, file));
      if (!read) continue;
      const { run, mtime } = read;
      const age = Date.now() - mtime;
      const isSessionActive = Boolean(currentLog && file === currentLog && sessionRoleWorking(session));
      run.status = run.ended ?? (age < LIVE_WINDOW_MS || isSessionActive ? "running" : "stalled");
      run.role = roleOf(run.agent);
      run.file = file;
      run.updatedAt = mtime.toISOString();
      const retroLog = retroLogs.find((f) => f === file.replace(/\.log$/, "-retro.log"));
      const retro = retroLog && await readRun(join(logDir, retroLog));
      if (retro) run.actions = [...run.actions, ...retro.run.actions].slice(-8);
      const rec = applyRecord(run, records);
      if (rec) {
        run.title = await titleOf(rec.ticketPath);
      } else if (currentLog && file === currentLog) {
        run.ticket = session.current.ticket ?? null;
        run.plan = isPlanId(run.ticket);
        run.role = session.current.role;
        run.title = stripTicketNumber(session.current.title);
      } else {
        run.title = null;
      }
      run.ticketKey = ticketKeyOf(ticketKeyRe, run.ticket);
      run.worktreePresent = worktrees.some((w) => run.branch?.replaceAll("/", "-").endsWith(w) || run.branch?.endsWith(w));
      runs.push(run);
    }
    runs.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const questions = await openQuestions(projectPath, records);
    const tickets = buildTickets(records);
    const answers = waitingAnswers(records);
    for (const t of tickets) {
      t.question = questions.find((q) => q.ticket === t.id) ?? null;
      t.answered = answers.get(t.id) ?? null;
    }
    const isengardVersion = isengardInstalled ? await installedVersion(name) : null;
    const limits = projectLimits(projectConfig);
    projects.push({ name, isengardInstalled, isengardVersion, limits, worktrees, runs: runs.slice(0, MAX_RUNS_PER_PROJECT), tickets, questions, session, watch, setupIssues });
  }
  const { places = {}, roles = {}, order = [], terminal, whatsNext } = config;
  const term = parseTerminalConfig(terminal);
  const wn = parseWhatsNext(whatsNext);
  // Projects named in "order" come first, in that order; the rest follow by name.
  const rank = (p) => { const i = order.indexOf(p.name); return i < 0 ? order.length : i; };
  projects.sort((a, b) => rank(a) - rank(b));
  return { root: ROOT, scannedAt: new Date().toISOString(), config: { places, roles, terminal: { configured: term.status === "ok", error: term.error }, whatsNext: wn.enabled, whatsNextError: wn.error }, lessonInbox: home.lessonInbox, projects };
}

// ---------- POST /answer: runs the project's own installed Isengard, never a shell, global copy or npx ----------
const RESUME_STARTED = /^Resuming /m;
const reply = (res, code, body) => { res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(body)); };
const readBody = async (req, limit = 1_000_000) => {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > limit) throw new Error("body too large"); chunks.push(c); }
  return Buffer.concat(chunks).toString("utf8");
};

// Check the browser authority before serving data or dispatching a command.
const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];
const localAddress = (req, address) => LOCAL_HOSTS.some((host) => address === `${host}:${req.socket.localPort}`);
const addressHelp = "Use localhost or add this address to allowedAddresses in palantir.config.json.";

function validHostname(name) {
  if (name.startsWith("[")) return isIP(name.slice(1, -1)) === 6;
  const labels = name.replace(/\.$/, "");
  if (labels.length > 253 || !labels.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return false;
  // Browsers normalize or reject some numeric host names. Match what they send verbatim.
  try { return new URL(`http://${name}`).hostname === name; } catch { return false; }
}

function parseAddress(value) {
  if (typeof value !== "string" || /\s/.test(value)) return null;
  const match = /^(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::([0-9]+))?$/i.exec(value);
  if (!match) return null;
  const name = match[1].toLowerCase(), port = match[2] === undefined ? null : Number(match[2]);
  if ((port !== null && (port < 1 || port > 65535)) || !validHostname(name)) return null;
  return { name, port };
}

function parseAllowedAddresses(raw) {
  if (raw === undefined) return { addresses: [], error: null };
  if (!Array.isArray(raw)) {
    return { addresses: [], error: "Set allowedAddresses in palantir.config.json to an array of host names with optional ports." };
  }
  const addresses = [];
  for (const [index, entry] of raw.entries()) {
    const address = parseAddress(entry);
    if (!address) {
      return { addresses: [], error: `Entry ${index + 1} of allowedAddresses in palantir.config.json must be a host name with an optional port (1–65535), such as "palantir.example:8443".` };
    }
    addresses.push(address);
  }
  return { addresses, error: null };
}

function matchesOrigin(host, origin) {
  // A serialized Origin is a scheme and authority, without a trailing slash.
  const match = /^(https?):\/\/(.+)$/i.exec(origin);
  if (!match) return false;
  const address = parseAddress(match[2]);
  const defaultPort = match[1].toLowerCase() === "https" ? 443 : 80;
  return address?.name === host.name && (address.port ?? defaultPort) === (host.port ?? defaultPort);
}

function requestAccess(req, addresses) {
  const host = String(req.headers.host ?? "").toLowerCase();
  const origin = req.headers.origin;
  if (localAddress(req, host)) {
    if (origin === undefined || localAddress(req, origin.toLowerCase().replace(/^http:\/\//, ""))) {
      return { otherDevice: false };
    }
  } else {
    const address = parseAddress(host);
    if (!address || !addresses.some(({ name, port }) => name === address.name &&
      (port === null ? [null, 80, 443].includes(address.port) : port === address.port))) {
      return { error: addressHelp };
    }
    if (origin === undefined || matchesOrigin(address, origin)) return { otherDevice: true };
  }
  return { error: "the request must come from Palantír's own page" };
}

async function answerQuestion(req, res, config) {
  let input;
  try { input = JSON.parse(await readBody(req)); } catch { return reply(res, 400, { error: "the request body must be JSON" }); }
  const { project, feature, text, resume = true } = input ?? {};
  if (feature !== undefined && (typeof feature !== "string" || !feature || feature.includes("/") || feature.includes("\\") || feature === "." || feature === "..")) return reply(res, 400, { error: "feature must be a feature name" });
  // A feature name stands for the Question on its spec, recorded under `<feature>/plan`; Isengard takes the name itself.
  const ticket = feature !== undefined ? `${feature}/plan` : input?.ticket;
  const target = feature ?? ticket;
  if (typeof project !== "string" || typeof ticket !== "string") return reply(res, 400, { error: "project and ticket or feature are required" });
  if (typeof text !== "string" || !text.trim()) return reply(res, 400, { error: "the answer is empty" });
  const found = (await scan(config)).projects.find((p) => p.name === project);
  if (!found || !found.questions.some((q) => q.ticket === ticket)) {
    return reply(res, found ? 409 : 404, { error: found ? `${feature !== undefined ? `the spec of ${feature}` : ticket} has no open Question` : `unknown project ${project}` });
  }
  const bin = join(ROOT, project, "node_modules", ".bin", "isengard");
  try { await stat(bin); } catch { return reply(res, 409, { error: `${project} has no Isengard installed (node_modules/.bin/isengard), so Palantír cannot answer for it`, noIsengard: true }); }
  const wantResume = resume !== false;
  const child = spawn(bin, ["answer", target, ...(wantResume ? [] : ["--no-resume"])], { cwd: join(ROOT, project), shell: false, detached: wantResume, stdio: ["pipe", "pipe", "pipe"] });
  let out = "", err = "", answered = false;
  const finish = (code, body) => { if (!answered) { answered = true; reply(res, code, body); } };
  const early = () => { if (wantResume && RESUME_STARTED.test(out)) finish(200, { ok: true, resumed: true, output: out.trim() }); };
  child.stdout.on("data", (d) => { out += d; early(); });
  child.stderr.on("data", (d) => { err += d; });
  child.on("error", (e) => finish(500, { error: `could not run Isengard: ${e.message}` }));
  child.on("close", (code) => {
    if (code === 0) finish(200, { ok: true, resumed: false, output: out.trim() });
    else finish(500, { error: (err || out).trim() || `isengard exited with ${code}` });
  });
  child.stdin.on("error", () => {});
  child.stdin.end(text);
  if (wantResume) child.unref();
}

// ---------- GET /tickets and GET /file: every ticket from the project's own Isengard, merged with records ----------
const TICKETS_NEEDS = "0.6.0";
const PLAN_NEEDS = "0.8.0";
const PLAN_PROVIDER_NEEDS = "0.24.0";
const versionAtLeast = (v, min) => {
  const a = String(v ?? "").match(/^(\d+)\.(\d+)\.(\d+)/), b = min.split(".").map(Number);
  if (!a) return false;
  for (let i = 0; i < 3; i++) { if (Number(a[i + 1]) !== b[i]) return Number(a[i + 1]) > b[i]; }
  return true;
};
// The version of the Isengard that node_modules/.bin/isengard points to, whatever the package is called
// (it's published as @fredericogon/isengard): the nearest package.json above the CLI's real path.
async function installedVersion(project) {
  const modules = join(ROOT, project, "node_modules");
  let dir;
  try { dir = dirname(await realpath(join(modules, ".bin", "isengard"))); } catch { return null; }
  // pnpm writes a shell script there instead of a link, and the package.json above it is the project's own.
  if (basename(dir) === ".bin") dir = join(modules, "@fredericogon", "isengard");
  for (let i = 0; i < 3; i++, dir = dirname(dir)) {
    try { return JSON.parse(await readFile(join(dir, "package.json"), "utf8")).version ?? null; } catch {}
  }
  return null;
}
const runAttached = (bin, args, cwd, timeoutMs = 30_000) => new Promise((resolveRun) => {
  let out = "", err = "", done = false;
  const finish = (r) => { if (!done) { done = true; clearTimeout(timer); resolveRun(r); } };
  let child;
  try { child = spawn(bin, args, { cwd, shell: false, stdio: ["ignore", "pipe", "pipe"] }); } catch (e) { return resolveRun({ code: null, out, err: e.message }); }
  const timer = setTimeout(() => { child.kill(); finish({ code: null, out, err: "timed out" }); }, timeoutMs);
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { err += d; });
  child.on("error", (e) => finish({ code: null, out, err: e.message }));
  child.on("close", (code) => finish({ code, out, err }));
});
// The project's providers from a tickets list (schema 3 or newer), or [] when the list is older: no choice is offered then.
const providersOf = (list) => (list?.schemaVersion >= 3 && Array.isArray(list.providers) ? list.providers.filter((x) => typeof x === "string") : []);
// The tickets only the developer can unblock, most-holding first (schema 9): Isengard decides which they are. Older lists have none.
const waitingOf = (list) => (Array.isArray(list?.waitingForYou) ? list.waitingForYou : []).filter((w) => typeof w?.id === "string")
  .map((w) => ({ id: w.id, holdsUp: Array.isArray(w.holdsUp) ? w.holdsUp.filter((x) => typeof x === "string") : [] }));
const knownProject = async (name) => typeof name === "string" && name !== "" && (await safeReaddir(ROOT)).includes(name);

async function ticketList(url, res, config) {
  const name = url.searchParams.get("project");
  if (!(await knownProject(name))) return reply(res, 404, { error: `unknown project ${name}` });
  const found = (await scan(config)).projects.find((p) => p.name === name);
  const records = new Map((found?.tickets ?? []).map((t) => [t.id, t]));
  const version = await installedVersion(name);
  const fromRecords = (note) => {
    const features = new Map();
    for (const t of records.values()) {
      const slug = t.id.split("/")[0];
      if (!features.has(slug)) features.set(slug, newFeature(slug));
      if (isPlanId(t.id)) features.get(slug).planRun = t;
      else features.get(slug).tickets.push(mergeTicket(null, t));
    }
    return reply(res, 200, { project: name, source: "records", isengardVersion: version, needs: TICKETS_NEEDS, note, base: null, features: [...features.values()] });
  };
  if (!versionAtLeast(version, TICKETS_NEEDS)) {
    return fromRecords(version ? `Isengard ${version} is installed here; listing every ticket needs ${TICKETS_NEEDS}. Showing the tickets that have run.` : `No Isengard is installed here; listing every ticket needs ${TICKETS_NEEDS}. Showing the tickets that have run.`);
  }
  const bin = join(ROOT, name, "node_modules", ".bin", "isengard");
  const r = await runAttached(bin, ["tickets", "--json"], join(ROOT, name));
  let list;
  try { list = JSON.parse(r.out); if (!Array.isArray(list?.features)) throw new Error("no features"); } catch {
    return fromRecords(`isengard tickets failed: ${(r.err || r.out).trim().slice(0, 300) || `exit ${r.code}`}. Showing the tickets that have run.`);
  }
  const seen = new Set();
  const features = list.features.map((f) => ({
    ...newFeature(f.slug), specPath: f.specPath ?? null, specStatus: f.specStatus ?? null, plan: f.plan ?? null, planPaused: f.planPaused ?? null, planBranch: f.planBranch ?? null, planRun: records.get(`${f.slug}/plan`) ?? null,
    tickets: (f.tickets ?? []).map((t) => { seen.add(t.id); return mergeTicket(t, records.get(t.id) ?? null, list.schemaVersion); }),
  }));
  for (const t of records.values()) {
    if (seen.has(t.id) || isPlanId(t.id)) continue;
    const slug = t.id.split("/")[0];
    let f = features.find((x) => x.slug === slug);
    if (!f) features.push((f = { ...newFeature(slug), planRun: records.get(`${slug}/plan`) ?? null }));
    f.tickets.push(mergeTicket(null, t));
  }
  reply(res, 200, { project: name, source: "isengard", isengardVersion: version, listVersion: list.schemaVersion ?? 1, providers: providersOf(list), needs: TICKETS_NEEDS, note: null, base: list.base ?? null, ticketsSource: list.source ?? null, waitingForYou: waitingOf(list), features });
}
// GET /quota: the project's own `isengard quota --json`, or the reason it can't be had (no Isengard, one too old, a failure).
async function quotaReport(url, res) {
  const name = url.searchParams.get("project");
  if (!(await knownProject(name))) return reply(res, 404, { error: `unknown project ${name}` });
  const none = (reason) => reply(res, 200, { project: name, quota: null, reason });
  const bin = join(ROOT, name, "node_modules", ".bin", "isengard");
  try { await stat(bin); } catch { return none("no Isengard installed (node_modules/.bin/isengard)"); }
  const r = await runAttached(bin, ["quota", "--json"], join(ROOT, name));
  let quota;
  try { quota = JSON.parse(r.out); if (!Array.isArray(quota?.quotas)) throw new Error("no quotas"); } catch {
    const said = (r.err || r.out).trim();
    const version = await installedVersion(name);
    return none(/Usage:/.test(said) || !said ? `this Isengard (${version ?? "unknown version"}) is too old to report quotas` : `isengard quota failed: ${said.slice(0, 300)}`);
  }
  reply(res, 200, { project: name, quota, reason: null });
}
// A feature as /tickets shows it. Version 1 of `isengard tickets --json` has no spec status or plan state: they stay null.
const newFeature = (slug) => ({ slug, specPath: null, specStatus: null, plan: null, planPaused: null, planBranch: null, planRun: null, tickets: [] });
// Isengard's `lastFix` (tickets list schema 7): how the latest fix ended, never with a note. Lists of schema 6 have none.
const lastFixOf = (x) => (x && typeof x === "object" && (x.outcome === "fixed" || x.outcome === "not-fixed")
  ? { outcome: x.outcome, reason: typeof x.reason === "string" ? x.reason : null, failedRef: typeof x.failedRef === "string" ? x.failedRef : null } : null);
// Ticket size and pre-run estimate (tickets list schema 10): validated defensively; older lists and malformed items become null.
const TICKET_SIZE_LABELS = new Set(["small", "medium", "large"]);
const ticketSizeOf = (x) => {
  if (!isPlainObject(x) || !TICKET_SIZE_LABELS.has(x.label)) return null;
  const lines = x.estimatedLines;
  if (lines !== null && !(Number.isInteger(lines) && lines > 0)) return null;
  return { label: x.label, estimatedLines: lines };
};
const estimateRangeOf = (x) => {
  if (!isPlainObject(x)) return null;
  const { low, median, high } = x;
  if (typeof low !== "number" || typeof median !== "number" || typeof high !== "number") return null;
  if (!Number.isFinite(low) || !Number.isFinite(median) || !Number.isFinite(high)) return null;
  if (low < 0 || low > median || median > high) return null;
  return { low, median, high };
};
const isNullableRate = (x) => x === null || (typeof x === "number" && Number.isFinite(x) && x >= 0 && x <= 1);
const ticketEstimateOf = (x) => {
  if (!isPlainObject(x)) return null;
  if (typeof x.provider !== "string" || x.provider === "") return null;
  if (x.model !== null && (typeof x.model !== "string" || x.model === "")) return null;
  if (x.method !== "curve" && x.method !== "model") return null;
  if (!Number.isInteger(x.sampleSize) || x.sampleSize <= 0) return null;
  const durationMin = estimateRangeOf(x.durationMin);
  if (!durationMin) return null;
  const outputTokens = x.outputTokens === null ? null : estimateRangeOf(x.outputTokens);
  if (x.outputTokens !== null && !outputTokens) return null;
  const totalTokens = x.totalTokens === null ? null : estimateRangeOf(x.totalTokens);
  if (x.totalTokens !== null && !totalTokens) return null;
  if (!isNullableRate(x.failureRate) || !isNullableRate(x.reworkRate)) return null;
  const { reviewerCorrectionSize } = x;
  return {
    provider: x.provider, model: x.model, method: x.method, sampleSize: x.sampleSize, durationMin, outputTokens, totalTokens, failureRate: x.failureRate, reworkRate: x.reworkRate,
    ...(Number.isFinite(reviewerCorrectionSize) && reviewerCorrectionSize >= 0 ? { reviewerCorrectionSize } : {}),
  };
};
const estimatesByProviderOf = (x) => {
  if (!isPlainObject(x)) return null;
  const out = Object.create(null);
  for (const [provider, value] of Object.entries(x)) {
    if (provider === "") continue;
    out[provider] = ticketEstimateOf(value);
  }
  return out;
};
const mergeTicket = (t, rec, schemaVersion = 0) => {
  const hasEstimates = typeof schemaVersion === "number" && Number.isFinite(schemaVersion) && schemaVersion >= 10;
  return {
    id: t?.id ?? rec.id, path: t?.path ?? rec?.ticketPath ?? null, title: t?.title ?? null, branch: t?.branch ?? rec?.branch ?? null, status: t?.status ?? null,
    blockedBy: t?.blockedBy ?? [], ready: t?.ready ?? null, state: t?.state ?? null, reason: t?.reason ?? null, provider: t?.provider ?? null, paused: t?.paused ?? null, pullRequest: t?.pullRequest ?? null, lastFix: lastFixOf(t?.lastFix), commitsAhead: t?.commitsAhead ?? null,
    size: hasEstimates ? ticketSizeOf(t?.size) : null, estimate: hasEstimates ? ticketEstimateOf(t?.estimate) : null, estimatesByProvider: hasEstimates ? estimatesByProviderOf(t?.estimatesByProvider) : null, record: rec,
  };
};

// The rules Isengard applies to `ticketsDir`: its short form, or why it can't be used. This is a copy of `normalizeTicketsDir`
// in engine/src/core/ticket-paths.ts, because Palantír doesn't import Isengard's code. Change both together.
function checkTicketsDir(value) {
  if (typeof value !== "string" || value === "") return { problem: "it must be a non-empty string" };
  if ([...value].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) return { problem: "it must not hold a control character" };
  if (value.includes("\\")) return { problem: "it must not hold a backslash" };
  if (value.startsWith("/")) return { problem: "it must be relative to the project, not absolute" };
  let dir = value;
  while (dir.startsWith("./")) dir = dir.slice(2);
  dir = dir.replace(/\/+$/, "");
  if (dir === "" || dir === ".") return { problem: "it must not be the project folder itself" };
  const parts = dir.split("/");
  if (parts.includes("..")) return { problem: 'it must not have a ".." part' };
  if (parts.some((part) => part === "" || part === ".")) return { problem: 'it must not have an empty or "." part' };
  if (parts[0] === ".git" || parts[0] === ".isengard") return { problem: `it must not be ${parts[0]} or lie inside it` };
  return { dir };
}

// The folder of a project's specs and tickets: `ticketsDir` in its Isengard config, `.scratch` when neither file sets it.
// As in Isengard, the local file's value replaces the committed one before it is checked, and a broken file is an error.
async function ticketsDirOf(projectPath) {
  let config = {};
  for (const file of ["config.json", "config.local.json"]) {
    const broken = (why) => ({ error: `"ticketsDir" can't be read: .isengard/${file} ${why}` });
    let text, parsed;
    try { text = await readFile(join(projectPath, ".isengard", file), "utf8"); }
    catch (e) { if (e?.code === "ENOENT") continue; return broken("can't be read"); }
    try { parsed = JSON.parse(text); } catch { return broken("is not valid JSON"); }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return broken("is not an object");
    config = { ...config, ...parsed };
  }
  if (!Object.hasOwn(config, "ticketsDir")) return { dir: ".scratch" };
  const { dir, problem } = checkTicketsDir(config.ticketsDir);
  return problem ? { error: `"ticketsDir" can't be used: ${problem}` } : { dir };
}

const isInside = (parent, child) => child.startsWith(parent + sep);
const isWithin = (parent, child) => child === parent || isInside(parent, child);

async function serveFile(url, res) {
  const name = url.searchParams.get("project"), rel = url.searchParams.get("path");
  if (!(await knownProject(name))) return reply(res, 404, { error: `unknown project ${name}` });
  if (typeof rel !== "string" || rel === "") return reply(res, 400, { error: "path is required" });
  if (rel.includes("\0") || isAbsolute(rel) || rel.split(/[\\/]/).includes("..")) return reply(res, 400, { error: "the path must be relative, with no .." });
  if (!rel.endsWith(".md")) return reply(res, 400, { error: "only .md files are served" });
  const project = join(ROOT, name);
  const found = await ticketsDirOf(project);
  if (found.error) return reply(res, 400, { error: found.error });
  const { dir: ticketsDir } = found;
  const scratch = resolve(project, ticketsDir);
  const full = resolve(project, rel);
  if (!isInside(scratch, full)) return reply(res, 400, { error: `the path must be under ${ticketsDir}/` });
  try {
    const realProject = await realpath(project);
    const realFolder = await realpath(scratch);
    if (!isInside(realProject, realFolder) || isWithin(join(realProject, ".git"), realFolder) || isWithin(join(realProject, ".isengard"), realFolder)) {
      return reply(res, 400, { error: `${ticketsDir}/ is not a folder inside the project` });
    }
    const real = await realpath(full);
    if (!isInside(realFolder, real) || !real.endsWith(".md")) return reply(res, 400, { error: `the path must be under ${ticketsDir}/` });
    if (!(await stat(real)).isFile()) return reply(res, 404, { error: `no file ${rel}` });
    const text = await readFile(real, "utf8");
    res.writeHead(200, { "content-type": "text/markdown; charset=utf-8", "cache-control": "no-store" });
    res.end(text);
  } catch { reply(res, 404, { error: `no file ${rel}` }); }
}

// ---------- GET /ideas: a project's open `idea` issues, read with gh and cached; Palantír never writes to GitHub ----------
const IDEAS_TTL_MS = 5 * 60_000;
const ideasCache = new Map(); // project -> { at, ideas }
function ideasFailure(r) {
  const text = `${r.err}\n${r.out}`.trim();
  if (/ENOENT/.test(text)) return "gh is not installed here";
  if (/gh auth login|not logged in|authentication|GH_TOKEN|HTTP 401/i.test(text)) return "gh is not signed in (run `gh auth login`)";
  if (/no git remotes|none of the git remotes|not a git repository|could not determine|Could not resolve to a Repository/i.test(text)) return "this project has no GitHub remote";
  if (r.err === "timed out") return "gh timed out";
  return `gh failed: ${(text.split("\n")[0] || `exit ${r.code}`).slice(0, 200)}`;
}
async function ideaList(url, res) {
  const name = url.searchParams.get("project");
  if (!(await knownProject(name))) return reply(res, 404, { error: `unknown project ${name}` });
  const cached = ideasCache.get(name);
  if (cached && url.searchParams.get("refresh") !== "1" && Date.now() - cached.at < IDEAS_TTL_MS) return reply(res, 200, { project: name, ideas: cached.ideas, reason: null, fetchedAt: new Date(cached.at).toISOString(), cached: true });
  const r = await runAttached("gh", ["issue", "list", "--label", "idea", "--state", "open", "--json", "number,title,body,createdAt,url"], join(ROOT, name));
  let ideas = null;
  if (r.code === 0) { try { const j = JSON.parse(r.out); if (Array.isArray(j)) ideas = j; } catch {} }
  if (!ideas) return reply(res, 200, { project: name, ideas: [], reason: r.code === 0 ? "gh gave an answer Palantír could not read" : ideasFailure(r), fetchedAt: null, cached: false });
  const at = Date.now();
  ideas = ideas.map((i) => ({ number: i.number, title: String(i.title ?? ""), body: String(i.body ?? ""), createdAt: i.createdAt ?? null, url: i.url ?? null }));
  ideasCache.set(name, { at, ideas });
  reply(res, 200, { project: name, ideas, reason: null, fetchedAt: new Date(at).toISOString(), cached: false });
}

// ---------- GET /pulls: a project's open pull requests, read with gh and cached; Palantír never writes to GitHub ----------
const PULLS_TTL_MS = 60_000;
const pullsCache = new Map(); // project -> { at, pulls }
async function pullList(url, res) {
  const name = url.searchParams.get("project");
  if (!(await knownProject(name))) return reply(res, 404, { error: `unknown project ${name}` });
  const cached = pullsCache.get(name);
  if (cached && url.searchParams.get("refresh") !== "1" && Date.now() - cached.at < PULLS_TTL_MS) return reply(res, 200, { project: name, pulls: cached.pulls, reason: null, fetchedAt: new Date(cached.at).toISOString(), cached: true });
  const r = await runAttached("gh", ["pr", "list", "--state", "open", "--limit", "200", "--json", "number,url,headRefName,headRefOid,isDraft,mergeable"], join(ROOT, name));
  let pulls = null;
  if (r.code === 0) { try { const j = JSON.parse(r.out); if (Array.isArray(j)) pulls = j; } catch {} }
  if (!pulls) return reply(res, 200, { project: name, pulls: [], reason: r.code === 0 ? "gh gave an answer Palantír could not read" : ideasFailure(r), fetchedAt: null, cached: false });
  const at = Date.now();
  pulls = pulls.map((p) => ({ number: p.number, url: p.url ?? null, branch: String(p.headRefName ?? ""), head: p.headRefOid ?? null, draft: p.isDraft === true, mergeable: p.mergeable ?? "UNKNOWN" }));
  pullsCache.set(name, { at, pulls });
  reply(res, 200, { project: name, pulls, reason: null, fetchedAt: new Date(at).toISOString(), cached: false });
}

// ---------- GET /fix-list: what a fix would send, from the project's own `isengard fix <ticket> --list --json` ----------
// Read-only: it takes no claim and starts no agent. Isengard exits non-zero when there is no list to show, and its message is the error.
async function fixList(url, res) {
  const name = url.searchParams.get("project");
  const ticket = url.searchParams.get("ticket");
  if (typeof ticket !== "string" || !TICKET_ID.test(ticket)) return reply(res, 400, { error: "ticket must be <feature>/<NN>" });
  if (!(await knownProject(name))) return reply(res, 404, { error: `unknown project ${name}` });
  const bin = join(ROOT, name, "node_modules", ".bin", "isengard");
  try { await stat(bin); } catch { return reply(res, 409, { error: `${name} has no Isengard installed (node_modules/.bin/isengard)`, noIsengard: true }); }
  const version = await installedVersion(name);
  if (!versionAtLeast(version, ACTION_NEEDS.fix)) return reply(res, 409, { error: `fix needs Isengard ${ACTION_NEEDS.fix} or newer; ${name} has ${version ?? "an unknown version"}`, needs: ACTION_NEEDS.fix, isengardVersion: version });
  const r = await runAttached(bin, ["fix", ticket, "--list", "--json"], join(ROOT, name));
  if (r.code !== 0) return reply(res, 409, { error: (r.err || r.out).trim() || `isengard exited with ${r.code ?? "an error"}` });
  let list;
  try { list = JSON.parse(r.out); } catch { list = null; }
  if (!list || typeof list !== "object" || Array.isArray(list)) return reply(res, 409, { error: "isengard fix --list gave an answer Palantír could not read" });
  reply(res, 200, list);
}

// ---------- POST /action: start, stop and retry work, each a call to the project's own Isengard ----------
// What each action needs, as the oldest Isengard that has it.
const ACTION_NEEDS = { run: "0.0.0", "run-ticket": "0.6.0", watch: "0.5.0", stop: "0.6.0", "stop-now": "0.6.0", retry: "0.5.0", plan: PLAN_NEEDS, merge: "0.10.0", fix: "0.17.0" };
const DETACHED = new Set(["run", "run-ticket", "watch", "plan", "merge", "fix"]);
// Reading Antigravity's quota before a run or plan starts takes several seconds: wait long enough that a refusal
// comes back to the page instead of reporting a start that never happened.
const EARLY_EXIT_MS = Number(process.env.PALANTIR_EARLY_EXIT_MS ?? 8000);
// A merge checks the branch and asks GitHub before it refuses, which takes seconds: wait longer for it, so a refusal, or a
// merge that needs no agent, comes back to the page instead of hiding in the log. One that runs the merger goes on alone.
const MERGE_WAIT_MS = Number(process.env.PALANTIR_MERGE_WAIT_MS ?? 15000);
const PLAN_RUNNABLE = new Set(["ready", "paused", "answered"]);
const TICKET_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*\/\d+$/;
async function readProjectConfigFile(projectPath, file) {
  try {
    const c = JSON.parse(await readFile(join(projectPath, ".isengard", file), "utf8"));
    return c && typeof c === "object" && !Array.isArray(c) ? c : {};
  } catch {
    return {};
  }
}
async function readProjectConfig(projectPath) {
  const [committed, local] = await Promise.all([
    readProjectConfigFile(projectPath, "config.json"),
    readProjectConfigFile(projectPath, "config.local.json"),
  ]);
  return { ...committed, ...local };
}
// The limits a project's configuration sets, with Isengard's defaults for the watch, for the confirmations.
function projectLimits(c = {}) {
  const pos = (v, d) => (Number.isInteger(v) && v >= 1 ? v : d);
  return { maxTickets: pos(c.maxTickets, null), intervalMinutes: pos(c.watch?.intervalMinutes, 5), maxTicketsPerDay: pos(c.watch?.maxTicketsPerDay, 10) };
}
const FEATURE_SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
// Merge also takes a plan's pull request, as <feature>/plan.
const MERGE_TICKET = /^[A-Za-z0-9][A-Za-z0-9._-]*\/(\d+|plan)$/;
const COMMIT_ID = /^[0-9a-fA-F]{7,64}$/;
const actionArgs = (action, ticket, feature, head, checked, provider, noteFile) => ({
  run: ["run", ...(provider ? ["--provider", provider] : [])], "run-ticket": ["run", ticket, ...(provider ? ["--provider", provider] : [])], plan: ["plan", feature, ...(provider ? ["--provider", provider] : [])], watch: ["watch"], stop: ["stop"], "stop-now": ["stop", "--now"], retry: ["retry", ticket],
  merge: ["merge", ticket, ...(head ? ["--head", head] : []), ...(checked ? ["--checked"] : [])],
  fix: ["fix", ticket, ...(noteFile ? ["--note-file", noteFile] : [])],
})[action];
// A fix's note goes to Isengard in a file only its owner can read, inside a new private folder: process arguments can be
// seen by other users. An empty or whitespace-only note counts as none, as in Isengard.
const MAX_NOTE = 100000;
async function writeNoteFile(note) {
  const dir = await mkdtemp(join(tmpdir(), "palantir-note-"));
  const path = join(dir, "note.txt");
  try { await writeFile(path, note, { mode: 0o600 }); } catch (e) { await rm(dir, { recursive: true, force: true }); throw e; }
  return { path, remove: () => rm(dir, { recursive: true, force: true }).catch(() => {}) };
}

// Starts Isengard detached with its output in a log file in the project, and replies once it has started, or with
// what it printed if it exits within a moment (a refusal).
async function startDetached(res, project, action, bin, args, waitMs = EARLY_EXIT_MS, cleanup = () => {}) {
  const dir = join(ROOT, project, ".isengard", "console");
  const when = new Date().toISOString().replace(/\.\d+Z$/, "Z").replace(/[-:]/g, "");
  const logPath = join(dir, `${when}-${action}.log`);
  let fd;
  try { await mkdir(dir, { recursive: true }); fd = openSync(logPath, "a"); } catch (e) { cleanup(); return reply(res, 500, { error: `could not write ${logPath}: ${e.message}` }); }
  const logRel = join(".isengard", "console", `${when}-${action}.log`);
  let child;
  try { child = spawn(bin, args, { cwd: join(ROOT, project), shell: false, detached: true, stdio: ["ignore", fd, fd] }); } catch (e) { closeSync(fd); cleanup(); return reply(res, 500, { error: `could not run Isengard: ${e.message}` }); }
  closeSync(fd);
  let done = false;
  const finish = async (code, body) => { if (done) return; done = true; clearTimeout(timer); await cleanup(); reply(res, code, body); };
  const printed = async () => { try { return (await readFile(logPath, "utf8")).trim(); } catch { return ""; } };
  const timer = setTimeout(() => { child.unref(); finish(200, { ok: true, started: true, pid: child.pid, log: logRel, output: "" }); }, waitMs);
  child.on("error", (e) => finish(500, { error: `could not run Isengard: ${e.message}` }));
  child.on("close", async (code) => {
    const output = await printed();
    if (code === 0) finish(200, { ok: true, started: false, log: logRel, output });
    else finish(409, { error: output || `isengard exited with ${code}`, log: logRel });
  });
}

async function runAction(req, res) {
  let input;
  try { input = JSON.parse(await readBody(req)); } catch { return reply(res, 400, { error: "the request body must be JSON" }); }
  const { project, action, ticket, feature, head, checked, provider, note } = input ?? {};
  if (typeof action !== "string" || !Object.hasOwn(ACTION_NEEDS, action)) return reply(res, 400, { error: `action must be one of ${Object.keys(ACTION_NEEDS).join(", ")}` });
  if ((action === "run-ticket" || action === "retry") && (typeof ticket !== "string" || !TICKET_ID.test(ticket))) return reply(res, 400, { error: `${action} needs a ticket as <feature>/<NN>` });
  if (action === "merge") {
    if (typeof ticket !== "string" || !MERGE_TICKET.test(ticket)) return reply(res, 400, { error: "merge needs a ticket as <feature>/<NN> or <feature>/plan" });
    if (head !== undefined && (typeof head !== "string" || !COMMIT_ID.test(head))) return reply(res, 400, { error: "head must be a commit id" });
    if (checked !== undefined && typeof checked !== "boolean") return reply(res, 400, { error: "checked must be true or false" });
  }
  if (action === "fix") {
    if (typeof ticket !== "string" || !TICKET_ID.test(ticket)) return reply(res, 400, { error: "fix needs a ticket as <feature>/<NN>" });
    if (note !== undefined && typeof note !== "string") return reply(res, 400, { error: "note must be text" });
    if (note?.length > MAX_NOTE) return reply(res, 400, { error: `the note is too long: at most ${MAX_NOTE} characters` });
  } else if (note !== undefined) return reply(res, 400, { error: "note is only for fix" });
  if (provider !== undefined && (typeof provider !== "string" || !(action === "run" || action === "run-ticket" || action === "plan"))) return reply(res, 400, { error: "provider is only for run, run-ticket and plan, as a name" });
  if (action === "plan" && (typeof feature !== "string" || !FEATURE_SLUG.test(feature))) return reply(res, 400, { error: "plan needs a feature" });
  if (!(await knownProject(project))) return reply(res, 404, { error: `unknown project ${project}` });
  const bin = join(ROOT, project, "node_modules", ".bin", "isengard");
  try { await stat(bin); } catch { return reply(res, 409, { error: `${project} has no Isengard installed (node_modules/.bin/isengard), so Palantír cannot ${action.replace("-", " ")} for it`, noIsengard: true }); }
  const version = await installedVersion(project);
  const needs = action === "plan" && provider !== undefined ? PLAN_PROVIDER_NEEDS : ACTION_NEEDS[action];
  if (needs !== "0.0.0" && !versionAtLeast(version, needs)) {
    const what = action === "plan" && provider !== undefined ? "plan with a provider" : action;
    return reply(res, 409, { error: `${what} needs Isengard ${needs} or newer; ${project} has ${version ?? "an unknown version"}`, needs, isengardVersion: version });
  }
  let ticketsJson;
  if (action === "plan") {
    // Only a feature whose spec is ready to plan: ask the project's own Isengard, which knows the plan branch and the tickets.
    const listed = await runAttached(bin, ["tickets", "--json"], join(ROOT, project));
    let f;
    try {
      ticketsJson = JSON.parse(listed.out);
      f = ticketsJson.features.find((x) => x.slug === feature);
    } catch { return reply(res, 409, { error: `isengard tickets failed: ${(listed.err || listed.out).trim().slice(0, 300) || `exit ${listed.code}`}` }); }
    if (!PLAN_RUNNABLE.has(f?.plan)) return reply(res, 409, { error: !f ? `${project} has no feature ${feature}` : f.plan ? `${feature} is not ready to plan (${f.plan})` : `${feature} is not waiting to be planned (its spec is ${f.specStatus ?? "not marked ready-for-planner"})` });
  }
  if (provider !== undefined) {
    // The project's own Isengard says which providers it lists; with fewer than two (or an older list) there is no choice to pass.
    if (!ticketsJson) {
      const listed = await runAttached(bin, ["tickets", "--json"], join(ROOT, project));
      try { ticketsJson = JSON.parse(listed.out); } catch {}
    }
    const providers = providersOf(ticketsJson);
    if (providers.length < 2) return reply(res, 400, { error: `${project} offers no choice of provider` });
    if (provider !== "alternate" && !providers.includes(provider)) return reply(res, 400, { error: `provider must be one of ${providers.join(", ")} or alternate` });
  }
  let noteFile = null;
  if (action === "fix" && typeof note === "string" && note.trim()) {
    try { noteFile = await writeNoteFile(note); } catch (e) { return reply(res, 500, { error: `could not write the note file: ${e.code ?? "error"}` }); }
  }
  const args = actionArgs(action, ticket, feature, head, checked === true, provider, noteFile?.path);
  if (DETACHED.has(action)) return startDetached(res, project, action, bin, args, action === "merge" || action === "fix" ? MERGE_WAIT_MS : EARLY_EXIT_MS, () => noteFile?.remove());
  const r = await runAttached(bin, args, join(ROOT, project));
  if (r.code === 0) return reply(res, 200, { ok: true, output: r.out.trim() });
  reply(res, 409, { error: (r.err || r.out).trim() || `isengard exited with ${r.code ?? "an error"}` });
}

// ---------- GET /activity: parsed activity of one run's latest attempt (and its retro, if any) ----------
const RUN_HEADER_RE = /^--- Run started: (.*?)(?: ---)?\s*$/;
const HEREDOC_DELIM_RE = /^(-)?\s*(?:'([^'\n]+)'|"([^"\n]+)"|\\([A-Za-z_][A-Za-z0-9_.-]*)|([A-Za-z_][A-Za-z0-9_.-]*))/;
const TOOL_START_RE = /^([A-Z][A-Za-z0-9_]+)\((.*)$/;
const SANDCASTLE_ERROR_RE = /^(Agent invocation failed|Git sync failed|Run failed|Command failed (?:in sandbox|on host)|File copy failed|Docker operation failed|Podman operation failed|Git worktree operation failed|Failed to resolve prompt|Session (?:capture|resume) failed|Agent idle for \d+ seconds\b|.* timed out after \d+ms)/;
const SANDCASTLE_PHASE_RES = [
  /^Iteration \d+\/\d+$/,
  /^Copying to worktree(?:\.\.\.| done \(\d+\.\d+s\))$/,
  /^Setting up sandbox(?: done \(\d+\.\d+s\))?$/,
  /^Resuming session$/,
  /^Expanding shell expressions(?:\.\.\.| done \(\d+\.\d+s\))$/,
  /^Agent started$/,
  /^Agent stopped$/,
  /^Agent idle for \d+ minutes?$/,
  /^Completion signal seen but agent process is hanging\b/,
  /^Capturing session$/,
  /^Syncing \d+ commits? to host(?: done \(\d+\.\d+s\))?$/,
  /^No commits to sync out(?: done \(\d+\.\d+s\))?$/,
  /^Merging to \S+(?: done \(\d+\.\d+s\))?$/,
  /^Collecting commits(?: done \(\d+\.\d+s\))?$/,
  /^Agent signaled completion after \d+ iteration\(s\)\.$/,
  /^Reached max iterations \(\d+\)\.$/,
  /^Run complete(?::|$)/,
  /^Context window: /,
];
const isSandcastleError = (line, talking) => SANDCASTLE_ERROR_RE.test(line) || (!talking && /^error\b/i.test(line));
const isSandcastlePhase = (line) => SANDCASTLE_PHASE_RES.some((re) => re.test(line));
function scanShellLine(line, quote) {
  const heredocs = [];
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote === "'") { if (ch === "'") quote = null; continue; }
    if (quote === '"') { if (ch === "\\" && i + 1 < line.length) { i++; continue; } if (ch === '"') quote = null; continue; }
    if (ch === "\\" && i + 1 < line.length) { i++; continue; }
    if (ch === "#" && (i === 0 || /\s/.test(line[i - 1]))) break;
    if (ch === "'" || ch === '"') { quote = ch; continue; }
    if (ch === "<" && line[i + 1] === "<" && line[i + 2] !== "<" && line[i - 1] !== "<") {
      const m = line.slice(i + 2).match(HEREDOC_DELIM_RE);
      if (m) {
        heredocs.push({ stripTabs: Boolean(m[1]), delim: m[2] ?? m[3] ?? m[4] ?? m[5] });
        i += 1 + m[0].length;
      }
    }
  }
  return { quote, heredocs };
}
const lineAt = (lines, i) => lines[i].replace(/\r$/, "");
const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Finds the line that closes a here-document. The lines are indexed once, so that a long log isn't searched again from each of its lines.
function heredocClosers(lines) {
  const plain = new Map(), untabbed = new Map(), headers = [];
  const add = (map, key, i) => { const at = map.get(key); at ? at.push(i) : map.set(key, [i]); };
  for (let i = 0; i < lines.length; i++) {
    const line = lineAt(lines, i);
    if (RUN_HEADER_RE.test(line)) headers.push(i);
    const bare = line.replace(/^\t+/, "");
    for (const [map, text] of [[plain, line], [untabbed, bare]]) {
      add(map, text, i);
      if (text.endsWith(")")) add(map, text.slice(0, -1), i);
    }
  }
  const nextOf = (sorted, from) => {
    let lo = 0, hi = sorted?.length ?? 0;
    while (lo < hi) { const mid = (lo + hi) >> 1; sorted[mid] < from ? lo = mid + 1 : hi = mid; }
    return sorted?.[lo] ?? -1;
  };
  const closerOf = (hd, from) => nextOf((hd.stripTabs ? untabbed : plain).get(hd.delim), from);
  const reopened = new Map();
  // The delimiter may have several quote marks before it: a command inside `bash -lc` can write <<'"'EOF'.
  // A closing line past a run header belongs to a later attempt when that attempt opens the same here-document again.
  const closesLaterAttempt = (hd, header, closer) => {
    const key = `${header}|${closer}|${hd.delim}`;
    if (!reopened.has(key)) {
      const opener = new RegExp(`<<-?\\s*['"\\\\]*${escapeRe(hd.delim)}(?![A-Za-z0-9_.-])`);
      let found = false;
      for (let i = header + 1; i < closer && !found; i++) found = opener.test(lines[i]);
      reopened.set(key, found);
    }
    return reopened.get(key);
  };
  return {
    closes: (hd, from) => closerOf(hd, from) >= 0,
    opens: (hd, from) => {
      const closer = closerOf(hd, from), header = nextOf(headers, from);
      return closer >= 0 && !(header >= 0 && header < closer && closesLaterAttempt(hd, header, closer));
    },
  };
}
function hasQuoteCloser(lines, from, quote) {
  for (let j = from; j < lines.length; j++) {
    const l = lines[j].replace(/\r$/, "");
    if (isSandcastleError(l, true) || isSandcastlePhase(l)) return false;
    for (let k = 0; k < l.length; k++) {
      const ch = l[k];
      if (quote === "'") { if (ch === "'") return true; }
      else if (quote === '"') { if (ch === "\\" && k + 1 < l.length) { k++; continue; } if (ch === '"') return true; }
    }
  }
  return false;
}

// `cut` is null for a whole log. For the end of a longer one, it holds the start times of the attempts that begin before that end.
function parseActivity(text, cut = null) {
  const lines = text.split("\n");
  let index = null; // built at the first here-document: most logs have none
  const closers = () => index ??= heredocClosers(lines);
  const startTimes = [...(cut ?? [])];
  const entries = [];
  if (cut) entries.push({ kind: "phase", text: "Start of this attempt omitted (log exceeds 2 MB)" });

  let agentTalking = Boolean(cut), ended = null, inTool = null, inMsg = null;
  const flushMsg = () => {
    if (!inMsg) return;
    while (inMsg.length && inMsg[0].trim() === "") inMsg.shift();
    while (inMsg.length && inMsg.at(-1).trim() === "") inMsg.pop();
    if (inMsg.length) entries.push({ kind: "message", text: inMsg.join("\n") });
    inMsg = null;
  };
  const flushTool = () => {
    if (!inTool) return;
    entries.push({ kind: "tool", tool: inTool.tool, text: inTool.lines.join("\n") });
    inTool = null;
  };
  const nextHeredocs = (raw, from) => raw.filter((hd) => closers().opens(hd, from));

  for (let i = 0; i < lines.length; i++) {
    const line = lineAt(lines, i);
    const header = line.match(RUN_HEADER_RE);
    // Only the latest attempt is kept. A header inside an open command is that command's text.
    if (header && !(inTool && (inTool.heredocs.length > 0 || inTool.quote !== null))) {
      startTimes.push(header[1].trim() || null);
      entries.length = 0;
      agentTalking = false; ended = null; inTool = null; inMsg = null;
      continue;
    }
    if (inTool !== null) {
      if (inTool.heredocs.length > 0) {
        const top = inTool.heredocs[0];
        const check = top.stripTabs ? line.replace(/^\t+/, "") : line;
        if (check === top.delim) { inTool.lines.push(line); inTool.heredocs.shift(); continue; }
        if (inTool.heredocs.length === 1 && check === `${top.delim})`) {
          inTool.lines.push(line.slice(0, -1));
          inTool.heredocs.shift();
          flushTool();
          continue;
        }
        if (!closers().closes(top, i + 1) && (isSandcastleError(line, agentTalking) || isSandcastlePhase(line) || TOOL_START_RE.test(line))) {
          flushTool();
        } else {
          inTool.lines.push(line);
          continue;
        }
      } else if (isSandcastleError(line, agentTalking) || isSandcastlePhase(line) || (inTool.quote === null && TOOL_START_RE.test(line))) {
        flushTool();
      } else {
        const scanned = inTool.shell ? scanShellLine(line, inTool.quote) : { quote: null, heredocs: [] };
        inTool.quote = scanned.quote && hasQuoteCloser(lines, i + 1, scanned.quote) ? scanned.quote : null;
        inTool.heredocs.push(...nextHeredocs(scanned.heredocs, i + 1));
        if (inTool.heredocs.length === 0 && (inTool.quote === null || line.endsWith("…)")) && line.endsWith(")")) {
          inTool.lines.push(line.slice(0, -1));
          flushTool();
        } else {
          inTool.lines.push(line);
        }
        continue;
      }
    }

    if (isSandcastleError(line, agentTalking)) {
      flushMsg();
      ended = "failed";
      entries.push({ kind: "error", text: line });
      continue;
    }
    if (isSandcastlePhase(line)) {
      flushMsg();
      if (/^Run complete(?::|$)/.test(line)) ended = "done";
      else if (line === "Agent started") agentTalking = true;
      else if (line === "Agent stopped") agentTalking = false;
      entries.push({ kind: "phase", text: line });
      continue;
    }
    if (!agentTalking) {
      if (!line.trim()) continue;
      flushMsg();
      entries.push({ kind: "phase", text: line });
      continue;
    }
    const m = line.match(TOOL_START_RE);
    if (m) {
      flushMsg();
      const tool = m[1], rest = m[2];
      const shell = tool === "Bash" || tool === "Shell";
      const scanned = shell ? scanShellLine(rest, null) : { quote: null, heredocs: [] };
      const heredocs = nextHeredocs(scanned.heredocs, i + 1);
      const quote = scanned.quote && hasQuoteCloser(lines, i + 1, scanned.quote) ? scanned.quote : null;
      if (heredocs.length === 0 && (quote === null || rest.endsWith("…)")) && rest.endsWith(")")) {
        entries.push({ kind: "tool", tool, text: rest.slice(0, -1) });
      } else {
        inTool = { tool, shell, lines: [rest], heredocs, quote };
      }
      continue;
    }
    if (!line.trim()) {
      if (inMsg) inMsg.push("");
      continue;
    }
    (inMsg ??= []).push(line);
  }
  flushTool();
  flushMsg();
  return { entries, earlierAttempts: Math.max(startTimes.length - 1, 0), startedAt: startTimes.at(-1) ?? null, ended };
}

async function readRange(fh, start, end) {
  const buf = Buffer.alloc(end - start);
  let offset = 0;
  while (offset < buf.length) {
    const { bytesRead } = await fh.read(buf, offset, buf.length - offset, start + offset);
    if (bytesRead === 0) break;
    offset += bytesRead;
  }
  return buf.subarray(0, offset);
}

// The start times of the attempts whose header begins before `end`, read in pieces: only the headers are looked at.
async function startTimesBefore(fh, end, size) {
  const MARK = "\n--- Run started: ", MAX_HEADER = 80, PIECE = 1024 * 1024;
  const times = [];
  for (let at = 0; at < end; at += PIECE) {
    const pieceEnd = Math.min(at + PIECE, end);
    const buf = await readRange(fh, at, Math.min(pieceEnd + MAX_HEADER, size));
    for (let i = buf.indexOf(MARK); i >= 0 && at + i + 1 < end && i < PIECE; i = buf.indexOf(MARK, i + 1)) {
      const time = buf.toString("utf8", i + 1, i + MAX_HEADER).match(/^--- Run started: (\S+) ---\r?\n/)?.[1];
      // Attempts are appended in order, so an older time is sample text in a command.
      if (time && Number.isFinite(Date.parse(time)) && !(Date.parse(time) < Date.parse(times.at(-1)))) times.push(time);
    }
  }
  return times;
}

// The last `maxBytes` of a log, from the start of a line. `cut` is what parseActivity takes.
async function readTail(filePath, maxBytes = MAX_ACTIVITY_BYTES) {
  const fh = await open(filePath, "r");
  try {
    const st = await fh.stat();
    if (!st.isFile()) return null;
    if (st.size <= maxBytes) return { text: (await readRange(fh, 0, st.size)).toString("utf8"), cut: null, st };
    let start = st.size - maxBytes;
    // One byte more shows whether the cut falls between two lines.
    const buf = await readRange(fh, start - 1, st.size);
    const lineStart = buf.indexOf(0x0a) + 1;
    let from = lineStart;
    if (lineStart === 0 || !buf.toString("utf8", lineStart).trim()) {
      // One line fills the whole end of the log: show the end of that line, from a whole character.
      from = 1;
      while ((buf[from] & 0xc0) === 0x80) from++;
    }
    start += from - 1;
    return { text: buf.toString("utf8", from), cut: await startTimesBefore(fh, start, st.size), st };
  } finally {
    await fh.close();
  }
}

async function resolveRunLog(name, file) {
  if (!(await knownProject(name))) return { ok: false, status: 404, error: `unknown project ${name}` };
  if (typeof file !== "string" || !file) return { ok: false, status: 400, error: "file is required" };
  if (file.includes("\0") || file.includes("/") || file.includes("\\") || file === "." || file === ".." || file.includes("..")) {
    return { ok: false, status: 400, error: "file must be a plain log file name" };
  }
  if (!file.endsWith(".log")) return { ok: false, status: 400, error: "file must be a .log file" };
  if (file.endsWith("-retro.log")) return { ok: false, status: 400, error: "retro logs are read through their run, not directly" };

  const projectPath = join(ROOT, name);
  const logDir = join(projectPath, ".sandcastle", "logs");
  let realLogDir, realFile, st;
  try { realLogDir = await realpath(logDir); } catch { return { ok: false, status: 404, error: `no log ${file}` }; }
  try { realFile = await realpath(join(logDir, file)); } catch { return { ok: false, status: 404, error: `no log ${file}` }; }
  if (dirname(realFile) !== realLogDir || !realFile.endsWith(".log") || realFile.endsWith("-retro.log")) {
    return { ok: false, status: 400, error: "the file must be a non-retro .log file inside .sandcastle/logs/" };
  }
  try { st = await stat(realFile); } catch { return { ok: false, status: 404, error: `no log ${file}` }; }
  if (!st.isFile()) return { ok: false, status: 400, error: "file is not a regular file" };
  return { ok: true, projectPath, logDir, realLogDir, realFile };
}

function terminalSpawnError(err) {
  if (err?.code === "ENOENT") return "Configured terminal program was not found (ENOENT). Check terminal in palantir.config.json.";
  if (err?.code === "EACCES" || err?.code === "EPERM") return `Configured terminal program could not be executed (${err.code}). Check permissions and terminal in palantir.config.json.`;
  return `Could not start the configured terminal${err?.code ? ` (${err.code})` : ""}. Check terminal in palantir.config.json.`;
}

function sanitizeTerminalOutput(text, term, expandedCmd) {
  let out = String(text ?? "").trim().slice(0, 4096);
  if (!out) return "";
  const cmdNames = [expandedCmd, term.cmd, basename(expandedCmd), basename(term.cmd)];
  const argParts = term.args.filter((a) => a !== "{command}");
  const tokens = [...new Set([...cmdNames, ...argParts])]
    .filter((t) => typeof t === "string" && (t.length >= 4 || t.includes("/") || t.includes("\\")))
    .sort((a, b) => b.length - a.length);
  for (const tok of tokens) out = out.split(tok).join("[terminal]");
  for (const shortCmd of new Set(cmdNames.filter((t) => typeof t === "string" && t.length > 0 && t.length < 4 && !t.includes("/") && !t.includes("\\")))) {
    const escaped = shortCmd.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(`(^|\\n)${escaped}(?=:)`, "g"), "$1[terminal]");
  }
  return out.slice(0, 500);
}

// Starts a command (program and its arguments) in the developer's configured terminal, detached, never through a shell.
async function launchInTerminal(terminal, cwd, program, programArgs) {
  const term = parseTerminalConfig(terminal);
  if (term.status === "unset") return { ok: false, status: 409, error: "No terminal is configured in palantir.config.json." };
  if (term.status === "invalid") return { ok: false, status: 409, error: term.error };

  const cmd = expandHome(term.cmd);
  const args = term.args.flatMap((a) => (a === "{command}" ? [program, ...programArgs] : [a]));
  let dir, errPath, fd;
  try {
    dir = await mkdtemp(join(tmpdir(), "palantir-term-"));
    errPath = join(dir, "out.log");
    fd = openSync(errPath, "a+", 0o600);
  } catch (e) {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
    return { ok: false, status: 500, error: `Could not prepare terminal launch (${e?.code ?? "error"}).` };
  }
  const cleanup = () => rm(dir, { recursive: true, force: true }).catch(() => {});
  let child;
  try {
    child = spawn(cmd, args, { cwd, shell: false, detached: true, stdio: ["ignore", fd, fd] });
  } catch (e) {
    closeSync(fd);
    await cleanup();
    return { ok: false, status: 500, error: terminalSpawnError(e) };
  }
  closeSync(fd);

  return new Promise((finish) => {
    let done = false;
    const claim = () => {
      if (done) return false;
      done = true;
      clearTimeout(timer);
      return true;
    };
    const finalize = async (result) => {
      await cleanup();
      finish(result);
    };
    const timer = setTimeout(() => {
      if (!claim()) return;
      child.unref();
      finalize({ ok: true, status: 200 });
    }, TERMINAL_WAIT_MS);
    child.on("error", (e) => {
      if (!claim()) return;
      finalize({ ok: false, status: 500, error: terminalSpawnError(e) });
    });
    child.on("exit", async (code, signal) => {
      if (!claim()) return;
      if (code === 0) return finalize({ ok: true, status: 200 });
      let out = "";
      try { out = await readFile(errPath, "utf8"); } catch {}
      const msg = sanitizeTerminalOutput(out, term, cmd);
      const fallback = signal ? `The configured terminal exited with signal ${signal}.` : `The configured terminal exited with code ${code}.`;
      finalize({ ok: false, status: 500, error: msg || fallback });
    });
  });
}

// ---------- GET /chat-list and POST /chat: list and open a follow-up chat through the project's own Isengard ----------
const CHAT_NEEDS = "0.23.0";
async function fetchChatList(name, ticket) {
  if (typeof ticket !== "string" || !MERGE_TICKET.test(ticket)) {
    return { ok: false, status: 400, body: { error: "ticket must be <feature>/<NN> or <feature>/plan" } };
  }
  if (!(await knownProject(name))) {
    return { ok: false, status: 404, body: { error: `unknown project ${name}` } };
  }
  const projectPath = join(ROOT, name);
  const bin = join(projectPath, "node_modules", ".bin", "isengard");
  try { await stat(bin); } catch {
    return { ok: false, status: 409, body: { error: `${name} has no Isengard installed (node_modules/.bin/isengard)`, noIsengard: true } };
  }
  const version = await installedVersion(name);
  if (!versionAtLeast(version, CHAT_NEEDS)) {
    return {
      ok: false,
      status: 409,
      body: { error: `chat needs Isengard ${CHAT_NEEDS} or newer; ${name} has ${version ?? "an unknown version"}`, needs: CHAT_NEEDS, isengardVersion: version },
    };
  }
  const r = await runAttached(bin, ["chat", ticket, "--list", "--json"], projectPath);
  if (r.code !== 0) {
    return { ok: false, status: 409, body: { error: (r.err || r.out).trim() || `isengard exited with ${r.code ?? "an error"}` } };
  }
  let list;
  try { list = JSON.parse(r.out); } catch { list = null; }
  if (!list || typeof list !== "object" || Array.isArray(list) || !Array.isArray(list.conversations)) {
    return { ok: false, status: 409, body: { error: "isengard chat --list gave an answer Palantír could not read" } };
  }
  return { ok: true, projectPath, bin, list };
}

async function chatList(url, res) {
  const fetched = await fetchChatList(url.searchParams.get("project"), url.searchParams.get("ticket"));
  if (!fetched.ok) return reply(res, fetched.status, fetched.body);
  reply(res, 200, fetched.list);
}

async function openChat(req, res, config) {
  let input;
  try { input = JSON.parse(await readBody(req)); } catch { return reply(res, 400, { error: "the request body must be JSON" }); }
  const { project, ticket, conversation, model } = input ?? {};
  if (typeof conversation !== "string" || !conversation) return reply(res, 400, { error: "conversation is required" });
  if (model !== undefined && model !== null && (typeof model !== "string" || !model)) return reply(res, 400, { error: "model must be a model name" });
  const fetched = await fetchChatList(project, ticket);
  if (!fetched.ok) return reply(res, fetched.status, fetched.body);
  const entry = fetched.list.conversations.find((c) => typeof c?.id === "string" && c.id === conversation);
  if (!entry) return reply(res, 409, { error: `conversation ${conversation} is not in ${ticket}'s list` });
  if (entry.canOpen !== true) return reply(res, 409, { error: entry.reason || `conversation ${conversation} cannot be opened` });
  if (model !== undefined && model !== null) {
    const models = Array.isArray(entry.models) ? entry.models : [];
    if (!models.includes(model)) return reply(res, 409, { error: `model ${model} is not in the list for this conversation` });
  }
  const chatArgs = ["chat", ticket, "--conversation", entry.id];
  if (model !== undefined && model !== null) chatArgs.push("--model", model);
  const launched = await launchInTerminal(config.terminal, fetched.projectPath, fetched.bin, chatArgs);
  if (res.writableEnded) return;
  if (!launched.ok) return reply(res, launched.status, { error: launched.error });
  return reply(res, 200, { ok: true });
}

// ---------- POST /terminal: opens a run's log in the developer's configured terminal, detached, never through a shell ----------
async function openTerminal(req, res, config) {
  let input;
  try { input = JSON.parse(await readBody(req)); } catch { return reply(res, 400, { error: "the request body must be JSON" }); }
  const { project, file } = input ?? {};
  const resolved = await resolveRunLog(project, file);
  if (!resolved.ok) return reply(res, resolved.status, { error: resolved.error });

  const launched = await launchInTerminal(config.terminal, resolved.projectPath, "tail", ["-n", "+1", "-F", resolved.realFile]);
  if (res.writableEnded) return;
  if (!launched.ok) return reply(res, launched.status, { error: launched.error });
  return reply(res, 200, { ok: true });
}

async function serveActivity(url, res) {
  const name = url.searchParams.get("project"), file = url.searchParams.get("file");
  const resolved = await resolveRunLog(name, file);
  if (!resolved.ok) return reply(res, resolved.status, { error: resolved.error });
  const { projectPath, logDir, realLogDir, realFile } = resolved;

  let tail;
  try { tail = await readTail(realFile); } catch (e) {
    return e.code === "ENOENT" ? reply(res, 404, { error: `no log ${file}` }) : reply(res, 500, { error: `could not read ${file} (${e.code ?? "error"})` });
  }
  if (!tail) return reply(res, 400, { error: "file is not a regular file" });
  const parsed = parseActivity(tail.text, tail.cut);
  const session = await readSession(projectPath, logDir, { withActions: false });
  const currentLog = session?.state === "running" ? await findSessionLog(logDir, session.current) : null;
  const isSessionActive = Boolean(currentLog && file === currentLog && sessionRoleWorking(session));
  const runInfo = {
    file,
    agent: null,
    startedAt: parsed.startedAt,
    status: parsed.ended ?? (Date.now() - tail.st.mtimeMs < LIVE_WINDOW_MS || isSessionActive ? "running" : "stalled"),
  };
  const agentLine = parsed.entries.find((e) => e.kind === "phase" && /^\s+Agent: (.+)/.test(e.text));
  if (agentLine) runInfo.agent = agentLine.text.match(/^\s+Agent: (.+)/)[1];
  const records = await readRecords(join(projectPath, ".isengard", "runs.jsonl"));
  const rec = (parsed.startedAt || !isSessionActive) ? applyRecord(runInfo, records) : null;
  const sessionActive = isSessionActive && !rec;

  let retro = null;
  const retroFile = file.replace(/\.log$/, "-retro.log");
  try {
    const realRetro = await realpath(join(logDir, retroFile));
    if (dirname(realRetro) === realLogDir && realRetro.endsWith(".log")) {
      const rt = await readTail(realRetro);
      if (rt) {
        const rp = parseActivity(rt.text, rt.cut);
        const mainStart = Date.parse(parsed.startedAt);
        const retroStart = Date.parse(rp.startedAt);
        if (!Number.isFinite(mainStart) || !Number.isFinite(retroStart) || retroStart >= mainStart) {
          const retroStatus = rp.ended ?? (
            rec?.retro?.outcome === "done" ? "done"
              : rec?.retro?.outcome === "failed" ? "failed"
                : (!rec && (Date.now() - rt.st.mtimeMs < LIVE_WINDOW_MS || sessionActive)) ? "running" : "stalled"
          );
          retro = {
            entries: rp.entries,
            earlierAttempts: rp.earlierAttempts,
            status: retroStatus,
          };
        }
      }
    }
  } catch {}

  reply(res, 200, {
    entries: parsed.entries,
    earlierAttempts: parsed.earlierAttempts,
    status: runInfo.status,
    outcome: runInfo.outcome ?? null,
    sessionActive,
    retro,
  });
}

const whatsNextInFlight = new Map();
async function serveWhatsNext(_url, res, config) {
  const { enabled, error } = parseWhatsNext(config.whatsNext);
  if (!enabled) {
    return reply(res, 404, { error: error ?? 'What\'s next is off. Set "whatsNext": true in palantir.config.json to enable it.' });
  }
  const sessionSetting = JSON.stringify(config.sessionLessons);
  if (!whatsNextInFlight.has(sessionSetting)) {
    const pending = readWhatsNext({
      root: ROOT,
      places: config.places,
      sessionLessons: config.sessionLessons,
      helpers: {
        expandHome,
        isengardHome,
        installedVersion,
        versionAtLeast,
        TICKETS_NEEDS,
        readRecords,
        buildTickets,
        waitingOf,
        ideasFailure,
        ticketsDirOf,
      },
    }).finally(() => whatsNextInFlight.delete(sessionSetting));
    whatsNextInFlight.set(sessionSetting, pending);
  }
  const data = await whatsNextInFlight.get(sessionSetting);
  if (res.writableEnded) return;
  return reply(res, 200, data);
}

const html = new URL("./index.html", import.meta.url);
const postRoutes = new Map([
  ["/answer", answerQuestion], ["/action", runAction], ["/terminal", openTerminal], ["/chat", openChat],
]);
const readRoutes = new Map([
  ["/activity", serveActivity], ["/chat-list", chatList], ["/tickets", ticketList], ["/quota", quotaReport],
  ["/pulls", pullList], ["/fix-list", fixList], ["/ideas", ideaList], ["/file", serveFile],
  ["/whats-next", serveWhatsNext],
]);

function refuseRequest(req, res, error) {
  const [path] = req.url.split("?", 1);
  if (postRoutes.has(path) || readRoutes.has(path) || req.url.startsWith("/state")) {
    return reply(res, 403, { error });
  }
  res.writeHead(403, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
  res.end(`Palantír refused this request. ${addressHelp}\n`);
}

async function handle(req, res) {
  const { config, error: configError } = await loadConfig();
  const { addresses, error: allowedAddressesError } = parseAllowedAddresses(config.allowedAddresses);
  const access = requestAccess(req, addresses);
  if (access.error) return refuseRequest(req, res, access.error);

  const post = req.method === "POST" && postRoutes.get(req.url);
  if (post) {
    // A cross-site browser cannot send JSON without a preflight, which Palantír never approves.
    if (!/^application\/json\s*(;|$)/i.test(req.headers["content-type"] ?? "")) {
      return reply(res, 403, { error: "the request must be JSON (content-type: application/json)" });
    }
    if (access.otherDevice && (post === openTerminal || post === openChat)) {
      return reply(res, 403, { error: "Open terminal windows from Palantír on its own computer." });
    }
    return post(req, res, config);
  }
  const [path, query] = req.url.split("?", 2);
  if (req.method === "GET" && (query !== undefined || path === "/activity" || path === "/chat-list" || path === "/whats-next")) {
    const read = readRoutes.get(path);
    if (read) return read(new URL(req.url, "http://localhost"), res, config);
  }
  if (req.url.startsWith("/state")) {
    const state = await scan(config);
    state.config.allowedAddressesError = configError ?? allowedAddressesError;
    return reply(res, 200, { ...state, otherDevice: access.otherDevice });
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(await readFile(html));
}

const server = createServer((req, res) => {
  // One request that fails must not stop the server.
  handle(req, res).catch((e) => {
    console.error(`${req.method} ${req.url.split("?")[0]} failed: ${e?.stack ?? e}`);
    if (res.headersSent) res.destroy();
    else reply(res, 500, { error: "Palantír could not answer this request" });
  });
});
server.listen(PORT, "127.0.0.1", () => console.log(`Palantír: http://localhost:${server.address().port}  (scanning ${ROOT})`));
