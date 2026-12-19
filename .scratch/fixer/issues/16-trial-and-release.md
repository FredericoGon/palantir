# 16: Trial the fixer, then release Isengard 0.17.0

**What to build:** a trial of the fixer on a throwaway GitHub project, from the command line and from Palantír, then Isengard 0.17.0 published following `docs/releasing.md`. See the spec's "Release and Upgrades" (steps 1 and 2) and the last paragraph of "Testing Decisions". Needs a human: real agent runs on GitHub, checks by eye, and npm's two-factor step.

In the spec's order:

1. Ship as 0.17.0, following `docs/releasing.md`; a developer publishes it.
2. Before publishing, run the trial with the merged `engine/` build (`ISENGARD_HOME` set to a scratch folder), on a throwaway GitHub project with a pull request that has real line threads (one outdated, one resolved), a comment on a whole file, a review summary and a plain comment. The trial covers, from both the command line and Palantír:
   - a fix from comments;
   - a fix from a note only;
   - a second fix after a reply in a handled thread;
   - a check that still fails;
   - an answered Question.

During the trial, check by eye on the demo and on the real project: the Fix dialog (comments to be sent, skipped ones and their reasons, the note box, a refusal), the "awaiting review · fixed" and "not fixed" chips, and the summary comment on GitHub (one entry per comment, the note's entry not quoting the note, the check's result).

**Blocked by:** 01, 02, 03, 04, 05, 06, 07, 08, 09, 10, 11, 12, 13, 14, 15

**Status:** done

- [x] The trial ran every case above, from the command line and from Palantír, on a pull request with the comments listed
- [x] `isengard fix --list` and the dialog sent only the developer's unresolved and unhandled comments and listed the rest with the right reasons
- [x] The summary comments answered every comment, never quoted the note, and the second fix left the handled thread alone until the reply
- [x] The check that still failed left the pull request a draft and the ticket `check-failed`; the answered Question carried on with the same comments and note
- [x] The dialog, the chips and the summary comment looked right by eye, on the demo and in the trial
- [x] The version is 0.17.0, and the release follows `docs/releasing.md`: published, tagged `isengard-v0.17.0`, and installs in a fresh project

## Comments

- The spec lists the release as step 1 and the trial as step 2, but says the trial comes "before publishing". The steps are kept in the spec's order here, and the trial is done before `npm publish`, as the kept-branches release did.
- What the trial finds wrong in the engine or Palantír is fixed in its own pull request before publishing, or filed as an idea.
- **Trial, 2026-12-19**, with the merged build, on a private throwaway project with two pull requests. All five cases passed from the command line and from Palantír. An agent posted the review comments through the developer's account, so comments by other people were not part of it (the tests cover those).
  - Command line: the fix from comments sent a review summary, two line threads (one outdated), a whole-file comment and a plain comment, and skipped the resolved thread. A reply reopened only its own thread. The failing check made the pull request a draft.
  - Palantír: the pull request was already a draft when the check failed again. The answered Question ended with a passing check and took it out of draft.
  - A reply sends the thread's earlier comments again, as the spec says, so the second summary also has an entry for each of them ("No change needed. Already fixed in commit …").
  - A failing check that only a human can repair makes the fixer ask a Question first. The ticket became `check-failed` after the answer said to leave it.
  - A setup command that failed gave "not fixed" with the command and its error, and left the pull request and the ticket as they were.
- Found by the trial and fixed with this note: in the Fix dialog, the reason the start button was off was at the bottom of the scrolling list, out of sight, and Isengard's own summaries were shown in full under "Skipped".
- Released 2026-12-19: 0.17.0 published, tagged and pushed, and installed in an empty project. The developer confirmed that the dialog, the chips and the summary comments look right.
