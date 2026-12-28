import type { AgentProvider, IterationUsage, Sandbox } from "@ai-hero/sandcastle";
import { withRunTotals } from "../agents.ts";
import type { AnalysisRecord } from "../core/analysis.ts";
import type { CheckRecord } from "../core/check.ts";
import {
  countChecklist,
  mergeReviewRequirements,
  missingReviewReport,
  NO_REVIEW_REPORT,
  parseReviewReport,
  readReviewReport,
  renderReviewReport,
  reviewReportRequest,
  type ReviewReport,
} from "../core/review-report.ts";
import { git, gitOk } from "../git.ts";
import { withQuotaRecording } from "../quota.ts";
import {
  addTokens,
  reviewReportsForAttempt,
  sumUsage,
  type RunRecord,
  type RecordedReviewReport,
  type TicketRecord,
  type Tokens,
} from "../records.ts";
import type { Ticket } from "../tickets.ts";
import { commitsSince } from "./commits.ts";

interface ReviewRun {
  readonly role: string;
  readonly stdout: string;
  readonly asked: boolean;
  readonly commits: string[];
  readonly tokens: Tokens;
}

interface ReviewResume {
  readonly agent: AgentProvider;
  readonly sandbox: Sandbox;
  readonly sessionId: string | undefined;
  readonly signal: AbortSignal | undefined;
  readonly idleTimeoutSeconds: number | undefined;
  readonly clock: () => Date;
}

interface ReviewCapture {
  readonly report: RecordedReviewReport | null;
  readonly tokens: Tokens;
}

function isComplete(
  report: ReturnType<typeof parseReviewReport>["report"],
  checklistCount: number,
): report is ReviewReport {
  const { criteria, fields } = missingReviewReport(report, checklistCount);
  return criteria.length === 0 && fields.length === 0;
}

function readBranch(
  cwd: string,
  ticket: Ticket,
): { commit: string; checklistCount: number } | null {
  try {
    const commit = git(cwd, "rev-parse", `refs/heads/${ticket.branch}`);
    const ticketText = git(cwd, "show", `${commit}:${ticket.path}`);
    return { commit, checklistCount: countChecklist(ticketText) };
  } catch {
    return null;
  }
}

async function askAgain(
  resume: ReviewResume,
  ticket: Ticket,
  request: { sessionId: string; prompt: string; before: string },
) {
  const { sandbox, signal, idleTimeoutSeconds, clock } = resume;
  const totals = withRunTotals(withQuotaRecording(resume.agent, clock));
  const streamed: { usage?: IterationUsage } = {};
  const agent: AgentProvider = {
    ...totals.agent,
    parseStreamLine(line) {
      const events = totals.agent.parseStreamLine(line);
      for (const event of events) if (event.type === "usage") streamed.usage = event.usage;
      return events;
    },
  };
  try {
    const result = await sandbox.run({
      agent,
      prompt: request.prompt,
      name: `reviewer-${ticket.feature}-${ticket.number}-report`,
      resumeSession: request.sessionId,
      ...(signal ? { signal } : {}),
      ...(idleTimeoutSeconds === undefined ? {} : { idleTimeoutSeconds }),
    });
    return {
      stdout: signal?.aborted ? null : result.stdout,
      commits: result.commits,
      tokens: totals.tokens() ?? sumUsage(result.iterations),
    };
  } catch {
    // Sandcastle rejects without returning the commits or usage from a failed run.
    return {
      stdout: null,
      commits: retryCommits(sandbox, request.before),
      tokens: totals.tokens() ?? sumUsage([streamed]),
    };
  }
}

function retryCommits(sandbox: Sandbox, before: string): { sha: string }[] {
  try {
    return commitsSince(sandbox.worktreePath, before, sandbox.branch);
  } catch {
    return [];
  }
}

