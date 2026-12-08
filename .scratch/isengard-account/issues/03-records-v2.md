# 03: Records version 2: a record as each run ends, plus a ticket record

**What to build:** Each run's record is appended as soon as that run ends, so the implementer's record exists while the reviewer works. Once a ticket's pipeline ends, a ticket record follows with the outcome (`done`, `blocked`, `no-commits` or `failed`) and the pull request link (null when none was opened). Every line carries schema version 2, a `kind` (`run` or `ticket`) and the id of the session it belongs to. Run records no longer carry the pull request link. Records stay append-only.

**Blocked by:** 02

**Status:** ready-for-agent

- [ ] The implementer's run record is in the records file before the reviewer starts
- [ ] Each ticket that reaches the end of its pipeline gets exactly one ticket record, after its run records
- [ ] A ticket record carries the outcome and the pull request link, or null when none was opened
- [ ] Every line has schema version 2, a kind and the session id, and all lines from one session share the id
- [ ] A failed run still writes its run record, and its ticket gets a ticket record with outcome `failed`
- [ ] Tested through the top-level run entry point for each outcome, including what the file holds mid-pipeline
