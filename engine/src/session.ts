import { claudeCode, createSandbox, type AgentProvider, type SandboxProvider } from "@ai-hero/sandcastle";
import { bwrap } from "@ai-hero/sandcastle/sandboxes/bwrap";
import { basename } from "node:path";
import { loadConfig } from "./config.ts";
import { git, gitOk } from "./git.ts";
import { ghPublisher, type Publisher } from "./publisher.ts";
import { appendRecord, sumUsage, UNKNOWN_TOKENS, RECORD_SCHEMA_VERSION, type Tokens } from "./records.ts";
import { buildPrompt } from "./roles.ts";
import { findReadyTickets, statusOnBranch, type Ticket } from "./tickets.ts";

export type Outcome = "done" | "blocked" | "no-commits" | "failed";

export interface RunOptions {
  /** The project's root directory. */
  cwd: string;
  dryRun: boolean;
  /** Limits how many tickets this session takes; overrides the config's `maxTickets`. */
  maxTickets?: number;
  log?: (line: string) => void;
  warn?: (line: string) => void;
  /** Overrides, for tests: the agent a role runs with, the sandbox and the publisher. */
  agent?: (role: string) => AgentProvider;
  /** The model name to record when `agent` is overridden. */
  model?: string;
  sandbox?: SandboxProvider;
  publisher?: Publisher;
}

export interface RunResult {
  ready: Ticket[];
  results: { ticket: Ticket; outcome: Outcome; pullRequest?: string; error?: string }[];
  skipped: { ticket: Ticket; reason: string }[];
}

const ROLE = "implementer";
const DEFAULT_MODEL = "sonnet";

function preflight(cwd: string, baseBranch: string): void {
  const current = git(cwd, "branch", "--show-current");
  if (current !== baseBranch) {
    throw new Error(`Check out ${baseBranch} first (on ${current || "a detached HEAD"}). Ticket branches are cut from it.`);
  }
  if (git(cwd, "status", "--porcelain", "--untracked-files=no") !== "") {
    throw new Error(
      `Commit or stash your changes to tracked files first. Ticket branches are cut from ${baseBranch} as it is committed.`,
    );
  }
}

export async function run(options: RunOptions): Promise<RunResult> {
  const log = options.log ?? console.log;
  const warn = options.warn ?? console.warn;
  const config = loadConfig(options.cwd);
  if (!options.dryRun) preflight(options.cwd, config.baseBranch);
  const { ready, skipped, warnings } = findReadyTickets(options.cwd, config);

  for (const message of warnings) warn(`Warning: ${message}`);
  for (const { ticket, reason } of skipped) log(`Skipping ${ticket.path}: ${reason}`);

  if (ready.length === 0) log("No ready tickets.");
  else log(`Ready tickets:\n${ready.map((t) => `  ${t.path} -> ${t.branch}`).join("\n")}`);

  if (options.dryRun) return { ready, results: [], skipped };

  const results: RunResult["results"] = [];
  const limit = options.maxTickets ?? config.maxTickets ?? ready.length;
  const taken = ready.slice(0, limit);
  const skippedForLimit = ready
    .slice(limit)
    .map((ticket) => ({ ticket, reason: `maximum of ${limit} tickets per session reached` }));
  for (const ticket of taken) {
    log(`\n=== ${ticket.path} on ${ticket.branch}`);
    try {
      results.push({ ticket, ...(await runTicket(options, ticket, config.baseBranch)) });
    } catch (error) {
      warn(`Ticket ${ticket.path} failed: ${(error as Error).message}`);
      removeIfEmpty(options.cwd, ticket.branch, config.baseBranch);
      results.push({ ticket, outcome: "failed", error: (error as Error).message });
    }
  }
  const allSkipped = [...skipped, ...skippedForLimit];
  log(summary(results, allSkipped));
  return { ready, results, skipped: allSkipped };
}

