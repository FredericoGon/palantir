# 05: Continue paused and limit-failed tickets in watch when the other model is available

**What to build:** Update `isengard watch` so a ticket paused, skipped, or failed on a limit no longer waits for that limit's reset when Antigravity's other model has enough quota, while preserving the daily cap and single-retry rules.

1. **Watch history and skip logic** in `engine/src/adapters/watch-history.ts` and `engine/src/core/watch.ts`:
   - In `engine/src/adapters/watch-history.ts` (`parseTicketEvent`), read optional `pauseProvider?: string` from `pause.provider` on paused ticket records and include it on `WatchHistoryEvent`. Older records without `pause.provider` stay valid.
   - In `engine/src/core/watch.ts`, add `pauseProvider?: string` to `WatchHistoryEvent` and `WatchTicketState`, and add optional `canRunNow?: boolean` to `WatchSkipInput`:
     - In `decideWatchSkip`: when `state.outcome === "paused"` and `canRunNow === true`, return `undefined` so the watch continues the paused ticket at this check even if `state.resetsAt` is still in the future or unknown.
     - When `state.outcome === "failed"` with `state.failureKind === "limit-reached"` and `state.consecutiveLimitFailures === 1` and `canRunNow === true`, return `undefined` so the watch retries the ticket at this check even before `state.resetsAt` (or when `resetsAt` is unknown).
     - Keep `state.consecutiveLimitFailures > 1` requiring a human (`needs a human after limit reached again...`) regardless of `canRunNow`, so the rule that a first role is retried only once after a limit still holds.

2. **Watch quota probe in `engine/src/session.ts`** (`watchSkip` and `runClaimed`):
   - Before calling `findReadyTickets` in `runClaimed` when `options.watch` is set: inspect `readWatchTicketStates(options.cwd)`. If any state is `paused` or `failed` (`limit-reached` with `consecutiveLimitFailures === 1`) and its provider (`state.pauseProvider ?? config.providers[0]`) is `"antigravity"` and `config.minQuotaPercent > 0`, read Antigravity's quota once (via `options.readQuota ?? readProviderQuota`) and `readLimitHits(options.cwd)`.
   - Inside `watchSkip`, for a candidate ticket in one of those states on `"antigravity"`, evaluate `chooseModel` for its target role (`state.pauseRole ?? config.pipeline[0]`, with `settingsForTicket(..., ticket.small)` and the quota reading just taken) and pass `canRunNow: decision.ok` into `decideWatchSkip`.
   - Verify that when a ticket continues and triggers an automatic mid-run restart (from ticket 04), only one `ticket` record is written and `watch.startedToday` / `capRemaining` counts it as one ticket against `watch.maxTicketsPerDay`.

3. **Docs** in `engine/README.md`:
   - Update the Watch and Pausing sections to note that `isengard watch` continues a paused, skipped, or first-limit-failed Antigravity ticket at its next check as soon as the other model has enough quota, that an automatic mid-run restart does not count as another ticket against the daily cap, and that the one-retry rule for a first role after a limit still holds.

Covers user stories 3 and 4 (watch).

**Blocked by:** 04

**Status:** done

**Size:** medium (~250 lines)

- [x] `decideWatchSkip` unblocks a `paused` ticket (with future or unknown `resetsAt`) and a first-time `failed` (`limit-reached`, `consecutiveLimitFailures === 1`) ticket when `canRunNow` is `true`, while still skipping when `canRunNow` is `false`/absent and still leaving `consecutiveLimitFailures > 1` for a human.
- [x] `isengard watch` continues a paused Antigravity ticket before its recorded reset time when the other model has enough quota, running the paused role on that available model, and still waits when both models are low.
- [x] `isengard watch` retries a first-role limit-failed Antigravity ticket before the reset when the other model has enough quota, still retries a first role only once after a limit, and does not count an automatic mid-run restart as an extra ticket against `watch.maxTicketsPerDay`.
- [x] Engine tests in `engine/test/core-watch.test.ts` and `engine/test/watch-reset.test.ts` cover all cases above, and `npm run check` in `engine/` and `npm test` at the root pass.

## Comments

- The watch goes on early only for a role that has a second model. With `secondModel: false` there is no other model to use, so the ticket waits for the reset or a human as before, which the existing watch tests also require.
- "Enough quota" follows the shared model choice, so the usual model counts too when a newer reading shows that it has recovered, and an unknown figure counts as enough.
- A ticket that paused because a run hit a limit with no known reset time goes on early only once. If it pauses that way again at the same role, it waits for `isengard retry <ticket>`, even when the quota reading shows enough or can't be read. A retry, a pause at a different role or any other outcome starts the count again. Low-quota pauses neither count nor clear it.
- A pause with a known reset time has no such limit. The pause has one as soon as either model's limit gives one. If newer readings still show enough quota, the ticket can be continued at each check, up to the daily cap (tried with a fake agent and fixed readings).
- A limit-failed ticket records no provider for the watch, so it is judged on the first listed one, as the ticket asks. With Antigravity listed second, such a ticket still waits for its reset.
- The provider of a waiting ticket is the one the run would really use: a paused ticket whose provider is no longer listed is judged on the primary provider.
- Paused plans don't cause a quota reading, because the watch never continues them.
- `isengard tickets` and Palantír stay offline and read no quota, so between checks they can still show a limit-failed ticket as waiting for its reset.
- The engine tests used fake agents, fixed quota readings and real Git repositories. The live Antigravity trial is tracked in ticket 07.
