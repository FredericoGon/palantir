# 08: Upgrade the developer's projects to 0.16.0

**What to build:** every project of the developer that uses Isengard pins 0.16.0 exactly. See the spec's "Rollout" ("Upgrade the developer's projects that use Isengard"). Needs a human: the work happens in other repositories. This repo runs Isengard from its own build, so here it only needs `npm run build` in `engine/` after the merge.

**Blocked by:** 07

**Status:** done

- [x] Each project that uses Isengard pins 0.16.0 exactly
- [x] `isengard tickets` runs there without an error and reports schema version 6
- [x] Palantír shows each of them as before, with any kept branch as `branch-kept`

## Comments

- The spec doesn't list the projects, and this repo is public, so the ticket doesn't name them; the developer records which were upgraded here as "Project A", "Project B" and so on.
- 2026-12-18: Project A, Project B and the standards kit upgraded to 0.16.0 and merged. On each, `isengard tickets` ran without an error and reported schema version 6, and Palantír listed their tickets as before (none had a kept branch). This repo's engine was rebuilt for the release.
