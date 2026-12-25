# 06: Trial the merger's choice of provider and release it

**What to build:** A developer tries the feature from the repository build in a throwaway project with two providers, the primary marked `"reserve": true`, and a scratch `ISENGARD_HOME` (see `docs/agents/working-on-palantir.md`): make a ticket's pull request conflict with the base, accept it, and merge. Check that the merger ran on the non-reserve provider, that the line said which and why, and that the run record has that provider.

Then release Isengard in a minor release after the ones that bring Codex and the merge flow, following `docs/releasing.md`. The release notes say that in a project with several providers, the merger no longer always uses the primary: it takes the first that can run, reserve ones last, and `isengard merge --provider <name>` names one. Record the trial's outcome with generic project labels only.

**Blocked by:** 05

**Status:** done

- [x] In a throwaway project with the primary in reserve, a conflicting merge ran the merger on the other provider, with the line and the run record to show it
- [x] The release followed `docs/releasing.md`, as a minor release after the Codex and merge-flow releases, with the release notes above
- [x] The release guide's git test command passed, and the published package installs and merges in a scratch project

## Comments

- Trial on 2026-12-25, in private throwaway projects with real agents and a scratch Isengard home.
  - With the primary in reserve, conflicting merges printed "The merger runs on codex: next in turn.", and their run records say Codex.
  - When Codex was busy in another project, the merger ran on the reserve primary instead.
- Released as 0.24.0 on 2026-12-25, following `docs/releasing.md`: published, tagged, and installed in an empty project, where `isengard run --dry-run` works. The checks passed with the guide's stricter Git setting. Codex, the merge flow and this went out together in that one release, not in separate ones as planned.
- Second trial on 2026-12-25, with the published 0.24.0 in a scratch project: a merge whose check failed printed "The merger runs on codex: next in turn.", its run record says Codex, and the next merge finished the ticket.
