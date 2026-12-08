# 08: Release Isengard 0.2.0

**What to build:** Isengard 0.2.0 is published to npm with correct token totals, version 2 records and the live status. Projects can then upgrade. Needs a human: publishing asks for the maintainer's two-factor approval.

**Blocked by:** 02, 03, 04

**Status:** done

- [x] The engine README describes the version 2 record format and the live status file
- [x] The version is 0.2.0 and the release follows `docs/releasing.md`
- [x] It's published and installs in a fresh project
- [x] The release is tagged `isengard-v0.2.0`

## Comments

**Done on 2026-12-08.** Published `@fredericogon/isengard@0.2.0` from `main` and tagged it `isengard-v0.2.0`. It installs with `npm install --save-exact @fredericogon/isengard@0.2.0` in a fresh project, and its dry run writes no `.isengard/` files.

The registry also lists `0.0.0-stage`: two files, 344 bytes, created a minute before 0.1.0, during the first publish. It isn't the `latest` tag, so installs never pick it up.
