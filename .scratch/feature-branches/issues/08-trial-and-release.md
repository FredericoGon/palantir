# 08: Try feature branches by hand and release

**What to build:** nothing in code. Before the release, a human tries this for real in a throwaway GitHub project, then releases the next minor version of Isengard following `docs/releasing.md`. See "Testing Decisions" and "Release and Upgrades" in `.scratch/feature-branches/spec.md`.

- **In a Git worktree:** a real agent run, once with `bwrap` and once with Docker. A worktree's `.git` is a file and not a folder, which the sandbox has to handle.
- **From start to end:** a small feature with a plan and at least two tickets, `isengard finish` run twice, and the final pull request merged with a squash.
- **Release:** the notes name `featureBranch`, `isengard finish` and version 8 of the `isengard tickets --json` output. Existing projects need no change.

Covers the release of stories 1 to 15.

**Blocked by:** 01, 02, 03, 04, 05, 06, 07

**Status:** done

- [x] An agent run in a worktree commits and opens its pull request, with `bwrap` and with Docker
- [x] The small feature reaches the base branch as one pull request, and the base branch didn't move before that
- [x] The second `isengard finish` keeps text added by hand
- [x] After the squash merge, `isengard finish` refuses because there is nothing left to bring
- [x] Palantír shows the worktree's tickets, and the note when no feature branch is checked out
- [x] A project without `featureBranch` works as before
- [x] The release follows `docs/releasing.md`; the tests and `npm run check` in `engine/` pass on the release commit

## Comments

- A release needs the developer, for npm's two-factor step, so agents never pick this ticket up.
- Trial on 2026-12-23, in a private throwaway GitHub project with real agents: a plan and two tickets, run from a Git worktree.
  - `bwrap` (Antigravity): the plan and ticket 01 were committed and opened their pull requests into the feature branch.
  - Podman (Claude Code) stood in for Docker, which that machine doesn't have: ticket 02 was committed and opened its pull request. **A run with real Docker is still to do**, so the first box stays open.
  - Four pull requests in all, and only the final one went to `main`, which didn't move before it. The rest of the ticked boxes were seen to work in the same project. The project without the setting was this one.
  - Found: a container image is named after the project's folder, so each worktree needs the image under its own name. The guide didn't say so; it does now.
- Released as 0.21.0 on 2026-12-23. The published version installs in an empty project, and `isengard run --dry-run` works there. Only the real Docker run is left.
- 2026-12-27, with the published 0.25.0 and real Docker (Colima on Linux), in a private throwaway copy of a Java project: a Claude Code run from a Git worktree committed, passed the project's check and opened its pull request into the feature branch. That was the last open box.
