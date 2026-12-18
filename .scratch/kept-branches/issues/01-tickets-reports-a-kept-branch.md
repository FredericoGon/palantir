# 01: `isengard tickets` reports a kept branch

**What to build:** a ticket whose branch exists and whose last ticket record ended `failed` or `blocked` gets its own state, `branch-kept`, in `isengard tickets`, `isengard run` and the watch, instead of `awaiting-review` (after `failed`) or `skipped` (after `blocked`). See the spec's "The kept-branch state in `isengard tickets`" and ADR 0017. Use the term Kept branch from `CONTEXT.md`.

- `engine/src/tickets.ts`: `existingBranchReason` gives `kind: "branch-kept"` when the last record's outcome is `failed` or `blocked`. `Skipped["kind"]` gains `"branch-kept"`. Every other case keeps its current kind; only a branch with no such record (or another outcome) stays `awaiting-review`. The reasons, word for word:
  - `failed`: "failed after committing; branch `<branch>` kept with N commits, no pull request. Run `isengard retry <ticket>` to start over."
  - `blocked`: "stopped without finishing or asking (status `<status>`); branch `<branch>` kept with N commits, no pull request. Run `isengard retry <ticket>` to start over." (`<status>` is the ticket's status on the branch, `unknown` when it can't be read, as today.)
- N is `git rev-list --count <baseRef>..refs/heads/<branch>` (the same base the readiness works from: the base branch, or `origin/<base>` for a watch). When git cannot count, the reason leaves the count out ("branch `<branch>` kept, no pull request"). The count is also handed on, so the overview can report it.
- `engine/src/overview.ts`: `TICKET_STATES` gains `branch-kept`; `TicketEntry` gains `commitsAhead: number | null` (the count for a `branch-kept` ticket, `null` when git could not count it, and `null` for every other state); `TICKETS_SCHEMA_VERSION` becomes 6. `overviewWatchSkip` leaves a kept branch to its own state while a watch is alive, as it does for `check-failed` today, so `isengard tickets` reports `branch-kept` (not the watch's "needs a human after failed") in both sources.
- `isengard run` and the watch keep skipping a kept branch, now with this reason. The watch's handling of `failed` and `blocked` outcomes (they need a human, `HUMAN_OUTCOMES` in `engine/src/core/watch.ts`) doesn't change. `isengard run <feature>/<NN>` on a kept branch prints the new reason.
- The engine README, "Tickets": the `branch-kept` state, `commitsAhead`, schema version 6 (version 5 had no `branch-kept` state or `commitsAhead`), and the `skipped` bullet no longer citing a branch kept after a pipeline stopped. "Watch": the sentence saying a `blocked` ticket "still shows as skipped for its existing branch until a human deals with that branch" points to the new state (ticket 02 adds what `retry` then does).

**Blocked by:** None (can start immediately)

**Status:** done

- [x] A ticket whose branch exists and whose last record is `failed` is reported `branch-kept` with the `failed` reason, its branch and its commit count, never `awaiting-review`
- [x] A ticket whose branch exists and whose last record is `blocked` is reported `branch-kept` with the `blocked` reason, naming the status it ended with
- [x] `commitsAhead` in `isengard tickets --json` is the number of commits on the branch beyond the base, and `null` (with the count left out of the reason) when git cannot count; every other state has `commitsAhead: null`
- [x] A branch with no record is still `awaiting-review`; `check-failed`, `look-again` (awaiting review) and `needs-info` (waiting for an answer) are unchanged
- [x] While a watch is alive, a kept branch is still reported `branch-kept`
- [x] `isengard run` skips a kept branch with the new reason; the watch still treats `failed` and `blocked` as needing a human
- [x] `TICKETS_SCHEMA_VERSION` is 6, and the engine README documents the state, the field and the version
- [x] Tests through the commands (a throwaway repo with a bare remote, as in `engine/test/tickets.test.ts`) cover `failed` and `blocked` with a kept branch, the commit count, a branch with no record, and `check-failed`, `look-again` and `needs-info` unchanged; `npm run check`, `npm run typecheck` and `npm test` pass in `engine/`

## Comments

- The spec says the JSON entry for a kept branch "carries `branch` and `commitsAhead`". Every entry already has `branch`, so only `commitsAhead` is new; it is on every entry, `null` outside `branch-kept`, so the entry's shape doesn't depend on its state (like `pullRequest` and `paused`).
- The spec doesn't say which base the count is against while a watch is alive. This ticket uses the base the readiness already works from (`origin/<base>` for a watch), the same as the plan's `awaiting-review` count in `planInfo`.
- The spec doesn't mention `overviewWatchSkip`, but without the exemption a watch-alive `isengard tickets` would report a kept branch as the watch's `skipped`, and Palantír's Retry (ticket 05) and `isengard retry` (ticket 02, which reads this state) would not see `branch-kept` while a watch runs.

- Decision: the reason says "N commits" word for word, also for one commit.
- Decision: `overviewWatchSkip` also exempts a `failed`/`blocked` ticket whose branch exists, so a live watch reports `branch-kept`.
- Existing tests that expected the old `skipped` reason after `blocked` (`questions.test.ts`, `tickets.test.ts`) now expect `branch-kept`.
