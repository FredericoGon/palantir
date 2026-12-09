# 02: The watch never retries a failing ticket on its own, and keeps to a daily cap

**What to build:** Records move to schema version 5: ticket records gain `ticketBlob` (the ticket file's blob id at the start of the session) and `startedBy` (`run`, `answer` or `watch`), and a new `retry` record kind (ticket, when). The watch skips a ready ticket whose latest ticket record is `failed`, `no-commits` or `blocked`, unless a `retry` record for it is later or its file on `origin/<base>` has a different blob id than that record's `ticketBlob`; the reason is "needs a human after <outcome>; change the ticket or run `isengard retry <ticket>`". A new command, `isengard retry <ticket>`, appends a `retry` record and prints that the next check, or the next `isengard run`, may start it; it works whether or not a watch is running. The daily cap counts ticket sessions the watch started (`startedBy: watch`), resumes included, on the developer's local calendar day; once reached, the watch starts nothing more that day and the reason is "daily cap of <n> reached". The live status `watch` section gains `startedToday`, `maxTicketsPerDay` and `skipped` (ticket and reason). `isengard run` is not affected by these skips.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] Ticket records are version 5 with `ticketBlob` and `startedBy`; a `retry` record kind exists; versions 1 to 4 stay valid to read
- [ ] The watch skips a ticket whose last attempt failed, committed nothing or stopped, with the reason in the live status
- [ ] The skip lifts when the ticket's file changes on `origin/<base>`, or after `isengard retry <ticket>`
- [ ] `isengard retry` refuses an unknown ticket, and works with or without a running watch
- [ ] The daily cap stops new tickets, counts resumes, ignores sessions started by `isengard run`, and resets on the next local day
- [ ] The live status shows `startedToday`, `maxTicketsPerDay` and the skips with their reasons
- [ ] `isengard run` still starts such tickets as before
- [ ] The engine README describes the skips, `isengard retry`, the cap and the version 5 records
- [ ] Tested through `watch()` and `retry()` with a fake agent, a fake publisher, a local bare remote and an injected clock for the day
