# 09: Show combined estimates on Palantír feature summaries

**What to build:** In `server.mjs`, pass the feature `estimate` through `GET /tickets` for `list.schemaVersion >= 10`. Reuse the range validation added in ticket 08. Validate a required duration range, nullable output and total token ranges, and integer counts with `0 < estimatedCount <= totalCount`. Return null for malformed or older-schema data and records-only features.

In `index.html`, update `ticketListHtml` to show combined duration and available output and total token ranges near feature progress in the summary, using the same units as ticket cards. Show `(N of M tickets)` only if `estimatedCount < totalCount`. Keep the older-schema and absent-estimate rendering. Covers stories 3 and 9.

**Blocked by:** 07, 08

**Status:** done

- [x] Schema 10 feature summaries show available combined ranges and only label partial coverage when applicable.
- [x] Absent or malformed data and schema 9 or earlier preserve the existing feature summary.
- [x] Root server and rendering tests cover valid and invalid feature estimates, partial and full coverage, missing token ranges, and old schema omission. Run root `npm test`.

## Comments

- Added `hasEstimateSchema` and `featureEstimateOf` in `server.mjs` reusing `estimateRangeOf` to validate `estimatedCount`/`totalCount` (`0 < estimatedCount <= totalCount`), required `durationMin`, and nullable `outputTokens`/`totalTokens` for schema 10+, returning `null` for malformed entries, schema 9 or earlier, and records-only features.
- Added `isEstimateRange` and `featureEstimateHtml` in `index.html` right after `progressText` (so existing `ticketListHtml` test slices in `test/finished-features.test.mjs` and `test/waiting-for-you.test.mjs` stay intact) and rendered the combined ranges via `estimateRangeParts` next to feature progress inside `<summary>`, appending `(N of M tickets)` only when `estimatedCount < totalCount`.
