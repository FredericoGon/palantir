# 08: Give the check's result in the look-again comment

**What to build:** the `look-again` comment says what Isengard verified. See the spec's "The comment", and ADR 0025.

- `lookAgainComment` in `engine/src/merge.ts` gains the check's result: each command and whether it passed, and that it ran in Isengard's sandbox. Reuse `commandResultWord` from `engine/src/core/check.ts`; the existing `CHECK_SANDBOX_NOTE` speaks of "before this pull request opened", so add a sentence fitting a merge. Move the comment's text into `engine/src/core/` while you are at it, since it needs no input or output beyond what it is given.
- With no `check` in the project, the comment says that Isengard didn't check the update.
- Output never reaches the comment.
- Reviewer's report (ADR 0025): if the pull request description holds a reviewer's report when this ticket is worked on (`.scratch/reviewer-report/`, its ticket 02, adds it and is not `done` yet at planning time: check its status on `main` then), the comment says that the report is from before this update. If that feature isn't built yet, leave the line out and say so under this ticket's `## Comments`, so that the reviewer-report feature adds it.

Covers stories 13 and 14 (the comment's part).

**Blocked by:** 04

**Status:** done

**Size:** small

- [x] A `look-again` comment in a project with `check` lists each command with `passed`, and says it ran in Isengard's sandbox
- [x] A `look-again` comment in a project with no `check` says Isengard didn't check the update
- [x] No comment holds a check's output, even after a failed first check (use output that never appears in the command text)
- [x] The reviewer's report line is there, or the ticket's comments say why not
- [x] Tests go through `merge()` in `engine/test/merge.test.ts`, and `npm run check` passes in `engine/`

## Comments

- The reviewer-report spec has no ticket for this line, so whichever of the two features ships second must add it; this ticket checks at the time it is worked on.
- Checked `.scratch/reviewer-report/issues/02-report-on-the-pull-request.md` on `main`: it is `done`, so the reviewer's report line is included here.
- Decision: to tell whether the pull request description holds a reviewer's report, `merge()` reads the description via `publisher.readPullRequestBody` (skipped for plans) and matches a rendered report footer via `hasReviewReport` in `engine/src/core/review-report.ts`. A failed read logs a warning and omits the line without blocking the comment or failing the merge. This avoids mentioning a report when the reviewer gave none (`NO_REVIEW_REPORT`), on a plan, or on a pull request opened before ADR 0025.
- Decision: `formatLookAgainComment` and `STALE_REVIEW_REPORT_NOTE` live in `engine/src/core/merge-check.ts`, reusing `commandResultWord` and a new `MERGE_CHECK_SANDBOX_NOTE` in `engine/src/core/check.ts`. For a plan that ends `look-again` without a check, the comment explains that a plan holds only ticket files rather than saying the project has no `check`.
