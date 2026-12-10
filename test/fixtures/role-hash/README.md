# Role hash fixtures

Real output from one Isengard session, run with the engine built from `main` after tickets 01 to 03 of `role-files` (role files, version 6 records with `roleHash`, the sharper roles), for Palantír's tests. Don't hand-edit these to fit a test; copy new real output instead.

`projects/hash-trial/` is a throwaway project with one ticket (`n/01`, count the words in a file), run once with real Claude Code, the pipeline `["implementer", "reviewer"]`, a local bare remote and a stub `gh` for `pr create`. The ticket reached its pull request.

- `.isengard/runs.jsonl`: two version 6 run records, the implementer (`committed`, `roleHash` `5812b4d53758`) and the reviewer (`no-commits`, `roleHash` `e35b317bf4ac`), each with its retro, and the ticket record (`done`). Each hash matches one computed separately from the installed role files.
- `.sandcastle/logs/`: the four Sandcastle logs of that session (both roles and their retros).

Every run in this session used the same role text, so a hash that changes between runs is not in these files. Older record versions are covered by the other fixture folders. Nothing was changed from the originals: none of the files holds a path.
