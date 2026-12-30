# 10: Document ticket sizes, estimate fields and upgrades

**What to build:** Update `engine/README.md` alongside the `small-ticket-model` rule, records and `isengard tickets --json` documentation. Describe `**Size:** <small|medium|large> (~<N> lines)`, thresholds, legacy bare labels, explicit small-model routing, and the optional fields `size`, `changedLines`, `effort`, `resolvedModel` and retained failed-run usage in schema 12 Run records and Ticket records as appropriate. Document schema 10 ticket `size` and ticket and feature `estimate` fields, sample comparability, minimum sample size, nullable estimates and partial totals. Explain that existing records stay append-only with read-time Git measurement, that estimates become available after an Isengard upgrade when comparable history is sufficient, and that Palantír continues to list tickets from older versions. Covers the documented behavior from stories 1–9.

**Blocked by:** 03, 07, 09

**Status:** ready-for-agent
**Size:** small

- [ ] The readme describes the implemented format, field shapes and upgrade behavior, with no records migration or new terminal command.
- [ ] Compare the documented examples with actual `isengard tickets --json` fixtures, format `engine/README.md` with the engine's Prettier, and run `npm run check` in `engine/`.
