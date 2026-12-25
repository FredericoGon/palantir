# 05: The merger's Questions after a failed check, and the check after an answer

**What to build:** the merger can ask a Question in both of its starts, and a merge resumed after an answer runs the check too. See the spec's "After the merger" (the paragraph on Questions), the last row of "The flow", ADR 0007, and the README's "The merger's Questions".

Asking:

- After a conflict, the merger abandons the merge first (`git merge --abort`) and asks, as today.
- After a failed check (ticket 03), the Git merge is already committed, so the Question goes on top of it. The merge commit, the Question and later the answer stay on the local branch only: nothing is pushed, the pull request is untouched, the outcome is `asked`, as today.
- The same holds for a Question asked in the one more try after a conflict (ticket 04).

Resuming (`isengard answer`, `isengard run`, the watch, as today):

- The refusal of local commits that `origin` lacks (`unpushedCommitsRefusal` in `engine/src/adapters/pull-request-branch.ts`) must also let through the Git-made merge commit under a Question asked after a failed check, and nothing else.
- The resumed merger is told which start it is resuming. After a conflict, it redoes the merge from the latest base, as today. After a failed check, its merge is still there: it merges the latest `origin/<base>` too if that has moved since, and carries on fixing the check, whose failed commands its prompt lists again. Isengard needs to know which start asked: read it from the local branch (whether it holds the merge commit beyond `origin`'s head) or from the asking run's record, whichever fits the code.
- After the resumed merger, Isengard puts the status back as today, then runs the check (for a ticket with `check` set). If it passes, the merge ends `look-again` (pushed, with its comment), never `merged`, as today. If it fails, the merge ends `not-merged`, saying the base is broken when the base check (ticket 03's, at most once per base commit) shows it. Nothing is pushed and the local branch goes back to where it was, with the Question and its answer kept, as today.
- A resumed merge always ends `look-again` or `asked`, or fails.

Covers story 11 and 12 for answers, and the Questions part of the spec's "After the merger".

**Blocked by:** 03, 04

**Status:** done

- [x] A Question after a failed check is committed on top of the merge on the local branch; nothing is pushed and the outcome is `asked`
- [x] Answering it and resuming merges a base that moved meanwhile, runs the check, and ends `look-again`, pushed with its comment
- [x] A Question after a conflict, answered and resumed, runs the check after the merger and ends `look-again`
- [x] A resumed merge whose check fails ends `not-merged`, nothing pushed, the Question and answer kept on the local branch
- [x] `isengard merge` still refuses any other local commit `origin` lacks
- [x] Tests go through `merge()` and `answer()` in `engine/test/merge.test.ts` (each answer scenario in its own `it` with a fresh Question, see `docs/agents/lessons.md`), and `npm run check` passes in `engine/`

## Comments

- The spec's answered-Question route runs the merger once, then the check. A failed check after a resume ends `not-merged` and keeps the answer for a retry.
- New merger Questions record the local Question head and the pull request head. A resume verifies that the recorded answer commit is directly on top of that Question. Questions from earlier versions can resume with a linear chain of ticket-only commits.
- If a resumed merger includes a newer base before asking again, Isengard keeps that merge under the follow-up Question.
