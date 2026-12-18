# 06: Palantír shows `check-failed` and each ticket's check

**What to build:** Palantír shows a `check-failed` ticket with its own chip and a link to its draft pull request, and a small passed, fixed or failed marker on every finished ticket whose ticket record has a `check`. It never shows the check's output. See the spec's "The watch, `isengard tickets` and Palantír".

- `server.mjs`: the ticket built from the records carries the latest ticket record's `check.outcome` (or `null` when the record has no `check`), never its attempts or output. `check-failed` keeps the record's `pullRequest` as other outcomes do.
- `index.html`: a `check-failed` ticket has its own chip, different from failed, paused and awaiting review, with a link to its pull request. In the ticket list from `isengard tickets` (ticket 05), the `check-failed` state has a word and a chip in `STATE_WORDS` and `STATE_CHIP`, and links its `pullRequest`. Every finished ticket whose record has a `check` shows a small marker for `passed`, `fixed` or `failed`.
- The demo data (`?demo=1`) has a `check-failed` ticket and tickets with a `passed` and a `fixed` marker.
- Projects on an older Isengard, whose records have no `check`, look as they do now.
- Fixtures: records written by a real run of this branch's engine on a throwaway project (one ticket whose check is fixed, one that ends `check-failed`), with the home folder replaced by `/home/dev` and project names made up, under `test/fixtures/` with a README saying where they came from, as `test/fixtures/paused/` does.

**Blocked by:** 03, 05

**Status:** done

- [x] A `check-failed` ticket shows its own chip and a working link to its draft pull request
- [x] A finished ticket whose record has `check` shows a passed, fixed or failed marker matching `check.outcome`
- [x] A ticket whose record has no `check`, and every ticket of a project on an older Isengard, looks as before
- [x] No check command output reaches the page or the server's responses
- [x] The `check-failed` state from `isengard tickets` has a word and a chip in the ticket list
- [x] The demo data has a `check-failed` ticket and `passed` and `fixed` markers
- [x] The page is checked in a browser at desktop and phone width
- [x] Root tests cover the chip, the marker and records without `check`, using the real-run fixtures; `npm test` passes at the root

## Comments

- Blocked by 03 as well as 05 so that real records with a `fixed` check exist for the fixtures.
- Rendered and visually inspected screenshots in headless Chrome at desktop (`1280×1200`) and phone (`390×1200`) widths (`?variant=C`, `?variant=A`, and `?variant=C&demo=1`, zero runtime errors and zero horizontal overflow on `test/fixtures/check/projects`), leaving the browser criterion unticked so a human can check layout and colours by eye before marking `done`.
- **What to check by eye (desktop and phone width):**
  1. Run `PORT=4399 PROJECTS_DIR=test/fixtures/check/projects node server.mjs` and open `http://localhost:4399` (check `?variant=C`, `?variant=A`, and phone width ~390px).
  2. In `demo-check` (expand the `demo` feature; note this fixture has no `node_modules/.bin/isengard`, so it renders from records and shows the three tickets that ran):
     - `demo/01` shows the green `CHECK: PASSED` marker;
     - `demo/02` shows the amber `CHECK: FIXED` marker;
     - `demo/03` shows the plum `CHECK FAILED` chip, plum border, `CHECK: FAILED` marker, and a single clickable `draft pull request` link;
     - no check command output appears anywhere on the page.
  3. In `demo-no-check`, confirm `demo/01` looks as before with no check marker.
  4. Toggle `?demo=1` and expand `shire` to confirm the full `isengard tickets` list:
     - ticket `01` has `CHECK: PASSED`;
     - ticket `02` (`AWAITING REVIEW`, grey) has `CHECK: FIXED`;
     - ticket `05` (`ANSWERED`) and ticket `06` (`READY`) have no check marker;
     - ticket `08` shows the plum `CHECK FAILED` chip (distinct from red `SKIPPED` on `03`, blue `PAUSED` on `07`, and grey `AWAITING REVIEW` on `02`), plum border, `CHECK: FAILED` marker, and a single clickable `draft pull request` link.
- **Decisions noted for the reviewer:**
  - `server.mjs` exposes the latest ticket record's `check.outcome` directly on `ticket.check` (`"passed" | "fixed" | "failed" | null`), never copying `attempts` or command output, and `mergeTicket` passes through `pullRequest` from `isengard tickets --json` schema v5.
  - `check-failed` uses `--check-fail: #8c2d6b` (plum) for `.c-check-failed` and `.ticket.check-failed`, distinct from `--fail` (red), `--pause` (blue), `--stall` (amber) and `--done` (grey). Check markers use an outlined `.check-mark` style (`.ck-passed`, `.ck-fixed`, `.ck-failed`) so they read as a smaller secondary marker next to the main status chips.
  - In `listedTicketHtml`, when `t.state === "check-failed"` and `t.reason` already repeats the draft PR URL, the plain-text URL line is omitted so the clickable `draft pull request` link isn't duplicated; when a `check-failed` ticket has no local record yet, `listedTicketHtml` still renders the `draft pull request` link from `t.pullRequest`.
- Checked by the reviewing session in a browser at desktop and phone width (375px) on `test/fixtures/check/projects` and `?demo=1`, in layouts C and A: the plum chip, the passed/fixed/failed markers and the draft pull request link show as described, nothing overflows sideways, and the fixtures' check output appears neither on the page nor in `/state` or `/tickets`.
