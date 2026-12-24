# 05: Record the verdict on the ticket record, and leave the report alone after the pull request

**What to build:** the ticket record says which verdict the pull request shows, for Palantír's label (ticket 09), and the commands that run after the pull request opens leave the report alone. See the spec's "Records" and "The pull request".

- The ticket record (`TicketRecord` in `engine/src/records.ts`) gains `review`: `{ "verdict": "ready" | "look-first" | "none", "reason"?: string }`, with the verdict and reason the pull request's first line shows (ticket 01 returns them; `none` when the description starts with the "no report" line). The reason is the one shown, already made inert and shortened.
- It is written only when a pull request was opened for the ticket (outcomes `done`, `ready-for-human`, `check-failed`) and the pipeline has a reviewer. Plans, `isengard merge`, `isengard fix` and ticket records without a pull request have none.
- No schema bump here: ticket 02 already raised `RECORD_SCHEMA_VERSION` for this feature.
- `isengard fix` and `isengard merge` don't touch the report or the description. The final pull request of a feature branch (`engine/src/adapters/finish.ts`) has no report.
- `engine/README.md` lists `review` under "## Records and live status". Run `npx prettier --write README.md` in `engine/`.

Covers story 15, and the data for stories 25 and 26.

**Blocked by:** 02

**Status:** done

- [x] A ticket whose pull request opened with a report has `review` with the shown verdict and, for `look-first`, the shown reason
- [x] A ticket whose pull request opened with the "no report" line has `review: { "verdict": "none" }`
- [x] A pipeline without a reviewer, a plan, and a ticket that opened no pull request have no `review`
- [x] After `isengard fix`, the pull request description is unchanged, and the final feature pull request has no report
- [x] `engine/README.md` describes `review`
- [x] Tests through `run()` in `engine/test/run.test.ts` check `review` for each verdict and its absence; `engine/test/fix.test.ts` checks a fix leaves the description alone (no `updatePullRequestBody` call on the ticket's pull request); `npm run check` passes in `engine/`

## Comments

- Decision: the spec gives the shape of `review` but not what `none` covers; it is used exactly when the description starts with "The reviewer gave no report", including the skipped reviewer.
- Decision: a `check-failed` draft counts as "a pull request was opened", so its ticket record has `review` too; Palantír shows the label "until the ticket is merged", and a check-failed draft can still be fixed and merged.
- The renderer supplies the first line and the record's verdict together. The saved reason is the shortened text Palantír can display directly. The renderer makes the reason inert in the pull request's Markdown. Isengard adds `review` after the publisher returns the pull request URL.
- `npm run check` in `engine/` passed all 11 steps (1,230 tests passed, one skipped). `npm test` at the repository root passed all 230 tests.
