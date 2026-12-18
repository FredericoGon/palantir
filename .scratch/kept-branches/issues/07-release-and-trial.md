# 07: Release Isengard 0.16.0 and try kept branches

**What to build:** Isengard 0.16.0 is published to npm with the `branch-kept` state and the new `retry`, following `docs/releasing.md`, and a trial shows it working from a terminal and from Palantír. See the spec's "Rollout". Needs a human: publishing asks for the developer's two-factor approval, and the trial needs real agent runs and a look at Palantír.

In the spec's order:

1. Trial the merged `engine/` build in a throwaway project (with `ISENGARD_HOME` set to a scratch folder), before anything is published: a ticket whose later role fails after committing, then `isengard retry` from a terminal and from Palantír; a ticket that ends `blocked`; a project with Isengard installed and no runs.
2. Once the trial passes, release as 0.16.0, with the developer's 2FA.

**Blocked by:** 01, 02, 03, 04, 05, 06

**Status:** done

- [x] The version is 0.16.0, and the release follows `docs/releasing.md`: published, tagged `isengard-v0.16.0`, and installs in a fresh project
- [x] A ticket whose later role failed after committing shows as `branch-kept` ("failed after committing") in `isengard tickets` and in Palantír, with its branch and commit count, and no pull request is looked up
- [x] `isengard retry` from a terminal started it over: the commits are in the failed-branch ref it named, the branch is gone locally and on the remote, and the next run ran it from its first role
- [x] Palantír's Retry on another kept branch confirmed with the commit count and started it over the same way
- [x] A ticket that ended `blocked` shows as `branch-kept` ("stopped without finishing or asking") with its status
- [x] A project with Isengard installed and no runs appears in Palantír with "No runs yet" and its tickets, and its first run starts from there
- [x] The engine README covers everything in the spec's "Documentation" decision

## Comments

- The trial comes before the release, as in the spec, so a problem found in the trial doesn't cost a published version.

- Trial on 2026-12-18 with real Claude Code runs (Haiku) in throwaway projects: every check above passed. It found one wording slip, "1 commits", fixed before the release in cd212d5. Released as 0.16.0 the same day.
