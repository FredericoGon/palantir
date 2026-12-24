# 04: Hold Codex for planning, merging, Answers and fixes

**What to build:** Use the hold from ticket 02 in `engine/src/plan.ts`, `engine/src/merge.ts`, `engine/src/answer.ts` and `engine/src/adapters/fix.ts` wherever they start Codex work. Work that hands off to the ordinary ticket pipeline uses ticket 03's hold; avoid claiming twice for one continuation. Keep the hold through any resumed agent session, retro or check fix-up that is part of the work. Preserve the existing behaviour that an Answer can be saved before a continuation is refused. This finishes the hold for stories 18–21 and 23.

The planner and merger start new work on the primary provider. Use the existing recorded provider on continuations and for fixes belonging to a Codex ticket. When work finds a live holder, refuse with the same project and ticket reason as the ordinary pipeline. Release on all exits, with stale takeover after crashes.

**Blocked by:** 03

**Status:** ready-for-agent

- [ ] Planning and merging use Codex when it is primary, and continuing after a Question or starting a fix for a Codex ticket stays on Codex
- [ ] Every command that would start a Codex agent honours the same hold, including a direct Answer or a continuation delegated to `run()`. A refusal leaves a saved Answer available for continuation
- [ ] The hold lasts through all agent work in the operation and is released on success, failure, pause, stop and a Question
- [ ] `engine/test/plan.test.ts`, `engine/test/merge.test.ts`, `engine/test/answer.test.ts` and `engine/test/fix.test.ts` exercise the real entry points with fake agents and a shared Isengard home
