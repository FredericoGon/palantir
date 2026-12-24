# Real Codex output

Captured on 2026-12-24 for ticket `.scratch/codex-provider/issues/01-trial-and-fixtures.md`, with `codex-cli` 0.180.0, Sandcastle 0.15.0 and a ChatGPT Plus plan, on Linux.

Codex ran in a throwaway project through Sandcastle's `codex()` provider and its `bwrap` sandbox, on `gpt-6.2-sol` with effort `low`. The sign-in was made only for this trial, in a `CODEX_HOME` of its own that the sandbox could write to.

| File                 | What it is                                                                                                                                                                                                                                                 |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `first-turn.jsonl`   | The `codex exec --json` stream of a first turn that writes a file and commits it. `turn.completed` reports 26163 input and 95 output tokens.                                                                                                               |
| `resumed-turn.jsonl` | The next turn of the same session, resumed in a new sandbox from the copied session file. `turn.completed` (39399 input, 101 output) covers the whole session, both turns, so this turn alone used 13236 input and 6 output.                               |
| `session.jsonl`      | Part of the session file after both turns: a shortened `session_meta` line and every `token_count` event, with `total_token_usage`, `last_token_usage` and `rate_limits`. The first two events belong to the first turn, the last one to the resumed turn. |
| `rate-limits.json`   | The reply of `codex app-server` to `account/rateLimits/read`, taken between the two turns, with only its `result` kept. The 5-hour limit is `primary` and the weekly one `secondary`; `resetsAt` is in Unix seconds.                                       |

The session file and the app-server name the same figures differently: `used_percent`, `window_minutes` and `resets_at` in the first, `usedPercent`, `windowDurationMins` and `resetsAt` in the second.

Not captured:

- A reached limit. The trial used 17% of the 5-hour limit and 3% of the weekly one. `rateLimitReachedType` and `rate_limit_reached_type` are `null` here, and their other values are not known.

Removed: the session id (`00000000-0000-4000-8000-000000000001`), the account id (`...0002`) and the project path (`/tmp/repo`). From the session file, every other line and the other fields of `session_meta` were left out, because they hold Codex's own instructions, account ids and local paths. Nothing else was changed.
