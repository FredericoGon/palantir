---
kind: role-lesson
role: "implementer"
project: "palantir"
ticket: "isengard-account/05"
session: "manual"
started: "2026-12-08T12:00:00.000Z"
---

# Copy test fixtures from real output and run against real data before calling a ticket done

Three pull requests passed their tests but broke on real data, because the tests used hand-made logs and records that differed from what the tools really write: file names, a missing line, one record per role. When a change parses files another tool writes, copy fixtures from that tool's real output, and run the change against real data before marking the ticket done.
