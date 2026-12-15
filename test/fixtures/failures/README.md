# Failure fixtures

Schema version 8 records and `isengard tickets --json` output written by this repo's Isengard engine (after ticket 01 of `quota-check`) against a throwaway git repository with scripted agents and no-op publisher, for Palantír's tests.

Scenarios in `projects/demo-failures/`:

1. `demo/01`: failed with `limit-reached` and a reset time (`2026-12-15T20:57:00.000Z`).
2. `demo/02`: failed with `limit-reached` and no reset time (`AGY_ERROR` 429, quota offline).
3. `demo/03`: failed with `went-silent` (idle timeout).
4. `demo/04`: failed with `did-not-start` (failing `setup` command).
5. `demo/05`: failed with `stopped` (aborted run).
6. `demo/06`: failed with `other` (multi-line message with HTML and Markdown characters).
7. `demo/07`: failed with `limit-reached`, then succeeded (`done`) on a second attempt.
8. `demo/08`: `not-merged` after the merger hit `limit-reached` (failure on the merger's run record, not on the ticket record).
9. `demo/09`: `not-merged` after the merger hit `limit-reached`, then `merged` on the next attempt.
10. `planfail/plan`: failed plan (`limit-reached` on the planner).
