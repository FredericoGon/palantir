# 05: Predict ticket time and token ranges from comparable history

**What to build:** Add pure deterministic history selection and prediction in `engine/src/core/estimate.ts`, taking already-read project records and measurements as input. Use narrow core types so the module does no I/O and imports no record adapters. Pair Ticket records and Run records by `(session, ticket)`. Include ticket pipelines started by `run`, `watch` or `answer`, and legacy records with absent `startedBy`. Exclude plans, merges and fixes. Match the implementer Run record’s configured `provider` and `model` to the target, and match target Check presence to `record.check !== undefined`. Keep the 50 most recent matching Ticket records (`RECENT_WINDOW = 50`), including unsuccessful ones for the risk calculation in ticket 06.

A finished sample has outcome `done` or `ready-for-human`, valid timestamps and an implementer Run record. Duration in minutes is the Ticket record’s elapsed time. Sum output tokens and, separately, total input, output, cache read and cache write tokens from all paired Run records and their Retro tokens. A nonpositive total supplies no sample for that metric. Prefer saved `changedLines` to the supplied Git measurement. Return null for no provider or fewer than `MIN_RUNS_FOR_ESTIMATE = 5` finished comparable samples. Each range has `{ low, median, high }`.

Use the positive explicit line estimate if supplied. For a bare label use the median measured count of at least three comparable samples in its actual line bucket (≤150, 151–500, >500), otherwise use `DEFAULT_BUCKET_LINES = { small: 75, medium: 300, large: 800 }`. A ticket with no size uses no target line count. Per metric, use the curve when there is a target line count and at least `MIN_RUNS_FOR_CURVE = 8` samples have positive changed lines and metric values with nonzero log-line variance. Fit ordinary least squares `ln(y) = alpha + beta * ln(changedLines)`. Clamp target lines to `[10, max(5000, maxObservedLines)]` and exponentiate the prediction for the median. Multiply the prediction by the linearly interpolated p20 and p80 of observed-to-fitted ratios for the bounds, enforcing `low <= median <= high`. Otherwise take linearly interpolated p20, p50 and p80 of the comparable metric values. Covers stories 2 and 5 and supplies ranges for story 1.

**Blocked by:** 01, 02

**Status:** done

- [x] Comparable history is scoped by session and ticket, pipeline type, implementer Provider/model, Check presence and the latest 50 matching records.
- [x] With enough history, prediction returns the ranges, number of finished comparable samples and the method, with nullable output and total token ranges when their samples are too thin.
- [x] Deterministic engine tests model real post-Check record shapes with scrubbed fixture data. Cover null Provider, fewer than five successes, five to seven giving the model fallback, eight or more giving distinct increasing 250- and 450-line ranges on a positive fixture, both Check eras, window cap, saved/backfilled measurement precedence, degenerate lines, bare-label defaults and missing token metrics.

## Comments

Curve eligibility is evaluated per metric. The single public `method` describes the duration range, and `sampleSize` is the comparable finished count before filtering individual token metrics. Each token fallback needs five positive token samples to avoid advertising a range based on thin data.

Implementation notes:
- Exported `sessionTicketKey` and `selectComparableHistory` alongside `predictTicketRanges` so tickets 06 and 07 can reuse the exact 50-record comparable cohort (including unsuccessful records and paired runs) without duplicating pairing or windowing logic.
- Treated timestamps as valid only when both `startedAt` and `endedAt` parse to finite times with `endedAt > startedAt`, ensuring every finished sample has positive `durationMin`.
- Guarded log-log OLS variance with both an exact `minLines === maxLines` check and a `1e-12` epsilon on `Sxx` to avoid IEEE-754 rounding noise on identical `changedLines`.
