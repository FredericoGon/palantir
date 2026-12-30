# 04: The Run dialog shows the estimate for the chosen provider

**What to build:** Show each ticket's estimate in Palantír's Run dialog, and change it when another provider is chosen. Covers decisions 3 to 7 of the spec.

**Server.** In `server.mjs`, pass `estimatesByProvider` through `mergeTicket` for schema 10 and later. Check every entry with `ticketEstimateOf`; a malformed entry becomes `null`. A missing or malformed field, an older schema, or a ticket known only from records gives `null` for the whole field. Provider names come from outside, so names such as `__proto__` must be harmless.

**Dialog.** In `askProvider` in `index.html`:

- Under each ticket, show the estimate for the provider on its row, in the ticket card's format: time, output tokens, total tokens, rework rate, and failure rate when above 0. Share the formatting code with `ticketEstimateHtml` instead of copying it.
- The `change` listener already updates the provider name on each row (`data-for`). Update the estimate and its tooltip there too. With "alternate", each row goes back to its suggested provider and that provider's estimate.
- When the row's provider has no estimate but another provider does, show `no estimate for <provider label> yet`. When none has one, show no line.
- Tickets under "Resuming after a Question" and "Continuing paused tickets" show the estimate for the provider they stay on. It doesn't change with the choice.
- The Plan dialog shows no estimate. Changing the provider makes no request.

**Plain confirmation.** `confirmText` is used when a project has one provider, or when every ticket keeps its provider. For `run-ticket` and `run`, add the same estimate as plain text for each ticket that has one. The other actions don't change.

Tests slice functions out of `index.html` by name and position. Read the notes on `confirmText` and `ticketListHtml` in `docs/agents/lessons.md` before placing a new helper. `test/action.test.mjs` and `test/paused.test.mjs` already open this dialog.

**Blocked by:** 02, 03

**Status:** done

**Size:** medium (~350 lines)

- [x] Opening the dialog for one ticket shows the estimate for the suggested provider, and choosing another shows that provider's estimate and tooltip
- [x] In "Run the ready tickets", "alternate" shows each ticket's estimate for its suggested provider, and "every ticket on …" changes them all
- [x] A provider without an estimate shows the "no estimate" line only when another provider has one
- [x] Resuming and paused tickets keep the estimate of their own provider when the choice changes
- [x] The plain confirmation includes estimates for `run-ticket` and `run`
- [x] With an older Isengard, or without the new field, the dialog and the confirmation look as they do today
- [x] Server tests cover valid, malformed, missing and older-schema values
- [x] Root `npm test` passes

## Comments

- Shared estimate text and tooltip formatting (`formatEstimateText`, `estimateTooltip`) plus safe `estimatesByProvider` lookup helpers (`estimateForProvider`, `hasAnyProviderEstimate`) live in the existing estimate helper block before `ticketSizeHtml`, so every test slice over `fmtNum`..`ticketCard` picks them up and `ticketEstimateHtml`, `askProvider` and `confirmText` share one implementation.
- `server.mjs` validates `estimatesByProvider` into a null-prototype object (`Object.create(null)`) and ignores empty provider keys, keeping `__proto__` and `constructor` keys harmless.
- Plain confirmation reads estimates from `estimatesByProvider` only (not the legacy `estimate` field), so older Isengard lists and schema 10 listings without `estimatesByProvider` stay unchanged. `run-ticket` shows `Estimate: ...` in its own paragraph; `run` indents each ticket's estimate under its line.
- Verified with captured schema 10 `isengard tickets --json` output (`test/fixtures/tickets/estimates-by-provider-schema-10.json`), a live `server.mjs` + `engine/src/cli.ts` run, `npm test` (313 passed), and `cd engine && npm run check` (11/11 passed).
- By eye during PR review: open the Run dialog on a real multi-provider ticket with history and switch between providers (including "alternate" and a provider without history) to confirm layout and tooltip updates.
