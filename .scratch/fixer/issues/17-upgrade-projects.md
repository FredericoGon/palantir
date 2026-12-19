# 17: Upgrade the projects to Isengard 0.17.0

**What to build:** every project of the developer that uses Isengard pins 0.17.0 exactly, and Palantír keeps working throughout. See the spec's "Release and Upgrades" (steps 3 and 4). Needs a human: the work happens in other repositories. This repo runs Isengard from its own build, so here it only needs `npm run build` in `engine/` after the merge.

- Upgrade Project A, Project B and the remaining projects that use Isengard. No configuration change is needed to upgrade.
- A project listing a provider without default models sets the `fixer` model (under that provider's settings) before fixing that provider's tickets.
- Palantír works with projects on older versions throughout, without the Fix button.

**Blocked by:** 16

**Status:** done

- [x] Project A, Project B and every other project that uses Isengard pin 0.17.0 exactly, with no configuration change needed to load
- [x] `isengard tickets` runs in each without an error and reports schema version 7
- [x] Any project listing a provider without default models has a `fixer` model set for it before a fix on that provider
- [x] Palantír shows each project as before during the upgrades, with the Fix button only on projects at 0.17.0 or later

## Comments

- This repo is public, so the ticket names only "Project A" and "Project B"; the developer records the others here the same way.
- Upgraded 2026-12-19: Project A, Project B and the standards kit, the only other projects that use Isengard, pin 0.17.0, each through its own merged pull request. No configuration changed. Every ticket has the same state as on 0.16.0.
- No project needs a `fixer` model: every provider in use has a default one.
- Palantír listed the same tickets on 0.16.0 and 0.17.0. None of the projects had an open ticket pull request, so no Fix button was on screen: the page's own button code was run on their live data instead. It gives a working button on 0.17.0, and on 0.16.0 a disabled one that names the version it needs.
