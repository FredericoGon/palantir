# 09: Upgrade Project A to 0.2.0

**What to build:** Project A pins Isengard 0.2.0, and one real run shows up in Palantír with a live session, version 2 records and correct tokens. Needs a human: the work happens in another repository.

**Blocked by:** 08

**Status:** done

- [x] Project A pins 0.2.0 exactly
- [x] A real run shows in Palantír as a live session while it works, then as ended
- [x] Its records are version 2, with token totals for the whole run

## Comments

**Done on 2026-12-08.** Project A pins 0.2.0. A small real ticket (sorting a list screen by recency or rating) went through Isengard to a pull request, with tests passing. Palantír showed the session live while it ran: the ticket, the implementer working with the reviewer waiting, and the agent's latest actions. It then showed the session as ended. The run records are version 2. The implementer's tokens are whole-run totals (2,744 output, 116k cache reads), and the reviewer, which changed nothing, is recorded `no-commits`.
