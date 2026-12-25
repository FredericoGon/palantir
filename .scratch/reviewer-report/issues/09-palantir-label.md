# 09: Palantír shows the report's first line as a label on the ticket

**What to build:** Palantír reads the ticket record's `review` (ticket 05) and shows a small label so the developer can choose which pull request to open first. See the spec's "Palantír".

- `server.mjs` reads `review` from the latest ticket record of the ticket that has one, beside where it reads `check` (`checkOf`, and the per-ticket fields built from `.isengard/runs.jsonl`). It checks the verdict against the known ones (`ready`, `look-first`, `none`), keeps the reason only as a string, and passes it on; anything else becomes no label. If `index.html` takes the field from the `isengard tickets --json` merge too, forward it in `mergeTicket` (see `docs/agents/lessons.md`).
- `index.html` shows the label beside the check's marker (`checkMarkerHtml`): on the ticket card (`ticketCard`) and beside the pull request of a ticket awaiting review in the list (`listedTicketHtml`). The words are "ready for you", "look first" and "no report". The reason is shown on the card, and in the label's tooltip in the list. All text goes through `esc`.
- It is shown until the ticket is merged. After a fix it stays, and its tooltip says it is from before the fix.
- A record without `review` (older records, an older Isengard) shows no label. The whole report stays on the pull request only.
- The demo data gets one ticket with each label.
- New helpers go between `openQuestionCount` and `ticketCard`, or between `const STATE_WORDS =` and `const listedTicketHtml =` when `listedTicketHtml` or `pullHtml` uses them, so the existing tests' slices of `index.html` still pick them up; demo changes stay inside the `demo data` section (see `docs/agents/lessons.md`).

Covers stories 25 and 26.

**Blocked by:** 05

**Status:** done

- [x] `server.mjs` passes `review` from the latest ticket record that has one, and drops an unknown verdict
- [x] The card and the list show "ready for you", "look first" (with the reason on the card and in the list's tooltip) and "no report" beside the check's marker
- [x] A ticket with no `review` shows no label
- [x] After a fix the label stays, with a tooltip saying it is from before the fix; after a merge it is gone
- [x] The demo data shows one ticket with each label
- [x] A new `test/review-label.test.mjs` covers each verdict, a record without one, an unknown one, the label after a fix and after a merge, and the field passed through `server.mjs`; `npm test` passes at the root and the existing `index.html` slice tests still pass

## Comments

- Checking the labels by eye in the browser is part of ticket 10's trial.
- Real records: the fixtures in `test/review-label.test.mjs` copy ticket records that the engine's `run.test.ts` writes (schema 11, `review: { verdict, reason? }`), captured from one run of the engine tests.
- `server.mjs` reads `review` from the latest ticket record that has the field. A known verdict becomes `{ verdict, reason, beforeFix }`; a reason that isn't a non-empty string becomes `null`. An unknown verdict there gives no label, even when an older record had a known one.
- "After a fix" means a ticket record with outcome `fixed` after the review's record (`beforeFix: true`). A `not-fixed` fix pushes nothing, so the label gets no note.
- "Merged": the card hides the label when the ticket stands at `merged` (`isengard merge`). The list also hides it when Isengard's list says the ticket is `done` (merged by hand).
- `isengard tickets --json` doesn't carry `review`, so `mergeTicket` is unchanged; the label comes from `record.review`.
- In the list, the label of a ticket awaiting review sits after the pull request link in `pullHtml` (new optional `label` parameter), and the card leaves it out. Until GitHub's answer draws that row, the card shows it with the reason.
