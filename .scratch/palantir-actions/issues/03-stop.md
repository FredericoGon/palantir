# 03: `isengard stop`, and Ctrl-C in `isengard run` that stops after the current ticket

**What to build:** Ctrl-C in an `isengard run` session behaves as in a watch (spec, "Ctrl-C in `isengard run`"): the first SIGINT stops after the current ticket and prints so, the second stops at once, and the current ticket then ends as a failed session does today. A new command, `isengard stop [--now]` (spec, "`isengard stop [--now]`"), reads the live status and signals the watch's pid if a watch is alive, otherwise the running session's pid: one SIGINT without `--now`, two with it. It prints what it signalled and returns without waiting. With nothing alive it says so and exits 0. A pid that is gone counts as nothing alive.

**Blocked by:** none

**Status:** ready-for-agent

- [ ] One SIGINT stops an `isengard run` session after the current ticket; two stop it at once, the ticket ending as a failed session
- [ ] Sandcastle's own SIGINT handler no longer exits a `run` session at once once its sandbox is open (as the watch already handles it)
- [ ] `isengard stop` signals a live watch, or else a live session, once; `--now` twice
- [ ] With nothing alive, or a dead pid, `isengard stop` says so and exits 0
- [ ] The engine README describes `isengard stop` and the new Ctrl-C behaviour
- [ ] Tested through `run()` with an abort signal and through a `stop()` entry point against live status files naming a test process
