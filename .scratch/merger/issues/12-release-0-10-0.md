# 12: Release Isengard 0.10.0

**What to build:** Isengard 0.10.0 is published to npm with the merger and `isengard merge`, following `docs/releasing.md`. Before publishing, real merges on a throwaway GitHub repository, started from Palantír's Merge button: an up-to-date branch, a clean merge, and a conflict with its comment and second merge, judging the quality of the resolution. Palantír runs on it from its own `engine/` build. Needs a human: publishing asks for the maintainer's two-factor approval.

**Blocked by:** 11

**Status:** done

- [x] The three real merges reach `merged`, `merged` and `look-again` then `merged`, and the resolution and its comment are judged sound
- [x] The engine README describes everything in the spec's "README" decision
- [x] The version is 0.10.0 and the release follows `docs/releasing.md`
- [x] It's published, tagged `isengard-v0.10.0`, and installs in a fresh project with `roles/merger.md` and `isengard merge` in its usage

## Comments

- Real merges started from Palantír's Merge button, with Palantír and the trial project both on this repository's engine at 0.10.0, on a private throwaway GitHub repository: an up-to-date branch merged with no agent; a branch behind with no conflict merged through the merger; a conflict (both sides added an export at the end of the same file) ended `look-again` with both exports kept, tests passing and a clear comment, and a second press merged it.
- The first `npm publish` failed in the tests: new merge tests read the bare test remote by folder, which a Git with `safe.bareRepository=explicit` refuses. Fixed before publishing (`--git-dir`); the published package is unchanged by it.
- Installed in a fresh project: `roles/merger.md` is there and `isengard merge` is in the usage.
