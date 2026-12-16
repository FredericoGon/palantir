# 07: Palantír shows paused work and why nothing started

**What to build:** Palantír shows paused tickets and plans with their own chip and what they wait for. Run, Plan and Merge show Isengard's reason when the quota is too low to start. See the spec's "`isengard tickets` and Palantír".

Reading Antigravity's quota takes about 3 seconds, and Palantír now waits 2 seconds for a refusal after Run or Plan, so it would report a start that never happened.

When a script or test calls `watch()`, stop it with `maxChecks`; it has no `signal` option and otherwise never ends. Run your own scripts with `timeout 60`, so a hang shows up as an error.

**Blocked by:** 04, 06

**Status:** ready-for-agent

- [ ] A paused ticket and a paused plan have their own chip, different from failed and from awaiting review
- [ ] Their line reads "Limit reached, resets 20:57" when a run hit the limit, or "Quota low, resets 20:57" when the role never started, and follows the same rules for time and date as ticket 06
- [ ] Run and Plan are offered for paused work in the same place as for work that hasn't started
- [ ] With two providers, Palantír does not ask which one to use for a paused ticket. It says which provider the ticket continues on, as it does for an answered one
- [ ] Run, Plan and Merge show Isengard's reason when the quota is too low, also when that refusal takes 4 seconds to arrive
- [ ] Starting normally still gives the developer visible feedback while the page waits
- [ ] There is no button to ignore the quota
- [ ] Tickets a session or a watch skipped for their quota show the reason where other skipped tickets do
- [ ] Projects on an older Isengard work as before
- [ ] The demo data has a paused ticket
- [ ] The page is checked in a browser at desktop and phone width
- [ ] The root README mentions paused tickets if it lists the states a ticket can have
- [ ] `npm test` passes at the root
