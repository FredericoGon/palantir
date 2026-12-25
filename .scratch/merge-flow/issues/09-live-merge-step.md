# 09: Show which step a merge is at in the live status

**What to build:** the live status (`.isengard/status.json`, written by `StatusWriter` in `engine/src/status.ts`) gains an optional `mergeStep` on the ticket at work, which `merge()` keeps up to date. See the spec's "Live status and Palantír".

- `mergeStep` is one of `updating` (the Git update), `checking` (the check on the ticket branch, first or again), `checking-base` (the check on the base alone), `resolving` (the merger, its one more try and its retro) or `waiting-for-github` (the wait of ticket 06). It is absent outside a merge and when a merge is at none of these steps.
- Put it on `current`, next to `check`, through a new `StatusWriter` method, and clear it when the ticket finishes. `STATUS_SCHEMA_VERSION` stays 2.
- The live status shows a merge's pipeline role as today. When no agent runs, the role shown must not be `merger`: `merge()` today picks `merger` or `merge` before it starts, and the merger may now start later (tickets 03 and 04), so update the pipeline when it does.
- The live status never carries check output, as today (`LiveCheckStatus` holds only failed command names).

Covers story 18 (the engine's part).

**Blocked by:** 04, 06

**Status:** done

- [x] Each of the five steps is written to `status.json` while the merge is at it
- [x] A merge with no agent never shows the `merger` role in the pipeline; one where the merger starts after a failed check does
- [x] `mergeStep` is gone once the merge ends, and `schemaVersion` is still 2
- [x] Tests go through `merge()` in `engine/test/merge.test.ts`, reading `status.json` at each step from the fake sandbox, fake agent and fake publisher, and `npm run check` passes in `engine/`

## Comments

- Decision: the spec says only that "the live status gains an optional `mergeStep`"; it goes on `current` since it describes the ticket at work, as `check` does.
- Decision: when a merge that started without an agent (`pipeline: [{ role: "merge", state: "working" }]`) later starts the merger, `StatusWriter.switchRole("merger", "working")` replaces the single-role pipeline with `merger` (matching a conflict merge) only after the merger's preflight checks pass, so a merge whose agent could not start never shows `merger` in the pipeline.
- Decision: `updating` covers both Git's update on a behind plan (`updateWithGit`) and the Git commit/push steps of a checked no-agent update (`makeMergeCommit` and `pushChecked` when `!record.agent`), and leaves `current.role` at the merge's role (restoring it from `"check"` once a check ends).
