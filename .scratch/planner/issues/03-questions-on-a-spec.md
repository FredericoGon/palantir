# 03: The planner asks a Question on the spec, and `isengard answer <feature>` continues it

**What to build:** The planner or the reviewer asks by setting the spec's status to `needs-info` and adding `### Question <n>` under `## Questions` at the end of `spec.md`, committed on the plan branch, with no pull request opened. `isengard answer <feature>` (a feature name, no ticket number) finds the open Question on the plan branch, writes the answer under it, sets the spec back to `ready-for-planner`, and continues the pipeline from the role that asked, resuming its agent session where it can, exactly as for tickets (spec, "Questions on a spec"). It reuses the Question and answer functions in `engine/src/tickets.ts`. `--no-resume`, `--file` and standard input work as for tickets.

**Blocked by:** 02

**Status:** ready-for-agent

- [ ] A fake planner that asks leaves the spec `needs-info` with its Question on the plan branch, and no pull request
- [ ] `isengard answer <feature>` writes the answer into the spec, sets it to `ready-for-planner`, and continues from the role that asked
- [ ] Answering a feature with no open Question refuses with the reason
- [ ] The engine README describes Questions on a spec
- [ ] Covered by tests (prior art: `questions.test.ts`, `answer.test.ts`)
