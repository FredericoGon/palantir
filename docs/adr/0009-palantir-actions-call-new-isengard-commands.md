# Palantír's actions are new Isengard commands, and Palantír only reads tickets and ideas

Palantír lets a human start, stop and retry work on a project, and see its features, tickets and ideas. Each action is a call to the project's own installed Isengard (ADR 0003), so Isengard gains the commands Palantír needs, and a terminal can do everything Palantír can:

- `isengard run <ticket>` runs just that ticket, and refuses if it isn't ready. `isengard run` with no ticket still runs every ready ticket.
- `isengard stop` stops whichever is alive in the project, a session or a watch, after the current ticket. `isengard stop --now` aborts the current run, as a second Ctrl-C does.
- `isengard tickets --json` lists every feature and ticket with its status, whether it is ready, and why not (blocked by which ticket, waiting for an answer, awaiting review, or skipped until a retry). The rules for readiness stay in Isengard alone.

Palantír starts these detached, so a run or watch outlives Palantír restarting, and their output goes to a log file under `.isengard/`. Palantír learns what happens only from the live status and records, as it does for work started in a terminal. It offers Run, Run ready tickets and Start watch only while nothing is alive in the project, and Stop and Retry otherwise; Isengard still refuses on its own if two requests race. Every action that starts agents asks for confirmation and shows the project's configured values that will apply; Palantír has no fields to override them. A project on an Isengard too old for a command shows the action greyed out with the version it needs.

Reading is not changing state, so Palantír reads spec and ticket files itself to display them, and fetches a project's open ideas itself with `gh issue list --label idea`. It fetches ideas only when asked, caches them for 5 minutes, and never writes to GitHub. An idea has a Copy button that puts a short prompt on the clipboard for starting a grilling session on it in a Claude session opened by hand.

## Considered options

- **Palantír signals the session's pid itself to stop it**: rejected because Palantír would be changing state without Isengard, and a terminal user would have no stop from another shell.
- **Palantír works out readiness from `.scratch/` itself**: rejected because readiness depends on ticket branches, the local base or `origin/<base>`, and the watch's skips, and two copies of those rules would drift.
- **An `isengard ideas` command**: rejected because ideas are a backlog for humans, not something Isengard runs.
- **Palantír keeps the processes it starts as children**: rejected because restarting Palantír would kill a run.

## Consequences

Palantír's ticket list is keyed by ticket id: status and readiness from `isengard tickets --json`, run history from records. Ideas need a GitHub remote and a signed-in `gh`; without them Palantír shows a note instead. Dismissing a Question without answering it is left out. A finished run's conversation is opened by an Isengard command of its own (ADR 0021).

One action is not an Isengard command: opening a run's log in the developer's own terminal. It changes nothing in the project, so Isengard has no part in it. Palantír starts only the program set in its own local configuration, and only on a log it already lists.
