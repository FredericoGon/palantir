# 07: `isengard tickets --json` gives each ticket's branch, and keeps `look-again` awaiting review

**What to build:** In `isengard tickets --json` (`engine/src/overview.ts`), each ticket gains `branch` and each feature gains `planBranch` (the branch names Isengard uses, whether or not they exist). Both are additions, so `schemaVersion` stays 2. A ticket whose last outcome in the records is `look-again` keeps the state `awaiting-review`, with a reason saying to look again and merge once more. Palantír matches pull requests to cards on these branch names. The engine README documents the new fields and the reason.

**Blocked by:** 02

**Status:** ready-for-agent

- [ ] Every ticket has `branch` and every feature `planBranch`, and `schemaVersion` is still 2
- [ ] A ticket whose last outcome is `look-again` is `awaiting-review` with a look-again reason
- [ ] The engine README describes the fields
- [ ] Covered by tests (`tickets.test.ts`)
