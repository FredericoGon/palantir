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

**Status:** ready-for-agent

- [ ] A check that fails on the base too ends `not-merged`, saying the base is broken and naming the commands; no agent starts, nothing is pushed, and `merge.baseCheck` is in the record
- [ ] A command that fails on the base but passed on the branch doesn't count as a broken base
- [ ] The temporary branch for the base check is gone afterwards, also when the base check fails or is stopped
- [ ] The merger fixes the check: pushed, commented, `look-again`, with a run record and `merge.agent: true`
- [ ] The merger changes nothing and the second check passes: merged
- [ ] The check still fails after the merger: nothing pushed, local branch restored, failed commands in `merge.check` and no output in `reason`
- [ ] The merger's prompt names the failed commands and the end of their output, and says the merge is already committed
- [ ] A low quota after a failed check ends `not-merged` with the reset time and nothing pushed; with `--ignore-quota` the merger runs
- [ ] Tests go through `merge()` in `engine/test/merge.test.ts` with its fake agent and fake sandbox, and `npm run check` passes in `engine/`

## Comments

- Decision: the merger after a failed check runs on the primary provider, as the merger does today; `.scratch/merger-provider/spec.md` changes that later.
- The role file's new wording for this start is ticket 11; this ticket only adds the prompt section the start needs.
