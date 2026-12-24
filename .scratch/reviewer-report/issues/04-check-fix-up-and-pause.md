# 04: The report through a failed check, a check fix-up and a pause

**What to build:** the report stays true to the code the developer gets when the project's check fails, when the reviewer fixes it, and when a ticket pauses between the review and the check fix-up. See the spec's "Asking and keeping" and "The pull request", and ADR 0016.

- **A check fix-up by the reviewer** (the reviewer is the last role, `fixUpSteps` in `engine/src/session.ts`) is read for a report like any reviewer run on a ticket (tickets 02 and 03), and a report it gives replaces the earlier one.
- **A check fix-up that ends without a report** leaves the earlier report in place. Its commits come after the report's commit, so the description lists them on the later-commits line (ticket 02).
- **A failed check:** the draft description of a `check-failed` ticket (`checkFailedPullRequestBody` in `engine/src/core/check.ts`) carries the report above "Implements …" too, with the rest unchanged, and its first line is "Look at this first: the project's check failed" (ticket 01's first rule). With a reviewer in the pipeline and no report, it starts with the "no report" line.
- **A pause before the fix-up:** a ticket paused at the check fix-up (`pause.checkFixUp`, a low quota or a limit) and continued later still gets the report its reviewer gave before the pause. Isengard takes it from the reviewer's run records (`report`), so the pull request gets the latest report of this attempt at the ticket, even when it was written in an earlier session.
- A report from an earlier attempt must not be used: not from before a retry that started a kept branch over (ADR 0017), and not from a pipeline that already ended (opened its pull request, or was dropped).

If `session.ts` needs a lookup, put it in the adapter from ticket 02 or in `engine/src/records.ts` as a small helper, and keep within the baselines (see `docs/agents/lessons.md` on `runTicket`, `lastTicketRecords` and reading fields off `JSON.parse`).

Covers stories 13 and 16, story 9 for the failed check, and story 14 for fix-up commits.

**Blocked by:** 02, 03

**Status:** done

- [x] A check fix-up by the reviewer that gives a report puts the new report on the pull request, naming the fix-up's commit
- [x] A check fix-up by the reviewer without a report keeps the earlier report and lists the fix-up's commits as later
- [x] A `check-failed` draft starts with the report and the first line "Look at this first: the project's check failed", or with the "no report" line when there is none
- [x] A ticket paused before its check fix-up and continued in a later session gets the report from before the pause
- [x] A report from before a retry, or from an earlier finished pipeline of the ticket, is not used
- [x] `engine/test/check-with-fixup.test.ts` covers a fix-up with a new report, one without a report keeping the old one with the later-commits line, and a failed check as the first line's reason; `engine/test/pause.test.ts` covers the report surviving a pause before the fix-up; `npm run check` passes in `engine/`

## Comments

- Decision: the spec says "the latest report of this attempt at the ticket" without defining an attempt. I took it as the reviewer's run records written since the ticket last ended in anything other than `paused` (so a paused pipeline and its continuation are one attempt), and whose report's commit is still on the branch (so a retry that started the branch over drops it). The implementer may choose an equivalent rule; the reviewer should check it against the two cases above.
- The implementation uses that attempt boundary and checks Git ancestry when preparing the pull request. The retry and finished-pipeline tests deliberately keep the old report's commit in the new branch's history to verify that the ticket record still ends the attempt.
