# One repo for Palantír and Isengard, on an unforked Sandcastle

Palantír (the interface) and Isengard (the engine that runs agents on tickets) live together in this one public repo, because they change together and have one maintainer. Isengard stays installable and usable without Palantír, so it can run in other projects, at work and in CI. Isengard depends on Sandcastle as an unmodified npm package rather than a fork: Sandcastle is a fast-moving 0.x library that already exposes what Isengard needs (runs, stream events, token usage, cancellation, session resume), and a fork would mean rebasing on upstream forever. Anything genuinely missing goes upstream as a pull request.

Nothing project-specific is committed here. Each project keeps its own Isengard settings in its own repo, the same way Palantír's place mapping lives in a gitignored config file.

## Considered options

- **Fork Sandcastle and add the features there**: rejected because of the ongoing rebase cost on a 0.x library.
- **Two repos (engine and interface)**: rejected for now because features usually touch both; revisit if others want Isengard without Palantír.
- **Keep a hand-written script in each project**: this is what we're moving away from; two existing projects had already drifted into two different orchestrators.
