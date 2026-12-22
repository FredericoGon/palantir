# 04: Commits behind the base branch, and ready to finish

**What to build:** a developer sees how far the feature branch is behind the base branch, and is told when every ticket is done. See "`isengard tickets` and other messages" in `.scratch/feature-branches/spec.md`.

- **Text:** the first line of `isengard tickets` names the feature branch, the base branch and how many commits the feature branch is behind it. `tickets` still fetches nothing, so the number is as of the last fetch.
- **Fetching:** `run` and each check of the watch also fetch the base branch. A failure there only warns and never stops the run or the check.
- **Ready to finish:** true when every ticket of the feature on `origin/<feature branch>` is `done` or `wontfix`, with at least one `done`. Put this in one place, because ticket 05 uses it too.
- **Messages:** `tickets` then says to run `isengard finish`. So do `run` when it finds nothing to do, and `merge` after merging the last ticket.
- **JSON:** `TICKETS_SCHEMA_VERSION` becomes 8, with a new `featureBranch` field: `null` without the setting, otherwise `{ "feature", "into", "behind", "readyToFinish" }`. `into` is the base branch; `behind` is `null` when it can't be worked out. `base` holds the feature branch.
- **Docs:** the JSON and the messages in `engine/README.md`; `docs/agents/triage-labels.md` says `wontfix` doesn't hold back the final pull request.

Covers stories 9 and 10.

**Blocked by:** 02

**Status:** ready-for-agent

- [ ] `tickets` shows the number of commits behind, in text and JSON, and copes with a base branch that was never fetched
- [ ] After `run` or a check of the watch, the number counts new commits on the base branch
- [ ] A failed fetch of the base branch only warns
- [ ] With all tickets `done` or `wontfix` on `origin/<feature branch>`, `tickets`, `run` and `merge` of the last ticket say to run `isengard finish`
- [ ] They don't say it with an open ticket, with only `wontfix` tickets, or with a ticket that is `done` only locally
- [ ] Without `featureBranch`, the JSON has `featureBranch: null` and the text output is unchanged
- [ ] Palantír's own tests pass with schema version 8
- [ ] The docs are updated; `npm run check` in `engine/` passes

## Comments

- Read the entry on `TICKETS_SCHEMA_VERSION` in `docs/agents/lessons.md` first: many tests hard-code the number.
- `isengard finish` arrives with ticket 05. Nothing is released before ticket 08, so naming it here is fine.
