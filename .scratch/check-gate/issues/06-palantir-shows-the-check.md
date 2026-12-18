# 06: Palantír shows `check-failed` and each ticket's check

**What to build:** Palantír shows a `check-failed` ticket with its own chip and a link to its draft pull request, and a small passed, fixed or failed marker on every finished ticket whose ticket record has a `check`. It never shows the check's output. See the spec's "The watch, `isengard tickets` and Palantír".

- `server.mjs`: the ticket built from the records carries the latest ticket record's `check.outcome` (or `null` when the record has no `check`), never its attempts or output. `check-failed` keeps the record's `pullRequest` as other outcomes do.
- `index.html`: a `check-failed` ticket has its own chip, different from failed, paused and awaiting review, with a link to its pull request. In the ticket list from `isengard tickets` (ticket 05), the `check-failed` state has a word and a chip in `STATE_WORDS` and `STATE_CHIP`, and links its `pullRequest`. Every finished ticket whose record has a `check` shows a small marker for `passed`, `fixed` or `failed`.
- The demo data (`?demo=1`) has a `check-failed` ticket and tickets with a `passed` and a `fixed` marker.
- Projects on an older Isengard, whose records have no `check`, look as they do now.
- Fixtures: records written by a real run of this branch's engine on a throwaway project (one ticket whose check is fixed, one that ends `check-failed`), with the home folder replaced by `/home/dev` and project names made up, under `test/fixtures/` with a README saying where they came from, as `test/fixtures/paused/` does.

**Blocked by:** 03, 05

**Status:** ready-for-agent

- [ ] A `check-failed` ticket shows its own chip and a working link to its draft pull request
- [ ] A finished ticket whose record has `check` shows a passed, fixed or failed marker matching `check.outcome`
- [ ] A ticket whose record has no `check`, and every ticket of a project on an older Isengard, looks as before
- [ ] No check command output reaches the page or the server's responses
- [ ] The `check-failed` state from `isengard tickets` has a word and a chip in the ticket list
- [ ] The demo data has a `check-failed` ticket and `passed` and `fixed` markers
- [ ] The page is checked in a browser at desktop and phone width
- [ ] Root tests cover the chip, the marker and records without `check`, using the real-run fixtures; `npm test` passes at the root

## Comments

- Blocked by 03 as well as 05 so that real records with a `fixed` check exist for the fixtures.
