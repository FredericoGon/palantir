# 09: Pause and continue work at Codex limits

**What to build:** Feed the live or saved Codex figures into the existing per-run check through `engine/src/adapters/quota-check.ts` and `engine/src/core/quota.ts` (ADR 0014). Check against the project's minimum before every role. When work has already finished a role, keep the branch paused and continue the same role on Codex after reset. A first role below minimum is skipped. Unknown is enough, and the existing `--ignore-quota` and disabled-check behaviour still apply. Ticket 01's trial did not reach a limit, so there is no real output for one. Don't guess its form in `engine/src/core/failure.ts` or `engine/src/adapters/run-failure.ts`: such a run fails with Codex's own message. Covers story 25.

**Blocked by:** 07, 08

**Status:** ready-for-agent

- [ ] The same Codex quota check skips before the first role, pauses between roles and allows a continuation on Codex when quota permits. Unknown quota and the existing overrides allow the run
- [ ] A failed Codex run keeps Codex's own message, and the ticket records under `## Comments` that a reached limit isn't recognised yet
- [ ] Test the quota gate and continuation through `run()` with a fake agent and `engine/test/quota-check.test.ts`.
