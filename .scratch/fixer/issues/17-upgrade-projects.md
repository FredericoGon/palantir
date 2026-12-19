# 17: Upgrade the projects to Isengard 0.17.0

**What to build:** every project of the developer that uses Isengard pins 0.17.0 exactly, and Palantír keeps working throughout. See the spec's "Release and Upgrades" (steps 3 and 4). Needs a human: the work happens in other repositories. This repo runs Isengard from its own build, so here it only needs `npm run build` in `engine/` after the merge.

- Upgrade Project A, Project B and the remaining projects that use Isengard. No configuration change is needed to upgrade.
- A project listing a provider without default models sets the `fixer` model (under that provider's settings) before fixing that provider's tickets.
- Palantír works with projects on older versions throughout, without the Fix button.

**Blocked by:** 16

**Status:** ready-for-human

- [ ] Project A, Project B and every other project that uses Isengard pin 0.17.0 exactly, with no configuration change needed to load
- [ ] `isengard tickets` runs in each without an error and reports schema version 7
- [ ] Any project listing a provider without default models has a `fixer` model set for it before a fix on that provider
- [ ] Palantír shows each project as before during the upgrades, with the Fix button only on projects at 0.17.0 or later

## Comments

- This repo is public, so the ticket names only "Project A" and "Project B"; the developer records the others here the same way.
