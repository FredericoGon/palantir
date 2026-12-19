# 01: Share the merger's pull-request checks, and mark Isengard's comments

**What to build:** the groundwork in `engine/src/merge.ts` that `isengard fix` will reuse, with no change to how `isengard merge` behaves, plus the hidden marker on Isengard's own pull request comments. See the spec's "Refusals" and "Reading the comments" (**Isengard's own**), and ADR 0018.

- Move out of `engine/src/merge.ts`, where they are private today, into one shared module that `merge.ts` imports (it runs git, so it goes in `engine/src/adapters/`; see `docs/agents/lessons.md` on module placement):
  - refusal rules 3 to 5 of the spec, each callable on its own so that each command keeps its own order: the ticket has an open pull request, its branch is on origin and origin's branch is at the pull request's head (rule 3); the local branch has no commits origin lacks, with the merger's exception for its own unpushed commits when resuming (rule 4); the branch isn't checked out in a non-Sandcastle worktree or in a Sandcastle worktree with uncommitted changes (rule 5);
  - bringing the local branch to origin's (`updateLocalBranch`: created when missing, fast-forwarded when behind), and the worktree helpers it needs (`worktrees`, `isSandcastleWorktree`);
  - the helper that restores a ticket's status after a Question (`commitStatus`) and putting a branch back on a commit (`restoreBranch`);
  - the part of `runMerger` that resumes an asking run's agent session after a Question, with a fresh session and its `startReason` as the fallback, so that another role can call it with its own prompts.
- The merger keeps its messages, its order of checks and its plan and `ready-for-human` rules exactly as they are.
- Every comment Isengard posts on a pull request ends with the hidden marker `<!-- isengard -->`. Today that is only the merger's "look again" comment (`lookAgainComment`). Export the marker from a module in `engine/src/core/` so that the comment chooser (ticket 07) and the fix summary (ticket 04) use the same constant.

Covers story 15 (in part: the marker).

**Blocked by:** None (can start immediately)

**Status:** done

- [x] Rules 3 to 5, `updateLocalBranch`, the status restore, the branch restore and the session resume live in one shared module outside `merge.ts`, and `merge.ts` uses them
- [x] Each of rules 3 to 5 can be called on its own, and the merger still checks them in its current order with its current messages
- [x] The merger's "look again" comment ends with `<!-- isengard -->`, taken from a constant in `engine/src/core/`
- [x] No lint violation moved with the code is left in the new module, and `npm run check` passes in `engine/`
- [x] Every existing test in `engine/test/merge.test.ts` and `engine/test/answer.test.ts` passes unchanged, and a new test checks the marker on a posted "look again" comment through `isengard merge` with the fake publisher

## Comments

- Decision: the shared module goes under `engine/src/adapters/` (the spec only says "a shared module"); `npm run check` rejects new files directly in `engine/src`. A name such as `adapters/pull-request-branch.ts` fits, but the implementer may choose.
- Decision: the marker is added here rather than with the fixer's summary, because the spec's merger test "plus one for the marker" belongs with the merger's code, and the merger ships it in the same release.

- Implementer: rule 3 is three functions (`noPullRequestRefusal`, `notOnOriginRefusal`, `originNotAtHeadRefusal`), because the merger interleaves its Question, rule 4, rule 5 and head checks between them. `unpushedCommitsRefusal` takes `{ command, role }` so each command keeps its own wording ("then merge again", "since the merger asked"). `runAfterAnswer` takes both prompts and an `onStart` callback; the caller keeps its own record fields.
- Implementer: `withMarker` in `core/pull-request-marker.ts` appends the marker after a blank line; ticket 04 and 07 can use it and `ISENGARD_MARKER`.
- Implementer: ran `numenor baseline --shrink`, which only removed entries for code that left `merge.ts`.
