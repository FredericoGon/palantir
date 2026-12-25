# 06: Wait for the pull request's GitHub checks after a push, then merge

**What to build:** when Isengard pushed and the pull request had GitHub checks before, it waits for them and merges, instead of ending `not-merged` and asking for a second click. See the spec's "GitHub checks", ADR 0026 and ADR 0011.

- Today `finishMerge` in `engine/src/merge.ts` ends `not-merged` ("The pull request has checks, and they are running on the update just pushed...") when it pushed and `pr.checks` is not empty. Replace that with a wait. This includes the push that marks a `ready-for-human` ticket `done` (`commitDone`).
- Isengard asks every 15 seconds, through `publisher.findOpenPullRequest`, for up to 20 minutes. It goes on to merge when the pull request's head is the pushed commit, every check that was there before the merge started is reported again, and all reported checks passed. An empty or partial list right after the push counts as still running.
- It ends `not-merged`, naming the check, when one fails, or when the 20 minutes pass. It also stops, `not-merged`, when the pull request was closed (no open pull request found) or its head changed to another commit. The pushed update stays, and a later Merge finds the branch up to date.
- One failed request to GitHub doesn't end the wait; the next poll tries again.
- A check that was already failed or running before the merge started is refused, as today (`refusal` in `merge.ts`).
- The project's claim is held during the wait. `isengard stop --now` and Ctrl-C end it as `not-merged`.
- The waits take an injected clock and sleep (a new `MergeOptions` field for tests, as `now` is), so no test really waits.

Put the poll and the decision on each answer in modules of their own: the decision (head, checks before, checks now → wait, go on, or stop with a reason) in `engine/src/core/`, the loop in `engine/src/adapters/`.

Covers stories 1 and 6.

**Blocked by:** 02

**Status:** done

- [x] Checks that pass after the push: merged, with no second click
- [x] A check that fails: `not-merged`, naming it, the push kept
- [x] Checks never reported within 20 minutes: `not-merged`, saying so
- [x] Checks reported late (an empty, then partial list, then all passed): merged
- [x] A pull request closed, or whose head changed, during the wait: `not-merged`, saying so
- [x] One failed request to GitHub during the wait: the wait goes on and merges
- [x] A stop during the wait: `not-merged`
- [x] The push that marks a `ready-for-human` ticket `done` waits too
- [x] Tests go through `merge()` in `engine/test/merge.test.ts` with the fake publisher and an injected clock, the existing "does not merge right after a push" tests are changed to the new behaviour, and `npm run check` passes in `engine/`

## Comments

- Decision: blocked by 02 rather than 01 only, because both rework the push-and-merge end of `merge.ts`; doing them one after the other avoids a conflict between the two pull requests.
- The first lookup runs 15 seconds after entering the wait. Each lookup can be interrupted and has a timeout of at most 15 seconds. The wait stops if the branch lookup returns a different pull request number.
- Check matching includes the workflow name when GitHub reports it, so jobs with the same name in different workflows are tracked separately. Repeated entries before the push need only one matching entry on the pushed commit. Every entry on the pushed commit must pass.
- The GitHub CLI required sign-in in this checkout, so no live `statusCheckRollup` response was available. The publisher tests exercised the command through a fake `gh`. During the release trial, use a throwaway pull request with GitHub checks to confirm that their rollup returns for the pushed commit and Isengard merges it after they pass.
