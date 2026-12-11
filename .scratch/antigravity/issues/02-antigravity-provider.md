# 02: The Antigravity agent provider

**What to build:** `engine/src/antigravity.ts`, a Sandcastle `AgentProvider` for the `agy` command line, and its test `engine/test/antigravity.test.ts`. Start from the prototype, read without switching branches:

    git show 1c3a182:engine/src/antigravity.ts
    git show 1c3a182:engine/test/antigravity.test.ts

Take those two files and nothing else from that commit. Change them as the spec says ("The provider"):

- Never pass `--sandbox`; the `sandbox` option goes. `bwrap` is the sandbox.
- No `--effort` either: the effort level is part of Antigravity's model names, and ticket 03 refuses `effort` for Antigravity. Drop the `effort` option.
- Session storage works through the sandbox handle Sandcastle passes to `captureToHost` and `resumeIntoSandbox`: after a run, copy `~/.gemini/antigravity-cli/conversations/<id>.db` inside the sandbox out to `<Isengard's home>/sessions/antigravity/<id>.db` with `handle.copyFileOut`; before a resume, copy it back in with `handle.copyFileIn`. Reject ids containing `/`, `\` or `..` as the prototype does. Use `isengardHome()` from `engine/src/home.ts`, so `ISENGARD_HOME` moves it in tests. A failed copy out must not fail a finished run: the session is then reported as not resumable (no session id kept for it, or `existsOnHost` false), and the retro or a later resume says it cannot resume, as `retro.ts` and `session.ts` already do for a provider without a session.
- Tokens: sum `usage` over every `step_update` that reports it in the turn (`agent_response`, `checkpoint` and any other step type), not only `agent_response`. Use `result.usage`, which covers the whole conversation, only when no step reported any.
- A `result` with status `ERROR` fails the run with its message (the `error` field, else `response`), so a spent limit is named in the ticket's outcome. Check how Sandcastle treats the `error` event; if it doesn't fail the run on its own, make it fail.

Wire it in: `PROVIDERS` in `engine/src/roles.ts` gains `antigravity`, and `buildAgent` in `engine/src/agents.ts` builds it. `withRunTotals` leaves it alone (its own `usage` event is the whole turn). Until ticket 03 adds `providers`, `engine/src/config.ts` refuses `antigravity` as `agents.<role>.provider`, saying it is chosen with the `providers` list. Run records need no change: `provider` and `model` already come from the agent.

**Blocked by:** 01

**Status:** done

- [x] The print command is `agy --input-format stream-json --output-format stream-json --model <model> [--dangerously-skip-permissions] --print-timeout '0s' [--conversation <id>]`, with no `--sandbox` and no `--effort`, and the prompt on standard input
- [x] The prototype's fixtures still parse: session id, text, tool calls, and the resumed turn's own tokens (not the cumulative `result.usage`)
- [x] On ticket 01's `first-turn.ndjson` and `gemini-first-turn.ndjson`, the reported tokens equal the sum of every step's `usage`, which equals `result.usage`; on `resumed-turn.ndjson` they are the turn's own steps (6810), not `result.usage`; a `checkpoint` step with `usage` (built in the shape of Antigravity's documented example, since none was captured) is counted too
- [x] A turn with no step usage falls back to `result.usage`
- [x] A `result` with status `ERROR` fails the run with its message (the prototype's `ERROR_LINE`: ticket 01 could not capture a real one)
- [x] Capture copies the session file out to `<Isengard's home>/sessions/antigravity/<id>.db` and resume copies it back in, through the handle; a failing copy out leaves the run finished and the session reported as not resumable
- [x] `antigravity` as a role's own `provider` is refused with a message pointing to `providers`
- [x] Covered by tests in `engine/test/antigravity.test.ts` (parsing on real fixtures, the command, session storage with a fake handle) and `project-config.test.ts`; `npm run typecheck` and `npm test` pass in `engine/`

## Comments

- Where sessions are kept is my choice: the spec says "Isengard's home" without a folder. `sessions/antigravity/` keeps them apart from the sign-in folder (`antigravity/`, ticket 04), which holds the token and is shared with sandboxes. Ticket 05 tests the copy in a real `bwrap` sandbox.
- Refusing `antigravity` as a role's own `provider`, also once `providers` exists, is my reading of ADR 0012 ("a ticket runs on one provider"): an Antigravity ticket's sandbox blanks the Claude Code token, so a ticket mixing the two through per-role providers could not work. Ticket 03 keeps the refusal.
- Sandcastle fails a run on a parsed `error` event on its own (the type documents it), so the provider only emits it.
- Tokens count `usage` on any `step_update` that has it, whatever the step type or state. In the real fixtures only `DONE` steps carry it.
- A copy out goes to `<id>.db.partial` and is renamed on success, so a failed copy never leaves a half file that `existsOnHost` would take for a session. A failed copy also removes the file from an earlier turn of the same conversation, so the session is reported as not resumable rather than resumed without its latest turn (fixed in review).
- The sandbox path uses `handle.sandboxHomedir`, else Sandcastle's default home; ticket 05 tests it in a real `bwrap` sandbox. Not run here against a real `agy`: the parsing is tested on ticket 01's real fixtures; the `checkpoint` step and the `ERROR` result are built by hand, as the ticket says.
