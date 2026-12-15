# 01: `isengard run` claims the project

**What to build:** `isengard run` claims the project before it does anything and gives the claim up when it ends, so a second `isengard run` is refused, even when both start at the same moment or the first is waiting for a provider choice. The refusal says who holds the project. A claim left by a crash is taken over, with one line saying so. `isengard stop` can end a run that hasn't started a ticket. See the spec's "The claim", "Who claims" and "What the developer sees".

The other commands don't claim yet; that is ticket 02. Until then they keep their check of the live status, and `isengard run` refuses when either the claim or the live status shows a session or a watch running. A watch's sessions and the resume that `isengard answer` starts must keep working.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] With two ready tickets and a session at work on the first, a second `isengard run` is refused with the session message in the spec, exits 1 and starts nothing, and each ticket runs once
- [x] The refusal names the ticket at work, or says `no ticket started yet` while the first run waits for a provider choice
- [x] When several processes claim at the same moment, exactly one gets the project, both with no claim there and over the same stale claim
- [x] A claim is stale in exactly the cases the spec lists, and the process start time is stable on Linux as the spec asks (the check on macOS moved to ticket 03)
- [x] After a holder is killed, the next `isengard run` prints the takeover line and runs
- [x] The claim is gone after a run that finished, had nothing ready, was refused for another reason, failed or was interrupted
- [x] A process never removes another's claim, and a second run in the same process is refused unless it was handed the claim
- [x] `isengard run --dry-run` refuses while the project is held, and never takes, removes or reports a claim
- [x] `isengard stop` and Ctrl-C each end a run waiting at the provider question; it starts nothing and leaves no claim
- [x] From the first ticket on, `isengard stop`, `isengard stop --now` and Ctrl-C work as before
- [x] The claim's rules are in the engine's `core` layer and its file and process access in `adapters`, with tests at the levels the spec names
- [x] The engine README describes the claim, the refusal, taking over after a crash, and stopping a waiting run
- [x] `npm run check`, `npm run typecheck` and `npm test` pass in `engine/`

## Comments

- The claim's rules are in `src/core/claim.ts`; the file store and process check in `src/adapters/claim-files.ts`; `src/adapters/project-claim.ts` joins them to the live status for the refusal text and takes care of release on exit, SIGTERM and SIGHUP.
- The process start time is `boot_id:starttime-ticks` from `/proc` on Linux and `ps -o lstart=` with `LC_ALL=C TZ=UTC` on macOS. **Not run on macOS here**: a human should check `processStart` there.
- Takeover is done under a short `claim.lock` directory so only a lock holder removes a stale claim; a lock older than 10 s is treated as left behind.
- `run` gains `RunOptions.claim` (a handle passed by a holder). A watch's own sessions pass `watch` and skip claiming, as the watch doesn't claim until ticket 02. The resume that `answer` starts claims through `run` itself.
- A run stopped at the provider question returns an empty result and logs "Stopped before any ticket started."; it exits 0.
- A `status.json` showing a running session now also refuses `isengard run`, as the ticket asks.
- `numenor baseline --shrink` removed one stale lint entry (the old watch message's template literal).
- Review, with the developer's leave to fix and merge: Ctrl-C while the run is still starting up now gives the claim up instead of leaving it behind; `isengard stop --now` no longer fails when the first signal already ended the run; and the claim creates `.isengard/` with its ignore file. The macOS check needs a Mac, so it became ticket 03 and has **not** been done.
