# 04: Palantír shows a project's watch

**What to build:** Palantír reads the live status `watch` section and version 5 records. `/state` gains each project's `watch`: `alive` (worked out from the pid, as for sessions), last and next check, interval, tickets started today and the cap, the failed fetch if any, and the skips with their reasons. Council and Realms show a line such as "watching · next check in 3 min · 2 of 10 today" for a watched project, the skips with their reasons, the daily cap when reached, and a failed fetch with its reason and since when. A project whose watch is gone shows no watch line. Version 4 and older records read as before. Demo mode fakes a watching project, one at its cap, one with a failed fetch and one with skipped tickets. Palantír still never starts or stops a watch.

**Blocked by:** 02, 03

**Status:** ready-for-agent

**Fixtures:** copied by a human from a real watch run of the engine built from `main` (after tickets 01 to 03) into `test/fixtures/watch/`, with the home folder replaced by `/home/dev`, before this ticket runs: records, the live status while watching (with a skip and the cap), and one with a failed fetch. Use them; don't hand-make records or status files.

- [ ] `/state` returns each project's watch from the live status, with `alive` from the pid
- [ ] Council and Realms show the watch line, the skips with reasons, the cap when reached and a failed fetch
- [ ] A dead or ended watch shows no watch line
- [ ] Version 4 and older records show exactly as before
- [ ] Demo mode fakes watching, capped, blind and skipping projects
- [ ] Tested through `/state` with the copied real files
- [ ] Checked by eye against a real watch (Palantír with `PORT=4399`)
