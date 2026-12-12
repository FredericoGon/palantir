# 09: Trial runs and release Isengard 0.11.0

**What to build:** Isengard 0.11.0 is published to npm with Antigravity as a second provider, following `docs/releasing.md`, after a trial (spec, "Release and Upgrades"). Needs a human: it needs a real sign-in, real model runs, and publishing asks for the maintainer's two-factor approval.

Before publishing, with Palantír and the trial projects on this repository's `engine/` build:

- `isengard login antigravity` signs in, by eye, and `isengard login antigravity --remove` removes it; sign in again.
- In a throwaway project listing both providers: one small ticket on Antigravity and one on Claude Code in the same session, chosen at the terminal question (check Enter, and changing one ticket by its number), then once from Palantír's dialog.
- An Antigravity run longer than an hour, to see whether a token expiring in the middle of a ticket breaks it. If it does, file the fix the spec names (renew on the host with `agy usage` in the sign-in folder before a ticket), never a writable token.
- A retro and an answered Question on Antigravity that resume their sessions.
- One real ticket in a project whose code may be sent to Google.

**Blocked by:** 08

**Status:** done

- [x] Sign-in and `--remove` work as the README says
- [x] Both trial tickets finish on their chosen providers, and their run records show provider, model, tokens, outcome and session
- [ ] The run longer than an hour finished, or its failure is filed as an idea with what was seen
- [x] The retro and the answered Question resumed their Antigravity sessions
- [ ] The real ticket was run on Antigravity
- [ ] A project with no `providers` behaves as on 0.10.0
- [x] The engine README covers everything in the spec's "Documents" decision
- [x] The version is 0.11.0 and the release follows `docs/releasing.md`; it's published, tagged `isengard-v0.11.0`, and installs in a fresh project with `isengard login` and `isengard quota` in its usage

## Comments

- Trial on 2026-12-12, in a throwaway project listing `claude-code` and `antigravity`, with its own Isengard home and a stand-in `gh`:
  - `isengard login antigravity` signed in, `--remove` deleted the folder and left the developer's own `agy` sign-in alone; signing in again worked. `agy` warns that it cannot reach the keyring and falls back to a file, which is the file Isengard mounts.
  - At the terminal question: quotas shown, Enter accepts, a ticket's number moves it to the other provider. Two tickets finished, one on each provider; their run records show provider, model, tokens, outcome and agent session. The Claude Code limit was recorded during the run, so `isengard quota` knows it.
  - From Palantír's dialog: "every ticket on antigravity" ran both tickets there; the dialog sends `alternate` when left on the suggestion.
  - A ticket told to ask asked on Antigravity; `isengard answer` resumed it in the same agent session (`start: resumed`) and the retro ran when the work ended, in that session.
- Left open by choice and moved to the next idea's run: an Antigravity run longer than an hour (token expiry in the middle of a ticket), one real ticket on Antigravity, and a project with no `providers` on 0.11.0 (Palantír already keeps the old buttons for one). If the long run fails, its fix is the one the spec names: renew on the host with `agy usage` before a ticket, never a writable token.
