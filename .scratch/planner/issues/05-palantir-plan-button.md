# 05: Palantír shows specs waiting to be planned, with a Plan button

**What to build:** Palantír reads `isengard tickets --json` version 2 (and still reads version 1) and shows a feature waiting to be planned with its plan state and, when it's `ready`, a Plan button. The button posts the new action `plan` to `POST /action` with the feature, which runs the project's installed Isengard with `plan <feature>`, detached like `run-ticket`, after the same confirmation as the other actions. The action needs Isengard 0.8.0 and refuses a feature that isn't ready to plan. Plan runs (`<feature>/plan`) show under their feature, labelled "plan", with the planner's character, in Council and Realms (spec, "Palantír").

Before an agent runs it, a human copies real `isengard tickets --json` output and a real plan session's records and logs from the engine built from `main` after 04 into `test/fixtures/planner/`, with the home folder replaced by `/home/dev`.

**Blocked by:** 04

**Status:** ready-for-agent

- [ ] `/tickets` returns version 2 features with their plan state, and version 1 still reads
- [ ] `POST /action` with `plan` runs `plan <feature>`, and refuses a feature not ready to plan or an Isengard older than 0.8.0
- [ ] `/state` shows plan runs under their feature
- [ ] Checked by eye on `PORT=4399`: the Plan button, the plan state and plan runs in Council and Realms
- [ ] Covered by tests built on the real fixtures (prior art: `test/tickets.test.mjs`, `test/action.test.mjs`, `test/state.test.mjs`)
