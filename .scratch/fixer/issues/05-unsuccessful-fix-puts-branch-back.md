# 05: An unsuccessful fix puts the branch back

**What to build:** a fix that fails, is stopped, hits a limit, ends with an incomplete report or has its push rejected leaves the pull request and the ticket exactly as they were. See the spec's "Endings" (the last row, **`not-fixed`**, **Putting the branch back**, **Limits**) and "Records and ticket states", and ADR 0015 and ADR 0018. Use the terms Failed-branch ref and Kept branch from `CONTEXT.md`.

- **Putting the branch back:** commits on the local branch beyond the fix's starting commit (recorded in the `fix` object, ticket 04) are first kept in a failed-branch ref under `refs/isengard/failed/`, then the local branch is reset to the starting commit and the Sandcastle worktree is removed. The branch is not deleted. Reuse the back-up step in `engine/src/adapters/branches.ts` (`backUpCommits`, now private to `dropBranch`), counting from the starting commit rather than the base branch.
- Nothing is pushed and the pull request is untouched: no comment, no draft change. Never force-push.
- **Limits:** a limit hit midway, in the fixer or the check fix-up, ends `not-fixed`. One hit in the retro doesn't: a retro that fails never fails the fix, as for other roles. There is no paused state for a fix, and no `pause` in its record.
- **Outcome:** `not-fixed` with its `reason`, like the merger's `not-merged`, and never `failed`. The ticket record's `fix` object also holds the failed-branch ref when one was made.
- **States:** `isengard tickets` derives the state from the latest record that isn't `not-fixed`, so `awaiting-review` (after `done`, `ready-for-human` or a `look-again` ticket), `check-failed` and `look-again` stay as they were. The failed fix is added as `lastFix: { outcome: "not-fixed", reason, failedRef }` (`failedRef` `null` when the fixer had committed nothing). A `not-fixed` ticket is never reported `branch-kept`, so `isengard retry` never removes a branch that has an open pull request.
- The watch's skip decision (`engine/src/core/watch.ts`) ignores `not-fixed` records the same way, so a failed fix is never "needs a human after failed".
- **Handled comments:** a fix that ended `not-fixed` handled nothing, so its comments are sent again next time (ticket 10 reads handled ids only from `fixed` records).
- The command's output says the fix was not made, why, and the failed-branch ref.

Covers stories 31, 32 and 33.

**Blocked by:** 04

**Status:** ready-for-agent

- [ ] A fix whose agent fails, one that is stopped (Ctrl-C or abort signal), one that hits a limit, one whose report is still incomplete and one whose push is rejected each push nothing and leave the pull request untouched
- [ ] In each, any commits beyond the starting commit are kept in a failed-branch ref, the local branch is back on the starting commit, the Sandcastle worktree is removed and the branch still exists
- [ ] A limit hit in the retro leaves the fix's outcome as it was, and its commits are pushed
- [ ] Each ends `not-fixed` with its reason, never `failed`, and with no pause recorded
- [ ] A `not-fixed` after each of `done`, `ready-for-human`, `check-failed` and `look-again` leaves `isengard tickets`'s state as it was, with `lastFix` giving the outcome, the reason and the failed-branch ref, and never gives `branch-kept`
- [ ] The watch doesn't treat a `not-fixed` ticket as needing a human after a failure
- [ ] The command's output names the reason and the failed-branch ref
- [ ] Tests in `engine/test/fix.test.ts` cover each ending above, checking origin's branch, the local branch, the failed-branch ref, the comment, the draft state and the record, and the state after each prior state; existing tests in `engine/test/retry.test.ts` and `engine/test/failures.test.ts` still pass

## Comments

- Decision: "the starting commit" is the local branch's commit when the fix began, after rule 4 brought it to origin's. For a resumed fix after a Question (ticket 12) it is the starting commit of the fix that asked, so the commits from before the Question are kept in the ref too.
- Decision: `lastFix.failedRef` is `null` when there was nothing to keep.
