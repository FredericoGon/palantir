# 04: Run the check after the merger resolves a conflict, with one more try

**What to build:** for a ticket in a project with `check` set, the check runs after the merger resolves a conflict. When it fails and the base passes, the same merger session gets one more try, and the check runs again. See the spec's "The flow" (the "Behind, conflict" row), "A failed check" and "After the merger".

- After the merger resolves a conflict and commits, Isengard runs the check (ticket 02's check) on the result.
- If it passes: Isengard pushes, comments and ends `look-again` as today (a resolved conflict always holds code the developer hasn't seen), or merges when the result is exactly Git's merge (`isPlainMerge`).
- If it fails: Isengard runs the base check (ticket 03's), unless this base commit was already tested in this merge. If any failed command also fails on the base, the merge ends `not-merged`, saying the base is broken; the merger gets no second try.
- If the base passes, the merger gets one more try: the same agent session is resumed with the failed commands and the end of their output, as the check fix-up does for a ticket (`engine/src/adapters/check-fixup.ts`, and `runAfterAnswer` in `engine/src/adapters/pull-request-branch.ts` for the resume-or-fresh pattern). If the session can't be resumed, it starts fresh and says why (`start: "fresh"` with `startReason`).
- The one more try has its own run record, with `checkFixUp: true`, and its own retro. The first run's retro runs as today.
- What the merger needs for the second try (provider, quota, glossary, Docker, Codex hold) is checked just before it, as in ticket 03; if it can't start, the merge ends `not-merged` with the reason and any reset time.
- The check then runs once more. If it still fails, the merge ends `not-merged`, nothing is pushed and the local branch goes back where it was.
- A plan that conflicts gets no check, as in ticket 01.

Keep the new steps out of `merge.ts` where they need no input or output, and within `merge.ts`'s lint baseline (see `docs/agents/lessons.md` on baselines and `numenor baseline --shrink`).

Covers stories 9, 10 and 11, and 15 for a conflict.

**Blocked by:** 03

**Status:** done

- [x] A conflict resolved with a passing check ends `look-again`, pushed and commented
- [x] A conflict resolved with a failing check, fixed on the second try, ends `look-again`; the second run's record has `checkFixUp: true`, `start: "resumed"` and its own retro
- [x] When the session can't be resumed, the second try starts fresh and the run record says why
- [x] Failing twice ends `not-merged`: nothing pushed, the local branch restored, `merge.check` with both attempts' failed commands, and no output in `reason`
- [x] A broken base after a resolved conflict ends `not-merged`, saying so, with no second try
- [x] The base is tested at most once for one base commit in one merge
- [x] Tests go through `merge()` in `engine/test/merge.test.ts`, and `npm run check` passes in `engine/`

## Comments

The conflict path shares the sandboxed check and the per-merge base checker with the clean Git update path. Isengard releases its Codex hold after the first merger's retro and checks prerequisites again before the check fix-up. A merger sandbox close failure stops the merge. A stop during base-check cleanup ends the merge as stopped.

The engine check passed all 11 steps. The engine suite passed 1,299 tests with one skipped, and all 239 root tests passed.
