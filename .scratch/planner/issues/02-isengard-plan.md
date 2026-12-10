# 02: `isengard plan <feature>` turns a spec into a tickets pull request

**What to build:** The new command `isengard plan <feature>` runs one planning session: the pipeline `["planner", "reviewer"]` on the branch `sandcastle/<feature>/plan`, in a Sandcastle worktree like a ticket's, with live status, run records under the ticket id `<feature>/plan` (with `roleHash`, schema version 6), retros, and a ticket record. When the pipeline ends with commits and no open Question, it opens a pull request titled `<feature>: tickets` whose body lists the tickets and their blockers. It refuses, with the reason, when the spec's status isn't `ready-for-planner`, the feature already has an `issues/` folder, the plan branch exists, or a session is running in the project (spec, "`isengard plan <feature>`", "Records", "The pull request"). `isengard run` and `isengard watch` never pick up specs. `isengard stop` (and `--now`) ends a plan session, and `isengard retry <feature>/plan` clears a failed or stopped one. A Question on the spec is not handled here: if the planner asks one, the session ends like a ticket whose agent asked, and ticket 03 adds answering it.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] A plan session with a fake planner that writes tickets ends in a pull request `<feature>: tickets` from `sandcastle/<feature>/plan`
- [ ] Run records for the planner and the reviewer use `<feature>/plan`, with their role hashes
- [ ] Each refusal in user story 6 gives its reason and starts nothing
- [ ] `isengard run` and the watch leave a `ready-for-planner` spec alone
- [ ] `isengard stop` ends a plan session, and `isengard retry <feature>/plan` clears it
- [ ] The CLI usage and the engine README describe `isengard plan`, the spec statuses and the plan branch
- [ ] Covered by tests through `run`-style session entry points with fake agents and a local bare remote
