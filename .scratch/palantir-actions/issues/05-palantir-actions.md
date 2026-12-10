# 05: Palantír starts, stops and retries work

**What to build:** `POST /action` with `{ project, action, ticket? }`, `action` being `run`, `run-ticket`, `watch`, `stop`, `stop-now` or `retry`, each a call to the project's own `node_modules/.bin/isengard` (spec, "Calling Isengard", "Endpoints", "Versions"). Only requests from Palantír's own page are accepted, as for answers. `run`, `run-ticket` and `watch` are spawned detached and unref'd, with output written to `.isengard/console/<UTC time>-<command>.log`; the reply comes once the process has started, or with Isengard's message if it exits within a couple of seconds. `stop`, `stop-now` and `retry` run attached and reply with their output. Actions too new for the installed version are refused with the version needed (`run-ticket`, `stop`, `stop-now` need 0.6.0; `watch`, `retry` 0.5.0). The page shows, while a session or watch is alive, Stop (after this ticket / now) and Retry; otherwise Run on ready tickets, Run ready tickets, Start watch and Retry. Retry shows on tickets skipped for needing a human. Unavailable actions are greyed out with their reason. Run, Run ready tickets and Start watch ask to confirm first, naming the ticket, the ready tickets (and `--max-tickets` if configured), or the watch's interval and daily cap from `.isengard/config.json` with Isengard's defaults. Isengard's refusals are shown as they come. Demo mode replies as if actions worked, running nothing.

**Blocked by:** 02, 03, 04

**Status:** done

- [x] `/action` runs the right command and arguments for each action, only for requests from Palantír's own page
- [x] Detached actions outlive Palantír and log under `.isengard/console/`
- [x] Actions too new for the installed version, or with no Isengard installed, are refused with the reason
- [x] The page offers the right actions whether or not a session or watch is alive, greying out the rest with reasons
- [x] Starting actions ask to confirm, naming what will run and the configured limits
- [x] Isengard's refusals reach the page
- [x] Demo mode fakes the actions
- [x] Tested through `/action` with a stub `isengard` on the path
- [x] Checked by eye against a real project (Palantír with `PORT=4399`), using `--dry-run`-safe or throwaway tickets

## Comments

- The page has no automated tests and no browser was available where this was built, so the page work (buttons, greyed-out reasons, confirmations, demo mode) is checked only for syntax. Please start Palantír with `PORT=4399` against a real project and `?demo=1`, and check: Run / Run ready tickets / Start watch ask to confirm and name what will run; Stop and Stop now show while a session or watch is alive; Retry shows on skipped tickets; Isengard's refusals appear next to ACTIONS. That is why the last criterion is unticked.
- Palantír reads `.isengard/config.json` itself for the confirmations (`maxTickets`, `watch.intervalMinutes` default 5, `watch.maxTicketsPerDay` default 10) and `/state` now carries `isengardVersion` and `limits` per project. `/state` still never calls Isengard.
- Detached actions log to `.isengard/console/<YYYYMMDDTHHMMSSZ>-<action>.log` (`run`, `run-ticket`, `watch`). The early-exit window is 2 s (`PALANTIR_EARLY_EXIT_MS` overrides it, used by the tests). An early exit with any non-zero code is shown as a refusal (HTTP 409).
- `run` is allowed on any installed version; a project with no Isengard is refused for every action.
- Ticket ids sent to `/action` must look like `<feature>/<NN>`, so an id can never be read as a flag.
- Demo projects now alternate between alive (session running, or watch) and idle, so both sets of buttons can be seen.
- The stub `isengard` in `test/action.test.mjs` is hand-made (the actions only check arguments and exit codes); no real Isengard 0.6.0 output was available to run against here.

**Checked by eye on 2026-12-10**, in Council with `PORT=4399`, against a throwaway project with Isengard 0.6.0 (the engine built from `main`), a local bare remote, a stub `gh` and real Claude Code (pipeline `["implementer"]`, watch every minute, cap 3). With nothing alive the page offered Run ready tickets, Start watch and Run on each ready ticket (not on the blocked one). Run on `t/01` confirmed with the ticket's name, ran detached with its output in `.isengard/console/`, and opened its pull request. Start watch confirmed with the interval and cap; while it ran the page showed Stop after this ticket, Stop now and Retry on the ticket the watch skipped as needing a human. Stop now ended `t/02` at once (`failed`); Retry recorded a retry; Stop after this ticket let the watch finish `t/03` and its pull request, then end.

Found while checking, left for later: a project with no logs and no records is not shown at all, so its first run can't be started from Palantír; and a ticket whose failed attempt kept its branch is listed as awaiting review although it has no pull request.