async function captureReport(
  cwd: string,
  ticket: Ticket,
  run: ReviewRun,
  resume: ReviewResume,
): Promise<ReviewCapture> {
  const branch = readBranch(cwd, ticket);
  if (branch === null) return { report: null, tokens: run.tokens };
  const first = parseReviewReport(run.stdout);
  if (isComplete(first.report, branch.checklistCount)) {
    return { report: { ...first.report, commit: branch.commit }, tokens: run.tokens };
  }
  if (!resume.sessionId || !resume.agent.sessionStorage || resume.signal?.aborted) {
    return { report: null, tokens: run.tokens };
  }

  const prompt = reviewReportRequest(
    missingReviewReport(first.report, branch.checklistCount),
    first.problem,
  );
  const second = await askAgain(resume, ticket, {
    sessionId: resume.sessionId,
    prompt,
    before: branch.commit,
  });
  run.commits.push(...second.commits.map((commit) => commit.sha));
  const tokens = addTokens(run.tokens, second.tokens);
  if (second.stdout === null) return { report: null, tokens };

  const last = parseReviewReport(second.stdout);
  const report = {
    ...first.report,
    ...last.report,
    requirements: mergeReviewRequirements(first.report.requirements, last.report.requirements),
  };
  const updated = readBranch(cwd, ticket);
  if (
    last.problem !== undefined ||
    updated === null ||
    !isComplete(report, updated.checklistCount)
  ) {
    return { report: null, tokens };
  }
  return { report: { ...report, commit: updated.commit }, tokens };
}

function storedReports(cwd: string, ticket: Ticket): RecordedReviewReport[] {
  return reviewReportsForAttempt(cwd, ticket.id).flatMap((record) => {
    const commit = record.commit;
    if (typeof commit !== "string" || !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(commit)) return [];
    const report = readReviewReport(record);
    return isComplete(report, 0) ? [{ ...report, commit }] : [];
  });
}

/** Adds the latest report whose commit is still on the ticket branch to the pull request body. */
export function ticketReviewReports(cwd: string, ticket: Ticket, pipeline: readonly string[]) {
  const enabled = !ticket.plan && pipeline.includes("reviewer");
  const isReviewer = (role: string) => enabled && role === "reviewer";
  const reports = enabled && ticket.pause !== undefined ? storedReports(cwd, ticket) : [];
  return {
    async capture(run: ReviewRun, resume: ReviewResume): Promise<ReviewCapture> {
      if (run.asked || !isReviewer(run.role)) return { report: null, tokens: run.tokens };
      const captured = await captureReport(cwd, ticket, run, resume);
      if (captured.report !== null) reports.unshift(captured.report);
      return captured;
    },
    recordFields(role: string, report: RecordedReviewReport | null): Pick<RunRecord, "report"> {
      return isReviewer(role) ? { report } : {};
    },
    describe(
      body: string,
      status: string,
      check: CheckRecord | undefined,
      analysis?: AnalysisRecord,
    ): {
      readonly body: string;
      readonly review?: TicketRecord["review"];
    } {
      if (!enabled) return { body };
      const branch = `refs/heads/${ticket.branch}`;
      const latest = reports.find(({ commit }) =>
        gitOk(cwd, "merge-base", "--is-ancestor", commit, branch),
      );
      if (latest === undefined)
        return { body: `${NO_REVIEW_REPORT}\n\n${body}`, review: { verdict: "none" } };
      const commit = git(cwd, "rev-parse", "--short", latest.commit);
      const log = git(cwd, "log", "--format=%h%x00%s", `${latest.commit}..${branch}`, "--");
      const laterCommits =
        log === ""
          ? []
          : log.split("\n").map((line) => {
              const [shortHash = "", subject = ""] = line.split("\0", 2);
              return { shortHash, subject };
            });
      const { markdown, review } = renderReviewReport({
        report: latest,
        commit,
        context: {
          ticketStatus: status,
          checkOutcome: check?.outcome,
          analysisOutcome: analysis?.outcome,
        },
        laterCommits,
      });
      return { body: `${markdown}\n\n${body}`, review };
    },
  };
}
