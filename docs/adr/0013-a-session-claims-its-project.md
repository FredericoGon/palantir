# A session claims its project before it does anything, and only a gone process loses its claim

Two sessions in one project do real damage. Each works out its ready tickets once, at the start, so a second session takes a ticket the first still has queued. Both then work on the same branch, and whichever ends first removes the worktree under the other's agent. They also overwrite each other's live status.

Commands used to look for a running session in the live status and write their own status later. In between, `isengard run` fetches and may wait minutes for a human to choose a provider, so a check alone leaves a gap. A session or a watch now claims the project in one atomic step, before it does anything else, and gives the claim up when it ends. `run`, `plan`, `merge`, `watch` and the resume that `answer` starts all claim. A watch holds one claim for as long as it is alive, and its sessions and merges work under it.

A claim names its process by id and by when that process started. It is stale only when that process is gone, or when its id now belongs to another process, as can happen after a reboot. The next command then takes the claim over and says so in one line. However long a session has been silent, it keeps its claim while its process exists.

A command that cannot claim starts nothing and says who holds the project: the process id, the command, when it started, and the ticket at work or that none has started. `isengard answer` still records a ticket's answer and leaves the resume for later. An answer on a spec is refused, unless the human asked not to resume. `isengard run --dry-run` refuses too, because its list would be wrong during a session, but it never claims. Commands that start no agents and don't write the live status (`tickets`, `quota`, `retry`, `stop`, `login`) neither claim nor refuse.

## Considered options

- **Check the live status at the start, as `plan` did**: rejected because two sessions can still overlap when the second starts before the first has written its status.
- **Check again just before writing the status**: rejected because a human could answer the provider question and only then be refused, and a small gap would remain.
- **Claim only after the provider is chosen**: rejected for the same late refusal. The cost is that a run left waiting at the question holds the project, so the refusal says so and `isengard stop` can end it.
- **Treat a claim as stale when the live status goes quiet**, as Palantír does to show a session as lost: rejected because a paused session or a sleeping computer would be overtaken, and then wake up beside the new session.
- **Clear a stale claim only by hand**: rejected because every crash would need a manual step.

## Consequences

The claim is a file of its own under `.isengard/`, separate from the live status. It is created and removed, never rewritten, so the live status stays the only file Isengard rewrites (ADR 0005). Whether a project is busy now comes from the claim; what the session is doing still comes from the live status. Palantír doesn't read the claim: while a run waits for a provider choice it shows the project as idle, and starting something there shows Isengard's refusal.

The claim covers one project folder on one machine, as the live status does. Two checkouts of the same repo can each run a session.
