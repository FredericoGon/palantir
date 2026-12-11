# 12: Release Isengard 0.10.0

**What to build:** Isengard 0.10.0 is published to npm with the merger and `isengard merge`, following `docs/releasing.md`. Before publishing, real merges on a throwaway GitHub repository, started from Palantír's Merge button: an up-to-date branch, a clean merge, and a conflict with its comment and second merge, judging the quality of the resolution. Palantír runs on it from its own `engine/` build. Needs a human: publishing asks for the maintainer's two-factor approval.

**Blocked by:** 11

**Status:** ready-for-human

- [ ] The three real merges reach `merged`, `merged` and `look-again` then `merged`, and the resolution and its comment are judged sound
- [ ] The engine README describes everything in the spec's "README" decision
- [ ] The version is 0.10.0 and the release follows `docs/releasing.md`
- [ ] It's published, tagged `isengard-v0.10.0`, and installs in a fresh project with `roles/merger.md` and `isengard merge` in its usage
