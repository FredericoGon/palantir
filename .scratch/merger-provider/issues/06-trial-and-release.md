# 06: Trial the merger's choice of provider and release it

**What to build:** A developer tries the feature from the repository build in a throwaway project with two providers, the primary marked `"reserve": true`, and a scratch `ISENGARD_HOME` (see `docs/agents/working-on-palantir.md`): make a ticket's pull request conflict with the base, accept it, and merge. Check that the merger ran on the non-reserve provider, that the line said which and why, and that the run record has that provider.

Then release Isengard in a minor release after the ones that bring Codex and the merge flow, following `docs/releasing.md`. The release notes say that in a project with several providers, the merger no longer always uses the primary: it takes the first that can run, reserve ones last, and `isengard merge --provider <name>` names one. Record the trial's outcome with generic project labels only.

**Blocked by:** 05

**Status:** ready-for-human

- [ ] In a throwaway project with the primary in reserve, a conflicting merge ran the merger on the other provider, with the line and the run record to show it
- [ ] The release followed `docs/releasing.md`, as a minor release after the Codex and merge-flow releases, with the release notes above
- [ ] The release guide's git test command passed, and the published package installs and merges in a scratch project
