import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import type { AgentProvider, SandboxProvider } from "@ai-hero/sandcastle";
import { basename, join } from "node:path";
import { refusalCheck } from "./agents.ts";
import { dockerProblem, type DockerRunner } from "./adapters/docker-ready.ts";
import { dockerGlossaryProblem, resolveGlossary } from "./adapters/glossary.ts";
import { claimHolder, tryClaimProject } from "./adapters/project-claim.ts";
import { holdCodexForWork, releaseIfThrows, type CodexHoldHandle } from "./adapters/codex-hold.ts";
import { checkQuotaBeforeRun, chooseModelBeforeRun } from "./adapters/quota-check.ts";
import type { QuotaReader } from "./adapters/run-failure.ts";
import { resumeProvider } from "./choice.ts";
import { loadFeatureConfig } from "./adapters/feature-config.ts";
import { analysisEnvPreflight } from "./adapters/analysis-env.ts";
import type { Config } from "./config.ts";
import { featureOfTicketId } from "./core/feature-branch.ts";
import { commitPrefix } from "./core/commit-key.ts";
import { ticketKey } from "./core/ticket-key.ts";
import type { ClaimHandle } from "./core/claim.ts";
import { git, gitOk } from "./git.ts";
import { fix, type FixOptions } from "./adapters/fix.ts";
import { merge, type MergeOptions } from "./merge.ts";
import { plan, PLAN_PIPELINE } from "./plan.ts";
import { asPublisher, type PullRequestOpener } from "./publisher.ts";
import { appendRecord, lastAskedRun, openQuestionRecords, RECORD_SCHEMA_VERSION, RECORDS_DIR } from "./records.ts";
import type { AgentSettings, ProviderName } from "./roles.ts";
import { modelForRole, preflight, roleModels, run, toChosenModel, type ChosenModel } from "./session.ts";
import { ANSWERED_PLAN_STATUS, ANSWERED_STATUS, listTickets, normalizeId, parseOpenQuestion, planTicket, withAnswer, type Ticket } from "./tickets.ts";

export interface AnswerOptions {
  /** The project's root directory. */
  cwd: string;
  /** A ticket id as the records use it, `<feature>/<NN>`, or a feature name for the Question on its spec. */
  ticket: string;
  text: string;
  /** Record the answer only; start nothing. */
  noResume?: boolean;
  /** `--ignore-quota`: skip the quota check and pass through to what is resumed, including limits just hit. */
  ignoreQuota?: boolean;
  log?: (line: string) => void;
  warn?: (line: string) => void;
  /** Overrides, for tests: passed on to the resumed session. */
  agent?: (role: string, settings: AgentSettings) => AgentProvider;
  sandbox?: SandboxProvider;
  publisher?: PullRequestOpener;
  rolesDir?: string;
  now?: () => Date;
  readQuota?: QuotaReader;
  providerRefusal?: (provider: ProviderName) => string | undefined;
  /** Runs `docker` for the Docker check before the resume; for tests. */
  dockerRunner?: DockerRunner;
}

export interface AnswerResult {
  ticket: string;
  question: number;
  branch: string;
  /** The commit on the ticket branch that holds the answer. */
  commit: string;
  /** Whether a session was started to resume the ticket. */
  resumed: boolean;
}

/** The roles that work on a ticket's open pull request, on its own branch from `origin`: a resume of theirs goes to `merge()` or `fix()`. */
const PULL_REQUEST_ROLES = new Set(["merger", "fixer"]);

/** Hands an answered Question of the merger or the fixer back to its command. */
function resumePullRequest(role: string, options: MergeOptions & FixOptions): Promise<unknown> {
  return role === "fixer" ? fix(options) : merge(options);
}

