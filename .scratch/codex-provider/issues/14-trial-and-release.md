# 14: Trial the feature and release Isengard 0.24.0

**What to build:** A developer tries the complete feature using the repository build in a throwaway project with a scratch Isengard home. Check `isengard login codex` and removal by eye, then sign in again. By eye, check the terminal question and Palantír's Run dialog with both Codex limits, a reserve reason and manual choice. Check the disabled follow-up chat message and inspect a Codex commit for the attribution decided in ticket 05. Follow the spec's release trial in order.

1. Run one small Codex ticket in the throwaway project. It includes a retro and an answered Question that resume their agent sessions. While that ticket is running, try a Codex ticket in a second project sharing the same Isengard home and verify the immediate refusal identifies the first project.
2. Run one real ticket on Codex. Review the first few Codex implementations more closely, as the spec asks.

After the trial, release the next minor after 0.23.0, following `docs/releasing.md`. Upgrade every computer using a project before committing a `reserve` setting there. Check a configuration with neither Codex nor reserve still works as before. Record trial outcomes using generic project labels. If a run reaches a limit, or Codex renews its sign-in by itself during a run, save what it looked like: ticket 01's trial saw neither.

**Blocked by:** 12, 13

**Status:** ready-for-human

- [ ] A developer checks the sign-in, removal, terminal question and Palantír dialog by eye
- [ ] The small ticket resumes both the retro and the answered Question on Codex, the second project is refused while the first holds Codex, and the real ticket follows the throwaway trial
- [ ] The release follows `docs/releasing.md` for version 0.24.0 and records the upgrade requirement for projects that use reserve
- [ ] Run the release guide's stricter Git test command, verify the published package in a scratch project and verify a configuration with neither new setting still works
