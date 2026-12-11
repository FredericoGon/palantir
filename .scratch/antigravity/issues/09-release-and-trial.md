# 09: Trial runs and release Isengard 0.11.0

**What to build:** Isengard 0.11.0 is published to npm with Antigravity as a second provider, following `docs/releasing.md`, after a trial (spec, "Release and Upgrades"). Needs a human: it needs a real sign-in, real model runs, and publishing asks for the maintainer's two-factor approval.

Before publishing, with Palantír and the trial projects on this repository's `engine/` build:

- `isengard login antigravity` signs in, by eye, and `isengard login antigravity --remove` removes it; sign in again.
- In a throwaway project listing both providers: one small ticket on Antigravity and one on Claude Code in the same session, chosen at the terminal question (check Enter, and changing one ticket by its number), then once from Palantír's dialog.
- An Antigravity run longer than an hour, to see whether a token expiring in the middle of a ticket breaks it. If it does, file the fix the spec names (renew on the host with `agy usage` in the sign-in folder before a ticket), never a writable token.
- A retro and an answered Question on Antigravity that resume their sessions.
- One real ticket in a project whose code may be sent to Google.

**Blocked by:** 08

**Status:** ready-for-human

- [ ] Sign-in and `--remove` work as the README says
- [ ] Both trial tickets finish on their chosen providers, and their run records show provider, model, tokens, outcome and session
- [ ] The run longer than an hour finished, or its failure is filed as an idea with what was seen
- [ ] The retro and the answered Question resumed their Antigravity sessions
- [ ] The real ticket was run on Antigravity
- [ ] A project with no `providers` behaves as on 0.10.0
- [ ] The engine README covers everything in the spec's "Documents" decision
- [ ] The version is 0.11.0 and the release follows `docs/releasing.md`; it's published, tagged `isengard-v0.11.0`, and installs in a fresh project with `isengard login` and `isengard quota` in its usage