/** Whether the shared glossary, Docker and Claude Code's sign-in let the resume start; checks the host file first, then Docker, then container visibility. */
async function environmentResumable(
  options: AnswerOptions,
  config: Config,
  provider: ProviderName,
): Promise<{ resume: boolean; hold?: string }> {
  let glossaryPath: string | undefined;
  if (config.glossary !== undefined) {
    const resolved = resolveGlossary(options.cwd, config.glossary);
    if (!resolved.ok) {
      return { resume: false, hold: `The answer is recorded but nothing was started: ${resolved.problem}` };
    }
    glossaryPath = resolved.path;
  }
  if (config.sandbox !== "docker") {
    const refusal = provider === "claude-code" ? refusalCheck(options, config)(provider) : undefined;
    if (refusal === undefined) return { resume: true };
    return { resume: false, hold: `The answer is recorded but nothing was started: ${refusal}` };
  }
  const why = await dockerProblem({ cwd: options.cwd, providers: [provider], run: options.dockerRunner });
  if (why !== undefined) {
    // The message ends by saying to run Isengard again: `isengard run` then picks the ticket up, `isengard plan` the spec.
    return { resume: false, hold: `The answer is recorded but nothing was started: ${why}` };
  }
  if (glossaryPath === undefined) return { resume: true };
  const glossaryWhy = await dockerGlossaryProblem({
    cwd: options.cwd,
    glossary: glossaryPath,
    run: options.dockerRunner,
  });
  if (glossaryWhy === undefined) return { resume: true };
  return { resume: false, hold: `The answer is recorded but nothing was started: ${glossaryWhy.message}` };
}

/** Whether the resume can start now; when not, what to tell the developer. A resume on Codex holds it from here on. */
interface Resumable {
  resume: boolean;
  hold?: string;
  /** The Codex hold taken for the resume, handed to the command that carries on. */
  codexHold?: CodexHoldHandle;
  /** The decided first-role model for a ticket or plan resume. */
  firstRoleModel?: ChosenModel;
}

interface AskedRole {
  number: number;
  text: string;
  role: string;
  small?: true;
}

/** What starts the resume later, when it could not start now; `when` says what a spec's command has to wait for. */
function nextStep(onSpec: boolean, role: string, id: string, when: string): string {
  if (!onSpec) return `The next \`isengard run\` or watch check will resume ${id}.`;
  return `Run \`isengard ${role === "merger" ? `merge ${id}/plan` : `plan ${id}`}\` to continue ${when}.`;
}

/** Whether the session that resumes the ticket can start now; when not, what to tell the developer. */
async function checkResumable(
  options: AnswerOptions,
  config: Config,
  asked: AskedRole,
  questionId: string,
  id: string,
  onSpec: boolean,
): Promise<Resumable> {
  try {
    // The merger and the fixer work on the ticket's own branch from `origin`: the developer's checkout may be anywhere.
    if (!PULL_REQUEST_ROLES.has(asked.role)) preflight(options.cwd, config.baseBranch);
  } catch (error) {
    return {
      resume: false,
      hold: `The answer is recorded but nothing was started: ${(error as Error).message}${onSpec ? "" : " Then run `isengard run` to pick the ticket up."}`,
    };
  }
  const lastAsked = lastAskedRun(options.cwd, questionId);
  const primary = config.providers.at(0) ?? "claude-code";
  const provider = lastAsked ? resumeProvider(config.providers, lastAsked).provider : primary;
  let codexHold: CodexHoldHandle | undefined;
  try {
    // Taken before the quota check, as a ticket's pipeline does; the command that carries on keeps it.
    codexHold = await holdCodexForWork({ cwd: options.cwd, ticket: questionId, provider, now: options.now });
  } catch (error) {
    return { resume: false, hold: `The answer is recorded but nothing was started: ${(error as Error).message} ${nextStep(onSpec, asked.role, id, "once Codex is free")}` };
  }
  const next = nextStep(onSpec, asked.role, id, "after the reset");
  const checked = await releaseIfThrows(codexHold, () => quotaAndEnvironment(options, config, asked, provider, next));
  if (!checked.resume || codexHold === undefined) {
    codexHold?.release();
    return checked;
  }
  return { ...checked, codexHold };
}

type ResumeQuotaDecision =
  | { readonly ok: true; readonly firstRoleModel?: ChosenModel }
  | { readonly ok: false; readonly reason: string };

async function checkResumeQuota(
  options: AnswerOptions,
  config: Config,
  asked: AskedRole,
  provider: ProviderName,
): Promise<ResumeQuotaDecision> {
  const shared = {
    cwd: options.cwd,
    provider,
    minQuotaPercent: config.minQuotaPercent,
    ...(options.ignoreQuota ? { ignoreQuota: true } : {}),
    now: options.now ? options.now() : new Date(),
    ...(options.readQuota ? { readQuota: options.readQuota } : {}),
  };
  if (PULL_REQUEST_ROLES.has(asked.role)) {
    const checked = await checkQuotaBeforeRun({
      ...shared,
      model: modelForRole(config, provider, asked.role, options.rolesDir, asked.small),
    });
    return checked.ok ? { ok: true } : { ok: false, reason: checked.low.reason };
  }
  const models = roleModels(config, provider, asked.role, options.rolesDir, asked.small);
  if (!models) return { ok: true };
  const decision = await chooseModelBeforeRun({
    ...shared,
    model: models.model,
    secondModel: models.secondModel,
  });
  return decision.ok
    ? { ok: true, firstRoleModel: toChosenModel(asked.role, provider, decision) }
    : { ok: false, reason: decision.low.reason };
}

