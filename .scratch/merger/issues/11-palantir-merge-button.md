# 11: Palantír's Merge button

**What to build:** A Merge button next to an open pull request on a ticket or plan card, and next to "state unknown" when `gh` can't be used (Isengard checks for itself). It isn't offered when no open pull request matches. It posts the new action `merge` to `POST /action` with `ticket` (`<feature>/<NN>`, or `<feature>/plan` for this action only), plus `head` (the pull request's head commit from `/pulls`) and `checked` when they apply. The server runs the project's installed Isengard with `merge <ticket>`, adding `--head <sha>` and `--checked`, detached like `plan`. The action needs Isengard 0.10.0, and refuses a bad ticket id. It's offered only while nothing is alive in the project, like Run.

The confirmation says that this accepts the pull request, that an agent may start and spend tokens if the branch is behind, and that it stops for another look if conflicts are resolved. For a draft, it also asks the developer to confirm they did the check the ticket leaves to them, and only then sends `checked`. On "look again", the same button finishes the merge. When the merge session ends, the page asks for `/pulls` again with `refresh=1`.

**Blocked by:** 10

**Status:** ready-for-human

- [x] `POST /action` with `merge` starts Isengard with the right arguments for a ticket, a plan, a head and a check
- [x] It refuses a bad ticket id (400) and an Isengard older than 0.10.0 (409, with the version it needs)
- [x] The button shows only next to an open pull request or "state unknown", and only while nothing is alive in the project
- [x] Both confirmations say what the spec lists, and the draft's sends `checked` only once confirmed
- [x] `/pulls` is fetched again when a merge ends
- [x] Checked by eye on `PORT=4399`: the button and both confirmations
- [x] Covered by tests with a stub `isengard` (prior art: `test/action.test.mjs`)

## Comments

- Left for a human: look at the page by eye on `PORT=4399` (demo mode if there is no real project): the Merge button next to each pull request chip and "state unknown", and both confirmations (the plain one, and the extra one that appears for a draft before `checked` is sent). The wording is in `confirmText` and the click handler in `index.html`.
- Decisions: the draft's second confirmation is a separate `confirm()` after the first, so cancelling either sends nothing. `head` is sent whenever `/pulls` gave one. After a project's session or watch stops being alive, the page asks for `/pulls?refresh=1` (any session, which includes a merge's), whether or not something awaits review.
- Server validates `ticket` as `<feature>/<NN>` or `<feature>/plan` for `merge` only, `head` as a hex commit id, `checked` as a boolean.
- Review: checked by eye on `PORT=4399` against a private trial repository on GitHub. Pressing Merge on a draft asked both confirmations, merged it, and the page caught up. Fixed in review: Isengard refused a merge whose check was running after 3 seconds, past the 2 seconds Palantír waited, so the page said "Started" and the reason stayed in the log. Palantír now waits up to 15 seconds for a merge (`PALANTIR_MERGE_WAIT_MS`), and says "Merging…" meanwhile.
