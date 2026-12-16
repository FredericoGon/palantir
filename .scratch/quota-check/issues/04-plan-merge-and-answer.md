# 04: `plan`, `merge` and `answer` check the quota too

**What to build:** the other commands a human starts follow the same rules. A plan is refused or paused, a merge that needs the merger is refused before it changes anything, and an answer is always recorded even when the resume can't start. All three accept `--ignore-quota`. See the spec's "When it checks", "What happens when the quota is low" and "Settings and options".

**Blocked by:** 03

**Status:** done

- [x] With the quota too low for the planner, `isengard plan <feature>` refuses with the reason, exits 1 and leaves no branch or record
- [x] When a limit keeps the plan's reviewer from starting or finishing, the plan is paused with its branch kept. The same command after the reset continues from the reviewer and opens the pull request
- [x] A plan whose planner hits a limit fails, its branch is removed, and the same command starts over
- [x] `isengard plan` still refuses a feature whose plan branch is neither paused nor has an answer waiting to be resumed, and one whose plan has an open pull request
- [x] With the quota too low for the merger, `isengard merge` refuses with the reason and exits 1. Nothing is changed, committed or pushed, locally or on the remote, and no record is written
- [x] A merge that needs no agent doesn't read the quota
- [x] A merger that hits a limit ends the merge `not-merged`, with the reason recorded
- [x] A merge that `isengard run` or a watch resumes after an answer is checked too. When the quota is low it is skipped with the reason, keeps its answer, and doesn't count towards a watch's daily maximum
- [x] `isengard answer` on a ticket with a low quota records the answer, says why the resume didn't start, and the next `isengard run` or watch check with enough quota resumes it
- [x] `isengard answer` on a spec with a low quota records the answer and names the `isengard plan` command to run after the reset. That command resumes the plan from the role that asked
- [x] `--ignore-quota` works on `plan`, `merge` and `answer`, and passes through to what `answer` resumes. `watch` refuses it
- [x] `isengard tickets` shows a paused plan with the role, the limit and the reset time, also in `--json`
- [x] The usage texts and the engine README cover the option and the three commands
- [x] `npm run check`, `npm run typecheck` and `npm test` pass in `engine/`, and `npm test` passes at the root

## Comments

- `TICKETS_SCHEMA_VERSION` stays at `4` (raised in ticket 03, not yet released) and `FeatureEntry` adds `planPaused: PausedEntry | null` alongside the new `"paused"` value in `PLAN_STATES`, matching `TicketEntry`'s `paused` shape.
- When `isengard answer` checks the quota and starts a resume immediately, it passes `firstRoleQuotaChecked: true` (for `run` / `plan`) or `quotaChecked: true` (for `merge`) so the first resumed role's quota is not read twice back-to-back while later roles (such as a reviewer) still read a fresh quota unless `--ignore-quota` was passed.
- When a spec's open Question was asked by the `merger` (rather than `planner` or `reviewer`), `isengard answer` with low quota names `isengard merge <feature>/plan` to run after the reset, and `isengard plan` refuses branches whose answered Question belongs to `merger`.
- `numenor baseline --shrink` removed 7 now-stale lint/type baseline entries in `src/cli.ts`, `src/overview.ts`, and `src/plan.ts`.
