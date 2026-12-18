# 04: A retry refuses while the ticket is being worked on

**What to build:** before moving a kept branch, `isengard retry` reads the live status and refuses if a live session or watch is working on that ticket. See the spec's "`isengard retry` on a kept branch" ("Before moving the branch…") and the terms Session, Watch and Claim in `CONTEXT.md`.

- `engine/src/retry.ts`: before calling `dropBranch`, read `.isengard/status.json` with `readStatus` from `engine/src/status.ts`. If the status is live (its `state` is `running` and its process is alive, judged as the rest of Isengard judges a live status) and its `current` ticket is this ticket, refuse with "<ticket> is being worked on by a running session; stop it first or wait." and change nothing: no ref, branch kept, no record. Exit non-zero.
- It does not take or need the project's claim: a watch may hold the claim and work on another ticket meanwhile, and `retry` still goes ahead.
- Only the kept-branch path checks this; a retry of any other state works as today.
- The engine README: the refusal, and that `retry` still never claims.
- Fix the message of a retry that finds no local branch. Today, when a first retry saved the commits and removed the local branch but failed to delete the remote one, a second retry prints "removed its branch, which held no commits", which is wrong. The message should say: when the local branch is already gone and a failed-branch ref exists for that branch (`refs/isengard/failed/<branch>/…`), "Started <ticket> over: its commits are kept in `<the newest such ref>`" (no count); when the local branch is gone and no such ref exists, "Started <ticket> over: it had no local branch". Keep "removed its branch, which held no commits" only for a local branch with no commits beyond the base. "; removed the remote branch too." still ends the message when the remote branch was deleted.

**Blocked by:** 02, 03

**Status:** done

- [x] With a live status whose current ticket is this one, `isengard retry` refuses with the spec's message, exits non-zero, and changes nothing (branch, refs and records as before)
- [x] With a live watch working on another ticket (holding the claim), the retry of a kept branch goes ahead
- [x] An ended or stale status doesn't block the retry
- [x] The engine README mentions the refusal
- [x] A second retry, after a first one whose remote delete failed, names the failed-branch ref the first one wrote, never "held no commits"
- [x] Tests in `engine/test/retry.test.ts` cover a live status working on that ticket (refused, nothing changed), a live watch working on another ticket (allowed), and the second retry after a refused remote delete (its message); `npm run check`, `npm run typecheck` and `npm test` pass in `engine/`

## Comments

- The spec says "reads the live status (`.isengard/status.json`)" without saying how a crashed session's leftover status is told apart. This ticket treats only a status whose process is alive as live, so a crash never blocks a retry for good; the implementer should reuse whatever check Isengard already has for that rather than write a new one.
- Blocked by 03 as well as 02, although it doesn't need 03's behaviour: both edit `engine/src/retry.ts` and `engine/test/retry.test.ts`, so running them one after the other keeps their pull requests from conflicting.

- Liveness is judged by the status's `state` being `running` and its `pid` being alive (`realProcesses.inspect`, as the claim does). A "live watch working on another ticket" is covered by a live status whose `current` is another ticket; `retry` never reads or takes the claim.
