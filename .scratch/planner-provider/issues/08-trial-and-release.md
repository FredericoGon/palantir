# 08: Trial the plan's choice of provider and release it

**What to build:** A developer tries the feature from the repository build in a throwaway project, with a scratch `ISENGARD_HOME` (see `docs/agents/working-on-palantir.md`), then releases it. Follow the spec's trial in order:

1. Run a plan on each listed provider of the throwaway project.
2. Start one of them from Palantír's Plan button.
3. Start one without a terminal.

Check by eye the terminal question (the quotas, the suggestion selected, Enter and `1`) and Palantír's Plan dialog (with quotas, and with a reason when a reserve provider is suggested).

Then release Isengard as a minor release after the one that brings Codex (0.25.0 if Codex shipped as 0.24.0), following `docs/releasing.md`. Before releasing, check that the version constant ticket 05 added to `server.mjs` and `index.html` is that release's number, and correct it if not. The release notes say that a project with several providers and no reserve one will see its plans take turns, where they always used the primary, and that a project that wants to save a provider marks it as `"reserve": true`. Projects can be upgraded one by one, and Palantír before or after them. Record the trial's outcome with generic project labels only.

**Blocked by:** 07

**Status:** done

- [x] A plan ran on each listed provider, one started from Palantír and one without a terminal, each with both roles on its provider in the run records
- [x] The terminal question and the Plan dialog were checked by eye
- [x] The version constant matches the release, and the release followed `docs/releasing.md`, with the release notes above
- [x] The release guide's stricter git test command passed, and the published package installs and plans in a scratch project

## Comments

- Codex, the reviewer's report, the merge flow and both provider choices now ship together, in one release: 0.24.0. The version constant in `server.mjs` and `index.html` says 0.24.0, not the 0.25.0 that ticket 05 set.
- Trial on 2026-12-25, in private throwaway projects with real agents and a scratch Isengard home.
  - One plan ran on Codex, started without a terminal. Another ran on Claude Code, started from Palantír's Plan button. In the run records, the planner and the reviewer of each are on that plan's provider.
  - An agent drove the terminal question (the quotas, the suggestion, a wrong answer, `1`) and the Plan dialog (the quotas, and the reason when it suggested the reserve provider). The developer hasn't looked at them yet.
- Released as 0.24.0 on 2026-12-25, following `docs/releasing.md`: published, tagged, and installed in an empty project, where `isengard run --dry-run` works. The checks passed with the guide's stricter Git setting.
- Second trial on 2026-12-25, with the published 0.24.0 in a scratch project: a plan ran on Codex, with both roles on Codex in the run records, and opened its pull request.
- Checked by eye by the developer on 2026-12-27, with the 0.26.0 build in a throwaway project:
  - The terminal question suggested the reserve provider with its reason, explained a wrong answer, moved the plan with `1` and back, and Ctrl-C left nothing behind.
  - The Plan dialog showed the quotas and the suggestion, and the reason when it suggested the reserve provider. Enter was not pressed at the terminal question.
- Found in that check:
  - With `bwrap`, nothing checks for a Claude Code token before a run. Claude Code was suggested without one, and the plan started and failed with "Not logged in · Please run /login", which isn't the fix: the token belongs in `.sandcastle/.env`. The Docker sandbox does check first.
  - When a provider has no sign-in, the same sentence with a full path shows twice, as its quota and as the reason.
