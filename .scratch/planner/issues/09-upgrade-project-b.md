# 09: Upgrade Project B to 0.8.0

**What to build:** Project B pins Isengard 0.8.0, and plans one small spec as its trial: the spec is committed `ready-for-planner`, the planner is started from Palantír's Plan button, and its tickets pull request is reviewed and merged. Needs a human: the work happens in another repository.

**Blocked by:** 07

**Status:** done

- [x] Project B pins 0.8.0 exactly
- [x] A spec planned from Palantír reaches a tickets pull request with version 6 records under `<feature>/plan`
- [x] Its tickets are merged and one of them runs to a pull request

## Notes

- Project B pins 0.8.0. A spec was planned from Palantír's Plan button and split into 2 chained tickets, with version 6 records under `<feature>/plan`. The tickets PR was reviewed and merged, and ticket 01 ran to a pull request that was reviewed and merged, then checked with one real search.
- The reviewer of the plan filed a setup issue: neither project's docs list the spec statuses (`ready-for-planner`, `needs-info`, `planned`). Only the engine README does.
