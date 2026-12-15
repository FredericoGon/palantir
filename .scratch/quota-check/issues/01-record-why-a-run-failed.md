# 01: A failed run records why

**What to build:** every failed run record says what kind of failure it was and gives the message, for tickets, plans and merges. See the spec's "Why a run failed". The ticket record of a failed ticket carries the same failure. When the failure is a limit, the run's retro is skipped with the reason `limit reached`.

Nothing else changes yet: a ticket whose reviewer fails still ends as it does today, and nothing is checked before a run. Those are tickets 02 and 03.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] A failed run record has the failure's kind and message, and for `limit-reached` also the limit's name and reset time when known
- [ ] Each kind in the spec's table is recorded in the case it describes, including `did-not-start` when a `setup` command fails
- [ ] The real Antigravity messages in the spec's "What was checked" give `limit-reached`, with the duration turned into a reset time counted from when the run ended
- [ ] A Claude Code run whose last limit event says it was refused gives `limit-reached`. The test builds that event in the shape of the captured one and says it isn't real output
- [ ] An agent that writes about a usage limit and then fails for another reason gives `other`
- [ ] Without a reset time in the message, the time comes from the quota reading for that limit, or is left unknown
- [ ] The message keeps its first lines, up to 500 characters
- [ ] The retro of a run that hit a limit is skipped with the reason `limit reached`, for every role, the merger included. The retros of other failed runs behave as before
- [ ] The failure is in the ticket record of a failed ticket, and in the run record of a failed merger
- [ ] The record schema version is one higher, and older records are still read
- [ ] The rules for recognising a failure are in the engine's `core` layer, with their own tests
- [ ] The engine README describes the failure kinds and the new record version
- [ ] `npm run check`, `npm run typecheck` and `npm test` pass in `engine/`, and `npm test` passes at the root
