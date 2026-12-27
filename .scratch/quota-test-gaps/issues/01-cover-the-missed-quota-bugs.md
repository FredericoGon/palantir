# 01: Isengard's quota tests catch the realistic bugs they miss today

**What to build:** tests for `engine/src/core/quota.ts` that fail for each of the 11 bugs below. It comes from idea #284.

A trial made small breaks in that file and ran the tests. Each break below passed 646 tests, so such a bug could reach a release unnoticed.

| # | Break | What the user would see |
|---|---|---|
| 1 | `isHitActive` ignores the provider | One provider's hit limit blocks another provider |
| 2 | `applicableReadings` ignores the provider | Another provider's reading is used |
| 3 | `hitMatchesReading` matches any named limit | A newer 5-hour reading cancels a weekly hit |
| 4 | `limitWindow` doesn't know "weekly" and "7-day" | Two names of the weekly limit no longer match |
| 5 | `limitWindow` doesn't know the 5-hour names | Two names of the 5-hour limit no longer match |
| 6 | A hit without a name never matches a reading by its reset time | The hit isn't linked to its limit |
| 7 | An older reading is kept beside a newer hit on the same limit | The old figure could be the one reported |
| 8 | Of several low limits with an unknown reset, the highest is reported | The wrong limit is named |
| 9 | Of several low limits with the same reset time, the highest is reported | The wrong limit is named |
| 10 | `formatRemainingPercent` only rounds | 9.6% shows as "10% (minimum 10%)" |
| 11 | `formatLocalDateTime` is off by one in the month | A wrong reset date |

- **Where:** add them to `engine/test/core-quota.test.ts`, using its `limit`, `reading` and `hit` helpers. Test through `checkQuota` and `formatLocalDateTime`, which are exported already. Don't export the inner functions for the tests.
- **Different names:** the tests for breaks 4 and 5 must use two different names for the same limit, such as "weekly" and "7-day", because equal names match without `limitWindow`.
- **Order:** the tests for breaks 8 and 9 must pass whichever low limit comes first in the list, so try both orders.
- **Dates written by hand:** the existing tests build the expected date with `formatLocalDateTime`, the function that produces it, so they can't catch its bugs. Write at least one expected date out in full, such as `2026-12-15 23:30`, in a fixed time zone other than UTC. It must pass whatever time zone the machine uses, and must not change the time zone for other tests.
- **Prove each one:** make each break by hand, see at least one new test fail, and undo it. Under `## Comments`, list for each break the test that caught it.
- **Unchanged:** `engine/src/core/quota.ts`. If a new test shows a real bug there, leave the code as it is, leave out that test, and describe the bug under `## Comments`.
- **Out of scope:** other modules, removing tests, adding a mutation-testing tool, and changing the reviewer's role.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] Each of the 11 breaks makes at least one new test fail, and `## Comments` names that test for each
- [x] At least one expected date is written by hand in a fixed time zone other than UTC, and the tests pass with `TZ=UTC` and with `TZ=Asia/Kolkata`
- [x] The tests for breaks 8 and 9 cover both orders of the limits
- [x] `engine/src/core/quota.ts` is unchanged on the branch
- [x] The project's checks pass

## Comments

Each temporary break produced an assertion failure in the test named below. The breaks were applied one at a time and reverted after each run.

| Break | Test that failed |
|---|---|
| 1 | ignores another provider's active hit |
| 2 | ignores another provider's low reading |
| 3 | keeps a weekly hit after a newer 5-hour reading |
| 4 | lets a newer weekly reading supersede a 7-day hit |
| 5 | lets a newer five hour reading supersede a 5-hour hit |
| 6 | reports an unnamed hit under the limit with the matching reset |
| 7 | reports a newer hit in place of an older low reading with an unknown reset |
| 8 | reports the lowest remaining limit when resets are unknown |
| 9 | reports the lowest remaining limit when resets are the same |
| 10 | reports 9.6% below a 10% minimum as 9% |
| 11 | formats the reset date and time in Asia/Kolkata |

Break 7 uses an older reading with an unknown reset because that reading would take priority over the hit if both were kept. The date test sets `TZ` in a child process so the rest of the suite keeps its own time zone.

All 41 quota tests passed under both `TZ=UTC` and `TZ=Asia/Kolkata`. The engine's `npm run check` and the root's `npm test` both passed.
