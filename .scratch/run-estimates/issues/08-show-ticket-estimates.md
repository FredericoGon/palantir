# 08: Show size, estimates and risk on Palantír ticket cards

**What to build:** In `server.mjs`, pass `size` and `estimate` from project ticket lists with `schemaVersion >= 10` through `mergeTicket` in `GET /tickets`. Validate ticket size labels and nullable positive integer lines. Validate the estimate shape, including Provider, model, method, sample size, finite ordered duration and nullable token ranges, and nullable rates in `[0, 1]`. Return null for the corresponding item if malformed, for schema 9 or earlier, or for records-only fallback.

In `index.html`, update `listedTicketHtml` for open agent tickets when the ticket is not currently running and state is not `done`, `awaiting-review`, `check-failed` or `not-for-agent`. Add a `Small`, `Medium` or `Large` badge and append `~N lines` when supplied. Under the header/status, show the available estimates compactly, for example `13–20 min`, `18–27k out`, `4.8–9.3M total`, `~35% rework` for non-null rework (including zero), and `~7% fail` only for positive failure risk. Add an escaped `title` that names the Provider, model and sample count. Use the same display on tickets with and without a prior record. A blocked ticket can have a size badge and has no estimate. Old list schemas render as before. Covers stories 1, 4, 6 and 9.

**Blocked by:** 07

**Status:** ready-for-agent

- [ ] Open eligible ticket cards show the supplied size and available ranges and rates. A zero failure rate and unavailable metrics are omitted.
- [ ] Running and excluded states display no pre-run badge or estimate. Older projects continue listing tickets as before.
- [ ] Root tests exercise `GET /tickets` for valid schema 10 data, malformed fields and schema 9, and render ticket cards with size, range, tooltip, positive and zero failure rates, and older schemas. Run root `npm test` to catch shared rendering helper dependencies described in `docs/agents/lessons.md`.
