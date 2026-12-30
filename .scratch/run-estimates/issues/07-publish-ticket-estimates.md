# 07: Publish estimates in isengard tickets JSON

**What to build:** In `engine/src/overview.ts`, bump `TICKETS_SCHEMA_VERSION` from 9 to 10. Add `size: TicketSize | null` and `estimate: TicketEstimate | null` to `TicketEntry`. The estimate has `provider`, `model`, `method: "curve" | "model"`, `sampleSize`, required `durationMin` and nullable `outputTokens`, `totalTokens`, `failureRate` and `reworkRate`. A range has `low`, `median` and `high`. Add `estimate: FeatureEstimate | null` to `FeatureEntry` with `estimatedCount`, `totalCount`, `durationMin`, nullable `outputTokens` and nullable `totalTokens`. Only estimate tickets in `ready`, `paused`, `answered`, `waiting-for-answer`, `branch-kept` and `skipped` that have a Provider from the existing assignment or suggestion logic. Resolve the expected implementer model with `modelForRole` and the ticket's small flag, honoring project settings. Match Check presence with `config.check.length > 0`. Keep blocked, done, awaiting-review, check-failed, not-for-agent and providerless ticket estimates null. Include blocked tickets when counting remaining agent tickets for feature totals.

Read historical records only from this project's `.isengard/runs.jsonl`. Use the pure estimator's recent cohorts and batch missing `changedLines` for their historical samples with the Git adapter from ticket 04. For legacy data, collect the paired Run record and Retro commit SHAs within each `(session, ticket)`, deduplicating within and across inputs. Prefer a saved count, including zero. Continue listing if records or old Git objects are unavailable. Keep `formatTickets` and the terminal output unchanged. Covers stories 2–5 and 8 through the CLI.

**Blocked by:** 04, 06

**Status:** done

- [x] Schema 10 always returns the declared fields and includes estimates only on eligible tickets from the correct Provider, implementer model and Check cohort.
- [x] Measurements are scoped to missing counts in the recent comparable windows, with one shared batch across eligible cohorts on the JSON path. Terminal listing performs no estimate backfill. Legacy history is read without rewriting records.
- [x] A temporary Git repo integration test runs `isengard tickets --json` with mixed schema 11 and 12 records and real commits. It verifies lazy backfill enabling estimates on existing history, saved counts, missing objects, model routing, blocked tickets with null estimates, partial feature totals, and old terminal output.

## Comments

Session boundaries stay intact. A continuation without an implementer Run record in the same session cannot supply a whole-ticket sample under the spec's pairing rule.

Implementation notes:
- Added `engine/src/adapters/ticket-estimates.ts` to read `.isengard/runs.jsonl` read-only, resolve eligible cohorts via `modelForRole` and `(config.check?.length ?? 0) > 0`, deduplicate paired Run and Retro commit SHAs per `(session, ticket)`, run at most one shared `batchChangedLines` call across eligible cohorts that have at least `MIN_RUNS_FOR_ESTIMATE` finished samples, and compute estimates with `estimateTicket`.
- `tickets()` defaults `includeEstimates` to `true` (used by `isengard tickets --json` and direct callers), while terminal `isengard tickets`, `retry.ts`, and `session.ts` pass `includeEstimates: false` so terminal listing performs no estimate backfill and `formatTickets` output stays unchanged.
