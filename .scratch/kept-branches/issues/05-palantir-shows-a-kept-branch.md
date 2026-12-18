# 05: Palantír shows a kept branch with a Retry that starts it over

**What to build:** Palantír shows a `branch-kept` ticket with its own chip, the reason, the branch, its commit count and a Retry button whose confirmation says where the commits go. See the spec's "Palantír: the kept branch" and ADR 0017's Consequences.

- `index.html`: `STATE_WORDS` gains `"branch-kept": "branch kept"`, and `STATE_CHIP` gains `"branch-kept": "failed"` (the failed chip colour).
- `listedTicketHtml`: a `branch-kept` ticket shows the reason from `isengard tickets`, the branch name and "N commits" when `commitsAhead` is a number (nothing about the count when it is `null` or missing). No pull-request lookup or link for it.
- `ticketActionsHtml`: a Retry button (the existing `retry` action) for `branch-kept`, as for `skipped` today.
- `confirmText`: for `retry` on a `branch-kept` ticket, "Start over: the branch's N commits are kept in a failed-branch ref.", or without the count ("Start over: the branch's commits are kept in a failed-branch ref.") when it is unknown. A Retry on a `skipped` ticket behaves as today (no confirmation).
- `awaitingReview` and the pull-request lookup ignore `branch-kept` tickets (they look at `awaiting-review` only; keep it so).
- An Isengard older than 0.16.0 never reports `branch-kept`; Palantír shows what it does report, with no version gate on this.
- The demo data in `index.html` gains a `branch-kept` ticket so the page shows one.
- Place any new helper used by `ticketCard` or `listedTicketHtml` as `docs/agents/lessons.md` says, so the root tests' slices of `index.html` still pick it up.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] A `branch-kept` ticket shows the "branch kept" chip in the failed colour, its reason, its branch and "N commits"
- [ ] With `commitsAhead: null`, the count is left out of the row and of the confirmation
- [ ] Its Retry button confirms with "Start over: the branch's N commits are kept in a failed-branch ref." and then calls the existing `retry` action
- [ ] `awaitingReview` is false for a project whose only waiting ticket is `branch-kept`, and no pull request is looked up for it
- [ ] A ticket list from an older Isengard (no `branch-kept`, no `commitsAhead`) shows as before
- [ ] Root tests (in `test/`, e.g. `test/tickets.test.mjs` or `test/action.test.mjs`) cover the chip, reason, branch, commit count, the Retry confirmation with and without a count, and `awaitingReview`; `npm test` passes at the root

## Comments

- The spec's `blocked` reason already names the branch; showing the branch again on its own line is what the spec asks ("the reason, the branch name and N commits"). The reviewer may judge whether that repeats too much on the page.
