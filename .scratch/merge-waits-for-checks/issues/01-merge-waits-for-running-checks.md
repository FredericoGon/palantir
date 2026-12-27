# 01: `isengard merge` waits for GitHub checks that are still running

**What to build:** `isengard merge` waits for GitHub checks that are running when it starts, instead of refusing. It comes from idea #305.

Today it refuses with `The check <name> on the pull request is still running.` and exit code 1. This is common right after a run opens its pull request, so whoever started the merge has to watch the check and start it again. Isengard already waits for checks after it pushes a commit itself: every 15 seconds, for up to 20 minutes. The same wait now covers this case.

- **Always on:** there is no new option or setting. The limits stay at 15 seconds and 20 minutes.
- **Refusal:** in `engine/src/merge.ts`, `refusal()` no longer refuses for a pending check. A check that has already failed is still refused at once, also when another one is pending. Every other refusal stays as it is.
- **Branch up to date, nothing pushed:** `checksToWaitFor` returns no checks when the pull request lists some and this merge pushed nothing. When at least one of them is pending, it must return them, so that the merge waits. When all have passed, the merge goes on without waiting, as today.
- **Branch behind:** don't wait for the old commit's checks. Bring the branch up to date first, push, and wait for the checks on the new commit, as today. The same goes for a `ready-for-human` ticket merged with `--checked`, which pushes a commit.
- **After the wait:** everything stays as it is after today's wait. The merge looks again whether the base moved, and ends `not-merged` with a reason when a check fails, 20 minutes pass, the pull request closes, its head changes or the merge is stopped.
- **Checks that disappear:** on a commit it didn't push, Isengard merges when GitHub has listed no check for 2 minutes. That rule is for a pull request that listed none at the start. When a check was pending at the start, an empty list counts as still running until the 20 minutes are over.
- **Messages:** the log line and the failure reason must be true when nothing was pushed. Log `Waiting for GitHub checks that are still running.` In `engine/src/core/github-checks.ts`, the reason says a check "failed on the pushed commit": keep that after a push, and say `The GitHub check <name> failed on the pull request.` otherwise.
- **Meanwhile:** the merge keeps the project's claim, and the live status shows the existing step `waiting-for-github`, which Palantír already words as "waiting for GitHub's checks". Palantír needs no change.
- **Docs:** update `engine/README.md`: the list of refusals in the Merge section, the numbered step about waiting, the paragraph "Waiting for GitHub checks", and the description of `waiting-for-github` under `status.json`. `.scratch/merger/spec.md` has the old rule: leave it as history.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] A test covers a merge that starts with a pending check on an up-to-date branch: it waits, merges once the check passes, and fails on the old code
- [x] A test covers a pending check that then fails: the merge ends `not-merged`, names the check, doesn't mention a pushed commit, and merges nothing
- [x] A test covers a pending check that is still running after 20 minutes: the merge ends `not-merged` and names it
- [x] A test covers a failed check next to a pending one: the merge refuses at once and writes no record
- [x] A test covers a branch that is behind and has a pending check: the merge updates and pushes without waiting first, then waits once
- [x] A test covers a check that was pending at the start and then disappears: the merge doesn't go on after 2 minutes
- [x] A test covers that the live status shows `waiting-for-github` during the wait when nothing was pushed
- [x] The existing test that expects a refusal for a pending check is changed to the new behaviour, not just removed
- [x] `engine/README.md` describes the new behaviour in all four places
- [x] The project's checks pass

## Comments

The merge uses the initial pull request's check list to decide whether the two-minute fallback applies. The existing wait still checks the head about to be merged and rechecks the base afterward.

The pending-check tests reproduced the original refusal before the fix. The engine check and all 275 root tests passed.
