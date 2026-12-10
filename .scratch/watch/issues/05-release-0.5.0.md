# 05: Release Isengard 0.5.0

**What to build:** Isengard 0.5.0 is published to npm with `isengard watch`, `isengard retry` and version 5 records. Palantír runs on it. Before publishing, the engine is checked once end to end: real Claude Code on a throwaway repo with a local bare remote, a stub `gh` and a 1-minute interval, holding two tickets with 02 blocked by 01. Needs a human: publishing asks for the maintainer's two-factor approval.

**Blocked by:** 02, 03, 04

**Status:** done

- [x] End to end: the watch starts 01 and pushes its branch; merging 01 on the bare remote makes the watch start 02 at the next check, cut from the merged base; a failing ticket is skipped until `isengard retry`; the daily cap holds; Palantír shows the watch throughout
- [x] The engine README describes `isengard watch`, `isengard retry` and the version 5 records
- [x] The version is 0.5.0 and the release follows `docs/releasing.md`
- [x] It's published and installs in a fresh project
- [x] The release is tagged `isengard-v0.5.0`

## Comments

**Done on 2026-12-10.** Published `@fredericogon/isengard@0.5.0` from `main` and tagged it `isengard-v0.5.0`.

- **End to end, before publishing**, with the engine built from `main` and the default pipeline (implementer and reviewer): real Claude Code on a throwaway project with a local bare remote, a stub `gh`, a 1-minute interval and a cap of 4, with the project's own checkout on another branch with an uncommitted change, and Palantír from `main` on `PORT=4399`.
  - The watch ran 01, with 02 waiting on it, and pushed its branch. 03 was stopped at once with two Ctrl-Cs and recorded `failed`.
  - After 01 was merged on the bare remote, a new watch started 02, cut from the merged base, and skipped 03 as needing a human.
  - `isengard retry e2e/03`, run while the watch ran, made the next check start 03 (4 of 4 that day).
  - A ticket added on the remote then was held with "daily cap of 4 reached", in the terminal and in Palantír.
  - Palantír showed the watch, its count, skips and reasons at each step, and no watch once it was stopped. The project's own checkout was never touched.
- **Before the release**, the engine tests were given 30 seconds instead of 5, because git-heavy tests timed out about one run in three on a busy machine.
- 0.5.0 installs with `npm install --save-exact @fredericogon/isengard@0.5.0` in a fresh project; its dry run, `isengard retry` and `isengard watch`'s argument check work there.
