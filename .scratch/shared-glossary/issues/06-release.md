# 06: Final check and release

**What to build:** nothing in code. A human tries the whole feature once, then releases the next minor version of Isengard following `docs/releasing.md`. See "Release and Upgrades" in `.scratch/shared-glossary/spec.md`.

- **By hand, with a throwaway project, a made-up glossary and `ISENGARD_HOME` set to a scratch folder:** one real run on a ticket that uses a term the glossary lacks.
- **Release notes:** the `glossary` key, the check for a missing file, and glossary suggestions. No project needs a config change. A project that sets `glossary` needs this version on every machine that runs it.

Covers the release of stories 1 to 9.

**Blocked by:** 01, 02, 03, 04, 05

**Status:** ready-for-human

- [ ] The agent uses the glossary's terms, and the glossary file is unchanged
- [ ] The branch, its commits and its pull request text don't hold the glossary's path
- [ ] The missing term reaches the lesson inbox as a glossary suggestion, or the retro's reason for not reporting it is noted under `## Comments`
- [ ] The release notes name the setting, the check and the suggestions
- [ ] The release follows `docs/releasing.md`; the tests and `npm run check` in `engine/` pass on the release commit

## Comments

- A release needs the developer, for npm's two-factor step, so agents never pick this ticket up.
