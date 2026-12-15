# 01: A failed run records why

**What to build:** every failed run record says what kind of failure it was and gives the message, for tickets, plans and merges. See the spec's "Why a run failed". The ticket record of a failed ticket carries the same failure. When the failure is a limit, the run's retro is skipped with the reason `limit reached`.

Nothing else changes yet: a ticket whose reviewer fails still ends as it does today, and nothing is checked before a run. Those are tickets 02 and 03.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] A failed run record has the failure's kind and message, and for `limit-reached` also the limit's name and reset time when known
- [x] Each kind in the spec's table is recorded in the case it describes, including `did-not-start` when a `setup` command fails
- [x] The real Antigravity messages in the spec's "What was checked" give `limit-reached`, with the duration turned into a reset time counted from when the run ended
- [x] A Claude Code run whose last limit event says it was refused gives `limit-reached`. The test builds that event in the shape of the captured one and says it isn't real output
- [x] An agent that writes about a usage limit and then fails for another reason gives `other`
- [x] Without a reset time in the message, the time comes from the quota reading for that limit, or is left unknown
- [x] The message keeps its first lines, up to 500 characters
- [x] The retro of a run that hit a limit is skipped with the reason `limit reached`, for every role, the merger included. The retros of other failed runs behave as before
- [x] The failure is in the ticket record of a failed ticket, and in the run record of a failed merger
- [x] The record schema version is one higher, and older records are still read
- [x] The rules for recognising a failure are in the engine's `core` layer, with their own tests
- [x] The engine README describes the failure kinds and the new record version
- [x] `npm run check`, `npm run typecheck` and `npm test` pass in `engine/`, and `npm test` passes at the root

## Comments

- `RunFailure` (`{ kind, message, limit?, resetsAt? }`) omits `limit` and `resetsAt` when unknown, matching existing optional fields in `records.ts`.
- Quota reading (`readQuotas` / injected `readQuota`) is consulted only when a run failed with `limit-reached` and has no reset time in its signal or message, and only future reset times relative to `endedAt` are applied.
- Sandcastle's `AgentError` falls back to `resultText` or the tail of `stdout` when `stderr` is empty; `withFailureSignals` captures text/`result` outputs, and `classifyFailure` leaves those and every raw stream line (tool calls and tool results included) out of limit matching.
- No real captured Claude Code limit-refusal event was available yet, so the Claude Code refusal tests build one in the shape of `engine/test/fixtures/antigravity/claude-code-limit-event.jsonl` (`status: "rejected"`) and note that it is not real output; please replace it once a real refusal is captured.
- `numenor baseline --shrink` removed 4 now-stale entries for `src/session.ts` in `engine/.numenor-baseline/types.json` and `engine/eslint-suppressions.json` after replacing non-null `pipeline[0]` indexing with `.at(0)`.
