# 04: `isengard tickets` lists specs waiting to be planned

**What to build:** Each feature in `isengard tickets --json` gains `specStatus` (the spec's status line, or `null` with no spec) and `plan`: `ready`, `waiting-for-answer`, `answered`, `awaiting-review` (plan branch with commits and no open Question), `planned`, or `null` when the spec isn't waiting to be planned. The JSON's `schemaVersion` goes to 2. The text output lists specs waiting to be planned in their own group at the top (spec, "`isengard tickets`"). It works out the plan state from the same checkout and base the rest of the overview uses, so it's right while a watch runs.

**Blocked by:** 03

**Status:** ready-for-agent

- [ ] Each `plan` state is reported for a feature in that state
- [ ] `schemaVersion` is 2, and features without a spec still list their tickets as before
- [ ] The text output shows specs waiting to be planned at the top
- [ ] The engine README describes the version 2 JSON
- [ ] Covered by tests (prior art: `tickets.test.ts`)
