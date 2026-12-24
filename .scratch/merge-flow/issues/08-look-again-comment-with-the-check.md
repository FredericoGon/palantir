# 08: Give the check's result in the look-again comment

**What to build:** the `look-again` comment says what Isengard verified. See the spec's "The comment", and ADR 0025.

- `lookAgainComment` in `engine/src/merge.ts` gains the check's result: each command and whether it passed, and that it ran in Isengard's sandbox. Reuse `commandResultWord` from `engine/src/core/check.ts`; the existing `CHECK_SANDBOX_NOTE` speaks of "before this pull request opened", so add a sentence fitting a merge. Move the comment's text into `engine/src/core/` while you are at it, since it needs no input or output beyond what it is given.
- With no `check` in the project, the comment says that Isengard didn't check the update.
- Output never reaches the comment.
- Reviewer's report (ADR 0025): if the pull request description holds a reviewer's report when this ticket is worked on (`.scratch/reviewer-report/`, its ticket 02, adds it and is not `done` yet at planning time: check its status on `main` then), the comment says that the report is from before this update. If that feature isn't built yet, leave the line out and say so under this ticket's `## Comments`, so that the reviewer-report feature adds it.

Covers stories 13 and 14 (the comment's part).

**Blocked by:** 04

**Status:** ready-for-agent

**Size:** small

- [ ] A `look-again` comment in a project with `check` lists each command with `passed`, and says it ran in Isengard's sandbox
- [ ] A `look-again` comment in a project with no `check` says Isengard didn't check the update
- [ ] No comment holds a check's output, even after a failed first check (use output that never appears in the command text)
- [ ] The reviewer's report line is there, or the ticket's comments say why not
- [ ] Tests go through `merge()` in `engine/test/merge.test.ts`, and `npm run check` passes in `engine/`

## Comments

- The reviewer-report spec has no ticket for this line, so whichever of the two features ships second must add it; this ticket checks at the time it is worked on.
