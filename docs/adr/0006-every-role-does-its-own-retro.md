# Every role does its own retro, in the same agent session

At the end of every run, Isengard resumes that run's agent session with a retro prompt, so the role looks back at its own work while it still has the whole run in context: every command it ran, which ones failed and their output. There is no retro role, and no retro of the pipeline as a whole. The retro instructions are one text owned by Isengard and shared by every role (ADR 0002), not repeated in each role's description.

A retro can find a project lesson, a role lesson, a setup issue, or nothing. It looks at every command that failed and gives it a cause and a verdict, because a failure can be expected (a test written to fail first), something the agent should do differently, or something only a human can fix. Isengard keeps the retro's tokens apart from the run's, and a retro that fails never changes the ticket's outcome.

## Considered options

- **A retro role at the end of the pipeline**: rejected because the pipeline stops at the first role that commits nothing, so a retro would skip exactly the runs that went wrong, and a separate agent would have to rebuild each run from logs instead of remembering it.
- **Retro instructions inside each role's description, done before the role finishes**: rejected because a run that crashes or gets blocked may never reach them, the retro's tokens would be mixed with the work's, and every role description would repeat the same text.

## Consequences

Retros need an agent provider that can resume a session (Claude Code, Codex and Pi can). With any other provider the retro is skipped, and the run record says so.
