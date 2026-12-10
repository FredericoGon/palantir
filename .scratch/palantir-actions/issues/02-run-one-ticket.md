# 02: `isengard run <ticket>` runs just that ticket

**What to build:** `isengard run` takes an optional ticket, `<feature>/<NN>` as in records (spec, "`isengard run <ticket>`"). Readiness is worked out as for `isengard run`, skips included; the session runs only that ticket, through its whole pipeline, with records and live status as for any session. When the ticket isn't ready it starts nothing, exits non-zero and prints why, in the same words `isengard tickets` gives. An unknown ticket is refused. It refuses while a session or watch is alive, as `isengard run` does today. `--dry-run` with a ticket says what it would run. `--max-tickets` with a ticket is refused as meaningless.

**Blocked by:** 01

**Status:** done

- [x] `isengard run <ticket>` runs only that ticket when it is ready, other ready tickets untouched
- [x] A blocked, waiting, answered-and-waiting, awaiting-review, done, not-for-agent or skipped ticket is refused with its reason
- [x] An unknown ticket, and `--max-tickets` with a ticket, are refused with usage help
- [x] It refuses while a session or watch is alive
- [x] `isengard run` without a ticket behaves exactly as before
- [x] The engine README describes the new form
- [x] Tested through `run()` with a fake agent and a fake publisher

## Comments

- Readiness comes from `tickets()` (the same code behind `isengard tickets`), so refusals use its state and reason: `<id> is not ready (<state>): <reason>`.
- Ran the CLI by hand against this repo's real tickets (`--dry-run`, an awaiting-review ticket, a done ticket, `--max-tickets` with a ticket).
- `--dry-run` with a ticket reuses the "Ready tickets:" listing, filtered to that ticket.
