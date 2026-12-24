# 03: Hold Codex for a ticket's pipeline and retry in a watch

**What to build:** Use the shared hold from ticket 02 in `engine/src/session.ts` for the whole work of each Codex ticket, including retros and a check fix-up. A hold starts before the first role and is kept between roles. An answered or paused ticket returning through `run()` takes its own hold on the provider it already uses. Release on finished, failed, paused, stopped and waiting-for-answer outcomes. A crashed process leaves a stale hold that the next process takes over. Cover stories 19–22 and the watch path of story 23.

A named ticket that finds Codex held for other work is refused immediately. In a session or `engine/src/watch.ts`, skip just the affected ticket and carry on with the others. Explain which project and ticket holds Codex, with wording like “Codex is in use by `<project>` (ticket 03)”. Use the existing skip and live status paths so a watch shows the reason and tries that ticket at its next check without counting it as started. Keep the primary provider for new tickets in a watch. Two Codex tickets in a session take and release distinct holds in turn. Keep project identity out of commits, pull requests and committed files.

**Blocked by:** 02

**Status:** done

- [x] A named ticket gets the immediate refusal, while a session skips the busy Codex ticket and continues with another provider
- [x] The hold survives the gaps between roles, retros and a check fix-up, and is released on each normal or interrupted exit. A dead holder is replaced
- [x] A watch skips the busy ticket without spending its daily cap, then can start it on the next check if Codex is free
- [x] Two projects sharing one scratch Isengard home exercise contention, release and takeover through `run()` with a fake agent and through the watch path in `engine/test/watch.test.ts`

## Comments

- The Codex hold is acquired in `runClaimed` (`engine/src/session.ts`) rather than inside `runTicket`, so named tickets refuse immediately before `StatusWriter` is created, session and watch loops skip only the busy ticket without spending the daily cap or writing run/ticket records, and `plan.ts` (ticket 04) will not double-hold when it calls `runTicket`.
- `tryHoldCodex` is called before the pre-ticket quota check and released if quota is low, so busy Codex runs are refused or skipped immediately without touching quota and owning runs already hold Codex during their pre-role quota check (aligning with ticket 08).
- `engine/src/watch.ts` needed no code changes because watch checks delegate to `run()` with `watch: section` and `cap`, so skipping a busy Codex ticket in `session.ts` already records the skip in `status.json`'s `watch.skipped`, leaves `startedToday` unchanged, keeps the primary provider for new tickets, and retries on the next check.
