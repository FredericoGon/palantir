# 02: `isengard retry` starts a kept branch over

**What to build:** `isengard retry <ticket>` on a `branch-kept` ticket moves the branch's commits to a failed-branch ref, removes the branch and its worktrees, then appends the `retry` record, so the next `isengard run` runs the ticket from its first role. See the spec's "`isengard retry` on a kept branch" (steps 1 and 3) and ADR 0017, ADR 0015. The remote branch (step 2) is ticket 03; the refusal while the ticket is being worked on is ticket 04.

- `engine/src/retry.ts`: `retry` works out the ticket's state as `isengard tickets` does (the `tickets()` overview from `engine/src/overview.ts`, finding the entry by id). Only for `branch-kept` does it touch the branch; for every other state, and for `<feature>/plan`, it works exactly as today (a `retry` record and nothing else, same message).
- Move `dropBranch` from `engine/src/session.ts`, with the helpers it uses (`backUpCommits`, `removeBranchWorktrees`, `failedBranchRef`), to a module both `session.ts` and `retry.ts` can import (for example a new `engine/src/branches.ts`); the session's behaviour doesn't change. `retry` calls it with the project folder, the ticket branch, the base branch and the current time.
- The `retry` record is appended last, after the branch is gone, so a watch never sees the retry before the branch is gone.
- It prints: "Started <ticket> over: its N commits are kept in `refs/isengard/failed/…`." (the ref `dropBranch` returned, and N its commit count). The ticket's text and status on the base branch don't change, and the fresh attempt starts from the first role with no resumed sessions.
- The engine README, "Watch" (the `isengard retry` paragraph) and "Removed branches": what `retry` does to a kept branch, and that it leaves every other state's branch alone.

**Blocked by:** 01

**Status:** done

- [x] `isengard retry` on a `branch-kept` ticket writes a failed-branch ref holding the branch's commits, removes the local branch and any worktree on it, and appends a `retry` record after that
- [x] It prints which failed-branch ref keeps the commits and how many there are
- [x] The next `isengard run` runs that ticket from its first role, as a new attempt (no resumed session)
- [x] For a ticket awaiting review, waiting for an answer, paused or check-failed, and for a plan, the branch is untouched and only the `retry` record is appended, as today
- [x] The session still removes branches as before, through the moved function
- [x] The engine README describes `retry` on a kept branch
- [x] Tests through the commands, in a new `engine/test/retry.test.ts` (a throwaway repo with a bare remote, fake agents, a fake publisher and `noSandbox()`), cover a kept branch (ref written, branch and worktrees gone, record appended, the next `isengard run` runs the first role) and the four states left alone; `npm run check`, `npm run typecheck` and `npm test` pass in `engine/`

## Comments

- Mind the lessons in `docs/agents/lessons.md` about `session.ts`'s baselined `max-depth` and `complexity`: moving `dropBranch` out should only lower them; run `npx numenor baseline --shrink` if it does.
- The spec says `dropBranch` moves "where both can use it" without naming the module; `branches.ts` is a suggestion, and the implementer may choose another name.

- `dropBranch` and its helpers moved to `engine/src/adapters/branches.ts` (module placement check requires a layer folder). The `src/session.ts` lint baseline shrank by two stale entries.
- A kept branch with no commits to back up (git could not count or none): prints "Started <ticket> over: removed its branch, which held no commits."
