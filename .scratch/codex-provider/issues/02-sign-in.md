# 02: Sign in to Codex for Isengard

**What to build:** Add `isengard login codex [--remove]` to `engine/src/login.ts` and its usage in `engine/src/cli.ts`. Put the path and environment alongside the existing sign-in paths in `engine/src/home.ts`. Cover stories 1 and 2, and provide the shared sign-in preparation used in story 28.

Use a mode-0700 `<Isengard's home>/codex/` as `CODEX_HOME`. Attach `codex login` to the terminal, then print whether `codex login status` succeeded. Write a controlled `config.toml` with the three settings verified in ticket 01: `cli_auth_credentials_store = "file"`, `forced_login_method = "chatgpt"` and `project_doc_fallback_filenames = ["CLAUDE.md"]`. A project's API key must never be billed. Leave `OPENAI_API_KEY` and `CODEX_API_KEY` out of the environment of both commands: in the trial Codex said it was logging out when it found `CODEX_API_KEY`. Provide shared preparation that removes every entry other than `auth.json`, refuses an existing `auth.json` that is not an ordinary file and rewrites the settings. Login must also work on first use, when there is no auth file yet. Treat `auth.json` as private and leave the developer's own Codex home alone. Removal deletes the Isengard sign-in folder and explains how to end the sign-in in the ChatGPT account.

Introduce `engine/src/adapters/codex-hold.ts` for both commands, reusing the atomic claim and stale process handling in `engine/src/core/claim.ts` and `engine/src/adapters/claim-files.ts`. The hold file lives in Isengard's home outside the sign-in folder. It identifies the owning process and the project folder name and ticket for ticket work, and distinguishes live quota readings for ticket 08. Hold Codex across each complete sign-in or removal, and refuse either command if a run holds it. Keep hold metadata local.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] Login creates the private folder and settings, invokes both commands in the isolated environment and reports the status. The developer's own settings, sign-in and sessions stay untouched
- [ ] Neither command sees `OPENAI_API_KEY` or `CODEX_API_KEY`, even when the developer's environment has them
- [ ] Existing sign-in preparation discards all other contents, refuses a non-ordinary auth file and never prints or copies its contents
- [ ] Removal deletes the isolated folder, explains account-side revocation and preserves the developer's sign-in
- [ ] A live hold causes prompt refusal before changes, a stale hold can be taken over and every command exit releases its own hold
- [ ] CLI tests in `engine/test/login.test.ts` exercise the arguments with a stand-in executable, including inherited terminal I/O, failure status and contention. The live sign-in check is in ticket 14
