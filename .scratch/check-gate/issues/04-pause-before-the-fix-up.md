# 04: A low quota pauses the fix-up, and continuing runs the check first

**What to build:** the fix-up (ticket 03) is checked against the quota before it starts, like any later role. A low quota pauses the ticket at the last role. Continuing that paused ticket runs the check again before anything else, and only then the fix-up if the check still fails. See the spec's "The fix-up".

- Before the fix-up starts, `runTicket` reads the quota as it does for a later role (`laterRoleLowLimit` in `engine/src/session.ts`), with the last role's model. `--ignore-quota` skips the reading as it does for roles.
- A low quota ends the ticket `paused` at the last role, recorded as for any pause (`pause`, `lowLimit` on the ticket record), with no run record for the fix-up, nothing pushed and the branch kept. The ticket record's `check` keeps the failed attempt.
- `TicketPause` (`engine/src/records.ts`) gains `checkFixUp: true` for a pause at the fix-up, both for a low quota and for a fix-up that hit a limit while running (ticket 03). `pausedTicketRecords`, `TicketPauseInfo` and the `Ticket` built in `engine/src/tickets.ts` carry it through.
- Continuing a ticket paused with `checkFixUp` (by `isengard run`, or a watch after the reset) runs no role first: it opens the sandbox with `setup` and `copyToWorktree`, runs the check, and opens the pull request as ticket 02 does if it passes. If it fails, the fix-up runs, checked against the quota again, and the check runs a second time, as in ticket 03. That pipeline has a fresh fix-up allowance.
- The continued fix-up resumes the last role's agent session from the latest run record of that role on the ticket when one has an `agentSession`, and otherwise starts fresh, as ticket 03 does.
- The ticket record of the continued pipeline holds the attempts that ran in it.

The engine README's passage on pausing mentions the fix-up.

**Blocked by:** 03

**Status:** done

- [x] With the quota too low for the last role's model when the check fails, the ticket ends `paused` at that role with the low limit, the failed check attempt in its record, no fix-up run record and no pull request
- [x] `--ignore-quota` runs the fix-up without reading the quota
- [x] The next `isengard run` after the reset runs the check before any role; when it passes, the pull request opens without any agent run
- [x] When that check fails, the fix-up runs and the check runs a second time, ending as ticket 03 describes
- [x] A fix-up that hit a limit while running continues the same way, check first
- [x] A pause at any other role continues as before
- [x] A watch continues a ticket paused at the fix-up after the reset, check first
- [x] Records of older versions, whose pauses have no `checkFixUp`, continue as before
- [x] The engine README mentions the pause before a fix-up
- [x] Tests go through `run()` with a fake quota reading and a fake clock, as in `engine/test/pause.test.ts`, covering a low quota before the fix-up and then continuing with a check that passes and one that fails; `npm run check`, `npm run typecheck` and `npm test` pass in `engine/`, and `npm test` passes at the root

## Comments

- The spec says continuing runs the check "before anything else" after a low-quota pause. I applied the same to a fix-up that hit a limit while running, which the spec ends as "paused on a limit": the fix-up may have committed part of a fix, so checking first avoids running the agent when its work already passes.
- The spec doesn't say which session a continued fix-up resumes, since no role ran in the continuing pipeline. I chose the latest run record of the last role on that ticket, falling back to a fresh start, as `lastAskedRun` does for answers.
- The watch and `isengard run` share `findReadyTickets`, which now carries `checkFixUp` from the paused record, so the watch continuing a fix-up pause is covered by the same code path as the `run()` tests; I did not add a separate watch test. Older pauses have no `checkFixUp`, so the parser leaves it unset and they continue as before.
- A continued fix-up resumes the session of the latest run record with the pause's role and provider that has an `agentSession` (`lastRoleSession` in `engine/src/records.ts`).
