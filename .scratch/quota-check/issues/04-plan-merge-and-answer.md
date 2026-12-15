# 04: `plan`, `merge` and `answer` check the quota too

**What to build:** the other commands a human starts follow the same rules. A plan is refused or paused, a merge that needs the merger is refused before it changes anything, and an answer is always recorded even when the resume can't start. All three accept `--ignore-quota`. See the spec's "When it checks", "What happens when the quota is low" and "Settings and options".

**Blocked by:** 03

**Status:** ready-for-agent

- [ ] With the quota too low for the planner, `isengard plan <feature>` refuses with the reason, exits 1 and leaves no branch or record
- [ ] When a limit keeps the plan's reviewer from starting or finishing, the plan is paused with its branch kept. The same command after the reset continues from the reviewer and opens the pull request
- [ ] A plan whose planner hits a limit fails, its branch is removed, and the same command starts over
- [ ] `isengard plan` still refuses a feature whose plan branch is neither paused nor has an answer waiting to be resumed, and one whose plan has an open pull request
- [ ] With the quota too low for the merger, `isengard merge` refuses with the reason and exits 1. Nothing is changed, committed or pushed, locally or on the remote, and no record is written
- [ ] A merge that needs no agent doesn't read the quota
- [ ] A merger that hits a limit ends the merge `not-merged`, with the reason recorded
- [ ] A merge that `isengard run` or a watch resumes after an answer is checked too. When the quota is low it is skipped with the reason, keeps its answer, and doesn't count towards a watch's daily maximum
- [ ] `isengard answer` on a ticket with a low quota records the answer, says why the resume didn't start, and the next `isengard run` or watch check with enough quota resumes it
- [ ] `isengard answer` on a spec with a low quota records the answer and names the `isengard plan` command to run after the reset. That command resumes the plan from the role that asked
- [ ] `--ignore-quota` works on `plan`, `merge` and `answer`, and passes through to what `answer` resumes. `watch` refuses it
- [ ] `isengard tickets` shows a paused plan with the role, the limit and the reset time, also in `--json`
- [ ] The usage texts and the engine README cover the option and the three commands
- [ ] `npm run check`, `npm run typecheck` and `npm test` pass in `engine/`, and `npm test` passes at the root
