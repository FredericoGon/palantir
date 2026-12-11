# Planner fixtures

Real output from Isengard built from `main` after tickets 01 to 04 of `planner`, for Palantír's tests. Don't hand-edit these to fit a test; copy new real output instead.

`projects/plan-trial/` is a throwaway project (a tiny `textstats` CLI) with a local bare remote and a stub `gh` for `pr create`, where `isengard plan` ran with real Claude Code (planner on Opus, reviewer on Sonnet):

- `textstats`: planned into three tickets, its pull request opened, then the plan branch merged into `main`: `planned`, with tickets `textstats/01` (`ready`), `02` and `03` (`blocked`).
- `report`: a thin spec. The planner asked Question 1 on the spec; it was answered with `isengard answer report "..."`, and the planner resumed its session, wrote two tickets and the pull request opened. The plan branch is not merged: `awaiting-review`.
- `languages`: a thin spec. The planner asked Question 1 on the spec, still open: `waiting-for-answer`.
- `later`: a spec marked `ready-for-planner` that was never planned: `ready`.

Files:
- `tickets.json`: `isengard tickets --json` (version 2) after the above.
- `.isengard/runs.jsonl`: every record of those sessions (version 6, plan runs under `<feature>/plan`, the `answer` record, ticket records with `startedBy` `plan` and `answer`).
- `.sandcastle/logs/`: the Sandcastle logs of those runs and their retros.

The only change from the originals: the trial folder's path was replaced with `/home/dev/plan-trial`. The `answered` plan state isn't here, since an answer that resumes moves on at once; the engine's tests cover it.