/** The quota and environment checks of a resume on `provider`. */
async function quotaAndEnvironment(
  options: AnswerOptions,
  config: Config,
  asked: AskedRole,
  provider: ProviderName,
  next: string,
): Promise<{ resume: boolean; hold?: string; firstRoleModel?: ChosenModel }> {
  const quotaCheck = await checkResumeQuota(options, config, asked, provider);
  if (!quotaCheck.ok) {
    return {
      resume: false,
      hold: `The answer is recorded, but the resume did not start: ${quotaCheck.reason}. ${next}`,
    };
  }
  const env = await environmentResumable(options, config, provider);
  return env.resume && quotaCheck.firstRoleModel !== undefined
    ? { ...env, firstRoleModel: quotaCheck.firstRoleModel }
    : env;
}

/** The message of the commit that records an answer: it starts with the ticket key's prefix when there is a key. */
function answerCommitMessage(config: Config, ticket: Ticket, question: number): string {
  const key = ticketKey(config.ticketKey, ticket.feature);
  const message = `Answer question ${String(question)} on ${ticket.id}`;
  return key === undefined ? message : `${commitPrefix(key)}${message}`;
}

/**
 * Records an answer under the ticket's open Question, on the ticket branch, in a temporary worktree so the
 * developer's checkout is never touched. Then resumes the ticket in a session of its own, unless told not to,
 * a session is already running, or the session's preconditions fail (the answer stays recorded).
 */
