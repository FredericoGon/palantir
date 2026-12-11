# 07: Release Isengard 0.8.0

**What to build:** Isengard 0.8.0 is published to npm with the planner. Palantír runs on it. Before publishing, the planner plans one small spec with real Claude Code on a throwaway repo, through to its tickets pull request, and a human reviews the split's quality. Needs a human: publishing asks for the maintainer's two-factor approval.

**Blocked by:** 05, 06

**Status:** done

- [x] One real plan on a throwaway repo reaches a `<feature>: tickets` pull request whose split a human finds sound
- [x] The engine README describes everything in the spec's "README" decision
- [x] The version is 0.8.0 and the release follows `docs/releasing.md`
- [x] It's published and installs in a fresh project
- [x] The release is tagged `isengard-v0.8.0`

## Release notes

- Real plans: three specs in a throwaway repo were planned with real Claude Code (the plan-trial sessions behind `test/fixtures/planner/`). Each reached a `<feature>: tickets` pull request. One went through a Question on the spec, an answer and a resume. The reviewer judged each split sound: every user story lands in a ticket, and the tickets chain by their blockers.
- Published as `@fredericogon/isengard@0.8.0` and tagged `isengard-v0.8.0`. A fresh install includes `roles/planner.md`, and its usage lists `isengard plan <feature>`.
- Palantír runs Isengard from its own `engine/` build, which is 0.8.0.
