# 07: Start over once when the base moves during a merge

**What to build:** what reaches the base is what was checked. Isengard fetches the base again at the points where it could have moved, and starts over once when it did. See the spec's "When the base moves" and "Failures".

- Isengard fetches `origin/<base>` again before it pushes an update it checked (the Git update of ticket 02, and a merger's result that passed the check and is about to be merged), and again after waiting for GitHub (ticket 06).
- If the base moved, it starts the flow over once from the branch as it is on `origin` (which holds what was already pushed): the routes of ticket 01 again, with the new base commit, including the check, the base check for the new base commit, and the merger when one is needed then.
- If the base moves again, the merge ends `not-merged` and says that the base kept moving. What was already pushed stays.
- A merge that ends `look-again` doesn't refetch or start over: the next Merge brings the branch up to date.
- Until something is pushed, every failure or stop puts the local branch back where it was. After a push, it goes back to the last commit pushed, not to where it started.

Keep the start-over loop out of the steps themselves: one place decides to run the flow again, so that each step stays as tickets 01–06 built it.

Covers story 7.

**Blocked by:** 03, 06

**Status:** ready-for-agent

- [ ] The base moves once before the push of a checked update: Isengard starts over, checks the update against the new base, and merges; the merged head contains the new base commit
- [ ] The base moves twice: `not-merged`, saying so, with nothing from the second round pushed
- [ ] The base moves during the GitHub wait: Isengard starts over from the pushed branch and merges what it checked
- [ ] After a push, a later failure puts the local branch back on the pushed commit
- [ ] A merge that ends `look-again` doesn't start over
- [ ] Tests go through `merge()` in `engine/test/merge.test.ts` (moving the base from a fake sandbox's check or the fake publisher), and `npm run check` passes in `engine/`

## Comments

- Decision: the refetch before a push applies only to an update Isengard checked, as the spec says. A plan's Git update needs no check, so it is pushed right after its fetch; the refetch after the GitHub wait still covers it.
