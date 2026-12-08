# Retro fixtures

Real output from Isengard 0.3.0-engine runs with retros, for Palantír's tests. Don't hand-edit these to fit a test; copy new real output instead.

- `projects/retro-trial/`: a throwaway project run with real Claude Code. Its one ticket needed a tool the sandbox lacks, so the implementer blocked and its retro reported a setup issue. The push failed (the project has no remote), so the ticket record says `failed`.
- `projects/palantir/`: this repo's own session for `retros/02`: an implementer that committed and a reviewer with no commits, both with retros that found nothing.
- Each run has two Sandcastle logs: the run's own, and its retro's (`…-retro.log`).
- `isengard-home/`: an Isengard home (`ISENGARD_HOME`). The setup issue was written by the retro-trial run. The two role lessons were written by Isengard's own `writeFinding` from lessons a human found, with session `manual`.

The only change from the originals: the developer's home folder in log paths is replaced by `/home/dev`.
