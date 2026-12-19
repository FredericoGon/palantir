# 02: Run the check and its fix-up for one role's commits

**What to build:** the project's check (ADR 0016) and its single check fix-up live inside the ticket pipeline in `engine/src/session.ts` today. Make them callable for one role's commits outside the pipeline, so that `fix()` (ticket 04) and the pipeline share them. See the spec's "The run" ("The check and fix-up steps now live in the ticket pipeline…"). The pipeline's behaviour doesn't change.

What a caller needs from it:

- run the check in the sandbox that the role ran in, on the branch as the role left it;
- when the check fails, run the one check fix-up by that role, resuming its agent session, with the existing fix-up prompt (`buildCheckFixUpPrompt`), then the check again;
- get back the `CheckRecord` (attempts with their command output, as `buildCheckRecord` makes today), whether it finally passed, the fix-up's run record fields, and its commits;
- the fix-up's run is recorded as today (`checkFixUp: true` on its run record).

Pausing before the fix-up on low quota (the `checkFixUp` pause) stays the pipeline's own: a caller outside the pipeline must be able to ask for no pause, because the fixer has no paused state (spec, "Endings": **Limits**).

**Blocked by:** None (can start immediately)

**Status:** done

- [x] The check and its single fix-up can be run for one role's commits by code outside the ticket pipeline, and the pipeline uses that same code
- [x] A caller outside the pipeline can run it without the low-quota pause before the fix-up
- [x] The pipeline's check behaviour, records and pull request (draft on `check-failed`) are unchanged
- [x] `npm run check` passes in `engine/`, with no new baseline entries in `engine/eslint-suppressions.json` or `engine/.numenor-baseline/types.json`
- [x] Every existing test in `engine/test/check.test.ts`, `engine/test/check-fixup.test.ts`, `engine/test/run-check.test.ts`, `engine/test/pause.test.ts` and `engine/test/run.test.ts` passes unchanged

## Comments

- `runTicket` in `session.ts` sits deep in baselined `max-depth` and `complexity` entries (see `docs/agents/lessons.md`): put the extracted steps in small top-level functions, or in a module under `engine/src/adapters/`, rather than adding blocks inside the role loop.
- Kept as its own ticket, separate from the fixer, so that the refactor can be reviewed against unchanged tests before anything new uses it.
- Decision: the role run itself stays inside `runTicket`'s step loop (moving it into a function would add baselined `max-lines-per-function`/`complexity` violations). The shared code is `engine/src/adapters/check-fixup.ts`: `runProjectCheck` and `checkFixUpPrompt` are what the pipeline calls; `runCheckWithFixUp` composes the same two for a caller outside the pipeline (check, then one fix-up through its `runFixUp` callback, then the check again). Its `pauseBeforeFixUp` hook is optional: left out, there is no low-quota pause.
