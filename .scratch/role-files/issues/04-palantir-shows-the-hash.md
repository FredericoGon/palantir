# 04: Palantír shows the role hash with each run

**What to build:** Palantír reads version 6 run records and returns each run's `roleHash` through `/state` (spec, "Palantír"). Council shows it, muted, in each run's summary line; Realms shows it in the run's tooltip. Records of version 5 and older show exactly as before. Demo mode fakes runs with hashes, including a role whose hash changed between two runs.

**Blocked by:** 02

**Status:** done

**Fixtures:** in `test/fixtures/role-hash/` (see its README): real version 6 records and logs from one session of the engine built from `main` after tickets 01 to 03. Use them; don't hand-make records. They hold no changing hash between runs, so demo mode covers that case.

- [x] `/state` returns each run's `roleHash` from version 6 records
- [x] Council and Realms show the hash
- [x] Version 5 and older records show as before
- [x] Demo mode fakes hashes, one changing between runs
- [x] Tested through `/state` with the copied real records
- [x] Checked by eye (Palantír with `PORT=4399`)

## Comments

- `/state` returns `roleHash` on each ticket run (version 6 records) and on each log-read run; it is `null` for older records.
- Council shows the hash, muted, at the end of each run's summary line. Realms shows `role <hash>` in the tooltip of each run on the bench (I also added it to the Chronicle bar tooltip).
- Demo mode: runs carry fake hashes; in the second demo ticket (`02`) the implementer's hash changes between its first and second run.
- Human check: run Palantír with `PORT=4399` (add `&demo=1` to see the fake runs), then look at the hash in Council's run summary lines and in Realms' bench tooltips (hover a sprite under "AT THE INN"). I could not look at the page by eye here.

**Checked by eye on 2026-12-10**, in Council, Realms and demo mode, with `PORT=4399` against the real projects folder. This repo's own version 6 runs (this ticket's implementer and reviewer, run on the engine with ticket 02 merged) showed their hashes, muted, at the end of their run lines in Council and as `role <hash>` in their tooltips in Realms. Ticket 03's version 5 runs showed no hash. In demo mode the implementer of the second fake ticket showed two different hashes across its runs.
