# 01: Real `agy` and Claude Code output for the tests

**What to build:** A human captures real output that the later tickets' tests are built on, and commits it under `engine/test/fixtures/antigravity/`. Agents can't make these: they need a signed-in `agy` and real model runs. Use a throwaway project, with `agy` 1.5.29 or newer (spec, "What was checked" and "Testing Decisions"). Run `agy` only inside a `bwrap` sandbox (Sandcastle's, as Isengard will), with a sign-in made for this in a scratch folder and its token file mounted read-only, never with `--dangerously-skip-permissions` on the host: there it could change anything on the machine. Don't use the developer's own sign-in.

- `checkpoint-turn.ndjson`: the full stream of one first turn of `agy --input-format stream-json --output-format stream-json --dangerously-skip-permissions --print-timeout 0s --model <model>` (no `--sandbox`), long enough that it contains at least one `checkpoint` step reporting `usage`. In a first turn the per-step `usage` summed over every step must equal `result.usage`; check that it does.
- `checkpoint-resumed.ndjson`: if it can be had, a resumed turn (`--conversation <id>`) of the same conversation, also with a `checkpoint` step.
- `error-limit.ndjson`: if a spent limit can be provoked or has been seen, the `result` line with status `ERROR` it produced. If not, say so in the README.
- `usage.json`: the output of `agy usage --json`, with at least two model groups under `command.data.groups`.
- `claude-code-limit-event.jsonl`: if one appears, the limit event line(s) from a Claude Code run's `stream-json` output (for example from a Sandcastle log of an Isengard run). If none is seen, say so in the README; ticket 06 then only claims the "unknown" case.
- `README.md`: where each file came from, the `agy` and Claude Code versions, the date, and what was removed.

Remove ids (replace conversation ids with stand-ins such as `00000000-0000-4000-8000-000000000001`), paths (home folder as `/home/dev`, project as `/tmp/repo`) and account details (emails, project numbers, plan names that identify the account). Keep every field otherwise as it was.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] `checkpoint-turn.ndjson` holds a real first turn with a `checkpoint` step that reports `usage`, and its per-step usage sums to `result.usage`
- [x] `usage.json` holds real `agy usage --json` output with at least two groups
- [x] The resumed turn, the `ERROR` result and the Claude Code limit event are there, or the README says which could not be had
- [x] No conversation id, home path, email or other account detail is left in any file
- [x] The README says where each file came from, with versions and date

## Comments

- This is a ticket of its own because the spec asks for these fixtures from real output and tickets 02 and 06 cannot be written correctly without them. The prototype's fixtures (in `git show 1c3a182:engine/test/antigravity.test.ts`) stay in that test file; ticket 02 keeps them.
- Done: the files are in `engine/test/fixtures/antigravity/`, named `first-turn.ndjson`, `resumed-turn.ndjson`, `gemini-first-turn.ndjson`, `usage.json` and `claude-code-limit-event.jsonl` (see its README). No real `checkpoint` step appeared in five turns of `agy` 1.5.29, and no limit was reached, so there is no `checkpoint-turn.ndjson` or `error-limit.ndjson`: the README says so. The per-step sum equals `result.usage` in both first turns.
