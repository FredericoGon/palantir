# 09: Try the Docker checks by hand and release

**What to build:** nothing in code. Before the release, a human runs the Docker checks for real, then releases the next minor version of Isengard following `docs/releasing.md`. See "Testing Decisions" and "Release and Upgrades" in `.scratch/first-trial-fixes/spec.md`.

- **By hand, on a machine with Docker and a throwaway project set to `"sandbox": "docker"`:** one run with Docker stopped, one with the image missing, and one that works.
- **Release:** the next minor version of Isengard. The release notes name the two new keys (`ticketKey`, `projectLessons`), the Docker checks and the new pull request text. No existing project needs a config change.
- This repo keeps `projectLessons` at `commit` (the default), because `docs/agents/lessons.md` relies on it.

Covers the release of stories 1 to 6.

**Blocked by:** 01, 02, 03, 04, 05, 06, 07, 08

**Status:** ready-for-human

- [ ] A run with Docker stopped stops before any agent starts and says to start Docker
- [ ] A run with the image missing stops and gives the build command with the real image name
- [ ] A run with Docker ready works as before
- [ ] This repo's `.isengard/config.json` does not set `projectLessons: "inbox"`
- [ ] The release notes name `ticketKey`, `projectLessons`, the Docker checks and the pull request text
- [ ] The release follows `docs/releasing.md`; the tests and `npm run check` in `engine/` pass on the release commit

## Comments

- A release needs the developer, for npm's two-factor step, so agents never pick this ticket up.
