# 08: Upgrade Project B to 0.3.0

**What to build:** Project B pins Isengard 0.3.0, and one real run shows its retros in Palantír. Needs a human: the work happens in another repository.

**Blocked by:** 06

**Status:** done

- [x] Project B pins 0.3.0 exactly
- [x] A real run's records are version 3, with a retro on every run
- [x] Its findings land where they belong, and Palantír shows them in Council and Realms

## Comments

**Done on 2026-12-08.** Project B pins 0.3.0. A small real ticket (rejecting a year range that ends before it starts) went through Isengard to a pull request, with its tests passing, and the real command exits with a usage error before sending any request. The records are version 3, with a retro on both runs. The implementer's retro listed one failed command, a test written to fail first, and marked it `expected`, correctly. Neither retro found anything worth changing. Palantír's Council shows each retro and the ticket's retro tokens.
