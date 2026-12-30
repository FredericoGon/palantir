# 03: The ticket list has an estimate for each provider

**What to build:** Add `estimatesByProvider` to each ticket in `isengard tickets --json`, so Palantír's Run dialog can show the estimate for whichever provider is chosen. Covers the first and third technical choices of the spec.

- The field is an object with one key for each provider in `config.providers`. Each value is a `TicketEstimate`, or `null` when that provider has too little comparable history. The whole field is `null` for a ticket that can't have an estimate: a state outside `ESTIMATABLE_TICKET_STATES`, or a pipeline without an implementer (ticket 01).
- A ticket in one of those states gets the field even when its own `provider` is null. Its `estimate` stays `null` then, as ADR 0029 says.
- Each provider uses its own implementer model for the ticket's size, through `modelForRole` with the ticket's `small` value.
- `estimate` keeps its meaning and equals the entry for the ticket's `provider`.
- Work in `engine/src/adapters/ticket-estimates.ts` (`resolveSubjects`, `computeTicketEstimates`) and `withEstimates` in `engine/src/overview.ts`. Records are still read once, and missing changed lines are still measured in at most one Git batch for all tickets and providers. `includeEstimates: false` still skips all of it.
- `TICKETS_SCHEMA_VERSION` stays 10, because no published version has schema 10 yet. Run records, the terminal listing and the feature `estimate` don't change.

**Blocked by:** 01

**Status:** ready-for-agent

**Size:** medium (~300 lines)

- [ ] With two providers that both have history, a ready ticket has a different estimate for each, and `estimate` equals the one for its own provider
- [ ] A provider with fewer than five comparable pipelines has `null` while the others keep their estimates
- [ ] A small ticket uses each provider's own model for small tickets
- [ ] A ticket that can't have an estimate has `estimatesByProvider: null`
- [ ] A test proves there is one Git batch for several tickets and providers
- [ ] `engine/README.md` describes the field and shows it in the schema 10 example
- [ ] `npm run check` in `engine/` passes
