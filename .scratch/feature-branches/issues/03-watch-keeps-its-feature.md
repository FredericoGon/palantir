# 03: A watch stays on the feature it started with

**What to build:** `isengard watch` works on the feature checked out when it starts and stays on it, whatever is checked out later. See "While a watch holds the project" in `.scratch/feature-branches/spec.md`, and ADR 0008.

- **Start:** the watch works out its feature once, with the refusals of ticket 01, including the one for a feature branch that `origin` lacks. `.isengard/base/` then follows `origin/<feature branch>`.
- **Stored:** the watch's section of the live status (`engine/src/status.ts`) gets an optional field with its feature branch. The status schema version stays the same.
- **Passed on:** the sessions the watch starts, and any merge or fix run under it, use the watch's feature branch and not the checked-out one.
- **Read by others:** while a watch holds the project's claim, `tickets`, `answer` and `retry` take the feature from the live status.
- **Merge target:** separate from the watch. With `featureBranch` set, `isengard merge` refuses a ticket's or plan's pull request that doesn't go into the feature branch, because merging it would move another branch. `findOpenPullRequest` in `engine/src/publisher.ts` also reads `baseRefName`. The message names the pull request, the branch it goes into and the feature branch, and says to change the pull request's base on GitHub. Without the setting, `merge` behaves as today.
- **Docs:** the watch section of `engine/README.md`, and a line on the merge target in its merge section.

Covers stories 5 (for `watch`) and 8.

**Blocked by:** 02

**Status:** ready-for-agent

- [ ] After the developer switches to another branch between two checks, the watch still runs its own feature's tickets, with pull requests to its own feature branch
- [ ] A ready ticket of another feature on the branch is left out
- [ ] While the watch runs and another branch is checked out, `tickets`, `answer` and `retry` work on the watch's feature
- [ ] Once the watch has stopped, or its process is gone, the checked-out branch decides again
- [ ] `watch` refuses to start with no feature branch checked out, or with one that `origin` lacks, leaving no claim and no live status
- [ ] With `featureBranch`, `merge` refuses a pull request into another branch, such as the base branch: nothing is merged or pushed, and no claim or record is left
- [ ] The real publisher reads the pull request's base, tested against a fake `gh`
- [ ] Without `featureBranch`, `merge` is unchanged, whatever the pull request's base
- [ ] Without `featureBranch`, the live status and the existing watch tests are unchanged
- [ ] `engine/README.md` is updated; `npm run check` in `engine/` passes
