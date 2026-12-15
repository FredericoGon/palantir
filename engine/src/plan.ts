import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { loadConfig, type Config } from "./config.ts";
import { resumeProvider } from "./choice.ts";
import { checkProvider, ownInterrupts, preflight, removeIfEmpty, runTicket, type Outcome, type RunOptions, type RunResult } from "./session.ts";
import { underClaim } from "./adapters/project-claim.ts";
import { StatusWriter } from "./status.ts";
import { branchExists, parseStatus, planTicket, resumeFor } from "./tickets.ts";
import type { TicketRecord } from "./records.ts";

export const PLAN_PIPELINE = ["planner", "reviewer"];

export interface PlanOptions extends Omit<RunOptions, "dryRun" | "maxTickets" | "ticket" | "only" | "cap" | "watch"> {
  /** The feature whose spec is split into tickets. */
  feature: string;
  /** Continue a plan whose Question on the spec was answered, from the role that asked; used by `isengard answer`. */
  resume?: boolean;
}

export interface PlanResult {
  feature: string;
  outcome: Outcome;
  pullRequest?: string;
  question?: TicketRecord["question"];
  status?: string;
  error?: string;
}

/**
 * Why a feature cannot be planned now, or undefined when it can: its spec must be `ready-for-planner`, and it must
 * have no `issues/` folder and no plan branch. Whether a session holds the project is the claim's business.
 */
export function planRefusal(cwd: string, feature: string, branch: string): string | undefined {
  const spec = `.scratch/${feature}/spec.md`;
  if (!/^[^/\\]+$/.test(feature) || feature === "." || feature === "..") return `"${feature}" is not a feature name. Usage: isengard plan <feature>`;
  if (!existsSync(join(cwd, spec))) return `${feature} has no spec at ${spec}.`;
  const status = parseStatus(readFileSync(join(cwd, spec), "utf8"));
  if (status !== "ready-for-planner") {
    return `The spec ${spec} has status ${status || "missing"}, not ready-for-planner. Set it when the spec is ready to be split.`;
  }
  if (existsSync(join(cwd, ".scratch", feature, "issues"))) {
    return `${feature} already has tickets (.scratch/${feature}/issues/); planning does not add to them.`;
  }
  if (branchExists(cwd, branch)) {
    return `The plan branch ${branch} already exists, so ${feature} is planned or being planned. Delete it to plan again.`;
  }
  return undefined;
}

/**
 * Runs one planning session: the planner, then the reviewer, on the plan branch, and opens a pull request titled
 * `<feature>: tickets` when they leave commits and no open Question. Refuses, starting nothing, when the feature
 * cannot be planned now.
 */
export async function plan(options: PlanOptions): Promise<PlanResult> {
  const log = options.log ?? console.log;
  const { cwd, feature } = options;
  const config = loadConfig(cwd, options.rolesDir, PLAN_PIPELINE);
  if (!/^[^/\\]+$/.test(feature) || feature === "." || feature === "..") {
    throw new Error(`"${feature}" is not a feature name. Usage: isengard plan <feature>`);
  }
  return underClaim(cwd, "plan", log, options.claim !== undefined, () => planClaimed(options, config));
}

async function planClaimed(options: PlanOptions, config: Config): Promise<PlanResult> {
  const log = options.log ?? console.log;
  const warn = options.warn ?? console.warn;
  const { cwd, feature } = options;
  let ticket = planTicket(config, feature);
  if (options.resume) {
    const resume = resumeFor(cwd, cwd, ticket);
    if (!resume) throw new Error(`The plan branch ${ticket.branch} has no answered Question to continue from.`);
    ticket = { ...ticket, resume };
  } else {
    const refusal = planRefusal(cwd, feature, ticket.branch);
    if (refusal) throw new Error(refusal);
  }
  const provider = ticket.resume ? resumeProvider(config.providers, ticket.resume).provider : config.providers[0]!;
  checkProvider(options, provider);
  if (options.checkout === undefined) preflight(cwd, config.baseBranch);

  const interrupts = ownInterrupts({ ...options, dryRun: false }, log, true);
  const runOptions: RunOptions = { ...interrupts.options, startedBy: options.startedBy ?? "plan" };
  const session = randomUUID();
  const status = new StatusWriter(cwd, session, [ticket], [], options.statusRefreshMs);
  const setupIssues: RunResult["setupIssues"] = [];
  let result: PlanResult;
  try {
    log(`\n=== Planning ${feature} on ${ticket.branch}`);
    status.startTicket(ticket, PLAN_PIPELINE);
    try {
      result = { feature, ...(await runTicket(runOptions, ticket, config, session, status, setupIssues, provider)) };
    } catch (error) {
      warn(`Planning ${feature} failed: ${(error as Error).message}`);
      removeIfEmpty(cwd, ticket.branch, config.baseBranch);
      result = { feature, outcome: "failed", error: (error as Error).message };
    }
    status.finishTicket(ticket, result.outcome, result.pullRequest ?? null);
  } finally {
    interrupts.release();
    status.end();
  }
  for (const issue of setupIssues) log(`Setup issue: ${issue.summary}: ${issue.file}`);
  return result;
}
