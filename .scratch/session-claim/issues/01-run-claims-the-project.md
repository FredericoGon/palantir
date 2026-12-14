# 01: `isengard run` claims the project

**What to build:** `isengard run` claims the project before it does anything and gives the claim up when it ends, so a second `isengard run` is refused, even when both start at the same moment or the first is waiting for a provider choice. The refusal says who holds the project. A claim left by a crash is taken over, with one line saying so. `isengard stop` can end a run that hasn't started a ticket. See the spec's "The claim", "Who claims" and "What the developer sees".

The other commands don't claim yet; that is ticket 02. Until then they keep their check of the live status, and `isengard run` refuses when either the claim or the live status shows a session or a watch running. A watch's sessions and the resume that `isengard answer` starts must keep working.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] With two ready tickets and a session at work on the first, a second `isengard run` is refused with the session message in the spec, exits 1 and starts nothing, and each ticket runs once
- [ ] The refusal names the ticket at work, or says `no ticket started yet` while the first run waits for a provider choice
- [ ] When several processes claim at the same moment, exactly one gets the project, both with no claim there and over the same stale claim
- [ ] A claim is stale in exactly the cases the spec lists, and the process start time is stable on Linux and macOS as the spec asks
- [ ] After a holder is killed, the next `isengard run` prints the takeover line and runs
- [ ] The claim is gone after a run that finished, had nothing ready, was refused for another reason, failed or was interrupted
- [ ] A process never removes another's claim, and a second run in the same process is refused unless it was handed the claim
- [ ] `isengard run --dry-run` refuses while the project is held, and never takes, removes or reports a claim
- [ ] `isengard stop` and Ctrl-C each end a run waiting at the provider question; it starts nothing and leaves no claim
- [ ] From the first ticket on, `isengard stop`, `isengard stop --now` and Ctrl-C work as before
- [ ] The claim's rules are in the engine's `core` layer and its file and process access in `adapters`, with tests at the levels the spec names
- [ ] The engine README describes the claim, the refusal, taking over after a crash, and stopping a waiting run
- [ ] `npm run check`, `npm run typecheck` and `npm test` pass in `engine/`
