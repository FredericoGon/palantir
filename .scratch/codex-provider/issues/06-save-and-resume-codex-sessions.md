# 06: Save and resume Codex sessions

**What to build:** a Codex ticket picks up its own conversation again for a retro, a check fix-up, an answered Question or a fix, as the other providers do. See "The sandbox" in the spec.

- **Capture:** replace ticket 05's `captureSessions: false` with Sandcastle's `sessionStorage`: `hostSessionsDir` is `<Isengard's home>/sessions/codex` and `sandboxSessionsDir` is `<CODEX_HOME>/sessions`. Copy the session out after each role.
- **Resume:** copy only the requested session back in, after the cleaning and before the agent starts, so that no other project's session reaches it.
- **Failure:** a failed copy doesn't fail a finished run. The session is reported as not resumable, following the Antigravity path in `engine/src/antigravity.ts`.
- **Developer's own folder:** the developer's `~/.codex` is never read or written.
- **Records:** the run record holds the agent session.
- **Tokens:** a resumed run's `turn.completed` counts the whole session, so record the difference from the session's total before the run. Don't use `last_token_usage` from the session file: it covers only the last request to the model, and a turn can have several.

Covers story 18, the session of story 26, and the sessions part of story 28.

**Blocked by:** 05

**Status:** done

- [x] Retros, check fix-ups, Answer resumes and fixes of a Codex ticket stay on Codex and resume the intended session where there is one
- [x] Sessions are saved under Isengard's home, and the developer's own `~/.codex` stays untouched
- [x] Only the requested session is in the sign-in folder when an agent starts
- [x] A failed copy leaves the finished work as it is, and the session is reported as not resumable
- [x] A resumed run records only its own tokens: 13236 input (13156 of them cached) and 6 output for the trial's `resumed-turn.jsonl` after `first-turn.jsonl`
- [x] Tests: `run()`, Answer and fix with a fake agent for continuation and records, the trial's stream for session parsing, and real `bwrap` with a stand-in `codex` for copying out and back in after cleaning. These keep Isengard's home outside `/tmp`, because Sandcastle takes a `/tmp` path for the sandbox's own `/tmp` and the copy fails. The real sandbox tests are skipped where `bwrap` is missing

## Comments

- **Session storage & failure handling.** `engine/src/adapters/codex-agent.ts` wraps Sandcastle's `codex()` provider with `hostSessionsDir: <Isengard's home>/sessions/codex` and `sandboxSessionsDir: <CODEX_HOME>/sessions` (resolving existing path symlinks to match `codexBwrapOptions`). `captureToHost` catches copy failures so finished work stays finished, and removes any earlier host copy for that session id so it is reported as not resumable instead of silently continuing from an earlier turn. Invalid session ids containing path separators or `..` are rejected.
- **Cleaning before resume.** `withSignInReady` runs `prepareCodexHome()` before `sandbox.run()`, and Sandcastle calls `resumeIntoSandbox()` inside `sandbox.run()` before starting the agent, so only the requested session file is in `<CODEX_HOME>/sessions` when a resumed agent starts (and none on a new run).
- **Resumed token accounting.** `parseCodexSessionUsage` in `engine/src/core/codex.ts` reads the last `token_count` event's `total_token_usage` (never `last_token_usage`) from the saved host session file before the resumed turn runs, and `subtractCodexUsage` subtracts that baseline from the resumed turn's cumulative `turn.completed` usage. The tracker also remembers the last cumulative total per thread in memory on the same agent instance, choosing whichever baseline is newer, so cross-process resumes, check fix-ups, retros and direct stream-parsing tests all record only the resumed turn's own tokens.
- **For the reviewer:** no real `codex` was run in a sandbox for this ticket (that needs a person's sign-in and spends quota; ticket 14 covers the release trial). Stream and session parsing use the real trial fixtures in `engine/test/fixtures/codex/`, and copying out/in after cleaning is tested in a real `bwrap` sandbox with a stand-in `codex` script and `ISENGARD_HOME` under `engine/node_modules/.cache/` (outside `/tmp` and `/home/agent`).
