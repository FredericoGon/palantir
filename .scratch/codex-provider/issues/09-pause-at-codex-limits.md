# 09: Pause and continue work at Codex limits

**What to build:** Feed the live or saved Codex figures into the existing per-run check through `engine/src/adapters/quota-check.ts` and `engine/src/core/quota.ts` (ADR 0014). Check against the project's minimum before every role. When work has already finished a role, keep the branch paused and continue the same role on Codex after reset. A first role below minimum is skipped. Unknown is enough, and the existing `--ignore-quota` and disabled-check behaviour still apply. In `engine/src/core/failure.ts` and the existing failure path in `engine/src/adapters/run-failure.ts`, recognise Codex hitting a limit only if the trial supplied a real reached-limit stream. Record the limit and reset time when known and reuse the existing pause and watch retry behaviour. If no such fixture exists, document that scope of the ticket and preserve Codex's own failure message. Covers story 25.

**Blocked by:** 07, 08

**Status:** ready-for-agent

- [ ] The same Codex quota check skips before the first role, pauses between roles and allows a continuation on Codex when quota permits. Unknown quota and the existing overrides allow the run
- [ ] With a real reached-limit fixture, the recorded failure names the reached limit and includes its reset time when known. Without that fixture the ticket records the gap and the ordinary failure retains the provider message
- [ ] Test the quota gate and continuation through `run()` with a fake agent and `engine/test/quota-check.test.ts`. Feed real stream output into failure classification tests for the reached-limit case only if captured
