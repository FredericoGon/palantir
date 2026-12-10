# 05: Release Isengard 0.7.0

**What to build:** Isengard 0.7.0 is published to npm with the role files, the sharper roles and version 6 records. Palantír runs on it. Before publishing, each role is checked once with real Claude Code on a throwaway repo, and the maintainer moves the seven handled lessons from the lesson inbox to `lessons/done`. Needs a human: publishing asks for the maintainer's two-factor approval.

**Blocked by:** 03, 04

**Status:** ready-for-human

- [ ] One real run of the implementer and the reviewer on a throwaway repo behaves as before, with version 6 records carrying `roleHash`
- [ ] The engine README describes the role files, `roleHash` and version 6
- [ ] The version is 0.7.0 and the release follows `docs/releasing.md`
- [ ] It's published and installs in a fresh project
- [ ] The release is tagged `isengard-v0.7.0`
- [ ] The seven handled lessons are moved to `lessons/done`
