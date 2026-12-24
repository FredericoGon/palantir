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

**Status:** ready-for-agent

- [ ] Codex starts only in `bwrap`. A missing program or sign-in gives a refusal with its fix before ticket work, while tickets on other providers go ahead
- [ ] A Codex sandbox gets the writable sign-in folder and the program read-only, with the four credentials blanked. Other providers' sandboxes never get the folder
- [ ] A renewal saved by replacing the file survives. A changed `config.toml` and an extra file are gone before the next start
- [ ] Nothing is read from or written to the developer's own `~/.codex`
- [ ] Run records hold provider, model, tokens and outcome
- [ ] Tests: `project-config.test.ts` for the refusals, `run()` with a fake agent for preflight and records, the trial's stream for token parsing, and real `bwrap` with a stand-in `codex` and a dummy `auth.json` for mounts, renewal, cleaning and credentials. The real sandbox tests are skipped where `bwrap` is missing, as in `antigravity-sandbox.test.ts`
