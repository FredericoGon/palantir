# 03: A retry removes a pushed kept branch from the remote

**What to build:** when `isengard retry` starts a kept branch over and `origin` has the ticket branch, it deletes it there, so the fresh attempt can push, and a watch picks the ticket up at its next check. See the spec's "`isengard retry` on a kept branch", step 2, and ADR 0017.

- `engine/src/retry.ts`: after the local branch is safe in its failed-branch ref and removed (ticket 02), if `origin` has the ticket branch (`git ls-remote --heads origin <branch>`), run `git push origin --delete <branch>`. Isengard pushes ticket branches to `origin` (`engine/src/publisher.ts`), so that is the remote.
- If the delete fails, the retry reports the failure (naming the branch and git's error) and stops before its record is written: no `retry` record, and the local commits stay safe in the failed-branch ref. The command exits non-zero.
- The message ends with "; removed the remote branch too." only when a remote branch was deleted: "Started <ticket> over: its N commits are kept in `refs/isengard/failed/…`; removed the remote branch too."
- The engine README: the remote branch is deleted too, and what happens when that fails.

**Blocked by:** 02

**Status:** ready-for-agent

- [ ] A kept branch that was pushed is deleted from `origin` on retry, and the message says so
- [ ] A kept branch that was never pushed gives the message without the remote part
- [ ] A failed remote delete is reported, exits non-zero, writes no `retry` record, and leaves the commits in the failed-branch ref
- [ ] A running watch picks up a retried kept branch at its next check and runs it from its first role
- [ ] The engine README covers the remote branch
- [ ] Tests in `engine/test/retry.test.ts` cover a kept branch also on the remote, a remote delete that fails (for example a remote that refuses the delete with a hook, or one made unreachable after the push), and a watch check after the retry; `npm run check`, `npm run typecheck` and `npm test` pass in `engine/`

## Comments

- The spec says "the remote"; Isengard has only ever used `origin` (publisher, `branchExists`, the watch), so this ticket does too.
- The watch story ("picked up at the watch's next check, from the first role") lands here, because the watch's `branchExists` also looks on `origin`: until the remote branch is gone the ticket still looks like it has a branch.
