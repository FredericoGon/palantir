# 01: The `featureBranch` setting, for `tickets`, `run` and `plan`

**What to build:** a project can set `"featureBranch": "feature/{feature}"`. `isengard tickets`, `run` and `plan` then work out the feature from the checked-out branch, handle only that feature, and use its branch in place of `baseBranch`. See "The setting", "Which feature Isengard works on" and "Refusals about the feature branch" in `.scratch/feature-branches/spec.md`, and ADR 0019.

- **Setting:** `featureBranch` in `engine/src/config.ts`. These patterns are configuration errors that name the key: `{feature}` missing or used more than once; branches that can't exist in Git next to the base branch or the ticket and plan branches (one is a folder prefix of the other, or they are equal); a pattern that also matches the base branch or a ticket branch.
- **Pure part:** `engine/src/core/feature-branch.ts` (new) holds the pattern checks, the matching of a branch to a feature and the refusal messages. No Git there.
- **One place decides:** `engine/src/adapters/feature-config.ts` (new) loads the configuration, works out the feature and returns a configuration whose `baseBranch` is the feature branch, plus the feature's name and the original base branch. `tickets`, `run` and `plan` call it instead of `loadConfig`. Without the setting it returns what `loadConfig` returns.
- **Only that feature:** `listTickets` in `engine/src/tickets.ts` and the feature list in `engine/src/overview.ts` keep to it. `run <ticket>` and `plan <feature>` refuse another feature, naming the branch to check out.
- **Refusals:** every row of the spec's table that concerns these three commands, before anything is started, claimed or recorded. When `origin` answers and lacks the feature branch, `run` and `plan` refuse with the push command. When `origin` can't be reached, they behave as today.
- **`tickets` in Palantír:** its refusal is shown there as a note, so it must make sense on its own and fit in 300 characters.
- **Docs:** the key in `engine/README.md` and next to `baseBranch` in `README.md`.

Covers stories 1, 2, 5 (except `watch` and `finish`) and 6 (for these commands).

**Blocked by:** None (can start immediately)

**Status:** done

- [x] Without `featureBranch`, the existing tests pass unchanged
- [x] Each kind of bad pattern is refused with a configuration error that names the key; `feature/{feature}` with the default `branchPattern` is accepted
- [x] On a feature branch, `tickets` lists only that feature, and `run` runs only its tickets, with a ticket of another feature also ready there
- [x] Ticket and plan branches are cut from the feature branch, and their pull requests go to it
- [x] A ticket blocked by another becomes ready once its blocker is merged into the feature branch
- [x] Not on a feature branch, branch missing, branch not checked out here, and branch checked out in another worktree each give the right command or path
- [x] The command that creates a branch uses `--no-track`
- [x] `run other/01` and `plan other` are refused and name the branch to check out
- [x] `run` and `plan` refuse a feature branch that `origin` lacks, before an agent starts; with `origin` out of reach they behave as today
- [x] No refusal leaves a claim or a record; the message of `tickets` fits in 300 characters
- [x] Tests go through the commands, with the pattern checks also tested directly; `npm run check` in `engine/` passes

## Comments

- Read `docs/agents/lessons.md` first, especially where new modules go and the limits on `runTicket`; nothing is added inside `runTicket`.
- The resolved configuration carries the feature as a new `Config.feature` field (set only by `adapters/feature-config.ts`, never read from the file). `listTickets` and the overview's feature list skip other features when it is set, so `findReadyTickets` and `run <ticket>` follow without changes of their own.
- The pattern checks in `core/feature-branch.ts` test the folder clashes on sample feature names (`csv-export` and each part of the base branch) and the ticket names `01-first` and `plan`, since a pattern can't be compared with another in general. Check that the cases you care about are caught.
- `run --dry-run` checks `origin` for the feature branch too: it is cheap and tells the developer before the real run. With no `origin` remote, or `origin` out of reach, the check passes.
- `featureBranch` is accepted in `config.local.json` as well, like every key; the README says to set it in `config.json`.
- `run` inside a watch, and `answer` (which calls `run` and `plan`), now resolve the feature from the project folder when the setting is on; making the watch keep its own feature is ticket 03, and `answer` is ticket 02. Without the setting nothing changes.
- Tried the real CLI on a throwaway repo: `tickets` on `main` and on a feature branch, `run other/01`, a feature branch `origin` lacks, and a clashing pattern.
