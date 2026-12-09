# 03: `isengard run` and `isengard answer` give way to a running watch

**What to build:** While a watch is alive in the project (its live status `watch` section names a live pid), `isengard run` refuses with "A watch is running in this project (pid <n>). Stop it with Ctrl-C in its terminal first." and starts nothing, and `isengard answer` records the answer, starts nothing, and prints "A watch is running in this project; it will resume <ticket> at its next check." The watch then resumes the answered ticket at its next check, from the role that asked, as `isengard run` does. A watch whose pid is gone counts as not running, so a crashed watch never blocks `run` or `answer`.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] `isengard run`, including `--dry-run`, refuses with the message above while a watch is alive
- [ ] `isengard answer` records the answer, starts nothing and says the watch will resume the ticket
- [ ] The watch resumes an answered ticket at its next check, from the role that asked, in the asking run's agent session where it can
- [ ] A watch whose process is gone blocks nothing
- [ ] The engine README says how `run` and `answer` behave while a watch runs
- [ ] Tested through `run()`, `answer()` and `watch()` with a fake agent that supports resume
