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

**Status:** ready-for-agent

- [ ] Retros, check fix-ups, Answer resumes and fixes of a Codex ticket stay on Codex and resume the intended session where there is one
- [ ] Sessions are saved under Isengard's home, and the developer's own `~/.codex` stays untouched
- [ ] Only the requested session is in the sign-in folder when an agent starts
- [ ] A failed copy leaves the finished work as it is, and the session is reported as not resumable
- [ ] A resumed run records only its own tokens: 13236 input (13156 of them cached) and 6 output for the trial's `resumed-turn.jsonl` after `first-turn.jsonl`
- [ ] Tests: `run()`, Answer and fix with a fake agent for continuation and records, the trial's stream for session parsing, and real `bwrap` with a stand-in `codex` for copying out and back in after cleaning. These keep Isengard's home outside `/tmp`, because Sandcastle takes a `/tmp` path for the sandbox's own `/tmp` and the copy fails. The real sandbox tests are skipped where `bwrap` is missing
