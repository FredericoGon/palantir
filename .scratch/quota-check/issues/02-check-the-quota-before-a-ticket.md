# 02: `isengard run` checks the quota before it starts a ticket

**What to build:** before a ticket's first role, `isengard run` reads what is left on the limits that apply to that role's model. When one is below the minimum, the ticket is skipped with the reason and the session goes on to the next one. The minimum is a project setting, and `--ignore-quota` starts anyway. See the spec's "Which limits count", "When it checks", "What happens when the quota is low" and "Settings and options".

Only a ticket's first role is checked here. Later roles are ticket 03. `isengard plan` and `merge` don't check until ticket 04, and must keep working as they do now. A watch's sessions do check, because they are ordinary sessions.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] With a limit below the minimum, the ticket is skipped with the reason in the spec's wording, and leaves no branch, worktree or record
- [ ] The session then checks each remaining ticket, and runs one whose provider or model has enough left
- [ ] The quota is read again before each ticket
- [ ] `isengard run <ticket>` refuses with the reason and exits 1
- [ ] On Antigravity only the limits of the model's group count, and the quota reading has the group as its own field. `isengard quota` prints what it printed before
- [ ] Exactly the minimum is enough. An unknown figure, an unreadable provider, a model with no known group and a figure from before the last reset never hold a ticket back
- [ ] With several low limits, the one that resets last is reported, and the reset time is unknown if any of them has none
- [ ] A limit that a run has hit, found in the run records, counts as used up until it resets, also for later commands. Without a reset time it counts until the session ends. A newer reading of that limit takes precedence
- [ ] `minQuotaPercent` is accepted from 0 to 100, defaults to 10, and 0 turns the check off. Other values are refused with a clear message
- [ ] `isengard run --ignore-quota` starts the ticket anyway, also when a run has just hit the limit
- [ ] `isengard run --dry-run` doesn't read the quota
- [ ] A ticket resumed after an answer is checked with the model of the role that asked, and keeps its answer when it is skipped
- [ ] In a watch, a ticket skipped for its quota doesn't count towards the daily maximum, and starts at the first check at which the quota is no longer low
- [ ] Skipped tickets and their reasons are in the summary and the live status
- [ ] The rules for which limits count are in the engine's `core` layer, with their own tests. Tests of the commands use a fake quota reading and a fake clock, and no test reads the developer's real quota
- [ ] The engine README describes the check, the setting and the option
- [ ] `npm run check`, `npm run typecheck` and `npm test` pass in `engine/`
