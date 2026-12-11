# Real Antigravity and Claude Code output

Captured on 2026-12-11 for ticket `.scratch/antigravity/issues/01-real-agy-fixtures.md`, with `agy` 1.5.29 and Claude Code 2.1.330.

Every `agy` run ran inside a `bwrap` sandbox: `/usr` and `/etc` read-only, an empty home at `/home/dev`, the throwaway project at `/tmp/repo`, no environment from the host, and a sign-in made only for these runs, its token file mounted read-only and linked to `~/.gemini/antigravity-cli/antigravity-oauth-token`. The command was:

    agy --input-format stream-json --output-format stream-json --model <model> --dangerously-skip-permissions --print-timeout 0s [--conversation <id>]

with the prompt on standard input as `{"event":"user","message":{"content":"..."}}`.

| File | What it is |
| --- | --- |
| `first-turn.ndjson` | First turn of a conversation on `claude-sonnet-5-5-medium`: reads files, edits, runs tests (one `run_command` step ends in `ERROR`), commits. The per-step `usage` sums to `result.usage` (10868 tokens). |
| `resumed-turn.ndjson` | The next turn of the same conversation, resumed with `--conversation` from the copied session file. Its steps sum to 6810 tokens; `result.usage` (17678) covers the whole conversation, both turns. It also has a `system_message` step. |
| `gemini-first-turn.ndjson` | A first turn on `gemini-4-hydrogen-low`, with `thinking_tokens`. Steps sum to `result.usage` (19115). |
| `usage.json` | `agy usage --json` on a paid account: two groups under `command.data.groups`, each with a weekly and a 5-hour bucket. The last bucket has no `reset_time`. |
| `claude-code-limit-event.jsonl` | The `rate_limit_event` line from `claude -p --output-format stream-json --verbose` (one short turn on Haiku): `rate_limit_info` with `status`, `utilization`, `resetsAt` (Unix seconds), `rateLimitType`, and `unifiedWindows` for `five_hour` and `seven_day`. |

Not captured:

- A `checkpoint` step. None appeared in five real turns (two on Claude Sonnet 5.5, one each on Gemini 4 Hydrogen, Gemini 4 Neon and the default model, with and without tools). Antigravity's public CLI documentation shows one at the end of a first turn, with its own `usage`; tests of summing every step type can build such a line in that shape.
- A `result` with status `ERROR` from a spent limit: no limit was reached.

Removed: conversation ids (`00000000-0000-4000-8000-000000000001` for the Sonnet conversation, `...0002` for the Gemini one) and Claude Code's `session_id` and `uuid` (`...0010`, `...0011`). The project path was already `/tmp/repo` and the home `/home/dev`. Nothing else was changed.
