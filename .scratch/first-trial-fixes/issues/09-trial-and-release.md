# 09: Try the Docker checks by hand and release

**What to build:** nothing in code. Before the release, a human runs the Docker checks for real, then releases the next minor version of Isengard following `docs/releasing.md`. See "Testing Decisions" and "Release and Upgrades" in `.scratch/first-trial-fixes/spec.md`.

- **By hand, on a machine with Docker and a throwaway project set to `"sandbox": "docker"`:** one run with Docker stopped, one with the image missing, and one that works.
- **Release:** the next minor version of Isengard. The release notes name the two new keys (`ticketKey`, `projectLessons`), the Docker checks and the new pull request text. No existing project needs a config change.
- This repo keeps `projectLessons` at `commit` (the default), because `docs/agents/lessons.md` relies on it.

Covers the release of stories 1 to 6.

**Blocked by:** 01, 02, 03, 04, 05, 06, 07, 08

**Status:** done

- [x] A run with Docker stopped stops before any agent starts and says to start Docker
- [x] A run with the image missing stops and gives the build command with the real image name
- [x] A run with Docker ready works as before
- [x] This repo's `.isengard/config.json` does not set `projectLessons: "inbox"`
- [x] The release notes name `ticketKey`, `projectLessons`, the Docker checks and the pull request text
- [x] The release follows `docs/releasing.md`; the tests and `npm run check` in `engine/` pass on the release commit

## Comments

- A release needs the developer, for npm's two-factor step, so agents never pick this ticket up.
- 2026-12-23, Docker checks tried by hand with the real CLI in throwaway projects, on a Mac (0.21.0) and on Linux (0.22.0), both with Colima:
  - Docker stopped and image missing: both stop before any branch or run record, with the expected message. An image built for another user and a missing token are caught too.
  - Docker ready, on the Mac: the implementer, the reviewer and their retros ran in the container and the work was committed on the ticket's branch. The run then failed at the pull request step, because the throwaway project's origin was a local repository and not GitHub.
  - Opening a pull request after a run in real Docker is still to be seen: it is the open box of `.scratch/feature-branches/issues/08-trial-and-release.md`.
- Released as 0.20.0 on 2026-12-22. The published version installs in an empty project, and `isengard run --dry-run` works there.
