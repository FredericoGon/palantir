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

**Status:** ready-for-agent

- [ ] Without `featureBranch`, the existing tests pass unchanged
- [ ] Each kind of bad pattern is refused with a configuration error that names the key; `feature/{feature}` with the default `branchPattern` is accepted
- [ ] On a feature branch, `tickets` lists only that feature, and `run` runs only its tickets, with a ticket of another feature also ready there
- [ ] Ticket and plan branches are cut from the feature branch, and their pull requests go to it
- [ ] A ticket blocked by another becomes ready once its blocker is merged into the feature branch
- [ ] Not on a feature branch, branch missing, branch not checked out here, and branch checked out in another worktree each give the right command or path
- [ ] The command that creates a branch uses `--no-track`
- [ ] `run other/01` and `plan other` are refused and name the branch to check out
- [ ] `run` and `plan` refuse a feature branch that `origin` lacks, before an agent starts; with `origin` out of reach they behave as today
- [ ] No refusal leaves a claim or a record; the message of `tickets` fits in 300 characters
- [ ] Tests go through the commands, with the pattern checks also tested directly; `npm run check` in `engine/` passes

## Comments

- Read `docs/agents/lessons.md` first, especially where new modules go and the limits on `runTicket`; nothing is added inside `runTicket`.
