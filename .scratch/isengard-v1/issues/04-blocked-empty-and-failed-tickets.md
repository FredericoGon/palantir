# 04: Blocked, empty and failed tickets

**What to build:** Every way a ticket can end is handled, and a session works through several tickets. A ticket the agent couldn't finish (commits, but status not `done`) gets a draft pull request saying so and pointing to the explanation in the ticket. A ticket where nothing was committed gets no pull request and its empty branch is removed, so it can be tried again. A run that errors is reported and the session moves on to the next ticket. A maximum-tickets option limits how many tickets one session takes, and the session ends with a summary of the pull requests opened and the tickets skipped, with reasons.

**Blocked by:** 03

**Status:** ready-for-agent

- [ ] A ticket left `ready-for-human` with commits gets a draft pull request whose body says the agent couldn't finish and points to `## Comments` in the ticket
- [ ] A ticket with no commits gets no pull request, nothing is pushed and its branch no longer exists afterwards
- [ ] An agent failure on one ticket is reported and the next ready ticket still runs
- [ ] The maximum-tickets option stops the session after that many tickets
- [ ] The final summary lists opened pull requests, draft pull requests and skipped tickets with reasons
- [ ] The exit code is zero after a session even when some tickets failed
- [ ] Tests cover each outcome through the top-level run entry point with the fake agent
