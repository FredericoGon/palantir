# 05: An Antigravity ticket's sandbox

**What to build:** The sandbox of a run follows its provider (spec, "The sandbox"), in `engine/src/agents.ts`, `engine/src/session.ts`, `engine/src/plan.ts` and `engine/src/merge.ts`:

- `buildSandbox` takes the provider as well as the sandbox name. For Antigravity (only ever `bwrap`, ticket 03) it adds one read-only mount, the token file from ticket 04, and blanks `CLAUDE_CODE_OAUTH_TOKEN` and `ANTHROPIC_API_KEY` through the sandbox's own `env` (Sandcastle otherwise passes everything in `.sandcastle/.env` to every sandbox). A sandbox for any other provider never gets that mount.
- When the sandbox is ready, and before the project's `setup` commands, Isengard links the token file to `~/.gemini/antigravity-cli/antigravity-oauth-token` inside the sandbox (an `onSandboxReady` command placed before `config.setup`).
- The token file stays read-only and Isengard does not renew it.
- Runs pick their agent settings and sandbox from one provider per ticket: `runTicket` takes the ticket's provider and uses that provider's settings from ticket 03. In this ticket it is always the primary; ticket 07 adds the choice. The planner and the merger use the primary.
- Before a ticket starts (and before a plan or a merger run), when the provider is Antigravity: a missing `agy` on the host, or a missing token file, stops it with the reason and the command that fixes it (`isengard login antigravity`), starting no sandbox and writing no run record.

`agy` itself must be reachable inside the sandbox; check how Sandcastle's `bwrap` exposes host programs, and if `agy` isn't on the sandbox's `PATH`, mount its install read-only as well and say so in the README.

**Blocked by:** 02, 03, 04

**Status:** ready-for-agent

- [ ] An Antigravity sandbox has the token file read-only at the link's target, the agent can read it but not change or delete it, and it cannot see the rest of Isengard's home
- [ ] `CLAUDE_CODE_OAUTH_TOKEN` and `ANTHROPIC_API_KEY` are empty inside an Antigravity sandbox, even when `.sandcastle/.env` sets them
- [ ] A Claude Code sandbox has no token mount and keeps its credentials
- [ ] The link is made before the project's `setup` commands run
- [ ] A session file is copied out after a run and back in before a resume, and the resumed run continues it; a failed copy out leaves the run finished and the retro reports it cannot resume
- [ ] A project whose primary is Antigravity runs its implementer, reviewer and their retros on Antigravity, and the run records show `antigravity`, the model, tokens, outcome and session
- [ ] A missing `agy` or sign-in is reported before the ticket starts, with `isengard login antigravity`
- [ ] Covered by tests in a real `bwrap` sandbox with a stand-in `agy` script and a dummy token file, skipped where `bwrap` is missing as `e2e.test.ts` is; the rest through `run()` with a fake agent; `npm run typecheck` and `npm test` pass in `engine/`
