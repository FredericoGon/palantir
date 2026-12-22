# 04: `projectLessons: "inbox"` keeps retros out of the project's files

**What to build:** a project can set `projectLessons` to `"inbox"`. Retros then leave the project's files alone and every project lesson they report goes to the lesson inbox. See part 3 of `.scratch/first-trial-fixes/spec.md`; the change to `retro.md` for every project is ticket 05.

- **Config:** new optional key `projectLessons` in `engine/src/config.ts` (and the `Config` type): `"commit"` (the default, today's behaviour) or `"inbox"`. Any other value is refused when the config loads, with a message naming the key and the two values.
- **Prompt:** with `inbox`, the retro prompt ends with an extra instruction: do not edit or commit any project file, and only report project lessons. `runRetro` in `engine/src/retro.ts` already takes `promptExtra`; the fixer already passes `RETRO_EXTRA` (`engine/src/adapters/fix-run.ts`), so its extra must be kept and the new instruction added after it.
- **Every retro:** pipeline roles and check fix-ups (`runTicket` in `engine/src/session.ts`), the planner (same path), the merger (`engine/src/merge.ts`) and the fixer (`engine/src/adapters/fix-run.ts`).
- **Where lessons go:** with `inbox`, every reported project lesson is written to the lesson inbox with `writeFinding`, whether or not the retro committed. Today a project lesson is kept back when the retro committed (session: the `projectLessons` list; merger: `after !== before`; fixer: `changedBranch`); that stays so for `commit`.
- **A retro that commits anyway:** its lessons still go to the inbox, and Isengard warns that the branch holds a retro commit, naming it. It doesn't remove the commit or change the outcome.
- **Docs:** `CONTEXT.md`, the Project lesson entry, mentions the setting. `engine/README.md` describes `projectLessons`. This repo's `.isengard/config.json` is not changed: it keeps `commit`.

Covers story 4.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] With `inbox`, the retro prompt of a pipeline role, the merger and the fixer ends with the instruction not to edit or commit project files and only report project lessons; the fixer's own extra is still there
- [x] With `inbox`, a reported project lesson reaches the lesson inbox for a pipeline role, the merger and the fixer
- [x] With `inbox`, a retro that commits anyway still sends its lessons to the inbox, and Isengard warns that the branch holds a retro commit without removing it
- [x] Without the key, or with `commit`, prompts and lesson handling are unchanged
- [x] An unknown value is refused when the config loads
- [x] `CONTEXT.md` and `engine/README.md` describe the setting
- [x] Tests cover each case above through `run`, `merge` and `fix` with fake agents, with `ISENGARD_HOME` set to a scratch folder to read the inbox; `npm run check` in `engine/` passes

## Comments

- Read `docs/agents/lessons.md` first: `runTicket`'s retro handling sits in the role loop at its lint limits, so put the "where does this lesson go" decision and the prompt extra in small helpers (for example in `engine/src/core/`) and call them in one line.
- The planner runs through `runTicket`, so it is covered with the pipeline roles; a separate planner test is not required by the spec.
- The decisions live in `engine/src/core/project-lessons.ts`: `retroExtra` (the role's own extra first, then the inbox instruction), `keepsBackLesson` (only `commit` keeps back a committed project lesson; the old conditions are passed in unchanged) and `warnOnRetroCommit`. `runTicket`, `runMerger` and the fixer call each in one line.
- The warning names the branch and the retro's commits (first 12 characters of each sha), and is printed through the command's `warn`. The commit stays and the outcome is unchanged (a merger retro commit still ends `look-again`, as with `commit`).
- `Config.projectLessons` is always set (default `"commit"`) rather than optional, so callers need no fallback.
- Tests: `test/retro.test.ts` (run), `test/merge.test.ts`, `test/fix.test.ts`, `test/project-config.test.ts` and `test/core-project-lessons.test.ts`. The fake agents print streams shaped like real Claude Code output, as the existing tests do; this change reads nothing new from them.
