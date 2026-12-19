# 16: Trial the fixer, then release Isengard 0.17.0

**What to build:** a trial of the fixer on a throwaway GitHub project, from the command line and from Palantír, then Isengard 0.17.0 published following `docs/releasing.md`. See the spec's "Release and Upgrades" (steps 1 and 2) and the last paragraph of "Testing Decisions". Needs a human: real agent runs on GitHub, checks by eye, and npm's two-factor step.

In the spec's order:

1. Ship as 0.17.0, following `docs/releasing.md`; a developer publishes it.
2. Before publishing, run the trial with the merged `engine/` build (`ISENGARD_HOME` set to a scratch folder), on a throwaway GitHub project with a pull request that has real line threads (one outdated, one resolved), a review summary, a plain comment, and a comment from another account. The trial covers, from both the command line and Palantír:
   - a fix from comments;
   - a fix from a note only;
   - a second fix after a reply in a handled thread;
   - a check that still fails;
   - an answered Question.

During the trial, check by eye on the demo and on the real project: the Fix dialog (comments to be sent, skipped ones and their reasons, the note box, a refusal), the "awaiting review · fixed" and "not fixed" chips, and the summary comment on GitHub (one entry per comment, the note's entry not quoting the note, the check's result).

**Blocked by:** 01, 02, 03, 04, 05, 06, 07, 08, 09, 10, 11, 12, 13, 14, 15

**Status:** ready-for-human

- [ ] The trial ran every case above, from the command line and from Palantír, on a pull request with the comments listed
- [ ] `isengard fix --list` and the dialog sent only the developer's unresolved and unhandled comments and listed the rest with the right reasons
- [ ] The summary comments answered every comment, never quoted the note, and the second fix left the handled thread alone until the reply
- [ ] The check that still failed left the pull request a draft and the ticket `check-failed`; the answered Question carried on with the same comments and note
- [ ] The dialog, the chips and the summary comment looked right by eye, on the demo and in the trial
- [ ] The version is 0.17.0, and the release follows `docs/releasing.md`: published, tagged `isengard-v0.17.0`, and installs in a fresh project

## Comments

- The spec lists the release as step 1 and the trial as step 2, but says the trial comes "before publishing". The steps are kept in the spec's order here, and the trial is done before `npm publish`, as the kept-branches release did.
- What the trial finds wrong in the engine or Palantír is fixed in its own pull request before publishing, or filed as an idea.
