# 05: Release Isengard 0.7.0

**What to build:** Isengard 0.7.0 is published to npm with the role files, the sharper roles and version 6 records. Palantír runs on it. Before publishing, each role is checked once with real Claude Code on a throwaway repo, and the maintainer moves the seven handled lessons from the lesson inbox to `lessons/done`. Needs a human: publishing asks for the maintainer's two-factor approval.

**Blocked by:** 03, 04

**Status:** done

- [x] One real run of the implementer and the reviewer on a throwaway repo behaves as before, with version 6 records carrying `roleHash`
- [x] The engine README describes the role files, `roleHash` and version 6
- [x] The version is 0.7.0 and the release follows `docs/releasing.md`
- [x] It's published and installs in a fresh project
- [x] The release is tagged `isengard-v0.7.0`
- [ ] The seven handled lessons are moved to `lessons/done`

## Release notes

- Real run: the hash-trial session behind `test/fixtures/role-hash/` ran both roles with real Claude Code on a throwaway repo (version 6 records, `roleHash` on each run, the ticket reached its pull request). The released roles give the same hashes: implementer `5812b4d53758`, reviewer `e35b317bf4ac`.
- Published as `@fredericogon/isengard@0.7.0`, tagged `isengard-v0.7.0`. Installed in a fresh project: the role files are in the package, the hashes match, and `isengard run --dry-run` runs.
- Palantír runs Isengard from its own `engine/` build, which is 0.7.0.
- Left to the maintainer: move the seven handled lessons from the lesson inbox to `lessons/done` (on the maintainer's machine, outside this repo).
