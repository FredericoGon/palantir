# 08: Upgrade Project A to 0.4.0

**What to build:** Project A pins Isengard 0.4.0, and one real run shows that Questions work there. Needs a human: the work happens in another repository.

**Blocked by:** 07

**Status:** done

- [x] Project A pins 0.4.0 exactly
- [x] A real run's records are version 4
- [x] If a run asks a Question, it shows in Palantír and is answered from there

## Comments

**Done on 2026-12-09.** Project A pins 0.4.0, through an upgrade pull request that also added one small trial ticket (ordering a list by a count the project already shows). The real run went through Isengard 0.4.0 to a pull request, with the project's typecheck and tests passing. The records are version 4, with `start: new` and a retro on the implementer and on the reviewer, and Palantír shows them. Neither agent needed a human, so no Question was asked here; asking and answering from Palantír was checked end to end before the release (ticket 07).
