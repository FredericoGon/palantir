# 01: `isengard watch` runs tickets as they become ready on the remote

**What to build:** A new command, `isengard watch [--interval <minutes>] [--max-tickets-per-day <n>]`, and an optional `"watch": { "intervalMinutes": 5, "maxTicketsPerDay": 10 }` block in `.isengard/config.json` (positive integers; flags override). The watch checks once at start, then every interval after the previous check ends (spec, "A check"): `git fetch`; bring the worktree at `.isengard/base/` to `origin/<base>` (create it detached if missing, re-create it if broken, otherwise reset hard and clean); work out readiness from that worktree with blockers counted done on `origin/<base>`; run ready tickets one at a time as ordinary sessions. A session gains a split between the project folder (records, live status, `.sandcastle/logs/`, Isengard's home) and the checkout it reads tickets, specs and prompts from and cuts ticket branches from; `isengard run` keeps both as the project folder, unchanged. A failed fetch starts nothing, prints its reason and is retried at the next check. The live status gains a `watch` section (`pid`, `startedAt`, `lastCheckAt`, `nextCheckAt`, `intervalMinutes`, `fetchFailure`) that stays while the watch is alive, and its schema version goes up. A second watch, or a watch while a session is running, refuses to start. The first SIGINT stops the watch after the current ticket (at once when idle), a second stops it at once with the current ticket ending as a failed session does today; on exit the `watch` section is removed. The daily cap is read and validated here but enforced in ticket 02.

**Blocked by:** none

**Status:** ready-for-agent

- [ ] `isengard watch` checks at start and then every interval; the interval comes from the flag, the config or the 5-minute default
- [ ] Each check fetches, brings `.isengard/base/` to `origin/<base>` (creating or re-creating it as needed) and runs ready tickets one at a time
- [ ] A blocker counts as done when it is done on `origin/<base>`; merging it on the remote makes its dependent ticket start at the next check, cut from the merged base
- [ ] The developer's checkout (another branch, uncommitted changes) is untouched; records, logs and the live status go in the project folder
- [ ] `isengard run` behaves exactly as before
- [ ] A failed fetch starts nothing, shows its reason and since when in the live status, and is retried at the next check
- [ ] The live status `watch` section is written while the watch is alive and removed when it exits; a second watch refuses to start
- [ ] One SIGINT stops after the current ticket, two stop at once
- [ ] The engine README describes `isengard watch` and its configuration
- [ ] Tested through a new `watch()` entry point with a fake agent, a fake publisher, a local bare remote and a way to run one check at a time without waiting
