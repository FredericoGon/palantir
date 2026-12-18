# A retry starts a kept branch over

A ticket whose last attempt failed after committing, or stopped without finishing or asking, keeps its branch with no pull request: a kept branch. `isengard tickets` and Palantír called it "awaiting review", although there was nothing to review. `isengard retry` only added a record, and `isengard run` skips any ticket whose branch exists, so a kept branch stayed stuck until a human removed it by hand.

`isengard tickets` now reports such a ticket as a kept branch (`kind: "branch-kept"`), with a reason that says whether the attempt failed or stopped. A retry of a kept branch starts the ticket over: Isengard copies the branch's commits to a failed-branch ref (ADR 0015), removes the branch and its worktrees, deletes the remote ticket branch if one was pushed, and records the retry. The next run or watch check runs the ticket from its first role.

A retry moves a branch only for a kept branch, never for a ticket awaiting review, waiting for an answer or with a failed check, and it refuses while a session or watch is working on that ticket.

## Considered options

- **Continue on the branch from the role that failed, as a paused ticket does**: rejected because the cause of a failure is unknown, unlike a limit, so building on its half-done work is a risk. Its commits are not lost: they stay in the failed-branch ref.
- **Let the human choose between starting over and continuing**: rejected as more to build and decide for little gain, for the same reason.
- **Refuse when the branch was pushed, and let the human delete the remote branch**: rejected because starting over must push again and would fail anyway. A kept branch has no pull request, so nothing on the remote depends on it.

## Consequences

Palantír shows a kept branch with its own chip, the reason, the branch and how many commits it holds beyond the base, and a Retry button that says the commits will be kept in a failed-branch ref. An older Isengard does not report the new kind, and Palantír shows what it reports.
