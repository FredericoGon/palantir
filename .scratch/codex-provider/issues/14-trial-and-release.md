# 14: Trial the feature and release Isengard 0.24.0

**What to build:** A developer tries the complete feature using the repository build in a throwaway project with a scratch Isengard home. Check `isengard login codex` and removal by eye, then sign in again. By eye, check the terminal question and Palantír's Run dialog with both Codex limits, a reserve reason and manual choice. Check the disabled follow-up chat message and inspect a Codex commit for the attribution decided in ticket 05. Follow the spec's release trial in order.

1. Run one small Codex ticket in the throwaway project. It includes a retro and an answered Question that resume their agent sessions. While that ticket is running, try a Codex ticket in a second project sharing the same Isengard home and verify the immediate refusal identifies the first project.
2. Run one real ticket on Codex. Review the first few Codex implementations more closely, as the spec asks.

After the trial, release the next minor after 0.23.0, following `docs/releasing.md`. Upgrade every computer using a project before committing a `reserve` setting there. Check a configuration with neither Codex nor reserve still works as before. Record trial outcomes using generic project labels. If a run reaches a limit, or Codex renews its sign-in by itself during a run, save what it looked like: ticket 01's trial saw neither.

**Blocked by:** 12, 13

**Status:** done

- [x] A developer checks the sign-in, removal, terminal question and Palantír dialog by eye
- [x] The small ticket resumes both the retro and the answered Question on Codex, the second project is refused while the first holds Codex, and the real ticket follows the throwaway trial
- [x] The release follows `docs/releasing.md` for version 0.24.0 and records the upgrade requirement for projects that use reserve
- [x] Run the release guide's stricter Git test command, verify the published package in a scratch project and verify a configuration with neither new setting still works

## Comments

- Trial on 2026-12-25, in private throwaway projects with real agents and a scratch Isengard home.
  - A small ticket on Codex stopped on a Question, and the answer resumed the same agent session. Its retros ran too.
  - While it ran, a second project sharing the home was refused at once, for a ticket and for a plan. The refusal named the first project and what it was running.
  - An agent drove the terminal question and Palantír's dialog and read both Codex limits, a reserve reason and a manual choice there. The developer hasn't looked at them yet.
  - Commits made on Codex carry only the developer's name, as ticket 05 left it.
  - No run reached a limit, and no sign-in renewal was noticed during one.
- Released as 0.24.0 on 2026-12-25, following `docs/releasing.md`: published, tagged, and installed in an empty project, where `isengard run --dry-run` works. The checks passed with the guide's stricter Git setting. The release notes say to upgrade every computer before committing `reserve`. The empty project had neither Codex nor `reserve`.
- Checked by eye by the developer on 2026-12-27, with the 0.26.0 build in a throwaway project with its own Isengard home: signing in, removing the sign-in and signing in again, the terminal question with real Codex limits, Palantír's Run dialog, and the disabled follow-up chat message. The developer's other Codex sign-ins were not touched.
- Found in that check:
  - During `isengard login codex`, Codex's own text suggests `codex login --device-auth` for a remote machine. Run as written, that signs in the developer's own Codex, not Isengard's, and `isengard login codex` has no option for it.
  - The quota lines in the terminal show times in UTC with milliseconds, while the pause messages use local date and time.
- One real ticket ran on Codex on 2026-12-27, with the 0.26.1 build: `local-quota-times/01`, in this repository.
  - The run records name Codex for both the implementer and the reviewer. The implementer committed after 5 minutes, and the reviewer changed nothing. Both retros resumed their agent sessions, and Isengard's check passed.
  - Closer review of the pull request, as the spec asks: no problem found. The tests were run again in three time zones, the two new tests fail on the old page, and both dialogs showed the right times with real quotas.
  - No run reached a limit, and no sign-in renewal was noticed.
