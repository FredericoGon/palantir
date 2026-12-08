# 06: Palantír reads the live status (Realms and Council)

**What to build:** Palantír reads each project's live status. `/state` gains the project's session: running, ended or lost. A running session is lost when its `updatedAt` is more than 90 seconds old, or when its process is no longer alive on this machine. It also gains the ticket and role at work, pipeline progress, queue, skipped tickets with reasons, and the tickets finished this session. The agent's latest actions come from its Sandcastle log, found by the run name `<role>-<feature>-<NN>`.
- **Realms:** the dialog box shows the session headline ("Ticket 2 of 3 · reviewer · <ticket>") and the agent's latest actions, and a banner lists the queued and skipped tickets.
- **Council:** each project's column opens with its session summary: state, and tickets done out of total.

Demo mode fakes running, ended and lost sessions.

**Blocked by:** 01, 04

**Status:** ready-for-agent

- [ ] `/state` returns the session with running, ended or lost, and lost covers both a stale timestamp and a dead process
- [ ] The current run's latest actions come from its log, matched by run name
- [ ] Realms shows the session headline, latest actions, and queued and skipped tickets
- [ ] Council shows a session summary for each project with a live status
- [ ] Projects with no live status look exactly as before
- [ ] Demo mode shows running, ended and lost sessions
- [ ] Covered by `/state` tests against hand-made status files and logs
