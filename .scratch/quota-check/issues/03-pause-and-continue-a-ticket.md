# 03: A ticket pauses on a limit, and the next run continues it

**What to build:** when a limit keeps a later role from starting or finishing, the ticket ends as paused. Its branch is kept, nothing is pushed and no pull request is opened. The next `isengard run` after the reset continues from that role, on the same provider. See the spec's "What happens when the quota is low", "When a run hits a limit", "Continuing a paused ticket" and "`isengard tickets` and Palantír".

A watch leaves a paused ticket alone until ticket 05, unless a human runs `isengard retry`. Plans pause in ticket 04.

**Blocked by:** 02

**Status:** done

- [x] Every role of a ticket is checked before it starts, with a new reading and that role's own model
- [x] When the quota is too low for the reviewer, the ticket is paused with the low limit and its reset time, and no run record is written for the reviewer
- [x] When the reviewer hits a limit, its run is recorded as `failed` with `limit-reached` and the ticket is paused. Commits it made are kept, and its uncommitted changes and the worktree are gone
- [x] When the first role hits a limit, the ticket fails as before: the branch is removed and the next attempt starts over
- [x] When a run that resumes after an answer hits a limit, the ticket is paused at that role, and continues as a resume after that answer
- [x] A later role that fails for any other reason ends the ticket as it does today
- [x] The next `isengard run` after the reset runs only the remaining roles, with their normal instructions in a new agent session, and opens the pull request as usual
- [x] It stays on the same provider without asking, or uses the primary when the project no longer lists that provider
- [x] Before the reset, `isengard run` skips the paused ticket with the reason, and `--ignore-quota` continues it
- [x] A pause takes precedence over an older answered Question on the same branch
- [x] Commits a human added to the branch are kept and are part of the pull request
- [x] With an open pull request on the branch, the ticket is left alone as awaiting review. When that can't be looked up, the ticket is skipped with that reason
- [x] When the branch is gone, the ticket starts from the first role
- [x] The ticket record of a paused ticket has the role it continues from, the provider, and the failure or the low limit
- [x] The session's summary has a section for paused tickets, and the live status shows the outcome
- [x] `isengard tickets` shows a `paused` state with the role, the limit and the reset time. `--json` has them as fields, with its schema version one higher. It makes no network calls
- [x] The engine README describes pausing and continuing
- [x] `npm run check`, `npm run typecheck` and `npm test` pass in `engine/`, and `npm test` passes at the root

The records' new version comes from ticket 01. Raise it again only if a version of Isengard with ticket 01 has been released in the meantime.

## Comments

- `RECORD_SCHEMA_VERSION` stays at `8` because no version of Isengard with ticket 01 has been released since `0.14.0`.
- A `paused` ticket record stores `pause: { role, provider, question? }` alongside either `failure` (when a run hit a limit) or `lowLimit` (when a later role's quota was too low before starting). Recording `question` when paused during a resume-after-answer lets the next run continue as a resume after that answer while still letting a later-role pause take precedence over any older answered Question on the branch.
- `TICKETS_SCHEMA_VERSION` was raised from `3` to `4`, adding the `"paused"` ticket state and a `paused: { role, limit, resetsAt } | null` field on each ticket entry. `findReadyTickets` now supports an `offline: true` mode used by `overview.ts` so `isengard tickets` inspects local refs only and makes no network calls.
- When pausing after a role hits a limit, `removeBranchWorktrees` force-removes any Sandcastle worktree left behind for uncommitted edits while preserving the branch and all commits made by earlier roles and the paused role.
- `isengard plan` behaviour is untouched (`!ticket.plan` guard) until ticket 04, and `watchSkip` leaves paused tickets alone until ticket 05 unless a human runs `isengard retry`.
