# 07: Upgrade Project B to 0.5.0

**What to build:** Project B pins Isengard 0.5.0, and one real `isengard run` shows it still works there. No watch is started in the project: that stays the developer's choice. Needs a human: the work happens in another repository.

**Blocked by:** 05

**Status:** done

- [x] Project B pins 0.5.0 exactly
- [x] A real run's records are version 5
- [x] No watch is started in the project

## Comments

**Done on 2026-12-10.** Project B pins 0.5.0, through an upgrade pull request that also added one small trial ticket (a command-line check on a count flag, matching one its other downloader already has). The lockfile changed only Isengard's version: the scratch folder was named after the project this time, so npm kept the lockfile's package name. A real `isengard run` took the trial ticket through Isengard 0.5.0 to a pull request, with the project's tests passing. The records are version 5 (`startedBy: run`), with a retro on both roles. No watch was started in the project.