export async function answer(options: AnswerOptions): Promise<AnswerResult> {
  const log = options.log ?? console.log;
  const { cwd } = options;
  const id = normalizeId(options.ticket);
  const text = options.text.trim();
  if (text === "") throw new Error("The answer is empty. Give the answer as text, with --file, or on standard input.");

  const onSpec = !id.includes("/");
  if (onSpec && (!/^[^\\]+$/.test(id) || id === "." || id === "..")) {
    throw new Error(`"${id}" is not a feature name or a ticket id.`);
  }
  const { config } = loadFeatureConfig(cwd, {
    rolesDir: options.rolesDir,
    pipeline: onSpec ? PLAN_PIPELINE : undefined,
    named: onSpec ? id : featureOfTicketId(id),
    fromWatch: true,
    preflight: analysisEnvPreflight(options.warn),
  });
  const watchBase = join(cwd, RECORDS_DIR, "base");
  const lookupDirs =
    claimHolder(cwd)?.command === "watch" && existsSync(watchBase) ? [watchBase, cwd] : [cwd];
  let ticket: Ticket;
  if (onSpec) {
    ticket = planTicket(config, id);
    if (!lookupDirs.some((d) => existsSync(join(d, ticket.path)))) {
      throw new Error(`No ticket ${id} and no spec for a feature of that name.`);
    }
  } else {
    const found = lookupDirs.flatMap((d) => listTickets(d, config)).find((t) => t.id === id);
    if (!found) throw new Error(`No ticket ${id}. Use <feature>/<NN>, as in the records.`);
    ticket = found;
  }
  const subject = onSpec ? `The spec of ${id}` : `Ticket ${id}`;
  const questionId = ticket.id;
  if (!gitOk(cwd, "rev-parse", "--verify", "--quiet", `refs/heads/${ticket.branch}`)) {
    throw new Error(`${subject} has no branch ${ticket.branch} here, so nothing is waiting for an answer.`);
  }
  const asked = openQuestionRecords(cwd).get(questionId);
  if (!asked) throw new Error(`${subject} has no open Question.`);
  // The resume is settled before the answer is recorded: this process holds the project from here on, or it does not.
  let held: ClaimHandle | undefined;
  let heldByOther: string | undefined;
  if (!options.noResume) {
    const claimed = tryClaimProject(cwd, "answer", log);
    if (claimed.taken) held = claimed.handle;
    else if (onSpec) throw new Error(claimed.refusal);
    else {
      heldByOther =
        claimHolder(cwd)?.command === "watch"
          ? `A watch is running in this project; it will resume ${id} at its next check.`
          : "A session is running in this project, so nothing was started. The next `isengard run` will pick the ticket up.";
    }
  }
  let codexHold: CodexHoldHandle | undefined;
  try {
    let commit: string;
    let number: number;
    let resume = false;
    let hold: string | undefined;
    let firstRoleModel: ChosenModel | undefined;
    const worktree = mkdtempSync(join(tmpdir(), `isengard-answer-${basename(cwd)}-`));
    try {
      try {
        git(cwd, "worktree", "add", "--quiet", worktree, ticket.branch);
      } catch (error) {
        throw new Error(
          `Cannot open branch ${ticket.branch} in a temporary worktree (is it checked out somewhere else?): ${(error as Error).message}`,
        );
      }
      const file = join(worktree, ticket.path);
      const current = readFileSync(file, "utf8");
      const open = parseOpenQuestion(current);
      if (!open || open.number !== asked.number) {
        throw new Error(`${subject} has no open Question on branch ${ticket.branch}; the records and the branch disagree.`);
      }
      const now = options.now ? options.now() : new Date();
      const readyStatus = asked.publicationStatus ?? (onSpec ? ANSWERED_PLAN_STATUS : ANSWERED_STATUS);
      writeFileSync(file, withAnswer(current, open.number, text, now.toISOString().slice(0, 10), readyStatus));
      git(worktree, "--literal-pathspecs", "add", "--", ticket.path);
      git(worktree, "commit", "--quiet", "-m", answerCommitMessage(config, ticket, open.number));
      commit = git(worktree, "rev-parse", "HEAD");
      number = open.number;
      if (options.noResume) hold = undefined;
      else if (heldByOther) hold = heldByOther;
      else ({ resume, hold, codexHold, firstRoleModel } = await checkResumable(options, config, { ...asked, ...(ticket.small ? { small: true as const } : {}) }, questionId, id, onSpec));
      appendRecord(cwd, {
        schemaVersion: RECORD_SCHEMA_VERSION,
        kind: "answer",
        project: basename(cwd),
        ticket: questionId,
        question: open.number,
        text,
        answeredAt: now.toISOString(),
        ...(asked.role === "merger" ? { commit } : {}),
        resumed: resume,
      });
      log(`Answered question ${open.number} on ${id}, committed on ${ticket.branch}.`);
      log("The answer is published with the ticket when its pull request opens: keep private details out of it.");
      if (hold) log(hold);
      else if (resume) log(`Resuming ${id}.`);
    } finally {
      if (!gitOk(cwd, "worktree", "remove", "--force", worktree)) rmSync(worktree, { recursive: true, force: true });
      gitOk(cwd, "worktree", "prune");
    }
    const forwarded = {
      cwd,
      startedBy: "answer" as const,
      codexHold,
      log,
      ...(held ? { claim: held } : {}),
      ...(options.warn ? { warn: options.warn } : {}),
      ...(options.agent ? { agent: options.agent } : {}),
      ...(options.sandbox ? { sandbox: options.sandbox } : {}),
      ...(options.ignoreQuota ? { ignoreQuota: true } : {}),
      ...(options.now ? { now: options.now } : {}),
      ...(options.readQuota ? { readQuota: options.readQuota } : {}),
      ...(options.providerRefusal ? { providerRefusal: options.providerRefusal } : {}),
      ...(options.rolesDir ? { rolesDir: options.rolesDir } : {}),
      ...(options.dockerRunner ? { dockerRunner: options.dockerRunner } : {}),
    };
    if (resume && PULL_REQUEST_ROLES.has(asked.role)) {
      const publisher = asPublisher(options.publisher);
      await resumePullRequest(asked.role, {
        ticket: questionId,
        ...(publisher ? { publisher } : {}),
        quotaChecked: true,
        ...forwarded,
      });
    } else if (resume && onSpec) {
      await plan({
        feature: id,
        resume: true,
        ...(options.publisher ? { publisher: options.publisher } : {}),
        ...(firstRoleModel !== undefined ? { firstRoleModel } : {}),
        ...forwarded,
      });
    } else if (resume) {
      await run({
        dryRun: false,
        only: id,
        ...(options.publisher ? { publisher: options.publisher } : {}),
        ...(firstRoleModel !== undefined ? { firstRoleModel } : {}),
        ...forwarded,
      });
    }
    return { ticket: questionId, question: number, branch: ticket.branch, commit, resumed: resume };
  } finally {
    codexHold?.release();
    held?.release();
  }
}
