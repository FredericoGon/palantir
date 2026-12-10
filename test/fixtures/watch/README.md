# Watch fixtures

Real output from an Isengard watch, run with the engine built from `main` after tickets 01 to 03 of `watch` (version 5 records, live status with a `watch` section), for Palantír's tests. Don't hand-edit these to fit a test; copy new real output instead.

All three projects come from one throwaway project run with real Claude Code, the pipeline `["implementer"]`, a local bare remote and a 1-minute interval. Their `runs.jsonl` is the same: `math/01` started by the watch and done, and `math/02` started by the watch and stopped at once with two Ctrl-Cs (`failed`). Each holds the live status at a different moment:

- `projects/watching/`: the restarted watch with `--max-tickets-per-day 2`, between checks. It has started 2 of 2 today and skips `math/01` (awaiting review), `math/02` (needs a human after failed) and `math/03` (daily cap of 2 reached). Its Sandcastle logs are here too.
- `projects/blind/`: the same watch after the remote was moved away: `fetchFailure` holds git's reason and since when. The watch wrote an empty `skipped` list at that check.
- `projects/stopped/`: after one Ctrl-C stopped that watch: no `watch` section is left.

The `pid` in each `watch` section is the watch's real process id, long gone. A test that needs a live watch has to write its own process's pid into a copy; read as they are, these show a watch whose process is gone.

The only change from the originals: the scratch folder in the failed fetch's reason is replaced by a path under `/home/dev`.
