# 04: `isengard tickets` lists specs waiting to be planned

**What to build:** Each feature in `isengard tickets --json` gains `specStatus` (the spec's status line, or `null` with no spec) and `plan`: `ready`, `waiting-for-answer`, `answered`, `awaiting-review` (plan branch with commits and no open Question), `planned`, or `null` when the spec isn't waiting to be planned. The JSON's `schemaVersion` goes to 2. The text output lists specs waiting to be planned in their own group at the top (spec, "`isengard tickets`"). It works out the plan state from the same checkout and base the rest of the overview uses, so it's right while a watch runs.

**Blocked by:** 03

**Status:** done

- [x] Each `plan` state is reported for a feature in that state
- [x] `schemaVersion` is 2, and features without a spec still list their tickets as before
- [x] The text output shows specs waiting to be planned at the top
- [x] The engine README describes the version 2 JSON
- [x] Covered by tests (prior art: `tickets.test.ts`)

## Comments

- `plan` is `planned` when the spec's status is `planned`; otherwise a plan branch (local or `origin/`) decides: open Question -> `waiting-for-answer`, answered -> `answered`, commits ahead of the base -> `awaiting-review`, an empty branch -> `null`. No branch: `ready` when `ready-for-planner` with no `issues/`.
- `specStatus` is `""` for a spec with no Status line, `null` with no spec. Features with a spec are always listed.
- "Awaiting review" follows the ticket (commits, no open Question), not an actual pull request lookup, since `tickets` fetches nothing.
- No real `isengard tickets --json` output from a plan was available beyond the tests' local repos; Palantír fixtures (a later ticket) should be copied from the built engine.
