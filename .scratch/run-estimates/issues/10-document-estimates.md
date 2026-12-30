# 10: Document ticket sizes, estimate fields and upgrades

**What to build:** Update `engine/README.md` alongside the `small-ticket-model` rule, records and `isengard tickets --json` documentation. Describe `**Size:** <small|medium|large> (~<N> lines)`, thresholds, legacy bare labels, explicit small-model routing, and the optional fields `size`, `changedLines`, `effort`, `resolvedModel` and retained failed-run usage in schema 12 Run records and Ticket records as appropriate. Document schema 10 ticket `size` and ticket and feature `estimate` fields, sample comparability, minimum sample size, nullable estimates and partial totals. Explain that existing records stay append-only with read-time Git measurement, that estimates become available after an Isengard upgrade when comparable history is sufficient, and that Palantír continues to list tickets from older versions. Covers the documented behavior from stories 1–9.

**Blocked by:** 03, 07, 09

**Status:** done
**Size:** small

- [x] The readme describes the implemented format, field shapes and upgrade behavior, with no records migration or new terminal command.
- [x] Compare the documented examples with actual `isengard tickets --json` fixtures, format `engine/README.md` with the engine's Prettier, and run `npm run check` in `engine/`.

## Comments

The JSON excerpt uses the real CLI fixture from `test/estimates.test.mjs`. Its ready and blocked tickets show how a Feature reports a partial estimate. The documented fields and values matched the CLI output, and all 11 engine check steps passed.
