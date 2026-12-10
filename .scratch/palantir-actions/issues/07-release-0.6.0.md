# 07: Release Isengard 0.6.0

**What to build:** Isengard 0.6.0 is published to npm with `isengard tickets`, `isengard run <ticket>`, `isengard stop` and the new Ctrl-C behaviour. Palantír runs on it. Before publishing, it is checked once end to end (spec, "Testing Decisions"): real Claude Code on a throwaway repo with a local bare remote and a stub `gh`, driven from Palantír. Needs a human: publishing asks for the maintainer's two-factor approval.

**Blocked by:** 05, 06

**Status:** ready-for-human

- [ ] End to end from Palantír: Run a single ready ticket, Stop it now and see it fail, Retry it, Run ready tickets, Start a watch and Stop it after the current ticket; the tickets list shows each change, and the ideas load
- [ ] The engine README describes the new commands
- [ ] The version is 0.6.0 and the release follows `docs/releasing.md`
- [ ] It's published and installs in a fresh project
- [ ] The release is tagged `isengard-v0.6.0`
