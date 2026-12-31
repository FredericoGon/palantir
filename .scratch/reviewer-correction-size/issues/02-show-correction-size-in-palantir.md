# 02: Show typical reviewer correction size alongside the rework rate

**What to build:** On the ticket card and in the Run dialog, show the typical reviewer correction size next to the reviewer rework rate. The line count describes tickets on which the reviewer made a change. Isengard supplies the optional nullable numeric `reviewerCorrectionSize` inside the ticket’s `estimate` and each non-null `estimatesByProvider` entry in `isengard tickets --json` (schema 10). In `server.mjs`, extend `ticketEstimateOf`, used by `mergeTicket` and `estimatesByProviderOf`, to carry the value through `GET /tickets` when it is a finite nonnegative number, including zero. Missing, null and invalid sizes leave the rest of the estimate usable.

In `index.html`, extend the existing `formatEstimateText` used by `ticketEstimateHtml`, `dialogEstimate` and `confirmText`. When a rate and valid size are available, format them together, for example `~35% rework · typically 12 lines when changed`. Round to the nearest whole line and use singular `line` for one. The Run dialog’s `askProvider` flow should keep using `estimateForProvider` to update both values together on provider selection and retain fixed provider values for continuing tickets. The same formatter also serves the single-provider Run confirmation.

**Blocked by:** None

**Status:** done
**Size:** small (~120 lines)

- [x] `GET /tickets` carries the size in both the ticket estimate and provider-specific estimates when finite and nonnegative. Null, missing, negative, nonfinite and nonnumeric values leave each otherwise-valid estimate usable without a size.
- [x] The ticket card and Run dialog show the available rework rate and rounded conditional size together, including `0 lines when changed`. The rate stands on its own when a size is unavailable. Existing estimates still render with older schema 10 responses that omit the field.
- [x] Switching between providers with different rates and sizes updates both figures from the selected provider. Switching to a provider with a rate but no size removes the previous size. Returning to the suggested provider restores its own figures. Continuing tickets keep their own provider’s estimate.
- [x] Extend `test/estimates.test.mjs` using its `makeStubProject` and card rendering fixtures to exercise `GET /tickets` with valid, zero, null, malformed and absent values. Include a fractional value so the endpoint test checks that it forwards the median as received and the rendering test checks rounding. Extend the existing provider-switching and single-provider coverage in `test/action.test.mjs` using the Run action test harness and shared formatter. Run `node --test test/estimates.test.mjs test/action.test.mjs` and `npm test` from the repository root, and `npm run check` from `engine/`.

## Comments

The schema 10 field is additive and optional for consumers, so this ticket can be built and tested with stubbed Isengard output before ticket 01 is merged. Existing captured fixtures without the field cover the older-engine response.

Palantír omits unavailable sizes from `GET /tickets` and rounds available sizes in the shared formatter. A trial passed current `isengard tickets --json` output from a synthetic Git history through the endpoint and card renderer. The targeted tests, root test suite and engine check passed. Ticket 03 covers the visual trial on local run history.
