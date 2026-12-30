# 03: The ticket list has an estimate for each provider

**What to build:** Add `estimatesByProvider` to each ticket in `isengard tickets --json`, so Palantír's Run dialog can show the estimate for whichever provider is chosen. Covers the first and third technical choices of the spec.

- The field is an object with one key for each provider in `config.providers`. Each value is a `TicketEstimate`, or `null` when that provider has too little comparable history. The whole field is `null` for a ticket that can't have an estimate: a state outside `ESTIMATABLE_TICKET_STATES`, or a pipeline without an implementer (ticket 01).
- A ticket in one of those states gets the field even when its own `provider` is null. Its `estimate` stays `null` then, as ADR 0029 says.
- Each provider uses its own implementer model for the ticket's size, through `modelForRole` with the ticket's `small` value.
- `estimate` keeps its meaning and equals the entry for the ticket's `provider`.
- Work in `engine/src/adapters/ticket-estimates.ts` (`resolveSubjects`, `computeTicketEstimates`) and `withEstimates` in `engine/src/overview.ts`. Records are still read once, and missing changed lines are still measured in at most one Git batch for all tickets and providers. `includeEstimates: false` still skips all of it.
- `TICKETS_SCHEMA_VERSION` stays 10, because no published version has schema 10 yet. Run records, the terminal listing and the feature `estimate` don't change.

**Blocked by:** 01

**Status:** done

**Size:** medium (~300 lines)

- [x] With two providers that both have history, a ready ticket has a different estimate for each, and `estimate` equals the one for its own provider
- [x] A provider with fewer than five comparable pipelines has `null` while the others keep their estimates
- [x] A small ticket uses each provider's own model for small tickets
- [x] A ticket that can't have an estimate has `estimatesByProvider: null`
- [x] A test proves there is one Git batch for several tickets and providers
- [x] `engine/README.md` describes the field and shows it in the schema 10 example
- [x] `npm run check` in `engine/` passes

## Comments

- The estimate adapter groups results by ticket and provider. The overview uses the ticket's provider to select the estimate for the ticket and feature total.
- The CLI test uses a throwaway Git repository with synthetic history. It checks reserve providers, a provider with four comparable pipelines, and a ticket waiting for an answer with no assigned provider. The adapter test checks that several tickets and providers share one Git measurement batch.
- The engine check and root test suite passed.
