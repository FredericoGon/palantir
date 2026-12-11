# 06: The merger asks a Question, and an answer resumes the merge

**What to build:** When the merger asks a Question (it has aborted the merge first, per its role file), the Question is committed on the local ticket branch only: Isengard pushes nothing, leaves the pull request on GitHub untouched, and ends with the ticket outcome `asked`. `isengard answer` already records the answer and sets `ready-for-agent` (`ready-for-planner` for a spec). Resuming must continue as a merge, never as the project's pipeline (spec, "Questions"):

- When the role that asked is the merger, `isengard answer`, `isengard run` and the watch hand the ticket to the merge code, with `startedBy` `answer`, `run`, or `watch` on its ticket record.
- `isengard merge`'s refusal for local commits that `origin` doesn't have lets through an answered Question of the merger's: that is a resume.
- The merger redoes the merge, resuming its agent session where it can, and restores the status the ticket has on `origin`'s copy of the branch.
- A resumed merge always ends in `look-again` or another Question; it never merges the pull request.

The same holds for a plan (`<feature>/plan`) whose merger asked on the spec. The engine README documents the merger's Questions and how they resume.

**Blocked by:** 05

**Status:** done

- [x] A merger's Question pushes nothing, leaves the pull request untouched and records `asked`
- [x] `isengard answer` resumes the merger, not the project's pipeline; the ticket's earlier status comes back and it ends `look-again`, pushed with its comment
- [x] The same through `isengard run` and through the watch
- [x] The same for a plan whose merger asked on the spec
- [x] A resumed merge never merges the pull request, even when the result is clean
- [x] The engine README describes the merger's Questions
- [x] Covered by tests (`merge.test.ts`, with prior art in `answer.test.ts`, `questions.test.ts`, `watch.test.ts`)

## Comments

- The spec lists `answer` and `watch` as `startedBy` values for a resume; I added `run`, because `isengard run` also hands the ticket to the merge code and its records already use `run`.
- A resume always forces `look-again`, and Isengard commits the origin status back itself when the merger didn't (`Restore the status of <ticket> to <status> after the merger's Question`), so a pushed branch never says `ready-for-agent`.
- A resume skips `ready-for-human`'s `--checked` refusal, since it never merges.
- `isengard run` and the watch run merger resumes before they open their own live status, so there is one status writer; the watch passes its section through.
