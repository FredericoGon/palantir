# 08: Palantír offers the provider choice

**What to build:** Palantír's Run (one ticket) and Run ready tickets offer the same choice as the terminal (spec, "Palantír"), in `server.mjs` and `index.html`:

- Each project's provider list and each ticket's suggested provider come from `isengard tickets --json` (schema 3, ticket 07): its `providers`, and each ticket's `provider`. Palantír already reads that list for `/tickets`.
- A new `GET /quota?project=<name>` runs the project's `isengard quota --json` (ticket 06) and returns it, with a reason when it fails or Isengard is too old.
- When a project lists two or more providers, Run and Run ready tickets open a dialog in place of the browser's `confirm`: the quotas, the tickets it would take, and the suggested split (alternating from the provider the latest ticket in the records did not use, as ticket 07 computes it). For one ticket, the developer picks a provider, the suggestion selected. For Run ready tickets, the choices are "alternate" (the suggested split shown ticket by ticket) or every ticket on one provider. The dialog sends the choice as `provider`.
- `POST /action` accepts `provider` for `run` and `run-ticket`, only as a name in the project's list or `alternate`, refused with 400 otherwise, and passes it to Isengard as `--provider`.
- Palantír never works out the suggestion itself: it shows the `provider` Isengard gives each ready ticket, so the rule lives only in `engine/src/choice.ts`. An `answered` ticket (resuming after a Question) is left out of the choice and shown with the provider it resumes on, as in ticket 07.
- When the tickets list is older than schema 3, or lists fewer than two providers, the buttons work as today.

This changes ADR 0009's rule that Palantír has no fields that override configured values: the provider is the one thing it asks (ADR 0012).

**Blocked by:** 07

**Status:** done

- [x] The dialog's providers and suggested split come from `isengard tickets --json` (schema 3), not from records read by the server
- [x] `/quota` returns `isengard quota --json`, or a reason
- [x] With two providers, Run and Run ready tickets open the dialog with the quotas and the suggested split, and send the choice
- [x] The dialog shows each ready ticket's suggested `provider` as the list gives it, and a ticket resuming after a Question is not offered a choice
- [x] The server passes `--provider <name>` or `--provider alternate`, and refuses a provider not in the project's list
- [x] With one provider, or a tickets list older than schema 3, the buttons work as today and no `--provider` is passed
- [x] Checked by eye on `PORT=4399`: the dialog for one ticket and for ready tickets, with known and unknown quotas
- [x] Covered by tests with the fake Isengard Palantír's tests already use (prior art: `test/action.test.mjs`): the choice is passed on and an unlisted provider is refused; `npm test` passes at the repository root

## Comments

- The spec says the server passes the choice "as `--provider`", which takes one name or `alternate`. So in Palantír, Run ready tickets can't move single tickets as the terminal can; it offers the alternating split or one provider for all. If the reviewer wants per-ticket changes in Palantír too, `--provider` needs a per-ticket form in ticket 07 first.
- Reviewer: the suggested split comes from `isengard tickets --json` rather than from the server reading run records, so the alternation rule lives in one place (`choice.ts`). Run ready tickets in Palantír offers "alternate" or one provider for all, as above; moving single tickets stays a terminal feature.

- Decisions: the server learns a project's providers by running `isengard tickets --json` before it passes `--provider` (schema 3 or newer, two or more providers); otherwise a `provider` is refused with 400, so nothing reaches an old Isengard. `/tickets` now carries `providers` and each ticket's `provider`. `/quota` replies `{ quota, reason }` with 200 and `quota: null` when Isengard is missing, too old or failing.
- The dialog is a native `<dialog>` built in `index.html`; the demo projects have two providers and canned quotas (one known, one unknown), so it can be seen on the demo page.
- Human check left: the by-eye criterion on `PORT=4399` (one-ticket dialog and ready-tickets dialog, with known and unknown quotas). I could not look at a browser here; the page script was only syntax-checked. ADR 0009's "no fields to override" line is not edited; ADR 0012 already records the exception.
- Checked by eye in review on `PORT=4399` (demo page): the ready-tickets dialog (known and unknown quotas, the resuming ticket kept apart, alternate or one provider for all, the ticket line following the choice) and the one-ticket dialog (suggestion marked); Run sends, Cancel sends nothing; a ticket resuming after a Question gets the old confirm. Real projects (tickets list 2, no providers) keep the old buttons, and `/quota` says their Isengard is too old.
- Fixed in review: Run on one ticket suggests where the alternation starts (the first ready ticket's provider), as `isengard run` does for a single ticket, not that ticket's place in the split.
