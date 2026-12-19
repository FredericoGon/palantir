# 13: Palantír shows a fix's outcome

**What to build:** Palantír reads the records and ticket lists a fix writes, and shows a fixed ticket as awaiting review again and an unsuccessful fix with its reason. See the spec's "Palantír" (**Showing it**, the last bullet) and "Records and ticket states". Read `docs/agents/working-on-palantir.md` and the Palantír lessons in `docs/agents/lessons.md` first.

- **Outcomes** (`index.html`, `OUTCOME_WORDS` and the ticket chips): a ticket whose latest fix is `fixed` reads "awaiting review · fixed", with its pull request link. A `not-fixed` reads "not fixed" with its reason (as `not-merged` shows its reason). The note is never shown.
- **Records** (`server.mjs`): ticket records of schema 9 and 10 both display; the `fix` object is read without the note (the server never forwards `fix.note` to the page). A `not-fixed` with no failure of its own gets the fixer run's failure, as the server does for `not-merged`.
- **Ticket lists:** `isengard tickets --json` schema 7's `lastFix` is forwarded in `mergeTicket` in `server.mjs`, which copies fields by name, and covered through `GET /tickets`. A list of schema 6 still works, with no `lastFix`.
- **The fixer's character:** the fixer already has its character (`fixer: "boromir"` in `index.html`); a running fix shows it working like any other role, from the live status ticket 04 writes.
- **Demo data:** `demoTickets` gains a fixed ticket (an implementer run, a fixer run with its retro, and a `fixed` ticket record of schema 10), and its list version follows the new schema.

Covers stories 24 (in Palantír), 32 (in Palantír) and 38.

**Blocked by:** 12

**Status:** done

- [x] A ticket whose latest fix is `fixed` reads "awaiting review · fixed" with its pull request link
- [x] A ticket with a `not-fixed` fix keeps its state and shows "not fixed" with the reason
- [x] The note never reaches the page: `GET /tickets` and the records the server sends hold no `fix.note`
- [x] `lastFix` is forwarded by `mergeTicket`, and records of schema 9 and 10 and ticket lists of schema 6 and 7 all display
- [x] A running fixer shows with its own character
- [x] The demo has a fixed ticket
- [x] Root tests in a new `test/fix.test.mjs` cover both record schemas, both list schemas, `GET /tickets` with `lastFix`, the "awaiting review · fixed" and "not fixed" wording, the note never sent to the page, and the demo ticket; `npm test` at the root passes

## Comments

- Blocked by 12 to keep the spec's "Delivery order" (Palantír last); it needs only the records from tickets 04 and 05.
- Decision: the server strips `fix.note` rather than relying on the page not showing it, since the spec says "The note isn't shown" and the page should never hold it.
- New helpers used by `ticketCard` or `listedTicketHtml` go between `openQuestionCount` and `ticketCard`, as `docs/agents/lessons.md` says, so the root tests' slices keep working.
- Done: `server.mjs` reads `fix` from ticket records as counts, summary URL, failed ref and warnings only (no note), takes the fixer run's failure for `not-fixed`, and forwards `lastFix` in `mergeTicket`. `index.html` words `fixed` and `not-fixed`, shows a listed ticket's `lastFix` when it has no record, and the demo has `shire/10` (list version 7). The fixer's character (`boromir`) was already there.
- Review: the server adds `standing`, the outcome a ticket stood at before an unsuccessful fix (as `isengard tickets` derives it), so a `not-fixed` no longer hides "look again" beside the Merge button or a check-failed ticket's draft link.
- Review: a fixed ticket the list no longer has as awaiting review (merged by hand on GitHub) reads "fixed".
- Review: the demo's list numbered its tenth ticket `010`, so the fixed ticket never showed its record; ids are padded to two digits now.
