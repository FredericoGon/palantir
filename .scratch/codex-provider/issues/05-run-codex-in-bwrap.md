# 05: Run Codex safely in bwrap

**What to build:** a ticket can run on Codex in the `bwrap` sandbox, with Isengard's own sign-in and nothing else of the developer's. Resuming agent sessions comes in ticket 06. See "The sandbox" in the spec.

- **Provider:** wire Sandcastle's existing `codex(model, options)` in `engine/src/agents.ts`, checked against the installed Sandcastle 0.15.0 and ticket 01's real output. Pass `captureSessions: false` until ticket 06: by default Sandcastle copies sessions into the developer's own `~/.codex/sessions`, which Isengard must never touch.
- **Mounts:** `bwrapOptions` gains a Codex branch. Mount the whole isolated sign-in folder writable at the sandbox's `~/.codex`, so that a renewal can replace the file. Find `codex` from the developer's `PATH` as `findAgy()` does, mount the executable, its package folder and Node read-only, and make `codex` resolvable inside the sandbox.
- **Credentials:** blank `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY` and `CODEX_API_KEY` for Codex. Other providers' sandboxes never get the Codex folder.
- **Cleaning:** while the operation holds Codex, run ticket 02's sign-in preparation before every sandbox use.
- **Refusals:** in `engine/src/config.ts`, `codex` anywhere requires `"sandbox": "bwrap"`, and `agents.<role>.provider` refuses it, as for Antigravity. `checkProvider` in `engine/src/session.ts` reports a missing program or sign-in with the fix, including `isengard login codex`.
- **Records:** use the existing run record fields for provider, model, tokens and outcome.
- **Commit attribution:** use ticket 01's real commit. If Codex added a line of its own, turn it off or match it to the rule in `.scratch/commit-attribution/spec.md`, for every Codex role and retro, without naming the model. If it added none, note that under `## Comments` and change nothing.

Covers stories 5, 6, 27, 28 and 29, and the provider, model, tokens and outcome of story 26.

**Blocked by:** 04

**Status:** ready-for-agent

- [ ] Codex starts only in `bwrap`. A missing program or sign-in gives a refusal with its fix before ticket work, while tickets on other providers go ahead
- [ ] A Codex sandbox gets the writable sign-in folder and the read-only program, with the three credentials blanked. Other providers' sandboxes never get the folder
- [ ] A renewal saved by replacing the file survives. A changed `config.toml` and an extra file are gone before the next start
- [ ] Nothing is read from or written to the developer's own `~/.codex`
- [ ] Run records hold provider, model, tokens and outcome
- [ ] The attribution decision cites ticket 01's result
- [ ] Tests: `project-config.test.ts` for the refusals and any attribution setting, `run()` with a fake agent for preflight and records, the trial's stream for token parsing, and real `bwrap` with a stand-in `codex` and a dummy `auth.json` for mounts, renewal, cleaning and credentials. The real sandbox tests are skipped where `bwrap` is missing, as in `antigravity-sandbox.test.ts`
