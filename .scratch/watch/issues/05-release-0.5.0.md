# 05: Release Isengard 0.5.0

**What to build:** Isengard 0.5.0 is published to npm with `isengard watch`, `isengard retry` and version 5 records. Palantír runs on it. Before publishing, the engine is checked once end to end: real Claude Code on a throwaway repo with a local bare remote, a stub `gh` and a 1-minute interval, holding two tickets with 02 blocked by 01. Needs a human: publishing asks for the maintainer's two-factor approval.

**Blocked by:** 02, 03, 04

**Status:** ready-for-human

- [ ] End to end: the watch starts 01 and pushes its branch; merging 01 on the bare remote makes the watch start 02 at the next check, cut from the merged base; a failing ticket is skipped until `isengard retry`; the daily cap holds; Palantír shows the watch throughout
- [ ] The engine README describes `isengard watch`, `isengard retry` and the version 5 records
- [ ] The version is 0.5.0 and the release follows `docs/releasing.md`
- [ ] It's published and installs in a fresh project
- [ ] The release is tagged `isengard-v0.5.0`
