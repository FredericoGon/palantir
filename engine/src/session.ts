import { createSandbox, type AgentProvider, type SandboxProvider } from "@ai-hero/sandcastle";
import { buildAgent, buildSandbox, withRunTotals } from "./agents.ts";
import { basename } from "node:path";
import { loadConfig, type Config } from "./config.ts";
import { git, gitOk } from "./git.ts";
import { ghPublisher, type Publisher } from "./publisher.ts";
import { appendRecord, sumUsage, UNKNOWN_TOKENS, RECORD_SCHEMA_VERSION, type Tokens } from "./records.ts";
import { buildPrompt, type AgentSettings } from "./roles.ts";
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
  agent?: (role: string, settings: AgentSettings) => AgentProvider;
  sandbox?: SandboxProvider;
  publisher?: Publisher;
}

export interface RunResult {
  ready: Ticket[];
  results: { ticket: Ticket; outcome: Outcome; pullRequest?: string; error?: string }[];
  skipped: { ticket: Ticket; reason: string }[];
}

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
      results.push({ ticket, ...(await runTicket(options, ticket, config)) });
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

interface RoleRun {
  role: string;
  provider: string;
  model: string;
  startedAt: string;
  endedAt: string;
  tokens: Tokens;
  commits: string[];
}

async function runTicket(
  options: RunOptions,
  ticket: Ticket,
  config: Config,
): Promise<{ outcome: Outcome; pullRequest?: string }> {
  const log = options.log ?? console.log;
  const cwd = options.cwd;
  const { baseBranch, pipeline } = config;
  const agentFor = (role: string) => (options.agent ?? buildAgent)(role, config.agents[role]);
  const runs: RoleRun[] = [];
  let outcome: Outcome = "failed";
  let pullRequest: string | undefined;
  try {
    const sandbox = await createSandbox({
      branch: ticket.branch,
      baseBranch,
      sandbox: options.sandbox ?? (await buildSandbox(config.sandbox)),
      cwd,
      hooks: config.setup.length
        ? { sandbox: { onSandboxReady: config.setup.map((command) => ({ command })) } }
        : undefined,
      copyToWorktree: config.copyToWorktree.length ? config.copyToWorktree : undefined,
    });
    try {
      for (const role of pipeline) {
        const previous = runs[runs.length - 1];
        if (previous && previous.commits.length === 0) break;
        const { agent, tokens } = withRunTotals(agentFor(role));
        const run: RoleRun = {
          role,
          provider: agent.name,
          model: config.agents[role].model,
          startedAt: new Date().toISOString(),
          endedAt: "",
          tokens: { ...UNKNOWN_TOKENS },
          commits: [],
        };
        runs.push(run);
        try {
          const result = await sandbox.run({
            agent,
            prompt: buildPrompt(role, { projectDir: cwd, ticket, baseBranch }),
            name: `${role}-${ticket.feature}-${ticket.number}`,
          });
          run.commits = result.commits.map((c) => c.sha);
          run.tokens = tokens() ?? sumUsage(result.iterations);
        } finally {
          run.endedAt = new Date().toISOString();
        }
      }
    } finally {
      await sandbox.close();
    }

    if (!runs.some((r) => r.commits.length > 0)) {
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
    if (runs.length === 0) {
      const now = new Date().toISOString();
      runs.push({
        role: pipeline[0],
        provider: agentFor(pipeline[0]).name,
        model: config.agents[pipeline[0]].model,
        startedAt: now,
        endedAt: now,
        tokens: { ...UNKNOWN_TOKENS },
        commits: [],
      });
    }
    for (const r of runs) {
      appendRecord(cwd, {
        schemaVersion: RECORD_SCHEMA_VERSION,
        project: basename(cwd),
        ticket: ticket.id,
        ticketPath: ticket.path,
        role: r.role,
        provider: r.provider,
        model: r.model,
        startedAt: r.startedAt,
        endedAt: r.endedAt,
        outcome,
        tokens: r.tokens,
        branch: ticket.branch,
        commits: r.commits,
        pullRequest: pullRequest ?? null,
      });
    }
  }
}
