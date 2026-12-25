# 03: Choose the merger's provider when it starts after a failed check

**What to build:** In `engine/src/merge.ts`, a merger that starts only after Git merged cleanly and the project's check failed (`fixCheckWithMerger` → `readyLateMerger`) gets its provider by the same choice as ticket 02, made at that moment, instead of the primary. This happens only when the merger is about to start: the merge reads no quota and looks at no provider before then.

- `readyLateMerger` uses the provider already chosen in this merge when there is one (ticket 02 keeps it on `MergeFlow`), and otherwise makes the choice and keeps it there. Its fallback to the primary goes.
- When none can run, the merge ends `not-merged` with the reason ticket 02's message gives (each provider's reason and the first known reset time), through `mergerCannotStartReason` as today; nothing is pushed.
- The line naming the provider and why (ticket 02) is printed when the choice is made here too.
- The provider is chosen once for each merge: when the base moves and the merge starts over (`runMergeRound` with `isRestart`, `prepareMergerRound` → `readyLateMerger`), a merger needed again runs on the provider chosen earlier in the same merge, if any; that provider's checks (sign-in, Docker, hold, quota) still run before it starts, and a refusal ends the merge `not-merged` without moving to another provider.
- `--ignore-quota` behaves as in ticket 02.

Covers stories 1, 2, 3, 5 and 6 for a merger started after a failed check, and the "chosen once" decision.

**Blocked by:** 02

**Status:** done

- [x] With a reserve primary, a clean Git merge whose check fails then runs the merger on another provider that can run, with the line
- [x] A low provider is passed over there too, and when none can run the merge ends `not-merged` with each reason and the first known reset time, nothing pushed
- [x] The merge reads no quota before the check fails (a `readQuota` that counts its calls)
- [x] After the base moves and the merge starts over, a merger needed again stays on the provider chosen before
- [x] Tests through `merge()` in `engine/test/merge.test.ts`, following `describe("isengard merge with check, when the merger fixes a check that the merge broke")`, `describe("isengard merge with check, when the merger can't start after a failed check")` and the start-over tests: a reserve primary, a low provider passed over, none that can run, `--ignore-quota`, and a start-over on the same provider. Start new `describe` blocks

## Comments

- The chosen provider lives on `MergeFlow.mergerProvider`, now writable; a late merger gets the flow itself as its `chosen` slot, so a provider chosen in round 1 (up front or by a late merger) is the one round 2 uses. The slot is set as soon as the choice is made, before that provider's Docker, hold and quota checks: if those refuse, the merge ends anyway.
- "Reads no quota before the check fails" is tested by a check that touches a flag file and a `readQuota` that records, on each call, whether the flag exists: every read happens after the check ran.
- As in ticket 02, the chosen provider's quota is read twice (by the choice, then by `checkMergerQuota`).
