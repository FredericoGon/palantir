# 04: Palantír shows a project's watch

**What to build:** Palantír reads the live status `watch` section and version 5 records. `/state` gains each project's `watch`: `alive` (worked out from the pid, as for sessions), last and next check, interval, tickets started today and the cap, the failed fetch if any, and the skips with their reasons. Council and Realms show a line such as "watching · next check in 3 min · 2 of 10 today" for a watched project, the skips with their reasons, the daily cap when reached, and a failed fetch with its reason and since when. A project whose watch is gone shows no watch line. Version 4 and older records read as before. Demo mode fakes a watching project, one at its cap, one with a failed fetch and one with skipped tickets. Palantír still never starts or stops a watch.

**Blocked by:** 02, 03

**Status:** done

**Fixtures:** copied by a human from a real watch run of the engine built from `main` (after tickets 01 to 03) into `test/fixtures/watch/`, with the home folder replaced by `/home/dev`, before this ticket runs: records, the live status while watching (with a skip and the cap), and one with a failed fetch. Use them; don't hand-make records or status files.

- [x] `/state` returns each project's watch from the live status, with `alive` from the pid
- [x] Council and Realms show the watch line, the skips with reasons, the cap when reached and a failed fetch
- [x] A dead or ended watch shows no watch line
- [x] Version 4 and older records show exactly as before
- [x] Demo mode fakes watching, capped, blind and skipping projects
- [x] Tested through `/state` with the copied real files
- [x] Checked by eye against a real watch (Palantír with `PORT=4399`)

## Comments

- `/state` gives each project a `watch` (null when the live status has none, e.g. after a stopped watch). A watch whose pid is gone is returned with `alive: false`; the page shows a watch line only when `alive`. `capReached` is worked out from `startedToday` and `maxTicketsPerDay`.
- `retry` records are skipped when grouping tickets, so they never make a ticket of their own.
- The watch line sits in the same panel style as the queue banner (Council: under the session summary; Realms: above the queue banner). Demo mode cycles watching, capped, blind and skipping over the fake projects.
- **For a human:** the by-eye check against a real watch (`PORT=4399`) is not done; no real watch can run here. Please look at the watch line, skips, cap and failed fetch in Council and Realms, and in `&demo=1`.
- Tests use the copied real fixtures; a "live" copy has this process's pid written in, as the fixtures README says.

**Checked by eye on 2026-12-10**, in Council, Realms and demo mode, against a real watch built from `main` (`PORT=4399`). The watch started no agent: real records showed it had already started 2 of its 2 tickets that day. Palantír showed the watch line ("watching · next check in 1 min · 2 of 2 today"), the cap and each skip with its reason. After the remote was moved away, the next check showed the failed fetch with git's reason. After Ctrl-C the watch line was gone. Fixed on this branch after that check:

- A watch that has run no session yet writes a placeholder session with an empty id, and Palantír showed it as "SESSION ENDED 0/0 tickets done". `/state` now treats it as no session.
- The engine emptied the watch's `skipped` list at the start of every check, so a failed fetch hid why tickets were waiting. The list now stays until a session replaces it. This is an engine change in a Palantír ticket, kept here because it is one line with a test.
