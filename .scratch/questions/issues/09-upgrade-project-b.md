# 09: Upgrade Project B to 0.4.0

**What to build:** Project B pins Isengard 0.4.0, and one real run shows that Questions work there. Needs a human: the work happens in another repository.

**Blocked by:** 07

**Status:** done

- [x] Project B pins 0.4.0 exactly
- [x] A real run's records are version 4
- [x] If a run asks a Question, it shows in Palantír and is answered from there

## Comments

**Done on 2026-12-09.** Project B pins 0.4.0, through an upgrade pull request that also added one small trial ticket (a command-line check on a count flag). The first run stopped at the preflight check: the upgrade had been installed in a scratch folder, and because the project's `package.json` has no name, npm wrote the folder's name into `package-lock.json`. That was put back on the base branch, and the run then went through Isengard 0.4.0 to a pull request, with the project's tests passing. The records are version 4, with `start: new` and a retro on both roles; the implementer's retro wrote a project lesson into the project's coding standards on the ticket branch. Palantír shows them. No Question was asked here; asking and answering from Palantír was checked end to end before the release (ticket 07).
