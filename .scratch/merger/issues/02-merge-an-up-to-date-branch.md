# 02: `isengard merge <feature>/<NN>` merges an up-to-date pull request

**What to build:** The new command `isengard merge <ticket> [--head <sha>]`, in `engine/src/merge.ts`, called from `engine/src/cli.ts` (with usage text), for a ticket `<feature>/<NN>` whose branch already contains `origin/<base>`. It is one session for one pull request, with a live status, so `isengard stop` and `--now` see it. In order (spec, "`isengard merge`", steps 1 to 4 and 8, without cleanup):

1. Fetch the base and the ticket branch from `origin`, and find the open pull request for the branch through the publisher.
2. Refuse, starting nothing, changing nothing and writing no record, with the reason, when: there is no open pull request; a session or a watch is running; the ticket has an open Question; the local branch has commits that `origin`'s doesn't; the branch is checked out in a worktree that isn't Sandcastle's, or in a Sandcastle worktree with uncommitted changes; `--head` was given and isn't the pull request's head commit; the ticket's status on the branch is anything other than `done` (`ready-for-human` gets its own refusal, saying `--checked` comes later; ticket 05 adds it); a check on the pull request failed or is still running, naming the check.
3. Bring the local branch to `origin`'s, creating it when it's missing. The developer's own checkout needn't be on the base branch or clean.
4. When `origin/<base>` is already contained in the branch, merge the pull request with a merge commit, only if its head is the commit Isengard expects. When the branch is behind, end as `not-merged` with a reason saying the merger isn't available yet (ticket 04 replaces this).

GitHub goes through the publisher: the `Publisher` interface in `engine/src/publisher.ts` gains finding a branch's open pull request (number, URL, head commit, draft, checks) and merging it. `ghPublisher` uses `gh pr list` and `gh pr merge --merge --match-head-commit <sha>`, never `--admin` or `--auto`. When GitHub refuses the merge (a required review, a branch rule), the outcome is `not-merged` and the reason says which rule is in the way.

Records (`engine/src/records.ts`): `RECORD_SCHEMA_VERSION` goes to 7. `StartedBy` gains `merge`. The ticket outcome gains `merged`, `look-again` and `not-merged`, and the ticket record gains an optional `reason` for `not-merged`. A merge with no agent writes a ticket record (`startedBy: "merge"`, the pull request's URL, the outcome) and no run record. `not-merged` is not `failed`: the watch's skip of tickets that need a human (`watchSkip` in `session.ts`) must not treat it, `merged` or `look-again` as a failure. The engine README documents `isengard merge`, `--head`, the refusals and record version 7.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] An up-to-date ticket branch with an open pull request is merged with a merge commit, with no agent run, and a version 7 ticket record with `startedBy: "merge"`, the URL and `merged`
- [x] Each refusal in step 2 gives its reason, changes no branch and writes no record
- [x] A head that moved since `--head` was read is refused, and the merge always passes the expected head to the publisher
- [x] A merge GitHub refuses ends `not-merged` with the reason; nothing passes `--admin` or `--auto`
- [x] The local branch is created or brought to `origin`'s, with the developer's checkout on another branch and with uncommitted changes
- [x] A merge session has a live status while it runs, and `isengard tickets`/the watch skip are unchanged by `merged` and `not-merged` records
- [x] The CLI usage and the engine README describe `isengard merge`, its refusals and record version 7
- [x] Covered by tests in `engine/test/merge.test.ts`, through `merge()` with a fake publisher and a local bare remote (prior art: `plan.test.ts`, `answer.test.ts`)

## Comments

- Deleting the branch and updating the local base after the merge are ticket 03, so that this ticket stays one reviewable slice. The spec's test "the branch is deleted on both sides" lands there.
- The publisher's new methods should keep `openPullRequest` as it is. Pushes are ordinary `git push` to `origin`, so the local bare remote in tests sees them; only pull-request operations go through the publisher.

- Decisions: `Publisher` is split so the existing fakes keep compiling: `PullRequestOpener` (just `openPullRequest`, used by run, plan, answer and the watch) and `Publisher extends PullRequestOpener` (adds `findOpenPullRequest` and `mergePullRequest`, used by `merge`). `isengard merge` handles `<feature>/<NN>` only; plans come with a later ticket.
- Not run against real `gh`/GitHub here: `ghPublisher.findOpenPullRequest` maps `gh pr list --json number,url,headRefOid,isDraft,statusCheckRollup` by hand, so a human should run it once against a real pull request.
- `--head` accepts an abbreviated sha of at least 7 characters. A first SIGINT during a merge stops it before the pull request is merged (`not-merged`).
