import type { CheckRecord } from "../core/check.ts";
import {
  buildReviewMarkdown,
  countChecklist,
  missingReviewReport,
  NO_REVIEW_REPORT,
  parseReviewReport,
  type ReviewReport,
} from "../core/review-report.ts";
import { git } from "../git.ts";
import type { RunRecord, RecordedReviewReport } from "../records.ts";
import type { Ticket } from "../tickets.ts";

function isComplete(
  report: ReturnType<typeof parseReviewReport>["report"],
  ticketText: string,
): report is ReviewReport {
  const { criteria, fields } = missingReviewReport(report, countChecklist(ticketText));
  return criteria.length === 0 && fields.length === 0;
}

function readBranchReport(
  cwd: string,
  ticket: Ticket,
  stdout: string,
): RecordedReviewReport | null {
  const { report, problem } = parseReviewReport(stdout);
  if (problem !== undefined) return null;
  try {
    const commit = git(cwd, "rev-parse", `refs/heads/${ticket.branch}`);
    const ticketText = git(cwd, "show", `${commit}:${ticket.path}`);
    return isComplete(report, ticketText) ? { ...report, commit } : null;
  } catch {
    return null;
  }
}

/** Keeps the latest complete report within this pipeline and adds it to the pull request body. */
export function ticketReviewReports(cwd: string, ticket: Ticket, pipeline: readonly string[]) {
  const enabled = !ticket.plan && pipeline.includes("reviewer");
  const isReviewer = (role: string) => enabled && role === "reviewer";
  let latest: RecordedReviewReport | null = null;
  return {
    capture(role: string, stdout: string, asked: boolean): RecordedReviewReport | null {
      if (asked || !isReviewer(role)) return null;
      const report = readBranchReport(cwd, ticket, stdout);
      if (report !== null) latest = report;
      return report;
    },
    recordFields(role: string, report: RecordedReviewReport | null): Pick<RunRecord, "report"> {
      return isReviewer(role) ? { report } : {};
    },
    prepend(body: string, status: string, check: CheckRecord | undefined): string {
      if (!enabled) return body;
      if (latest === null) return `${NO_REVIEW_REPORT}\n\n${body}`;
      const commit = git(cwd, "rev-parse", "--short", latest.commit);
      const log = git(
        cwd,
        "log",
        "--format=%h%x00%s",
        `${latest.commit}..refs/heads/${ticket.branch}`,
        "--",
      );
      const laterCommits =
        log === ""
          ? []
          : log.split("\n").map((line) => {
              const [shortHash = "", subject = ""] = line.split("\0", 2);
              return { shortHash, subject };
            });
      const markdown = buildReviewMarkdown({
        report: latest,
        commit,
        context: { ticketStatus: status, checkFailed: check?.outcome === "failed" },
        laterCommits,
      });
      return `${markdown}\n\n${body}`;
    },
  };
}
