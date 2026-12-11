# 14: Upgrade Project B to 0.10.0

**What to build:** Project B pins Isengard 0.10.0 exactly, in its own pull request, and as its trial merges one real ticket's pull request from Palantír's Merge button. Needs a human: the work happens in another repository.

**Blocked by:** 12

**Status:** done

- [x] Project B pins 0.10.0 exactly, through its own pull request
- [x] One real ticket's pull request is merged from Palantír's Merge button, with version 7 records
- [x] Its branch is gone on GitHub and locally, and the local base holds the merge (or a message said to pull)

## Comments

- Project B pinned 0.10.0 through its own pull request. Its trial ticket fixed a crash when a staged summary's query is a list, checked on real staged data (the base crashed, the branch curated). Palantír's Merge button merged it with no agent; the record is version 7 with outcome `merged`, the branch is gone on GitHub and locally, and the local base holds the merge.
