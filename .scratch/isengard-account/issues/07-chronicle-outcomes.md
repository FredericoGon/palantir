# 07: Chronicle shows outcomes and lost sessions

**What to build:** On Chronicle's timeline, each run's bar is coloured by its outcome, taken from its record when it has one. Hovering a bar shows that run's role, model, outcome, duration and tokens. A lost session is drawn as a broken bar, so it can't be mistaken for a finished one. Demo mode shows all of these.

**Blocked by:** 05, 06

**Status:** ready-for-agent

- [ ] Bars are coloured by the run's outcome: committed, no commits, failed, or still running. A reviewer's `no-commits` reads as "no changes", not as a problem
- [ ] Hovering a bar shows the run's figures, with "—" for unknown tokens
- [ ] A lost session's run shows as a broken bar
- [ ] Demo mode shows each outcome and a lost session
