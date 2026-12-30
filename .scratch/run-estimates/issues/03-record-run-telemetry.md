# 03: Preserve model, effort and streamed usage in Run records

**What to build:** In schema 12, add optional `RunRecord.effort` and `RunRecord.resolvedModel` in `engine/src/records.ts`. In `engine/src/session.ts`, including its use by the Planner, `engine/src/merge.ts` and `engine/src/adapters/fix-run.ts`, record the resolved effort actually passed to the Provider when set. Capture the exact model identifier from Provider init or result events when reported and different from or more specific than the configured `model`. Keep `model` for configured-model matching and omit `resolvedModel` when unavailable or identical.

Use `withRunTotals` in `engine/src/agents.ts` to preserve usage as assistant and result events stream. Read its accumulated tokens on failure or abort before falling back to `UNKNOWN_TOKENS` in the session, merger and fixer. Preserve normal-success accounting, existing report/retry accounting and the distinction between run and Retro tokens. Covers the Run record part of story 8.

**Blocked by:** 02

**Status:** ready-for-agent

- [ ] New Run records preserve configured effort, a distinct exact reported model, and usage emitted before failure or abort. Missing metadata stays optional, and a failure before any usage still has unknown tokens.
- [ ] Streaming usage and result totals agree with each supported Provider’s event semantics, with no double counting or usage carried over into the next role.
- [ ] Engine tests through the session, merge and fix entry points use fake agents emitting representative stream events, checking metadata and usage on success and a streamed-then-failed run on each path. Cover unreported metadata and no-usage fallback.
