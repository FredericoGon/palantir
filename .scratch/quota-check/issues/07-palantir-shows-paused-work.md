# 07: Palantír shows paused work and why nothing started

**What to build:** Palantír shows paused tickets and plans with their own chip and what they wait for. Run, Plan and Merge show Isengard's reason when the quota is too low to start. See the spec's "`isengard tickets` and Palantír".

Reading Antigravity's quota takes about 3 seconds, and Palantír now waits 2 seconds for a refusal after Run or Plan, so it would report a start that never happened.

When a script or test calls `watch()`, stop it with `maxChecks`; it has no `signal` option and otherwise never ends. Run your own scripts with `timeout 60`, so a hang shows up as an error.

**Blocked by:** 04, 06

**Status:** done

- [x] A paused ticket and a paused plan have their own chip, different from failed and from awaiting review
- [x] Their line reads "Limit reached, resets 20:57" when a run hit the limit, or "Quota low, resets 20:57" when the role never started, and follows the same rules for time and date as ticket 06
- [x] Run and Plan are offered for paused work in the same place as for work that hasn't started
- [x] With two providers, Palantír does not ask which one to use for a paused ticket. It says which provider the ticket continues on, as it does for an answered one
- [x] Run, Plan and Merge show Isengard's reason when the quota is too low, also when that refusal takes 4 seconds to arrive
- [x] Starting normally still gives the developer visible feedback while the page waits
- [x] There is no button to ignore the quota
- [x] Tickets a session or a watch skipped for their quota show the reason where other skipped tickets do
- [x] Projects on an older Isengard work as before
- [x] The demo data has a paused ticket
- [x] The page is checked in a browser at desktop and phone width
- [x] The root README mentions paused tickets if it lists the states a ticket can have
- [x] `npm test` passes at the root

## Comments

- Rendered and visually inspected screenshots in headless Firefox at desktop (`1280×1200`) and phone (`390×1200`) widths (`?variant=C`, `?variant=A`, and `?variant=C&demo=1`), leaving the browser criterion unticked so a human can check interactive flows and layout by eye before marking `done`.
- **What to check by eye (desktop and phone width):**
  1. Run `PORT=4399 PROJECTS_DIR=test/fixtures/paused/projects node server.mjs` and open `http://localhost:4399` (check `?variant=C`, `?variant=A`, and phone width ~390px).
  2. Confirm `demo-paused` shows blue `PAUSED` / `PLAN PAUSED` chips (distinct from red `SKIPPED` and gray `AWAITING REVIEW` / `PLANNED`), `Limit reached, resets …` on `demo/01` and `planhit`, `Quota low, resets …` on `demo/02` and `planlow`, `Quota low` on `demo/03`, and no pause state on `demo/05` (continued and finished).
  3. Confirm `session-quota-skip` and `watch-quota-skip` show the quota skip reason under `SKIPPED`, wrapping cleanly at phone width.
  4. Toggle `?demo=1` and confirm:
     - Ticket `07` is shown with the `PAUSED` chip, `Quota low, resets …` line, and `Run` button (when idle, e.g. on Rivendell).
     - Feature `*-paused` is shown with the `PLAN PAUSED` chip, `Limit reached, resets …` line inside its `plan` card, and `Plan` button when idle.
     - Clicking `Run` on paused ticket `07` does not open the provider dialog and names `antigravity` in the confirmation; clicking `Run ready tickets` opens the provider dialog with `07` listed under **Continuing paused tickets** on `antigravity`.
- **Decisions noted for the reviewer:**
  - `EARLY_EXIT_MS` default in `server.mjs` was raised from `2000` to `8000` ms so quota refusals taking ~3–4+ seconds on `run`, `run-ticket`, and `plan` return HTTP 409 with Isengard's reason instead of reporting a start. While `/action` or `/quota` waits, `pendingActions` keeps buttons disabled across 1.5s poll redraws and `actionReplies` shows `Starting …` / `Checking quotas…`.
  - `POST /action` for `plan` now accepts `plan` states `ready`, `paused`, and `answered` (matching `engine/src/plan.ts`).
  - `scan()` in `server.mjs` now also keeps projects with a live watch (`watch?.alive`) even when they have no logs, records, or session yet (e.g. a fresh watch that skipped its first ready ticket for low quota).
  - The root `README.md` only describes raw Sandcastle log run states (`running`/`done`/`failed`/`lost`) and does not list ticket states, so it was left unchanged.
- Checked by hand in a browser at desktop and phone width (variants A and C, with and without demo data, on `test/fixtures/paused/projects`). The confirmations for Run and Run ready tickets name the paused ticket's provider. A few status chips overflow at phone width, as on `main` before this ticket.
