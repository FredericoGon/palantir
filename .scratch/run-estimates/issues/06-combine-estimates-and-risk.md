# 06: Calculate ticket risk rates and feature estimate totals

**What to build:** Extend the pure estimator in `engine/src/core/estimate.ts` with `failureRate`, `reworkRate` and `combineFeatureEstimates`. Failure rate uses all comparable run-started Ticket records in the same recent 50-record cohort, finished or unsuccessful, excluding `paused`, `asked`, and `failure.kind` values `limit-reached`, `did-not-start` and `stopped`. Numerator outcomes are `failed`, `check-failed`, `blocked` and `no-commits`. Rework rate uses finished comparable tickets with a Reviewer Run record, and counts a ticket once if any paired reviewer run ended `committed`. When the target has a size, scope to its bucket of measured changed lines (≤150, 151–500, >500) if at least five eligible samples exist there. Otherwise use the entire eligible model cohort. Each rate is a ratio in `[0, 1]` or null if its denominator is less than five.

Count remaining agent tickets in states `ready`, `blocked`, `paused`, `waiting-for-answer`, `answered`, `branch-kept` and `skipped`. Set `totalCount` to this count and `estimatedCount` to the subset with estimates. Return null when none have estimates. For each metric with ranges across the contributing tickets, sum medians and combine the low and high deviations separately by taking the square root of the sum of squared deviations from each median. Subtract the low deviation from the combined median with a floor of zero and add the high deviation to it. Return nullable output and total token ranges. Covers stories 3 and 6.

**Blocked by:** 05

**Status:** done

- [x] Failure and rework rates follow the specified filtering, and insufficient denominators yield null.
- [x] Combined duration and available token ranges follow quadrature and report the correct estimated and remaining counts, including blocked tickets in the latter.
- [x] Deterministic engine tests cover every failure inclusion and exclusion, multiple Reviewer runs on one ticket, bucket scope and fallback, fewer than five eligible samples, quadrature and low floor, no estimates, partial ticket coverage and a missing token metric.

## Comments

A feature token range is null if any estimated ticket lacks that token range. This keeps the shared `estimatedCount` meaningful for every displayed metric.

Implementation notes:
- Matched `predictTicketRanges` by taking `(records, target[, measuredLines])` in `failureRate` and `reworkRate`, delegating cohort selection to `selectComparableHistory` so every metric shares the exact recent 50-record cohort.
- Added `estimateTicket` alongside `TicketEstimate`, `FeatureEstimate`, `FeatureEstimateRanges` and `FeatureTicketEstimateInput` so ticket 07 can compute full ticket estimates in a single cohort pass and pass `TicketEntry` arrays directly to `combineFeatureEstimates`.
- Scoped `reworkRate` bucket matching to non-negative measured `changedLines` (`0` included in `small`, preferring saved counts over backfilled measurements), while keeping unmeasured finished tickets with Reviewer runs in the model-wide fallback cohort.
