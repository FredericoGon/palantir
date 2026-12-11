# 03: Clean up after a merge, and `isengard run` skips tickets done on the remote

**What to build:** After `isengard merge` merges a pull request (spec, "Cleanup"): delete the branch on `origin`; remove its Sandcastle worktree if it has no uncommitted changes; fetch the base; fast-forward the local base, in place when it's checked out with no changes to tracked files, or by updating the ref when it isn't checked out anywhere. When the local base can't be fast-forwarded, leave it and print a message saying to pull. Delete the local ticket branch only once the local base contains the merge. Each cleanup step that fails is a warning: the ticket is still `merged`.

Because deleting the branch removes what stopped `isengard run` from taking a ticket whose `done` hasn't reached the local base (ADR 0011), `isengard run` now fetches the base before choosing tickets and skips any ready ticket that is already `done` on `origin/<base>`, with the reason "done on origin/<base>; pull first". If the fetch fails it warns and carries on with what it knows. The engine README documents the cleanup and the new skip.

**Blocked by:** 02

**Status:** ready-for-agent

- [ ] After a merge the branch is gone on `origin` and locally, and the Sandcastle worktree is removed when clean
- [ ] The local base is fast-forwarded when checked out and clean, and when not checked out anywhere
- [ ] When the local base is checked out with changes to tracked files, or has diverged, it is left alone with a message to pull, and the local ticket branch is kept
- [ ] A failing cleanup step is a warning and the outcome stays `merged`
- [ ] `isengard run` skips a ticket that is `done` only on `origin/<base>`, with the reason above, and carries on with a warning when the fetch fails
- [ ] The engine README describes the cleanup and the skip
- [ ] Covered by tests (`merge.test.ts`, `run.test.ts`; see `docs/agents/lessons.md` for running a ticket twice in `run.test.ts`)
