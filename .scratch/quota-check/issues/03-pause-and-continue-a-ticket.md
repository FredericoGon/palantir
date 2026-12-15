# 03: A ticket pauses on a limit, and the next run continues it

**What to build:** when a limit keeps a later role from starting or finishing, the ticket ends as paused. Its branch is kept, nothing is pushed and no pull request is opened. The next `isengard run` after the reset continues from that role, on the same provider. See the spec's "What happens when the quota is low", "When a run hits a limit", "Continuing a paused ticket" and "`isengard tickets` and Palantír".

A watch leaves a paused ticket alone until ticket 05, unless a human runs `isengard retry`. Plans pause in ticket 04.

**Blocked by:** 02

**Status:** ready-for-agent

- [ ] Every role of a ticket is checked before it starts, with a new reading and that role's own model
- [ ] When the quota is too low for the reviewer, the ticket is paused with the low limit and its reset time, and no run record is written for the reviewer
- [ ] When the reviewer hits a limit, its run is recorded as `failed` with `limit-reached` and the ticket is paused. Commits it made are kept, and its uncommitted changes and the worktree are gone
- [ ] When the first role hits a limit, the ticket fails as before: the branch is removed and the next attempt starts over
- [ ] When a run that resumes after an answer hits a limit, the ticket is paused at that role, and continues as a resume after that answer
- [ ] A later role that fails for any other reason ends the ticket as it does today
- [ ] The next `isengard run` after the reset runs only the remaining roles, with their normal instructions in a new agent session, and opens the pull request as usual
- [ ] It stays on the same provider without asking, or uses the primary when the project no longer lists that provider
- [ ] Before the reset, `isengard run` skips the paused ticket with the reason, and `--ignore-quota` continues it
- [ ] A pause takes precedence over an older answered Question on the same branch
- [ ] Commits a human added to the branch are kept and are part of the pull request
- [ ] With an open pull request on the branch, the ticket is left alone as awaiting review. When that can't be looked up, the ticket is skipped with that reason
- [ ] When the branch is gone, the ticket starts from the first role
- [ ] The ticket record of a paused ticket has the role it continues from, the provider, and the failure or the low limit
- [ ] The session's summary has a section for paused tickets, and the live status shows the outcome
- [ ] `isengard tickets` shows a `paused` state with the role, the limit and the reset time. `--json` has them as fields, with its schema version one higher. It makes no network calls
- [ ] The engine README describes pausing and continuing
- [ ] `npm run check`, `npm run typecheck` and `npm test` pass in `engine/`, and `npm test` passes at the root

The records' new version comes from ticket 01. Raise it again only if a version of Isengard with ticket 01 has been released in the meantime.
