# 04: Give the last ticket role up to two analysis fix-ups

**What to build:** Extend `runTicket` in `engine/src/session.ts` to schedule an analysis fix-up on refusal. Resume the last pipeline role's agent session in its existing token-free sandbox with redacted findings. In `engine/src/roles.ts`, add the prompt next to `buildCheckFixUpPrompt`. It asks the agent to fix the cause without silencing findings, excluding files or lowering thresholds, to test behavior instead of merely executing lines, to leave ticket status alone, and to ask a Question for decisions that need a human.

After an analysis fix-up leaves commits, run the check again if configured and then analyze the new commit when the check passes. Without new commits, keep the same refusal and use the remaining budget without rerunning analysis on that commit. The two analysis fix-ups are separate from the check's initial fix-up. If the check fails after the first analysis fix-up, spend the second on that failure and recheck before analyzing. If the check fails after the second, end as an ordinary failed check. When analysis still refuses, open a draft and end `check-failed`; a pass after a fix-up records `fixed` and says it passed after a fix-up. `not-analyzed` follows the existing publication route. Keep the final attempted commit and the redacted attempt history under `analysis`.

Use the check fix-up's quota behavior to pause before an analysis fix-up or when a provider limit stops it during the run. In `records.ts`, mark each role run of an analysis fix-up `analysisFixUp: true`, and persist the count used with pauses and Questions. Follow the resume wiring in `tickets.ts` and `answer.ts` so continuing a pause runs the check and analysis first, and answering a Question resumes the asking role. Both preserve the used budget and provider. Use the existing Question lifecycle with no publication while waiting. Covers stories 7–9, 15 and 17.

**Blocked by:** 03

**Status:** done

- [x] An immediate refusal starts the last role's analysis fix-up with only redacted findings and the specified instructions. The check's original fix-up does not consume the analysis budget. A no-commit fix-up consumes one role run and starts no analysis command.
- [x] A pass after either permitted fix-up records `fixed` and reports the analyzed commit. If the change is still refused after the two fix-ups, the draft ends `check-failed`. If a post-fix-up check fails, the documented second-attempt ordering and ordinary check-failed fallback apply.
- [x] Low quota and a limit during the role preserve the branch and resume position. The pause and Question records preserve the used count so a continuation or answer cannot restart it at zero. After an answer and a passing analysis, the ticket still takes its original `done` or `ready-for-human` publication route.
- [x] Use the fake agents in the existing session/check tests and the local analysis script. Test passes after one and two fix-ups, refusal after two, a fix-up without commits, check failure after each attempt, quota pause before the second fix-up, a limit during a fix-up and a Question before the second fix-up. Assert the order of role, check, analysis and publication calls and the persisted budget across new invocations.

## Comments

Use the existing session and record seams rather than expanding the baselined role loop with a second implementation. A no-commit fix-up uses one role run but creates no new analysis attempt.

`answer` sets the status to `ready-for-agent` before resuming the asking role. Carry the pre-Question publication status across the resume so an analysis fix-up can leave the status alone as instructed and the ticket can still reach its original publication route when a Question is resolved.

An analysis fix-up uses its allowance when the role starts. A quota pause before the role starts preserves that allowance. The answer commit restores the pre-Question publication status, and the asking role continues the same fix-up with the answer.
