# 05: Retros report sandbox problems as setup issues, and guesses as guesses

**What to build:** `engine/roles/shared/retro.md`, which every retro reads in every project, says that a problem caused by the sandbox is a `setup-issue`, not a `project-lesson`, with examples: a stale build file, a container limit, or cut-off output. It also says to report a cause nobody confirmed as a guess. See part 3 of `.scratch/first-trial-fixes/spec.md`, "For every project".

Covers story 4 (in part: fewer wrong project lessons).

**Blocked by:** None (can start immediately)

**Status:** done

**Size:** small

- [x] `engine/roles/shared/retro.md`, under "What each finding is", says that a problem the sandbox caused is a `setup-issue`, with the three examples from the spec
- [x] It says to report a cause nobody confirmed as a guess
- [x] The text holds no project names, paths or ticket details
- [x] Existing tests that read the retro prompt or hash role files still pass, updated where they pin the text; `npm run check` in `engine/` passes

## Comments

- Decision: "report a cause as a guess" is worded as saying so in the finding's `cause` or `detail` (for example "probably"), since the `<retro>` JSON has no field for it and the spec adds none.
- Added a test in `engine/test/retro.test.ts` that pins the sandbox-to-setup-issue rule, its three examples and the guess rule in the shared retro prompt. The retro prompt is read from the role file, so the role hashes (`hashRoleText`) follow the edit and needed no change.
