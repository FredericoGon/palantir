# 06: Release Isengard 0.3.0

**What to build:** Isengard 0.3.0 is published to npm with retros, version 3 records and Isengard's home. palantir runs on it. Needs a human: publishing asks for the maintainer's two-factor approval.

**Blocked by:** 01, 02

**Status:** done

- [x] The engine README describes retros, the `retro` setting, Isengard's home and the version 3 record
- [x] The version is 0.3.0 and the release follows `docs/releasing.md`
- [x] It's published and installs in a fresh project
- [x] The release is tagged `isengard-v0.3.0`

## Comments

**Done on 2026-12-08.** Published `@fredericogon/isengard@0.3.0` from `main` and tagged it `isengard-v0.3.0`. The first publish stopped in `prepublishOnly`: three tests ran git inside the bare test remote by working folder, which git refuses when `safe.bareRepository` is `explicit`. They now name it with `--git-dir`, and pass with and without that setting. The release installs with `npm install --save-exact @fredericogon/isengard@0.3.0` in a fresh project, its dry run writes no `.isengard/` files, and the installed package carries the retro, Isengard's home and the implementer's real-output rule.
