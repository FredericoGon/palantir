# Question fixtures

Real output from an Isengard engine run built from `main` after tickets 01 to 03 of `questions` (version 4 records), for Palantír's tests. Don't hand-edit these to fit a test; copy new real output instead.

`projects/questions-trial/` is a throwaway project run with real Claude Code and the pipeline `["implementer"]`. Each of its three tickets needed a key only the maintainer has, so each implementer asked Question 1. Then:

- `services/01`: answered with `isengard answer`, then picked up by the next `isengard run`, which resumed the asking run's agent session (`start: resumed`). The resumed run marked the ticket done and its retro ran. The push failed (the project has no remote), so its last ticket record says `failed`.
- `services/02`: never answered, so its Question is still open.
- `services/03`: answered from standard input but not resumed yet (that run stopped at `--max-tickets 1`), so its Question is answered and it waits for the next run.

Answering didn't resume anything, because ticket 04 wasn't built yet, so both `answer` records have `resumed: false`.

Each Sandcastle log is named after its role and ticket, so the resumed run of `services/01` appended to the same log as the run that asked (two `--- Run started` sections), and its retro has its own `…-retro.log`. The asking runs have no retro log, because the retro is skipped when a run asks.

Nothing was changed from the originals: they hold no home-folder paths.
