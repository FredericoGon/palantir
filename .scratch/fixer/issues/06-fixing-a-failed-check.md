# 06: Fixing a failed check, and a check that still fails

**What to build:** the fixer's work on the project's check: a bare `isengard fix <ticket>` on a `check-failed` ticket gets the check passing, the latest failing check output is sent whenever there is some, and the pull request's draft state follows the result. See the spec's "Endings" (the "Check still fails" row, **No code change on a `check-failed` ticket**, **Draft**, **Order**), "The run" (the check rule) and "The report" (the check's result).

- **`Publisher.convertToDraft(pullRequest)`** in `engine/src/publisher.ts`, through `gh pr ready <number> --undo`, with `gh`'s message on failure; the fake publisher in the tests gains it too.
- **The prompt:** when the ticket's last check failed, the prompt holds the latest failing check output (from the `check` attempts of its latest ticket record that has a check and isn't `not-fixed`: a later unsuccessful fix may have no check, or one of commits that were put back) under its own heading with the label `K`. The report then has an entry for `K`.
- **A bare fix:** `isengard fix <ticket>` with no note on a `check-failed` ticket is not refused (refusal 6) and runs with only `K`.
- **The check:** it runs also when the fixer committed nothing but the ticket is `check-failed`; the check then decides: still failing ends `check-failed`, not `fixed`.
- **Check still fails** (after the single fix-up): push, then the summary comment with the failing commands, then make the pull request a draft with `convertToDraft`. The outcome is `check-failed`, and `isengard tickets` shows the ticket `check-failed`.
- **Out of draft:** after a `fixed` ending on a draft pull request, take it out of draft (`markPullRequestReady`) only when the ticket's status in its file is `done`, meaning the failed check was the only reason it was a draft. With `ready-for-human`, it stays a draft.
- **Order:** push, then the comment, then the draft change. A failure to change the draft state (some GitHub plans don't support converting to a draft) is a warning in the output and the record, and leaves the outcome as it was.

Covers stories 4, 5 (`check-failed`), 16, 25, 26 and 28.

**Blocked by:** 05

**Status:** done

- [x] `isengard fix <ticket>` with no note on a `check-failed` ticket runs, with the latest failing check output labelled `K` in the prompt
- [x] The failing check output is in the prompt of any fix whose ticket's last check failed, also when there is a note, and after an unsuccessful fix in between
- [x] With no commits on a `check-failed` ticket, the check runs and decides the outcome (`fixed` if it passes, `check-failed` if not)
- [x] When the check still fails, the commits are pushed, the summary names the failing commands, the pull request becomes a draft, and the outcome is `check-failed`
- [x] A `fixed` draft of a `done` ticket comes out of draft; a `ready-for-human` ticket's draft stays a draft
- [x] The push comes before the comment, and the comment before the draft change; a failing draft change leaves the outcome as it was, with a warning in the output and the record
- [x] `convertToDraft` calls `gh pr ready <number> --undo` and rejects with `gh`'s message
- [x] Tests in `engine/test/fix.test.ts` cover a bare fix on a `check-failed` ticket, the same after a `not-fixed` with no check and after one with a check of its own, a check that passes after the fix (out of draft), a `ready-for-human` draft that stays one, a check that still fails, no code change on a `check-failed` ticket, and a failing draft change, checking origin's branch, the comment, the draft state and the record

## Comments

- Decision: a `look-again` or `done` ticket whose fix ends `check-failed` is reported `check-failed` by `isengard tickets`, since the latest record that isn't `not-fixed` is that one.
- The spec's "If an earlier fix of these comments pushed commits but ended `check-failed`, the prompt says so" needs the labelled comments, so it is in ticket 10.

- Decision: a check already `check-failed` before the fix is made a draft only when the pull request is not one already; `gh pr ready --undo` is skipped on a draft.
- Decision: `isengard fix` exits non-zero after `check-failed`, as the work is not mergeable.
