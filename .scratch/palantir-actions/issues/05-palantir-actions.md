# 05: Palantír starts, stops and retries work

**What to build:** `POST /action` with `{ project, action, ticket? }`, `action` being `run`, `run-ticket`, `watch`, `stop`, `stop-now` or `retry`, each a call to the project's own `node_modules/.bin/isengard` (spec, "Calling Isengard", "Endpoints", "Versions"). Only requests from Palantír's own page are accepted, as for answers. `run`, `run-ticket` and `watch` are spawned detached and unref'd, with output written to `.isengard/console/<UTC time>-<command>.log`; the reply comes once the process has started, or with Isengard's message if it exits within a couple of seconds. `stop`, `stop-now` and `retry` run attached and reply with their output. Actions too new for the installed version are refused with the version needed (`run-ticket`, `stop`, `stop-now` need 0.6.0; `watch`, `retry` 0.5.0). The page shows, while a session or watch is alive, Stop (after this ticket / now) and Retry; otherwise Run on ready tickets, Run ready tickets, Start watch and Retry. Retry shows on tickets skipped for needing a human. Unavailable actions are greyed out with their reason. Run, Run ready tickets and Start watch ask to confirm first, naming the ticket, the ready tickets (and `--max-tickets` if configured), or the watch's interval and daily cap from `.isengard/config.json` with Isengard's defaults. Isengard's refusals are shown as they come. Demo mode replies as if actions worked, running nothing.

**Blocked by:** 02, 03, 04

**Status:** ready-for-agent

- [ ] `/action` runs the right command and arguments for each action, only for requests from Palantír's own page
- [ ] Detached actions outlive Palantír and log under `.isengard/console/`
- [ ] Actions too new for the installed version, or with no Isengard installed, are refused with the reason
- [ ] The page offers the right actions whether or not a session or watch is alive, greying out the rest with reasons
- [ ] Starting actions ask to confirm, naming what will run and the configured limits
- [ ] Isengard's refusals reach the page
- [ ] Demo mode fakes the actions
- [ ] Tested through `/action` with a stub `isengard` on the path
- [ ] Checked by eye against a real project (Palantír with `PORT=4399`), using `--dry-run`-safe or throwaway tickets
