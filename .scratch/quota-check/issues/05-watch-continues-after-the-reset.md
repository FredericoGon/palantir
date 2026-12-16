# 05: A watch continues after the reset

**What to build:** a watch takes up work that a limit held back, once the limit has reset. It continues paused tickets, and retries a ticket whose first role hit a limit once. Everything else that needs a human still waits for one. See the spec's "The watch".

Tickets that were only skipped already start again by themselves (ticket 02).

**Blocked by:** 03

**Status:** done

- [x] A paused ticket is continued at the first check after its recorded reset time, and not before
- [x] A ticket whose first role hit a limit is started again at the first check after the reset. If that attempt hits a limit too, the ticket waits for a human
- [x] A change to the ticket on the remote, or `isengard retry`, starts that count again
- [x] Without a known reset time, the watch leaves a paused or failed ticket alone until `isengard retry`
- [x] Tickets that failed for any other reason, committed nothing or stopped still wait for a human
- [x] Paused plans are left alone
- [x] A paused ticket with an open pull request is left alone
- [x] A continued or retried ticket counts towards the daily maximum when its first run starts, and the count is right after the watch restarts
- [x] The watch's reasons for leaving a ticket say what it waits for: a reset time, or a human
- [x] These rules hold after the watch restarts, because they come from the records
- [x] ADR 0008 has one line pointing to ADR 0014 for the change to "never retries on its own"
- [x] The engine README's passage on the watch matches
- [x] `npm run check`, `npm run typecheck` and `npm test` pass in `engine/`

## Comments

- Placed the pure watch history reduction and skip decision rules in `engine/src/core/watch.ts` (`buildWatchTicketStates`, `decideWatchSkip`) and the `.isengard/runs.jsonl` reader in `engine/src/adapters/watch-history.ts` (`readWatchTicketStates`), leaving `latestAttempts` in `engine/src/records.ts` unchanged for existing callers/tests.
- Watch skip reasons explicitly state whether a ticket waits for a reset time (`paused at <role>; waiting for reset at <time>`, `limit reached; waiting for reset at <time>`) or a human (`needs a human after paused (reset time unknown); run \`isengard retry <id>\``, `needs a human after limit reached (reset time unknown); ...`, `needs a human after limit reached again; ...`, and the existing `needs a human after <outcome>; ...` for other outcomes).
- Updated `engine/test/pause.test.ts` where the interim ticket-03 test expected a watch to skip a paused ticket with a known reset time after the reset until `isengard retry`; it now covers both waiting-then-continuing with a known reset time and waiting for `isengard retry` when the reset time is unknown.
