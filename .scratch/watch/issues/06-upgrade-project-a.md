# 06: Upgrade Project A to 0.5.0

**What to build:** Project A pins Isengard 0.5.0, and one real `isengard run` shows it still works there. No watch is started in the project: that stays the developer's choice. Needs a human: the work happens in another repository.

**Blocked by:** 05

**Status:** done

- [x] Project A pins 0.5.0 exactly
- [x] A real run's records are version 5
- [x] No watch is started in the project

## Comments

**Done on 2026-12-10.** Project A pins 0.5.0, through an upgrade pull request that also added one small trial ticket (showing a value the app already fetches on a detail sheet). The lockfile changed only Isengard's version. A real `isengard run` took the trial ticket through Isengard 0.5.0 to a pull request, with the project's typecheck and tests passing. The records are version 5 (`startedBy: run`), with a retro on both roles. No watch was started in the project.
