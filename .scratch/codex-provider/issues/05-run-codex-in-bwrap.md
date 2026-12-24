# 05: Run Codex safely in bwrap

**What to build:** a ticket can run on Codex in the `bwrap` sandbox, with Isengard's own sign-in and nothing else of the developer's. Resuming agent sessions comes in ticket 06. See "The sandbox" in the spec.

- **Provider:** wire Sandcastle's existing `codex(model, options)` in `engine/src/agents.ts`, checked against the installed Sandcastle 0.15.0 and ticket 01's real output. Pass `captureSessions: false` until ticket 06: by default Sandcastle copies sessions into the developer's own `~/.codex/sessions`, which Isengard must never touch.
- **Mounts:** `bwrapOptions` gains a Codex branch. Mount the whole isolated sign-in folder writable, so that a renewal can replace the file. `sandboxPath` must equal `hostPath`, or Sandcastle's `bwrap` provider refuses the mount, so set `CODEX_HOME` to that path. Add no mount for the program: the sandbox already offers `codex`, its package folder and Node from the developer's `PATH`, read-only.
- **Credentials:** blank `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY`, `CODEX_API_KEY` and `OPENAI_API_KEY` for Codex. Other providers' sandboxes never get the Codex folder.
- **Cleaning:** while the operation holds Codex, run ticket 02's sign-in preparation before every sandbox use.
- **Refusals:** in `engine/src/config.ts`, `codex` anywhere requires `"sandbox": "bwrap"`, and `agents.<role>.provider` refuses it, as for Antigravity. `checkProvider` in `engine/src/session.ts` reports a missing program or sign-in with the fix, including `isengard login codex`.
- **Records:** use the existing run record fields for provider, model, tokens and outcome.
- **Commit attribution:** in ticket 01's trial Codex added no line of its own, so change nothing. The rule is in `.scratch/commit-attribution/spec.md`.
- **Effort:** Sandcastle passes it as `-c model_reasoning_effort`. Codex 0.180.0 accepts it, with a deprecation warning on standard error, which is not a failure.

Covers stories 5, 6, 27, 28 and 29, and the provider, model, tokens and outcome of story 26.

**Blocked by:** 04

**Status:** done

- [x] Codex starts only in `bwrap`. A missing program or sign-in gives a refusal with its fix before ticket work, while tickets on other providers go ahead
- [x] A Codex sandbox gets the writable sign-in folder and the program read-only, with the four credentials blanked. Other providers' sandboxes never get the folder
- [x] A renewal saved by replacing the file survives. A changed `config.toml` and an extra file are gone before the next start
- [x] Nothing is read from or written to the developer's own `~/.codex`
- [x] Run records hold provider, model, tokens and outcome
- [x] Tests: `project-config.test.ts` for the refusals, `run()` with a fake agent for preflight and records, the trial's stream for token parsing, and real `bwrap` with a stand-in `codex` and a dummy `auth.json` for mounts, renewal, cleaning and credentials. The real sandbox tests are skipped where `bwrap` is missing, as in `antigravity-sandbox.test.ts`

## Comments

- **Sessions until ticket 06.** `captureSessions: false` alone is not enough: Sandcastle's Codex `sessionStorage` still looks sessions up in the developer's own `~/.codex/sessions` when a role or a retro resumes. So `buildAgent` returns Sandcastle's Codex provider without `sessionStorage`. Until ticket 06, a Codex role that would resume starts fresh, and its retro is skipped with "the codex agent provider cannot resume a session". The cleaning before each run would delete a session in the sign-in folder anyway.
- **Refusal per ticket.** Codex's program and sign-in are checked with its hold, ticket by ticket, not before the session as for Antigravity. A ticket named on the command line is refused with the fix; a session or a watch skips only the Codex tickets and goes on with the others; a watch tries again at its next check. `plan`, `merge`, `fix` and `answer` keep calling `checkProvider`, which now knows Codex too, so they refuse at once.
- **Cleaning.** The sign-in folder is cleaned (`prepareCodexHome`) when a Codex `bwrap` sandbox is built, and again on the host before every agent run in it, retros included. `withSignInLink` became `withSignInReady`, since it now does both Antigravity's link and Codex's cleaning. A sandbox passed in by a test or script (`noSandbox()`) is not cleaned, as Antigravity's link is not made there.
- **Credentials.** A Codex sandbox gets `CODEX_HOME` and the four credentials blanked; the sandbox's own environment wins over `.sandcastle/.env`, which the real `bwrap` test checks. Antigravity's sandbox is unchanged.
- **Tests.** Tests that run Codex tickets for the hold now sign in with a dummy `auth.json` and a stand-in `codex` on `PATH` (`signInCodexForTest` in `test/codex-hold-fixture.ts`). Two tests that used `codex` as an arbitrary non-Claude provider in a role's own `provider` now use `copilot`, since that setting refuses `codex`.
- **For the reviewer:** no real `codex` was run in a sandbox for this ticket, because that needs a person's sign-in and spends quota. Token parsing uses the trial's real stream; the mounts, renewal, cleaning and credentials use real `bwrap` with a stand-in `codex`. The release trial (ticket 14) runs the real thing.
