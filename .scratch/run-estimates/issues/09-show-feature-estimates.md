# 09: Show combined estimates on Palantír feature summaries

**What to build:** In `server.mjs`, pass the feature `estimate` through `GET /tickets` for `list.schemaVersion >= 10`. Reuse the range validation added in ticket 08. Validate a required duration range, nullable output and total token ranges, and integer counts with `0 < estimatedCount <= totalCount`. Return null for malformed or older-schema data and records-only features.

In `index.html`, update `ticketListHtml` to show combined duration and available output and total token ranges near feature progress in the summary, using the same units as ticket cards. Show `(N of M tickets)` only if `estimatedCount < totalCount`. Keep the older-schema and absent-estimate rendering. Covers stories 3 and 9.

**Blocked by:** 07, 08

**Status:** ready-for-agent

- [ ] Schema 10 feature summaries show available combined ranges and only label partial coverage when applicable.
- [ ] Absent or malformed data and schema 9 or earlier preserve the existing feature summary.
- [ ] Root server and rendering tests cover valid and invalid feature estimates, partial and full coverage, missing token ranges, and old schema omission. Run root `npm test`.
