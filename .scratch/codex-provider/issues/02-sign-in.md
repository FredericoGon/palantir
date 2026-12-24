# 02: Sign in to Codex for Isengard

**What to build:** Add `isengard login codex [--remove]` to `engine/src/login.ts` and its usage in `engine/src/cli.ts`. Put the path and environment alongside the existing sign-in paths in `engine/src/home.ts`. Cover stories 1 and 2, and provide the shared sign-in preparation used in story 28.

Use a mode-0700 `<Isengard's home>/codex/` as `CODEX_HOME`. Attach `codex login` to the terminal, then print whether `codex login status` succeeded. Write a controlled `config.toml` with the three settings verified in ticket 01: `cli_auth_credentials_store = "file"`, `forced_login_method = "chatgpt"` and `project_doc_fallback_filenames = ["CLAUDE.md"]`. A project's API key must never be billed. Leave `OPENAI_API_KEY` and `CODEX_API_KEY` out of the environment of both commands: in the trial Codex said it was logging out when it found `CODEX_API_KEY`. Provide shared preparation that removes every entry other than `auth.json`, refuses an existing `auth.json` that is not an ordinary file and rewrites the settings. Login must also work on first use, when there is no auth file yet. Treat `auth.json` as private and leave the developer's own Codex home alone. Removal deletes the Isengard sign-in folder and explains how to end the sign-in in the ChatGPT account.

Introduce `engine/src/adapters/codex-hold.ts` for both commands, reusing the atomic claim and stale process handling in `engine/src/core/claim.ts` and `engine/src/adapters/claim-files.ts`. The hold file lives in Isengard's home outside the sign-in folder. It identifies the owning process and the project folder name and ticket for ticket work, and distinguishes live quota readings for ticket 08. Hold Codex across each complete sign-in or removal, and refuse either command if a run holds it. Keep hold metadata local.

**Blocked by:** 01

**Status:** done

- [x] Login creates the private folder and settings, invokes both commands in the isolated environment and reports the status. The developer's own settings, sign-in and sessions stay untouched
- [x] Neither command sees `OPENAI_API_KEY` or `CODEX_API_KEY`, even when the developer's environment has them
- [x] Existing sign-in preparation discards all other contents, refuses a non-ordinary auth file and never prints or copies its contents
- [x] Removal deletes the isolated folder, explains account-side revocation and preserves the developer's sign-in
- [x] A live hold causes prompt refusal before changes, a stale hold can be taken over and every command exit releases its own hold
- [x] CLI tests in `engine/test/login.test.ts` exercise the arguments with a stand-in executable, including inherited terminal I/O, failure status and contention. The live sign-in check is in ticket 14

## Comments

- Generalized the atomic claim and stale-process logic in `engine/src/core/claim.ts` (`OwnedRecord`, `AtomicStore`, `acquireClaim`, `isStale`, `liveHolder`) and `engine/src/adapters/claim-files.ts` (`atomicFileStore`) so `engine/src/adapters/codex-hold.ts` reuses the exact same atomic hard-link/takeover-lock mechanics without duplication.
- `codex-hold.json` lives in `<Isengard's home>/codex-hold.json` (mode 0600), outside `<Isengard's home>/codex/`, and records `kind` (`"work" | "quota" | "login" | "remove"`), owning `pid`, `processStart`, `claimedAt`, plus basename-only `project` and `ticket` for work holds.
- `prepareCodexHome()` in `engine/src/home.ts` uses `lstatSync` to refuse a non-directory sign-in path or a non-ordinary `auth.json` (symlinks, dangling symlinks, directories, FIFOs) before removing any entries, deletes everything else (including replacing any symlinked `config.toml`), and writes the controlled `config.toml` (mode 0600).
- `login()` is now async and runs `codex login` and `codex login status` via async `spawn` with `stdio: "inherit"`, forwarding termination signals so `codex` exits before the Codex hold is released in `finally`.
- Pruned one stale lint suppression in `engine/eslint-suppressions.json` (`test/login.test.ts`: `@typescript-eslint/no-confusing-void-expression`) with `npx numenor baseline --shrink`.
