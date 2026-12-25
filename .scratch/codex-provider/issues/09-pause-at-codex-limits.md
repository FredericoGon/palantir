# 09: Pause and continue work at Codex limits

**What to build:** Feed the live or saved Codex figures into the existing per-run check through `engine/src/adapters/quota-check.ts` and `engine/src/core/quota.ts` (ADR 0014). Check against the project's minimum before every role. When work has already finished a role, keep the branch paused and continue the same role on Codex after reset. A first role below minimum is skipped. Unknown is enough, and the existing `--ignore-quota` and disabled-check behaviour still apply. Ticket 01's trial did not reach a limit, so there is no real output for one. Don't guess its form in `engine/src/core/failure.ts` or `engine/src/adapters/run-failure.ts`: such a run fails with Codex's own message. Covers story 25.

**Blocked by:** 07, 08

**Status:** done

- [x] The same Codex quota check skips before the first role, pauses between roles and allows a continuation on Codex when quota permits. Unknown quota and the existing overrides allow the run
- [x] A failed Codex run keeps Codex's own message, and the ticket records under `## Comments` that a reached limit isn't recognised yet
- [x] Test the quota gate and continuation through `run()` with a fake agent and `engine/test/quota-check.test.ts`.

## Comments

Ticket 08 already routed Codex quota readings through the shared per-role check. The new `run()` tests replay the trial's captured app-server reply to verify the skip, pause and continuation on Codex. The existing session test verifies the saved figures from the trial's captured session.

The trial did not reach a limit, so Isengard does not yet recognise a reached limit from Codex. It keeps Codex's message in the failure record. The regression test uses known Antigravity wording to check that it cannot turn a Codex failure into a pause.
