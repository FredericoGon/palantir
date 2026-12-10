# 03: The planner asks a Question on the spec, and `isengard answer <feature>` continues it

**What to build:** The planner or the reviewer asks by setting the spec's status to `needs-info` and adding `### Question <n>` under `## Questions` at the end of `spec.md`, committed on the plan branch, with no pull request opened. `isengard answer <feature>` (a feature name, no ticket number) finds the open Question on the plan branch, writes the answer under it, sets the spec back to `ready-for-planner`, and continues the pipeline from the role that asked, resuming its agent session where it can, exactly as for tickets (spec, "Questions on a spec"). It reuses the Question and answer functions in `engine/src/tickets.ts`. `--no-resume`, `--file` and standard input work as for tickets.

**Blocked by:** 02

**Status:** done

- [x] A fake planner that asks leaves the spec `needs-info` with its Question on the plan branch, and no pull request
- [x] `isengard answer <feature>` writes the answer into the spec, sets it to `ready-for-planner`, and continues from the role that asked
- [x] Answering a feature with no open Question refuses with the reason
- [x] The engine README describes Questions on a spec
- [x] Covered by tests (prior art: `questions.test.ts`, `answer.test.ts`)

## Comments

- `isengard answer <id>` treats an id without a `/` as a feature: the Question is the plan's (`<feature>/plan`), read from the spec on `sandcastle/<feature>/plan`. `withAnswer` and `parseAnsweredQuestion` take the ready status (`ready-for-planner` for a spec); `plan()` has a `resume` option that `answer` uses, and the answer prompt for a plan points at the spec.
- A plan is resumed only by `isengard answer`. So for a spec, a running session or watch makes `answer` refuse up front (unless `--no-resume`), instead of recording the answer and holding as it does for tickets. An answer recorded with `--no-resume` is not resumed later (`isengard plan` refuses while the branch exists); the README says so.
- No real planner output was available; tests use fake agents with a local bare remote.
