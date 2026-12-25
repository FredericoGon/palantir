# 03: Check the base, then let the merger fix a check that a clean merge broke

**What to build:** when the check fails after a clean Git merge (ticket 02), Isengard first runs the check on the base alone. If the base is broken, it stops and says so; otherwise the merger gets one attempt on top of the committed merge, and the check runs again. See the spec's "A failed check", "After the merger" and "Quota and refusals".

The base check:

- Isengard runs the whole check on the fetched base commit alone, in another sandbox (as in ticket 02: no provider, `setup`, `copyToWorktree`) on a temporary local branch made at that commit, removed afterwards whatever happens. All commands run, because one may need what an earlier one built. Only the commands that failed on the ticket branch count.
- If any of those also fails on the base, the merge ends `not-merged`, saying that the base itself is broken and naming those commands. The merger doesn't start.
- The base check is kept in the ticket record's `merge.baseCheck` (the same `CheckRecord` shape as `merge.check`). Write the base check so that ticket 04 can reuse it, and so that the base is tested at most once for each base commit in one merge.

The merger's attempt:

- If the base passes, the merger runs once. The Git merge is already committed on the local branch, and its prompt says so and lists the failed commands with the end of their output (as `buildCheckFixUpPrompt` in `engine/src/roles.ts` does for a ticket, but worded for a merge: no "before opening the pull request").
- What the merger needs (`checkProvider` for its provider, the glossary, Docker with that provider, the Codex hold and its quota) is checked only now, just before it starts. If it can't start, the merge ends `not-merged` with the reason and any reset time, and nothing is pushed. `--ignore-quota` skips the quota check here too. Isengard never finishes such a merge by itself after the reset: nothing records it as paused or resumable.
- It has its own run record and retro, as a merger run does today. `merge.agent` is `true`.
- The check then runs once more (ticket 02's check). If it still fails, the merge ends `not-merged`, nothing is pushed and the local branch goes back where it was.

After the merger, when the check passes:

- If the branch is still exactly Git's merge (`isPlainMerge`, for example because a test failed by chance), Isengard merges.
- If the merger changed anything beyond Git's merge, including a project lesson its retro committed, Isengard pushes, comments as today and ends `look-again`.
- The test that both the old head and the base commit are contained in the result stays.

Put the base check and the decision of what to do with its result in modules of their own (`engine/src/adapters/`, `engine/src/core/`), not in `merge.ts`. A Question from the merger in this flow is ticket 05.

Covers stories 9, 10 and 12, and 15, 16 and 17 for a check that a clean merge broke.

**Blocked by:** 02

**Status:** done

- [x] A check that fails on the base too ends `not-merged`, saying the base is broken and naming the commands; no agent starts, nothing is pushed, and `merge.baseCheck` is in the record
- [x] A command that fails on the base but passed on the branch doesn't count as a broken base
- [x] The temporary branch for the base check is gone afterwards, also when the base check fails or is stopped
- [x] The merger fixes the check: pushed, commented, `look-again`, with a run record and `merge.agent: true`
- [x] The merger changes nothing and the second check passes: merged
- [x] The check still fails after the merger: nothing pushed, local branch restored, failed commands in `merge.check` and no output in `reason`
- [x] The merger's prompt names the failed commands and the end of their output, and says the merge is already committed
- [x] A low quota after a failed check ends `not-merged` with the reset time and nothing pushed; with `--ignore-quota` the merger runs
- [x] Tests go through `merge()` in `engine/test/merge.test.ts` with its fake agent and fake sandbox, and `npm run check` passes in `engine/`

## Comments

- Decision: the merger after a failed check runs on the primary provider, as the merger does today; `.scratch/merger-provider/spec.md` changes that later.
- The role file's new wording for this start is ticket 11; this ticket only adds the prompt section the start needs.
- Decision: the base check lives in `engine/src/adapters/base-check.ts` (`createBaseChecker`, kept for one merge, caches each base commit's result so ticket 04 can call it again without a second run) and its verdict and reasons in `engine/src/core/base-check.ts` (`judgeBase`, `brokenBaseReason`, `mergeCheckFixSection`). The sandbox code both checks share moved to `engine/src/adapters/check-sandbox.ts`. The temporary branch is `isengard/base-check-<8 hex>`, deleted in a `finally`.
- Decision: a base check that is stopped returns "stopped", not its attempt, since commands killed by the stop would otherwise read as a broken base. A base check whose sandbox or `setup` can't start ends `not-merged` with that reason (the spec doesn't say; starting the merger without knowing the base seemed wrong).
- Decision: the merger's late start (`readyLateMerger` in `merge.ts`) checks the primary provider, the glossary, Docker with that provider, takes the Codex hold and checks the quota, in that order; the hold is released once the merger and its retro end. `quotaChecked` is not honoured here, since only resumes set it and they never take this route.
- Decision: if the merger asks a Question in this flow, the merge ends `not-merged` and the local branch is put back, until ticket 05 handles it. Ticket 05 should also look at the run record's `question`, which may then count as an open Question.
- `isPlainMerge` moved to `engine/src/adapters/git-update.ts`, built on `mergeTreeOf`; `buildCheckFixUpPrompt` now shares `failedCommandsSection` with the merger's prompt.
- For the reviewer: the tests use `noSandbox()`. Try a check that a clean merge breaks on a throwaway project with a real `bwrap` or `docker` sandbox, and see that the base check's worktree and the `isengard/base-check-*` branch are gone afterwards.
