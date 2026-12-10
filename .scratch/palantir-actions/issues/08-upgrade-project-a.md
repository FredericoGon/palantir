# 08: Upgrade Project A to 0.6.0

**What to build:** Project A pins Isengard 0.6.0, and Palantír shows its tickets and actions. One real run started from Palantír shows the actions work there. Needs a human: the work happens in another repository.

**Blocked by:** 07

**Status:** done

- [x] Project A pins 0.6.0 exactly
- [x] Palantír lists Project A's tickets with their states
- [x] A real run started from Palantír reaches a pull request or a Question

## Comments

**Done on 2026-12-10.** Project A pins 0.6.0, through an upgrade pull request that also added one small trial ticket (a detail sheet shows the genres a title already has, fetched with its details). The lockfile changed only Isengard's version. Palantír (from `main`, `PORT=4399`) listed the project's tickets through its own Isengard 0.6.0, with no version note, and Run on the trial ticket (after its confirmation) took it through the implementer and reviewer to a pull request. The records are version 5 (`startedBy: run`), with a retro on both roles, and the live status names Isengard 0.6.0.
