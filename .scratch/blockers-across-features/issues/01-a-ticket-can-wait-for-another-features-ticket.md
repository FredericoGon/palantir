# 01: A ticket can wait for a ticket of another feature

**What to build:** a `Blocked by:` line can name a ticket of another feature as `<feature>/<NN>`, next to the plain numbers it takes today. It comes from idea #24. For example, a ticket of `search` can say `**Blocked by:** 01, csv-export/03`.

Today the line is read as plain numbers only, so `csv-export/03` is taken as ticket 03 of the ticket's own feature. A session could then start the ticket too early, or hold it back for the wrong reason.

**Rules:**

- A plain number still means a ticket of the same feature. `<feature>/<NN>` means that ticket of that feature, where `<feature>` is its folder name. Naming the ticket's own feature that way is the same as the plain number.
- Digits in a feature's name are part of the name: `csv-2/03` is one blocker, not three numbers. `csv-export/3` is the same as `csv-export/03`.
- `None`, an empty line and all the lines in use today read exactly as before.
- A blocker of another feature is done by the same rule as any other: its status is `done` on the base, which is the feature branch when `featureBranch` is set, and `origin/<base>` for a watch.
- A blocker that can't be found keeps the ticket from being ready, with a warning that names it in full: `blocker csv-export/03 not found, treating ticket as not ready`.
- With `featureBranch` set, Isengard lists only the tickets of the current feature. A blocker of another feature must still be found and its status read on the feature branch. The other feature's tickets must not become part of the list or run.
- The reason says "blocked by 01" for the same feature, as today, and "blocked by csv-export/03" for another one. With both, it lists both.

**Where:** `parseBlockedBy`, `listTickets`, `findReadyTickets`, `ticketsOnBranch` and `planPullRequestBody` in `engine/src/tickets.ts`, and `blockedBy` in `engine/src/overview.ts`, which today puts the ticket's own feature in front of every number. In `isengard tickets --json`, `blockedBy` keeps its format, a list of full ids, so the schema version doesn't change for this ticket.

**Unchanged:** the planner still names only tickets of the same feature, and the reviewer still checks that, so the role files don't change. A cycle of blockers keeps its tickets blocked, as today.

**Docs:** add the format to the "Tickets" section of `engine/README.md` and to the conventions in `docs/agents/issue-tracker.md`.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] A test covers that a ticket waits for another feature's ticket and becomes ready once that one is `done` on the base. It fails on the old code
- [x] Tests cover a mixed line, a feature name with digits, a number without its leading zero, and the ticket's own feature written in full
- [x] A test covers that plain numbers and `None` read as before
- [x] A test covers a missing blocker of another feature: not ready, with the warning naming it in full
- [x] A test covers `featureBranch`: the blocker of another feature is found, and that feature's tickets are neither listed nor run
- [x] Tests cover the reason text, `blockedBy` in the JSON, and a plan's pull request text with a blocker of another feature
- [x] `engine/README.md` and `docs/agents/issue-tracker.md` describe the format
- [x] The project's checks pass

## Comments

Isengard reads cross-feature blockers directly from the selected base ref, so the ticket list stays scoped to the current feature when `featureBranch` is set. The built CLI reported the expected full ID and switched from blocked to ready after the blocker was committed as done in a throwaway Git repository.
