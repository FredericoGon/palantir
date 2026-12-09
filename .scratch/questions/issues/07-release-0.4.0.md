# 07: Release Isengard 0.4.0

**What to build:** Isengard 0.4.0 is published to npm with Questions, `isengard answer`, resuming and version 4 records. palantir runs on it. Before publishing, the engine is checked once end to end: real Claude Code on a throwaway git repo with a ticket that can't be finished without a decision, answered from Palantír. Needs a human: publishing asks for the maintainer's two-factor approval.

**Blocked by:** 04, 06

**Status:** ready-for-human

- [ ] End to end: the real agent asks a Question, it's answered from Palantír, the same session continues, and a pull request opens with the Question and answer in the ticket file
- [ ] The engine README describes Questions, `isengard answer` and the version 4 records
- [ ] The version is 0.4.0 and the release follows `docs/releasing.md`
- [ ] It's published and installs in a fresh project
- [ ] The release is tagged `isengard-v0.4.0`
