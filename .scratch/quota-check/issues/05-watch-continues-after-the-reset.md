# 05: A watch continues after the reset

**What to build:** a watch takes up work that a limit held back, once the limit has reset. It continues paused tickets, and retries a ticket whose first role hit a limit once. Everything else that needs a human still waits for one. See the spec's "The watch".

Tickets that were only skipped already start again by themselves (ticket 02).

**Blocked by:** 03

**Status:** ready-for-agent

- [ ] A paused ticket is continued at the first check after its recorded reset time, and not before
- [ ] A ticket whose first role hit a limit is started again at the first check after the reset. If that attempt hits a limit too, the ticket waits for a human
- [ ] A change to the ticket on the remote, or `isengard retry`, starts that count again
- [ ] Without a known reset time, the watch leaves a paused or failed ticket alone until `isengard retry`
- [ ] Tickets that failed for any other reason, committed nothing or stopped still wait for a human
- [ ] Paused plans are left alone
- [ ] A paused ticket with an open pull request is left alone
- [ ] A continued or retried ticket counts towards the daily maximum when its first run starts, and the count is right after the watch restarts
- [ ] The watch's reasons for leaving a ticket say what it waits for: a reset time, or a human
- [ ] These rules hold after the watch restarts, because they come from the records
- [ ] ADR 0008 has one line pointing to ADR 0014 for the change to "never retries on its own"
- [ ] The engine README's passage on the watch matches
- [ ] `npm run check`, `npm run typecheck` and `npm test` pass in `engine/`
