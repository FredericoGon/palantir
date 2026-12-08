# 05: Palantír reads records (Council)

**What to build:** Palantír reads each project's run records and ticket records. `/state` gains the project's tickets, each with its runs (role, model, outcome, duration, tokens), its token total and number of attempts across every session, and its pull request link. A run that has a record takes those facts from it rather than from its log. Runs with only a log are shown as today. Version 1 records count as attempts, but their tokens are unknown. Council lists each project's tickets with these figures. Tokens show as a total plus output, with the full breakdown in a run's details, and never in dollars. A ticket's pull request opens on GitHub in a new tab. A records file is re-read only when it changes. Demo mode fakes records, including a version 1 record and a ticket with several attempts.

**Blocked by:** 01, 03

**Status:** done

- [x] `/state` returns tickets with runs, totals, attempts and pull request links from version 2 records
- [x] A run with both a record and a log takes its role, outcome and duration from the record
- [x] Version 1 records count as attempts, and their tokens are returned as unknown
- [x] Projects without records, and runs without one, look exactly as before
- [x] Council shows each ticket's runs, total, attempts and a pull request link that opens in a new tab, with no dollar figures
- [x] Demo mode shows every case above
- [x] Covered by `/state` tests against hand-made records

## Comments

Fixed before merge, both found on this repo's real records. A version 1 attempt wrote one line per role, so counting lines made each attempt look like two: lines whose role starts exactly when the previous one ended now count as one attempt. A ticket with only version 1 records showed "in progress": a version 1 line carries its ticket's outcome, so it now stands in until a ticket record says otherwise.
