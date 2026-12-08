# 10: Upgrade Project B to 0.2.0

**What to build:** Project B pins Isengard 0.2.0, and one real run shows up in Palantír with a live session, version 2 records and correct tokens. Needs a human: the work happens in another repository.

**Blocked by:** 08

**Status:** done

- [x] Project B pins 0.2.0 exactly
- [x] A real run shows in Palantír as a live session while it works, then as ended
- [x] Its records are version 2, with token totals for the whole run

## Comments

**Done on 2026-12-08.** Project B pins 0.2.0. A small real ticket (a dry-run flag for its export script) went through Isengard to a pull request, with tests passing. Palantír showed the session live while it ran, then showed it as ended. The run records are version 2, with whole-run token totals (the implementer on Opus 5.5 used 8,291 output tokens and 377k cache reads). This time the reviewer committed a refinement: it documented the new flag in the project's agent notes.
