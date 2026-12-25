# 13: Trial the new merge, then release

**What to build:** a trial in a throwaway project that checks what the fakes can't, then a minor release of Isengard. See the spec's "Testing Decisions" (the trial) and "Release and Upgrades". Needs a human: it needs real agent runs, GitHub, and npm's two-factor step.

In the spec's order:

1. Trial before the release, in a throwaway project with `check` set, with this repository's engine build and `ISENGARD_HOME` set to a scratch folder:
   - a clean merge of a branch that is behind: merged with no agent;
   - a conflict: the merger resolves it, the check runs, and the merge ends `look-again`;
   - a check the merge breaks: the base check passes, the merger fixes it, and the check runs again;
   - a repository with GitHub checks: Isengard waits for them and merges with no second click.

   Watch Palantír's step line during each, and look at the comment and records afterwards.
2. Release as the next minor version, following `docs/releasing.md`. It needs no change to any project's configuration. The release notes say that a branch that is behind is now checked by Isengard and merged without an agent when the check passes, and that a merge can take as long as the project's check plus up to 20 minutes for GitHub. Palantír can be updated before or after the projects.

**Blocked by:** 01, 02, 03, 04, 05, 06, 07, 08, 09, 10, 11, 12

**Status:** ready-for-human

- [x] The clean merge merged with no run record and no agent
- [x] The conflict ended `look-again`, with a comment giving each check command's result and no output
- [x] The broken check led to a base check, one merger run and a second check, and the record holds `merge.check`, `merge.baseCheck` and `merge.agent`
- [x] The repository with GitHub checks merged after the checks passed, with no second click
- [ ] Palantír showed each step in words
- [x] The release follows `docs/releasing.md` (published, tagged, installs in a fresh project), and its notes say what the spec asks

## Comments

- The spec puts the trial before the release, and this ticket keeps that order.
- The trial's tests are the real runs themselves; this ticket adds no automated test.
- Trial on 2026-12-25, in private throwaway projects with real agents and a scratch Isengard home.
  - Clean merge: the check passed and no agent ran. The ticket's own record says `agent: false`, and there is no merger run.
  - Conflict: the merger resolved it, the check passed, and the merge ended `look-again`. The comment lists `npm test: passed`, without output.
  - Broken check: the check failed, the base's check passed, one merger run fixed it, and the second check passed.
  - GitHub checks: a failing check was refused. With a passing one, Isengard waited and merged with no second click. Where GitHub ran no checks, it merged after about two minutes.
  - Also seen: a base whose own check fails stopped the merge without starting the merger, and the merger asked a Question when two changes disagreed.
- Released as 0.24.0 on 2026-12-25, following `docs/releasing.md`: published, tagged, and installed in an empty project, where `isengard run --dry-run` works. The checks passed with the guide's stricter Git setting.
- **Still to do:** see Palantír's step line for the other steps during a real merge. Only the one for the merger resolving was seen live. Palantír's Merge button wasn't tried either: the merges ran from the terminal.
