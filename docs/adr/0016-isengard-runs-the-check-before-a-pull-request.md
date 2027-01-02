# Isengard runs the project's check before it opens a pull request, gives one fix-up, and never opens a normal pull request on a failing check

*ADR 0028 adds an analysis after the check, for projects that set one. The rest stands.*

A project that adopts a coding-standards kit has one check command, and its guidance tells agents to run it. Nothing makes them, so a run can still open a pull request whose check fails, and the developer finds out in review.

A project now lists its check commands in `.isengard/config.json` under `check`. When the list is there, Isengard runs every command, inside the ticket's sandbox, after the last role and its retro and before it opens the pull request. Running them inside the sandbox matters: the commands run code the agents wrote. When a command fails, the last role gets one fix-up: Isengard resumes its session with the failing commands and their output, then checks again. If the check still fails, Isengard opens a **draft** pull request that names the failing commands, and the ticket ends `check-failed`. So a normal pull request never opens on a failing check, and the work is never stranded on a branch with nothing to review.

The gate covers tickets that are about to get a pull request, `done` or `ready-for-human`. _(ADR 0026 changes this for merges.)_ Plans and merges are left out for now: a plan's pull request holds only ticket files, and the merger already waits for the pull request's own checks.

## Considered options

- **Find the check by itself (`npm run check` when `package.json` has it)**: rejected because it would turn the gate on, unasked, in projects whose `check` isn't meant for agents. It also doesn't fit projects without npm, or with the check in a subfolder.
- **Run the check on the host**: rejected because the commands run agent-written code with the developer's full rights.
- **Stop with no pull request when the check fails**: rejected because the ticket would then look awaiting review with nothing to review.
- **Ask a Question when the check fails**: rejected because a failing check rarely needs a human's decision, only more work.
- **Several fix-ups**: rejected for now because each costs a full agent turn. One fix-up that sees every failure (all commands run, even after one fails) catches most of them.

## Consequences

When `check` is set, the implementer and the reviewer leave the full check to Isengard, even when they changed code. Repeating it in each role cost time and tokens, and Isengard runs the same commands anyway. Both roles still run the fast checks on the files they changed and the tests that cover the change, and the reviewer tries the changed behaviour against real data where it can. The cost is that more first checks may fail, and the last role then has one check fix-up to solve it. The fixer still runs the check itself.

The ticket record gains a `check` object, and the tickets gain the outcome `check-failed`, which needs a human: the watch never retries it on its own. The fix-up is a run of the last role, with its own run record, retro and quota check. A low quota pauses the ticket, and continuing it runs the check again first. When `check` is set, each ticket role's prompt names the commands and says whether to run them. Failing output stays in the local records, never in the pull request, which may be public.
