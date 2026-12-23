# 04: Open an agent's log in the developer's terminal

**What to build:** a button in the activity panel opens the run's log in the terminal the developer has set on that computer. With none set, the button copies the command instead. See "Opening a terminal" and "Safety" in `.scratch/agent-activity/spec.md`, and the last paragraph of ADR 0009.

- **`terminal`** in `palantir.config.json`: a program and its arguments, with `{log}` for the log's path. `/state` says only whether it is set, or that it is wrong.
- **`POST /terminal`** takes a project and a log file name, checks both as `/activity` does, and starts the program directly, never through a shell. The terminal outlives Palantír.
- **Panel:** **Open in terminal**, or **Copy command** when none is set, or the configuration error. A program that fails to start shows why.
- **Demo:** the button only says that the demo has no log to open.
- **Docs:** `README.md` explains the setting and `{log}`, without naming a terminal nobody has tried; ticket 05 adds those.

Covers stories 11, 12 and 13, and the terminal part of 17.

**Blocked by:** 02

**Status:** ready-for-agent

- [ ] In the tests a small script stands in for the terminal and writes down its arguments; no test opens a real one
- [ ] A log path with spaces and quotes arrives as one argument, unchanged
- [ ] No setting, a setting that isn't a list of texts, one without `{log}`, a missing program, and a program that fails at once each give the answer the spec describes
- [ ] The program keeps running after the server stops
- [ ] Every file and project that `/activity` refuses is refused here too, and so is a request from another site; nothing is started
- [ ] No answer to the page contains the configured command
- [ ] The copied command is quoted correctly for a path with a space and a single quote
- [ ] `npm test` at the root passes

## Comments
