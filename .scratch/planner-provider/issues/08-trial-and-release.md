# 08: Trial the plan's choice of provider and release it

**What to build:** A developer tries the feature from the repository build in a throwaway project, with a scratch `ISENGARD_HOME` (see `docs/agents/working-on-palantir.md`), then releases it. Follow the spec's trial in order:

1. Run a plan on each listed provider of the throwaway project.
2. Start one of them from Palantír's Plan button.
3. Start one without a terminal.

Check by eye the terminal question (the quotas, the suggestion selected, Enter and `1`) and Palantír's Plan dialog (with quotas, and with a reason when a reserve provider is suggested).

Then release Isengard as a minor release after the one that brings Codex (0.25.0 if Codex shipped as 0.24.0), following `docs/releasing.md`. Before releasing, check that the version constant ticket 05 added to `server.mjs` and `index.html` is that release's number, and correct it if not. The release notes say that a project with several providers and no reserve one will see its plans take turns, where they always used the primary, and that a project that wants to save a provider marks it as `"reserve": true`. Projects can be upgraded one by one, and Palantír before or after them. Record the trial's outcome with generic project labels only.

**Blocked by:** 07

**Status:** ready-for-human

- [ ] A plan ran on each listed provider, one started from Palantír and one without a terminal, each with both roles on its provider in the run records
- [ ] The terminal question and the Plan dialog were checked by eye
- [ ] The version constant matches the release, and the release followed `docs/releasing.md`, with the release notes above
- [ ] The release guide's stricter git test command passed, and the published package installs and plans in a scratch project

## Comments

- Codex, the reviewer's report, the merge flow and both provider choices now ship together, in one release: 0.24.0. The version constant in `server.mjs` and `index.html` says 0.24.0, not the 0.25.0 that ticket 05 set.
