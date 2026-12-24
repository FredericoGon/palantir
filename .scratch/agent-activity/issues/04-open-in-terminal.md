# 04: Open an agent's log in the developer's terminal

**What to build:** a button in the activity panel opens the run's log in the terminal the developer has set on that computer. With none set, the button copies the command instead. See "Opening a terminal" and "Safety" in `.scratch/agent-activity/spec.md`, and the last paragraph of ADR 0009.

- **`terminal`** in `palantir.config.json`: a program and its arguments, with `{log}` for the log's path. `/state` says only whether it is set, or that it is wrong.
- **`POST /terminal`** takes a project and a log file name, checks both as `/activity` does, and starts the program directly, never through a shell. The terminal outlives Palantír.
- **Panel:** **Open in terminal**, or **Copy command** when none is set, or the configuration error. A program that fails to start shows why.
- **Demo:** the button only says that the demo has no log to open.
- **Docs:** `README.md` explains the setting and `{log}`, without naming a terminal nobody has tried; ticket 05 adds those.

Covers stories 11, 12 and 13, and the terminal part of 17.

**Blocked by:** 02

**Status:** done

- [x] In the tests a small script stands in for the terminal and writes down its arguments; no test opens a real one
- [x] A log path with spaces and quotes arrives as one argument, unchanged
- [x] No setting, a setting that isn't a list of texts, one without `{log}`, a missing program, and a program that fails at once each give the answer the spec describes
- [x] The program keeps running after the server stops
- [x] Every file and project that `/activity` refuses is refused here too, and so is a request from another site; nothing is started
- [x] No answer to the page contains the configured command
- [x] The copied command is quoted correctly for a path with a space and a single quote
- [x] `npm test` at the root passes

## Comments

- `/state` reports `config.terminal` as `{ configured: boolean, error: string | null }` (never the configured command or arguments). `POST /terminal` maps spawn errors by `err.code` (instead of forwarding Node's `err.message`, which embeds the command) and redacts configured command tokens from early stderr output so no response to the page leaks the configured command.
- `POST /terminal` shares `resolveRunLog` with `GET /activity` so both apply identical project/file/symlink/retro/regular-file refusals, and uses `fromOwnPage` (`application/json`, localhost `Host`, same-origin `Origin`).
- To catch immediate failures while guaranteeing the terminal outlives Palantír without `SIGPIPE`, `POST /terminal` spawns detached with `shell: false` and stdout/stderr pointed at a mode-0600 temporary file whose descriptor is closed in the parent immediately after spawn, waits briefly (`PALANTIR_TERMINAL_WAIT_MS`, default 500 ms), then unrefs the child and removes the temp directory (an exit with code 0 within the wait window also counts as success for client-server terminal launchers).
- `palantir.config.example.json` was left without a `terminal` entry and `README.md` documents `terminal` and `{log}` without naming untried terminals; ticket 05 adds examples verified by hand on Linux and macOS.
- `scan()` now skips non-regular entries ending in `.log` (such as directories named `*.log`) instead of failing with `EISDIR`.
