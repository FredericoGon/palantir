# Tickets fixtures

Real `isengard tickets --json` output, from the engine built from `main` after tickets 01 and 03 of `palantir-actions` were merged, for Palantír's tests. Don't hand-edit these to fit a test; copy new real output instead.

- `estimates-schema-10.json` was captured from `isengard tickets --json` in a throwaway project with six synthetic finished pipelines. It has a ready ticket with an estimate and a blocked ticket with a size.
- `projects/palantir/tickets.json`: this repo's own tickets at that point. Its states are `done`, `ready` (`palantir-actions/02` and `04`), `blocked` (05 and 06, with full ids in `blockedBy`) and `not-for-agent` (the `ready-for-human` tickets 07 to 09). It has no records here.
- `projects/notes-trial/`: a throwaway project with four tiny tickets, run once with real Claude Code and the pipeline `["implementer"]`, with no remote:
  - `notes/01` committed its work and failed at the push, so its branch exists: `awaiting-review`.
  - `notes/02` asked a Question that is still open: `waiting-for-answer`.
  - `notes/03` asked a Question, answered with `isengard answer notes/03 "English." --no-resume`: `answered` (`ready: true`).
  - `notes/04` ended with its status left `in-progress`, so the session recorded it `blocked`: `skipped`.

  `tickets.json` is the output after the answer; `.isengard/runs.jsonl` holds the session's records and the answer record, unchanged.

The `skipped` state for the watch's "needs a human after ..." only shows while a watch is alive, so neither project has it. Nothing was changed from the originals: neither file holds a path.
