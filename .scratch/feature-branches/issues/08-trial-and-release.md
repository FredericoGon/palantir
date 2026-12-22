# 08: Try feature branches by hand and release

**What to build:** nothing in code. Before the release, a human tries this for real in a throwaway GitHub project, then releases the next minor version of Isengard following `docs/releasing.md`. See "Testing Decisions" and "Release and Upgrades" in `.scratch/feature-branches/spec.md`.

- **In a Git worktree:** a real agent run, once with `bwrap` and once with Docker. A worktree's `.git` is a file and not a folder, which the sandbox has to handle.
- **From start to end:** a small feature with a plan and at least two tickets, `isengard finish` run twice, and the final pull request merged with a squash.
- **Release:** the notes name `featureBranch`, `isengard finish` and version 8 of the `isengard tickets --json` output. Existing projects need no change.

Covers the release of stories 1 to 15.

**Blocked by:** 01, 02, 03, 04, 05, 06, 07

**Status:** ready-for-human

- [ ] An agent run in a worktree commits and opens its pull request, with `bwrap` and with Docker
- [ ] The small feature reaches the base branch as one pull request, and the base branch didn't move before that
- [ ] The second `isengard finish` keeps text added by hand
- [ ] After the squash merge, `isengard finish` refuses because there is nothing left to bring
- [ ] Palantír shows the worktree's tickets, and the note when no feature branch is checked out
- [ ] A project without `featureBranch` works as before
- [ ] The release follows `docs/releasing.md`; the tests and `npm run check` in `engine/` pass on the release commit

## Comments

- A release needs the developer, for npm's two-factor step, so agents never pick this ticket up.
