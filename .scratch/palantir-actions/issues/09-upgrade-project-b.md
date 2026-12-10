# 09: Upgrade Project B to 0.6.0

**What to build:** Project B pins Isengard 0.6.0, and Palantír shows its tickets and actions. One real run started from Palantír shows the actions work there. Needs a human: the work happens in another repository.

**Blocked by:** 07

**Status:** done

- [x] Project B pins 0.6.0 exactly
- [x] Palantír lists Project B's tickets with their states
- [x] A real run started from Palantír reaches a pull request or a Question

## Comments

**Done on 2026-12-10.** Project B pins 0.6.0, through an upgrade pull request that also added one small trial ticket (a command-line check that rejects an empty search query, as it already rejects a count below one). The lockfile changed only Isengard's version. Palantír (from `main`, `PORT=4399`) listed the project's tickets through its own Isengard 0.6.0, with no version note, and Run on the trial ticket (after its confirmation) took it through the implementer and reviewer to a pull request. The records are version 5 (`startedBy: run`), with a retro on both roles, and the live status names Isengard 0.6.0.
