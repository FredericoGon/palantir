# A project can have every pull request analyzed before it opens, in a sandbox with no agent

Some projects accept a pull request, however small, only when a code analyzer accepts it. The analyzer needs a token. ADR 0016's check can't cover this: agents run those commands themselves, so they would need the token.

A project can now set `analysis`: commands, and the names of the environment variables they need. Isengard runs it after the check and before it pushes, for tickets, for fixes, for code the merger wrote, and for the final pull request. A project that doesn't set it works as before.

**It runs in its own sandbox, with no agent.** Only that sandbox gets the token. It isn't the host, for the reason in ADR 0016: the commands run code no human has seen. That code does run with the token present, so the token should allow little. With `no-sandbox` there is no wall, and the README says so.

**A refused change gets up to two fix-ups,** apart from the check's one, because tests added for coverage can bring new findings. After that the pull request opens as a draft and the ticket ends `check-failed`, as in ADR 0016.

**An analyzer that can't be reached doesn't stop the work.** Isengard sees only an exit code, so the project names the one that means this. The pull request then says that it wasn't analyzed.

**`isengard finish` analyzes the commit on `origin` and starts no agent.** This changes ADR 0019, which left the feature as a whole to the project's CI. A refusal opens nothing, since the feature branch is on `origin` already and no work is stranded. The developer can go ahead with `--skip-analysis`, and the pull request says so.

**An update that Git makes alone isn't analyzed.** Nobody wrote new code, and Isengard waits for the pull request's own checks before it merges (ADR 0026).

## Considered options

- **Put the analyzer in `check`**: rejected because agents would run it many times per ticket and need the token.
- **Only analyze the final pull request**: rejected because these projects ask it of every pull request, and a small change is the cheapest one to fix.
- **Run it on the host**: rejected as in ADR 0016.
- **Run it in the ticket's sandbox**: it would save a `setup`, but the agent's sandbox would hold the token while the agent works in it.
- **Leave it to a skill**: it would work, but nothing would make anyone use it.
- **Let the pull request open and have the fixer react to the analyzer there**: rejected because each round would then wait for the developer.
- **Treat every failure as a refusal**: rejected because an analyzer that is down would then cost two agent runs and leave a draft.
