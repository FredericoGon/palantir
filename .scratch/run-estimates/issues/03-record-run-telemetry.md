# 03: Preserve model, effort and streamed usage in Run records

**What to build:** In schema 12, add optional `RunRecord.effort` and `RunRecord.resolvedModel` in `engine/src/records.ts`. In `engine/src/session.ts`, including its use by the Planner, `engine/src/merge.ts` and `engine/src/adapters/fix-run.ts`, record the resolved effort actually passed to the Provider when set. Capture the exact model identifier from Provider init or result events when reported and different from or more specific than the configured `model`. Keep `model` for configured-model matching and omit `resolvedModel` when unavailable or identical.

Use `withRunTotals` in `engine/src/agents.ts` to preserve usage as assistant and result events stream. Read its accumulated tokens on failure or abort before falling back to `UNKNOWN_TOKENS` in the session, merger and fixer. Preserve normal-success accounting, existing report/retry accounting and the distinction between run and Retro tokens. Covers the Run record part of story 8.

**Blocked by:** 02

**Status:** done

- [x] New Run records preserve configured effort, a distinct exact reported model, and usage emitted before failure or abort. Missing metadata stays optional, and a failure before any usage still has unknown tokens.
- [x] Streaming usage and result totals agree with each supported Provider’s event semantics, with no double counting or usage carried over into the next role.
- [x] Engine tests through the session, merge and fix entry points use fake agents emitting representative stream events, checking metadata and usage on success and a streamed-then-failed run on each path. Cover unreported metadata and no-usage fallback.

## Comments

Ticket 02 set the record schema to 12. Record effort for Providers that receive it. Claude Code's result totals take precedence over streamed assistant usage, which is counted once per message ID. Codex uses its existing per-turn usage adjustment, and Antigravity emits current-turn totals as steps arrive. Verified the resumed-turn accounting against the captured Codex and Antigravity streams.

Pi and OpenCode accumulate usage for each assistant call or step. Cursor records usage from its terminal result when present. A resumed Antigravity turn without step usage leaves tokens unknown because the result covers the conversation. A failed Retro keeps the usage it streamed in its own record.
