# 02: `merge`, `fix`, `answer` and `retry` on a feature branch

**What to build:** the remaining commands follow the feature branch too, so a feature goes from its plan to its last merged ticket without the base branch moving. See "Which feature Isengard works on" and "Unchanged on purpose" in `.scratch/feature-branches/spec.md`.

- **Commands:** `merge`, `fix` (its list of comments included), `answer` and `retry` get their configuration from `engine/src/adapters/feature-config.ts` (ticket 01) instead of `loadConfig`. `quota`, `login` and `stop` don't change and work on any branch.
- **Refusals:** they need the feature branch checked out, and refuse a ticket, plan or spec of another feature, with the messages of ticket 01. As today, `merge`, `fix` and `answer` allow tracked files with changes, except where resuming a run already refuses them.
- **Merging:** `merge` merges into the feature branch, brings `origin/<feature branch>` into the ticket branch, and updates the local feature branch afterwards. It never brings in the base branch.
- **Done:** `docs/agents/triage-labels.md` says a ticket counts as done once it is merged into the feature branch, or into the base branch when there is none.

Covers stories 3, 4, 6 and 7.

**Blocked by:** 01

**Status:** done

- [x] One test takes a feature through plan, plan merge, two tickets where the second waits for the first, and both merges; every pull request goes to the feature branch and the base branch doesn't move
- [x] `fix`, `answer` (on a ticket and on a spec) and `retry` work on a feature branch
- [x] Each of the four commands refuses when no feature branch is checked out, and refuses another feature's id, leaving no claim or record
- [x] `merge`, `fix` and `answer` accept uncommitted changes wherever they do today
- [x] Two worktrees of one repo each list and run only their own feature, and both can hold a claim at the same time
- [x] `quota` and `stop` work with no feature branch checked out
- [x] Without `featureBranch`, the existing tests pass unchanged
- [x] `docs/agents/triage-labels.md` is updated; `npm run check` in `engine/` passes

## Comments

- Read `docs/agents/lessons.md` first, especially the entries on `merge.test.ts`, `fix.test.ts` and `answer()`.
- Added `featureOfTicketId` in `engine/src/core/feature-branch.ts` so `merge`, `fix`, `listFix`, `answer` (on tickets) and `retry` pass the named feature to `loadFeatureConfig` without touching `checkOrigin` (which belongs to `run`, `plan`, `watch` and `finish`).
- `runMerger` in `engine/src/merge.ts` now takes the resolved `config` from `mergeClaimed` instead of calling `loadConfig` a second time.
- Tried the real CLI (`node engine/src/cli.ts`) in a throwaway repo: `quota` and `stop` on `main`, and `merge`, `fix --list`, `answer` and `retry` refusing on `main` and for another feature, with `retry` succeeding on its feature branch.
