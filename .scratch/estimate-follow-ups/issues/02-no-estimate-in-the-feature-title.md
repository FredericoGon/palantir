# 02: The feature title shows no estimate

**What to build:** Remove the combined estimate from a feature's title in Palantír. Before a feature is opened, its title shows the name, progress and links only. The size badge and estimate line on each ticket card stay exactly as they are. Covers decisions 1 and 2 of the spec.

- In `index.html`, `ticketListHtml` puts `featureEstimateHtml(f, d)` in the feature's `<summary>`. Remove the call and the helper, plus any helper or style nothing else uses. `estimateRangeParts` is shared with the ticket card: keep it.
- In `server.mjs`, stop passing the feature `estimate` through `GET /tickets` and remove `featureEstimateOf`. Keep `estimateRangeOf`, `ticketEstimateOf` and `ticketSizeOf`.
- The engine doesn't change: `isengard tickets --json` keeps the feature `estimate`.
- In `test/estimates.test.mjs`, replace the tests of the feature's estimate with one that gives a feature an `estimate` and expects none of it in the title. Remove tests of deleted code.

**Blocked by:** 01

**Status:** ready-for-agent

**Size:** medium (~180 lines)

- [ ] A feature with estimated tickets shows no duration, tokens or ticket coverage in its title, open or closed
- [ ] The ticket card's size badge and estimate line are unchanged, and their tests still pass
- [ ] `GET /tickets` has no feature `estimate`, and no unused estimate code is left in `server.mjs` or `index.html`
- [ ] Root `npm test` passes
