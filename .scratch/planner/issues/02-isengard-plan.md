# 02: `isengard plan <feature>` turns a spec into a tickets pull request

**What to build:** The new command `isengard plan <feature>` runs one planning session: the pipeline `["planner", "reviewer"]` on the branch `sandcastle/<feature>/plan`, in a Sandcastle worktree like a ticket's, with live status, run records under the ticket id `<feature>/plan` (with `roleHash`, schema version 6), retros, and a ticket record. When the pipeline ends with commits and no open Question, it opens a pull request titled `<feature>: tickets` whose body lists the tickets and their blockers. It refuses, with the reason, when the spec's status isn't `ready-for-planner`, the feature already has an `issues/` folder, the plan branch exists, or a session is running in the project (spec, "`isengard plan <feature>`", "Records", "The pull request"). `isengard run` and `isengard watch` never pick up specs. `isengard stop` (and `--now`) ends a plan session, and `isengard retry <feature>/plan` clears a failed or stopped one. A Question on the spec is not handled here: if the planner asks one, the session ends like a ticket whose agent asked, and ticket 03 adds answering it.

**Blocked by:** 01

**Status:** done

- [x] A plan session with a fake planner that writes tickets ends in a pull request `<feature>: tickets` from `sandcastle/<feature>/plan`
- [x] Run records for the planner and the reviewer use `<feature>/plan`, with their role hashes
- [x] Each refusal in user story 6 gives its reason and starts nothing
- [x] `isengard run` and the watch leave a `ready-for-planner` spec alone
- [x] `isengard stop` ends a plan session, and `isengard retry <feature>/plan` clears it
- [x] The CLI usage and the engine README describe `isengard plan`, the spec statuses and the plan branch
- [x] Covered by tests through `run`-style session entry points with fake agents and a local bare remote

## Comments

- The plan reuses `runTicket` with a stand-in ticket (`planTicket` in `tickets.ts`: id `<feature>/plan`, path the spec's, `plan: true`), so records, retros, live status and Questions come from the same code. `buildPrompt` gives a plan its own context block. `loadConfig` takes an optional pipeline so the planner's settings (Opus, medium, project `agents` override) are merged.
- A plan is opened as a pull request whenever it ends with commits and no open Question, as the spec says; the spec's `planned` status is not checked here (the reviewer checks the plan).
- A plan is one unit of work, so the first SIGINT (and plain `isengard stop`) ends it at once instead of "after the current ticket". Added `ownInterrupts` in `session.ts`, now shared with `run`.
- The ticket record's `startedBy` has a new value, `plan`; the README says so. Record schema stays 6.
- `isengard retry <feature>/plan` only records a retry, as for a ticket. A stopped plan that had committed keeps its branch, and `isengard plan` then refuses until the branch is deleted; the refusal says so.
- Answering a spec's Question (`isengard answer <feature>`) is ticket 03; the answer prompt for a plan is not written here.
- No real Sandcastle/Claude planner output was available here; tests use fake agents with a local bare remote. A human should check one real `isengard plan` run (the release ticket covers this).
