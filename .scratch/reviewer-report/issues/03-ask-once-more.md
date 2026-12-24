# 03: Ask the reviewer once more for a missing or incomplete report

**What to build:** when the reviewer's report is missing or incomplete, Isengard resumes the same agent session once with the request for a second try, and the ticket carries on whatever happens. See the spec's "Asking and keeping".

- In `engine/src/adapters/review-report-run.ts` (ticket 02): when the report read after a reviewer run is missing or incomplete, resume the run's agent session once with ticket 01's request, as `engine/src/adapters/fix-run.ts` resumes the fixer for a missing `<fix-report>`. The entries of both replies are put together (ticket 01) and checked again.
- If the session can't be resumed (no session captured, a provider without `sessionStorage`, Sandcastle refusing the resume), or the second try fails or meets a limit, there is no report: the run record's `report` is `null` and the pull request opens with the "no report" line. The ticket carries on in every one of these cases: no failure, no pause, no Question.
- What the second try commits belongs to the reviewer's run (its `commits`), and its tokens are added to that run's `tokens`.
- The commit the report covers is the branch's commit after the second try.
- It is one short request: never a third.
- The retro runs after the second try, as it runs after the reviewer's run today.

Covers story 10, and story 11 for the cases where the second try fails.

**Blocked by:** 02

**Status:** done

- [x] A missing or incomplete report leads to exactly one resumed request in the same agent session
- [x] A report given on the second try reaches the run record and the pull request description, with entries of both replies combined
- [x] The second try's commits and tokens are counted in the reviewer's run record
- [x] When the session can't be resumed, or the second try fails or meets a limit, the pull request opens with the "no report" line and the ticket ends as it would have without the report
- [x] Tests through `run()` in `engine/test/run.test.ts` cover a report given on the second try, a second try that fails and one that meets a limit, each still ending in a pull request; `npm run check` passes in `engine/`

## Comments

- Decision: a limit met on the second try does not pause the ticket, since the spec says "the ticket carries on in every one of these cases" and the reviewer's work is already committed.
- The second reply can supply just the missing entries. Isengard combines valid entries and checks the result against the committed ticket before the retro. If a retry fails after it committed, Git still supplies those commits for the run record.
- An explicit stop during the report request stops the ticket and keeps the branch, as it does during the reviewer's work.
