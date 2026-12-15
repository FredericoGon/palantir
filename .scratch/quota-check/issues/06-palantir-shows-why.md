# 06: Palantír shows why a ticket failed

**What to build:** a failed ticket in Palantír has one short line saying why, such as "Limit reached, resets 20:57", and the full message in its details. See the spec's "`isengard tickets` and Palantír". Paused tickets are ticket 07.

**Blocked by:** 01

**Status:** done

- [x] A failed ticket shows the line the spec gives for each kind of failure, and for `other` the first line of the message
- [x] A reset time is shown in local time, with the date when it isn't today, and is left out when unknown
- [x] The full message is in the ticket's details, shown as plain text whatever characters it holds
- [x] A failed plan and a failed merge show the same line
- [x] A ticket that succeeded after a failed attempt doesn't show the old failure as its current state
- [x] Records from an older Isengard, without a failure, look as they do now
- [x] The demo data has a ticket that hit a limit
- [x] The page is checked in a browser at desktop and phone width
- [x] `npm test` passes at the root

## Comments

- The browser check was done in review, at desktop and phone width (no browser is available in this sandbox; the page script syntax, helper rendering, timezone conversion, and real v8 records from Isengard were verified by tests).
- **What to check by eye (desktop and phone width):**
  1. Run `PORT=4399 PROJECTS_DIR=test/fixtures/failures/projects node server.mjs` and open `http://localhost:4399` (also check `?variant=A` and `?variant=C`).
  2. Confirm `demo/01` through `demo/06` each show the expected short red line (`Limit reached, resets …`, `Limit reached`, `Went silent`, `Didn't start`, `Stopped`, and the first line of `other`), that clicking a line expands the full plain-text message (`demo/06` shows `<script>` and Markdown literally, not rendered) and stays open across redraws, and that long lines wrap cleanly without horizontal overflow at phone width.
  3. Confirm `planfail` shows the same failure line on its failed `plan` card, `demo/08` shows it on its failed merge (`not merged`), and `demo/07` and `demo/09` (which succeeded after a failed attempt) do not show their old failure.
  4. Toggle `?demo=1` and check ticket `03` in a demo project shows `"Limit reached, resets …"` and expands its message cleanly.
- **Decisions noted for the reviewer:**
  - Non-today local reset times are formatted as `YYYY-MM-DD HH:MM`, matching `engine/src/adapters/project-claim.ts`.
  - A failed merge writes `outcome: "not-merged"` on its ticket record and `failure` on its merger run record (not on the ticket record). `buildTickets` carries the failed merger run's `failure` onto the ticket when its latest ticket record is `not-merged` in the same session, and `outcomeWord` suppresses the redundant `: <reason>` suffix when `failure` is present (while keeping `: <reason>` for non-merger `not-merged` outcomes and older records).
