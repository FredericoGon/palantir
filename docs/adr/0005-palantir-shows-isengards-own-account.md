# Palantír shows Isengard's own account of its work, not guesses from logs

Palantír used to work out everything from Sandcastle's log text: a run's role from its name, its outcome from log wording, and "running" from how recently the log changed. That text isn't a stable interface, and it knows nothing about tickets, pipelines, sessions or pull requests. Palantír now takes facts from Isengard itself. For what is happening now, that is Isengard's live status for the session. For what happened, it is Isengard's run records and ticket records. A run's record is the source of truth for its role, model, outcome, duration and tokens. Sandcastle's logs are read only for the live detail of what an agent is doing (its recent actions), and for projects that use Sandcastle without Isengard. Those projects keep today's log-based view, without tokens.

## Considered options

- **Keep parsing logs and add tokens from records**: rejected because outcomes and roles would still rest on log wording, and Palantír still couldn't see sessions, queued or skipped tickets.
- **Records only**: rejected because a record is only written once a run ends, so Palantír couldn't show what is happening now.

## Consequences

Isengard has to write each run's record when that run ends, not when the ticket's pipeline ends. It also writes a ticket record for the pull request, and keeps a live status file up to date during a session. Each of these is a format other tools depend on, so each carries a schema version. Records stay append-only. The live status is the only file Isengard rewrites. Tokens come from Isengard adding up every assistant message's usage, because the figure Sandcastle reports is the last message's only.
