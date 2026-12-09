# 07: Release Isengard 0.4.0

**What to build:** Isengard 0.4.0 is published to npm with Questions, `isengard answer`, resuming and version 4 records. palantir runs on it. Before publishing, the engine is checked once end to end: real Claude Code on a throwaway git repo with a ticket that can't be finished without a decision, answered from Palantír. Needs a human: publishing asks for the maintainer's two-factor approval.

**Blocked by:** 04, 06

**Status:** done

- [x] End to end: the real agent asks a Question, it's answered from Palantír, the same session continues, and a pull request opens with the Question and answer in the ticket file
- [x] The engine README describes Questions, `isengard answer` and the version 4 records
- [x] The version is 0.4.0 and the release follows `docs/releasing.md`
- [x] It's published and installs in a fresh project
- [x] The release is tagged `isengard-v0.4.0`

## Comments

**Done on 2026-12-09.** Published `@fredericogon/isengard@0.4.0` from `main` and tagged it `isengard-v0.4.0`.

- **End to end, before publishing**, with the engine built from `main`: real Claude Code ran the default pipeline on a throwaway repo whose ticket contradicts its `CONTEXT.md`. The implementer asked Question 1. It was answered from Palantír with "Answer and resume". The implementer resumed in the same agent session, the reviewer and both retros ran, and the ticket ended `done`. Isengard pushed the branch, with the Question and answer in the ticket file, and called `gh pr create` for it. The push went to a local bare remote and `gh` was a stub that recorded the call, so no throwaway repository was created on GitHub. Projects A and B open real pull requests in tickets 08 and 09.
- **Before the release commit**, one engine test was still saying no role may mention `ready-for-human`, which the follow-up to ticket 05 had made out of date. It was fixed first (`Fix the role-text test for ready-for-human`).
- The first `npm publish` failed with `404` because the maintainer's npm login had expired. After `npm login` it published.
- 0.4.0 installs with `npm install --save-exact @fredericogon/isengard@0.4.0` in a fresh project. Its dry run writes no `.isengard/` files, and the installed package carries the Question instructions.
