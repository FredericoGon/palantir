# 05: Palantír shows specs waiting to be planned, with a Plan button

**What to build:** Palantír reads `isengard tickets --json` version 2 (and still reads version 1) and shows a feature waiting to be planned with its plan state and, when it's `ready`, a Plan button. The button posts the new action `plan` to `POST /action` with the feature, which runs the project's installed Isengard with `plan <feature>`, detached like `run-ticket`, after the same confirmation as the other actions. The action needs Isengard 0.8.0 and refuses a feature that isn't ready to plan. Plan runs (`<feature>/plan`) show under their feature, labelled "plan", with the planner's character, in Council and Realms (spec, "Palantír").

Before an agent runs it, a human copies real `isengard tickets --json` output and a real plan session's records and logs from the engine built from `main` after 04 into `test/fixtures/planner/`, with the home folder replaced by `/home/dev`.

**Blocked by:** 04

**Status:** done

- [x] `/tickets` returns version 2 features with their plan state, and version 1 still reads
- [x] `POST /action` with `plan` runs `plan <feature>`, and refuses a feature not ready to plan or an Isengard older than 0.8.0
- [x] `/state` shows plan runs under their feature
- [x] Checked by eye on `PORT=4399`: the Plan button, the plan state and plan runs in Council and Realms
- [x] Covered by tests built on the real fixtures (prior art: `test/tickets.test.mjs`, `test/action.test.mjs`, `test/state.test.mjs`)

## Comments

- Fixtures are the real ones in `test/fixtures/planner/` (`tickets.json` version 2 and the plan session's records and logs); the tests read them unchanged. The eye check on `PORT=4399` is left to a human: I had no browser here, only a syntax check of the page script. Check the Plan button on a `ready` feature (the demo has `demo-next`), the plan state chip, and plan runs ("plan" chip on the run, Gandalf's sprite) in Council and Realms (`?demo=1` shows fakes of each).
- `/tickets` features now carry `specStatus`, `plan` and `planRun` (the `<feature>/plan` record, with its runs, Question and pull request); `<feature>/plan` is never listed among the feature's tickets. Version 1 lists give `null` for the first two. The response has `listVersion` (the `schemaVersion` Isengard printed).
- `POST /action` `plan` takes `feature`, asks the project's Isengard for `tickets --json` and refuses (409, with the reason) unless that feature's `plan` is `ready`; Isengard still refuses on its own if a race slips through.
- `/state` marks `<feature>/plan` tickets with `plan: true` and runs read from plan logs with `plan: true` and `ticket`.
- Tests: `test/tickets.test.mjs`, `test/action.test.mjs`, and a new `test/plan-state.test.mjs`.
- Checked by eye on `PORT=4399` against a throwaway project with real plan sessions (the fixtures' project) and Isengard 0.8.0 from `main`: Council shows the plan states (waiting for answer, ready to plan with its Plan button, awaiting review, planned), plan runs with the "plan" chip and Gandalf, and a spec's Question. Clicking Plan on a `ready` spec started a real `isengard plan` session, shown running at once. Realms tooltips read "Gandalf · plan · planner:plan · ...".
- Seen in passing, not from this ticket: while any run is live (ticket or plan), its card shows "agent" until the run's record is written, since Sandcastle's logs name no role.