function summary(results: RunResult["results"], skipped: RunResult["skipped"]): string {
  const lines = ["\n=== Summary"];
  const section = (title: string, items: string[]) => {
    lines.push(`${title}:`);
    lines.push(...(items.length ? items.map((i) => `  ${i}`) : ["  none"]));
  };
  const withPr = (outcome: Outcome) =>
    results.filter((r) => r.outcome === outcome).map((r) => `${r.ticket.path}: ${r.pullRequest}`);
  section("Pull requests opened", withPr("done"));
  section("Draft pull requests opened", withPr("blocked"));
  section(
    "Skipped",
    [
      ...skipped.map((s) => `${s.ticket.path}: ${s.reason}`),
      ...results.filter((r) => r.outcome === "no-commits").map((r) => `${r.ticket.path}: no commits, branch removed`),
    ],
  );
  section(
    "Failed",
    results.filter((r) => r.outcome === "failed").map((r) => `${r.ticket.path}: ${r.error}`),
  );
  return lines.join("\n");
}

/** A failed run that committed nothing must not leave a branch that looks awaiting review. */
function removeIfEmpty(cwd: string, branch: string, baseBranch: string): void {
  if (!gitOk(cwd, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`)) return;
  if (git(cwd, "rev-list", "--count", `${baseBranch}..${branch}`) === "0") gitOk(cwd, "branch", "-D", branch);
}

async function runTicket(
  options: RunOptions,
  ticket: Ticket,
  baseBranch: string,
): Promise<{ outcome: Outcome; pullRequest?: string }> {
  const log = options.log ?? console.log;
  const cwd = options.cwd;
  const agent = (options.agent ?? (() => claudeCode(DEFAULT_MODEL)))(ROLE);
  const startedAt = new Date().toISOString();
  let outcome: Outcome = "failed";
  let tokens: Tokens = { ...UNKNOWN_TOKENS };
  let commits: string[] = [];
  let pullRequest: string | undefined;
  try {
    const sandbox = await createSandbox({
      branch: ticket.branch,
      baseBranch,
      sandbox: options.sandbox ?? bwrap(),
      cwd,
    });
    try {
      const result = await sandbox.run({
        agent,
        prompt: buildPrompt(ROLE, { projectDir: cwd, ticket, baseBranch }),
        name: `${ROLE}-${ticket.feature}-${ticket.number}`,
      });
      commits = result.commits.map((c) => c.sha);
      tokens = sumUsage(result.iterations);
    } finally {
      await sandbox.close();
    }

    if (commits.length === 0) {
      git(cwd, "branch", "-D", ticket.branch);
      log(`No commits for ${ticket.path}; branch removed so it can be tried again.`);
      outcome = "no-commits";
      return { outcome };
    }

    const status = statusOnBranch(cwd, ticket.branch, ticket);
    const done = status === "done";
    pullRequest = await (options.publisher ?? ghPublisher).openPullRequest({
      cwd,
      branch: ticket.branch,
      base: baseBranch,
      title: `${ticket.feature}: ${ticket.title}`,
      body: [
        `Implements \`${ticket.path}\`.`,
        "",
        done
          ? "The agent marked the ticket done. Review the code and the ticket's ticked acceptance criteria."
          : `**The agent could not finish this ticket.** Its status is \`${status ?? "unknown"}\`; see \`## Comments\` in the ticket file.`,
      ].join("\n"),
      draft: !done,
    });
    log(`${done ? "Pull request" : "Draft pull request"} opened: ${pullRequest}`);
    outcome = done ? "done" : "blocked";
    return { outcome, pullRequest };
  } finally {
    appendRecord(cwd, {
      schemaVersion: RECORD_SCHEMA_VERSION,
      project: basename(cwd),
      ticket: ticket.id,
      ticketPath: ticket.path,
      role: ROLE,
      provider: agent.name,
      model: options.agent ? (options.model ?? null) : DEFAULT_MODEL,
      startedAt,
      endedAt: new Date().toISOString(),
      outcome,
      tokens,
      branch: ticket.branch,
      commits,
      pullRequest: pullRequest ?? null,
    });
  }
}
