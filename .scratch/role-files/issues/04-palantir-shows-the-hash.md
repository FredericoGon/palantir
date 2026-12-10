# 04: Palantír shows the role hash with each run

**What to build:** Palantír reads version 6 run records and returns each run's `roleHash` through `/state` (spec, "Palantír"). Council shows it, muted, in each run's summary line; Realms shows it in the run's tooltip. Records of version 5 and older show exactly as before. Demo mode fakes runs with hashes, including a role whose hash changed between two runs.

**Blocked by:** 02

**Status:** ready-for-agent

**Fixtures:** copied by a human from a real run of the engine built from `main` (after tickets 01 and 02) into `test/fixtures/role-hash/`, with the home folder replaced by `/home/dev`, before this ticket runs. Use them; don't hand-make records.

- [ ] `/state` returns each run's `roleHash` from version 6 records
- [ ] Council and Realms show the hash
- [ ] Version 5 and older records show as before
- [ ] Demo mode fakes hashes, one changing between runs
- [ ] Tested through `/state` with the copied real records
- [ ] Checked by eye (Palantír with `PORT=4399`)
