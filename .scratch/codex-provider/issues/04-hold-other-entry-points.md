# 04: Hold Codex for planning, merging, Answers and fixes

**What to build:** Use the hold from ticket 02 in `engine/src/plan.ts`, `engine/src/merge.ts`, `engine/src/answer.ts` and `engine/src/adapters/fix.ts` wherever they start Codex work. Work that hands off to the ordinary ticket pipeline uses ticket 03's hold; avoid claiming twice for one continuation. Keep the hold through any resumed agent session, retro or check fix-up that is part of the work. Preserve the existing behaviour that an Answer can be saved before a continuation is refused. This finishes the hold for stories 18–21 and 23.

The planner and merger start new work on the primary provider. Use the existing recorded provider on continuations and for fixes belonging to a Codex ticket. When work finds a live holder, refuse with the same project and ticket reason as the ordinary pipeline. Release on all exits, with stale takeover after crashes.

**Blocked by:** 03

**Status:** done

- [x] Planning and merging use Codex when it is primary, and continuing after a Question or starting a fix for a Codex ticket stays on Codex
- [x] Every command that would start a Codex agent honours the same hold, including a direct Answer or a continuation delegated to `run()`. A refusal leaves a saved Answer available for continuation
- [x] The hold lasts through all agent work in the operation and is released on success, failure, pause, stop and a Question
- [x] `engine/test/plan.test.ts`, `engine/test/merge.test.ts`, `engine/test/answer.test.ts` and `engine/test/fix.test.ts` exercise the real entry points with fake agents and a shared Isengard home

## Comments

- Provider choice needed no change: `plan.ts` and `merge.ts` already start new work on the primary provider and continue on the recorded one, and `fix.ts` already runs on the ticket's latest provider. The work is the hold.
- `holdCodexForWork` and `releaseIfThrows` (`engine/src/adapters/codex-hold.ts`) are shared by the four entry points. Each takes the hold before its quota check, as ticket 03's pipeline does, and releases it in a `finally` around all its agent work (planner, reviewer, merger, fixer, retros, the check's fix-up). A merge whose branch already has the base runs no agent, so it takes no hold and goes on while Codex is in use elsewhere.
- Double claiming is avoided by handing the hold over, like the project claim: `answer()` takes the hold before it records whether the resume starts, then passes it as `codexHold` to `run()`, `plan()`, `merge()` or `fix()`, which then take none. It is released in `answer()`'s own `finally`. `run()` forwards it to a merger or fixer resume it delegates.
- When Codex is held elsewhere, a direct Answer is still committed and recorded with `resumed: false`, and the message reads "The answer is recorded but nothing was started: Codex is in use by `<project>` (ticket 03). The next `isengard run` or watch check will resume `<id>`." (or the `isengard plan`/`isengard merge` line for a spec). A later run continues from the saved answer.
- `plan`, `merge` and `fix` refuse with the hold's own reason, so it reads the same as the pipeline's.
- The tests stand in for "another project" by taking the hold in the test process with another project's name in the shared scratch Isengard home (`engine/test/codex-hold-fixture.ts`). Two real concurrent runs are already covered in `codex-session-hold.test.ts`.
- After review: a merger or fixer resume that `run()` or a watch delegates takes the hold in `session.ts` before it counts as a start. While Codex is in use elsewhere, a named ticket is refused, and in a session or a watch it is skipped with the reason and leaves the daily cap alone. A spec's refused answer now says to continue "once Codex is free".
