# 01: `isengard tickets` shows what waits for the developer, and what it holds up

**What to build:** a group called "Waiting for you" at the top of `isengard tickets`. It lists the tickets that only the developer can move forward, and which other tickets each one holds up. Before leaving agents to work alone, the developer can then see which few minutes of work would free the most tickets. It comes from idea #316: an unattended session had hours to spare but stopped early, because the next tickets were blocked by one that needed a human.

**Which tickets are listed.** A ticket is listed when its state is one of these:

- `waiting-for-answer`, `awaiting-review`, `check-failed` or `branch-kept`;
- `not-for-agent` with the status `ready-for-human` or `needs-triage`, but only when all its blockers are done on the base, by the same rule as for ready tickets. While a blocker isn't done or can't be found, the developer can't act on it yet, so it is left out.

No other ticket is listed: not `wontfix`, not an unknown or missing status, not `skipped`. Specs waiting to be planned keep their own group.

**What a ticket holds up.** Every unfinished ticket that has it as a blocker, directly or through a chain of other unfinished tickets. Unfinished means that the status is neither `done` nor `wontfix`. Each ticket counts once, and a cycle of blockers must not loop forever or make a ticket hold up itself. A ticket that is held up may have other blockers too, so the text says "holds up", never "frees".

**Text output.** The group comes right after the header, before "Specs waiting to be planned". The tickets that hold up the most come first; ties keep the order of the full list. For example:

```
Waiting for you
  csv-export/02  holds up 2 (csv-export/03, csv-export/04)  02: Check the export by eye - ready-for-human
  search/05  holds up none  05: Release - ready-for-human
```

The part after the title is the ticket's state, or its status when the state is `not-for-agent`. When nothing waits for the developer, the group is left out and the output is the same as today. The full list below it doesn't change.

**JSON output.** A new top-level field, `waitingForYou`: a list of `{ id, holdsUp }` in the same order, where `holdsUp` is a list of full ticket ids in the order of the full list. It is an empty list when nothing waits. `schemaVersion` becomes 9.

**Where:** `tickets` and `formatTickets` in `engine/src/overview.ts`. `blockedBy` in each entry already holds full ids (`<feature>/<NN>`), so follow those. Put the rule in a pure function in `engine/src/core/`, so that it can be tested without a git repo.

**Unchanged:** the states and their reasons, which tickets a session runs, and `isengard tickets` staying read-only with no network calls. Palantír doesn't show the group yet: it ignores the new field.

**Docs:** describe the group, the field and version 9 in the "Tickets" section of `engine/README.md`.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] A test covers a `ready-for-human` ticket that blocks a second ticket, which blocks a third: it holds up both
- [x] Tests cover that a ticket reached through two chains counts once, that `done` and `wontfix` tickets aren't counted, and that a cycle ends
- [x] Tests cover each listed state, and that `wontfix`, unknown-status and `skipped` tickets aren't listed
- [x] A test covers that a `ready-for-human` ticket with an unfinished or missing blocker isn't listed
- [x] A test covers the order, the text format, and the output without the group when nothing waits
- [x] A test covers `waitingForYou` in the JSON, including the empty list, and `schemaVersion` 9
- [x] `engine/README.md` describes the group, the field and the new version
- [x] The project's checks pass

## Comments

The overview uses the same base-ref blocker lookup as readiness, including the watch's local tracking ref. It passes the resulting eligibility information into the pure dependency traversal. The CLI JSON tests ran against a temporary Git repository. The engine check and root test suite both passed.
