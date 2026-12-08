# 04: Live status in Isengard

**What to build:** While a session runs, Isengard keeps its live status in a file in the records folder, so it stays out of git. The file holds:
- the session id, start time, Isengard version and process id;
- the state (`running` or `ended`);
- the queue of ready tickets in order, and the skipped tickets with their reasons (awaiting review, blocked, blocker missing);
- the ticket at work, with its role, start time and each pipeline role's progress (waiting, working, done or failed);
- the tickets finished this session, with outcome and pull request;
- an `updatedAt` timestamp.

It carries a schema version. It's written atomically, so a reader never sees half a file, each time something changes and at least every 15 seconds. When the session ends it's marked `ended` and stays until the next session replaces it. A dry run writes none.

**Blocked by:** 03

**Status:** ready-for-agent

- [ ] During the implementer, the status names the ticket, the role `implementer` as working and the reviewer as waiting
- [ ] During the reviewer, the implementer shows as done and the reviewer as working
- [ ] The queue lists the remaining ready tickets in order, and skipped tickets appear with their reasons
- [ ] Finished tickets appear with outcome and pull request as the session goes on
- [ ] `updatedAt` refreshes at least every 15 seconds during a long run
- [ ] At the end the state is `ended`, and `isengard run --dry-run` writes no status
- [ ] Tested through the top-level run entry point, with the fake agent copying the status file mid-run so the test can check what it said
