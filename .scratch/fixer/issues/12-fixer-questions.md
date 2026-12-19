# 12: The fixer asks a Question, and the same fix carries on

**What to build:** the fixer asks a Question as any role does (ADR 0007), and once it is answered, through `isengard answer`, `isengard run` or a watch, the same fix carries on with the same comments and note. See the spec's "Questions", and the resume rules of "Refusals" (rules 2 and 4) and "The run" (**Session**). Use the terms Question, Answer and Watch from `CONTEXT.md`.

**Asking** (the "Question" row of the endings):

- This replaces ticket 04's stopgap, where a Question ended `not-fixed`.
- The fixer's work so far, and its Question, are committed on the local branch. The Question never quotes the note, since it is pushed when the fix ends. Nothing is pushed, and the pull request is untouched: no comment, no draft change.
- The ticket record (outcome `asked`, with the `question`) keeps the labelled comments and the note in its `fix` object, and the starting commit.
- The retro waits until the work ends, as for other roles.

**Answering:**

- `isengard answer` (`engine/src/answer.ts`) hands the answer to `fix()` when the asking role is `fixer`, as it does for the merger, and skips the preflight that expects a new ticket branch. Answering sets the ticket file to `ready-for-agent`, as for any Question.
- `isengard run` and the watch (`engine/src/session.ts`, `engine/src/watch.ts`) hand a resumable fixer to `fix()`, as they hand the merger's to `merge()`, counted against the same cap and quota. The fix records `startedBy` `answer`, `run` or `watch`.

**The resumed fix:**

- Uses the saved comments and note; comments written since then wait for the next fix.
- Resumes the fixer's agent session (the shared resume from ticket 01), with a fresh session as the fallback; the fallback prompt adds the Question and its answer to the fix's prompt.
- The fixer gets its own answer wording, not the shared prompt that says to mark the ticket done: read the answer, carry on with the fix, don't change the ticket's status, never quote the note.
- Refusal 2 doesn't apply, and refusal 4 allows the fixer's own unpushed commits (the shared rule's resume case, ticket 01), refusing only when the local branch and origin's have diverged.
- When the fix ends, the status the ticket has on origin's branch is restored on the branch by a commit (the shared status restore, ticket 01), as the merger does. That commit's message doesn't quote the note.
- It then ends as any fix (tickets 04 to 06). If it fails, the commits from before the Question are put back and kept in the failed-branch ref too (from the asking fix's starting commit).
- After such a failure the ticket's state is the one it had before the fix that asked: `isengard tickets` and refusal 6 pass over the `asked` ticket record of that fix as well as the `not-fixed` one (ticket 05's rule alone would stop at `asked`, and a `check-failed` or `look-again` ticket would read as plain awaiting review).
- A resumed fix that ends `not-fixed` isn't tried again by a watch; a developer starts it.
- `isengard tickets` shows the asking fix's ticket as waiting for an answer, then answered, like other Questions.

Covers stories 19, 29, 30 and 31 (a resumed fix that fails).

**Blocked by:** 11

**Status:** done

- [x] A fixer's Question is committed on the local branch only; origin's branch and the pull request are untouched; the record keeps the comments, the note and the starting commit
- [x] `isengard answer <ticket>` resumes the fix through `fix()`, without the new-branch preflight, with the saved comments and note
- [x] `isengard run` and the watch resume an answered fixer through `fix()`, within the same cap and quota as the merger's resumes
- [x] The resumed fix resumes the fixer's session, or starts fresh with the Question and answer in the prompt, and uses the fixer's own answer wording
- [x] Comments written after the Question are not sent by the resumed fix, and are sent by the next one
- [x] After the resumed fix, the ticket's status on the branch is origin's again, and the restore commit doesn't quote the note
- [x] A resumed fix that fails puts back the commits from before the Question, keeps them in the failed-branch ref and ends `not-fixed`; a watch doesn't retry it
- [x] After a resumed fix ends `not-fixed`, a ticket that was `check-failed` or `look-again` before the fix that asked is reported so again, and a bare fix on the `check-failed` one still runs with its check output
- [x] The fixer's answer prompt says not to quote the note
- [x] `engine/README.md` describes a fixer's Question and how it resumes
- [x] Tests in `engine/test/fix.test.ts` (and `engine/test/answer.test.ts`, `engine/test/watch.test.ts` where they fit) cover asking, answering by `isengard answer`, by `isengard run` and by a watch, comments added meanwhile, the restored status, a failed resumed fix not retried by a watch, and the state after one for each prior state

## Comments

- Blocked by 11, the last comments ticket, to keep the spec's "Delivery order" (comments, then Questions); the saved comments come from ticket 10.
- Decision: the restore commit's message is the merger's form ("Restore the status of <ticket> to <status> after the fixer's Question").
- Decision: a resumed fix saves nothing new in a record but the asked record's `fix` object, which now also keeps each comment's text, the threads left alone, `earlierCheckFailed` and `checkFailed`, so that a fresh session after the answer can have the same prompt. A fix that resumes is marked `fix.resumed`; that is how the state derivation passes over the `asked` record of the fix that asked.
- Decision: `isengard fix --note` on a ticket with an answered fixer Question is refused (the saved note is used), rather than silently ignored.
- Decision: the role file's "except to restore it after an answer" was dropped; Isengard restores the status itself.
- Tests for asking, answering, `run`, a watch, comments added meanwhile, the restored status, a failed resumed fix (not retried by a watch) and the state after one for each prior state are in `engine/test/fix.test.ts`.
- Review: `isengard fix --list` after an answered Question lists the saved comments the fix carries on with, instead of the current ones and a refusal about unpushed commits; comments written since are in neither list.
- Review: an origin ticket without a status leaves nothing to restore. Tests added for the daily cap, a low quota, and a resumed fix that asks a second Question and then fails.
