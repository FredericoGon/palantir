# A watch runs ready tickets from its own checkout of the remote, one at a time, and never retries on its own

> Changed in part by [ADR 0014](0014-low-quota-pauses-work.md): a watch continues a paused ticket after the reset and retries a first role that hit a limit once.
>
> Changed in part by [ADR 0019](0019-a-project-can-collect-each-feature-on-its-own-branch.md): in a project that uses feature branches, a watch follows one feature branch instead of the base branch.

`isengard watch`, started in one project, runs until it is stopped. Every few minutes (5 by default) it fetches the remote and works out which tickets are ready, counting a blocker done when it is `done` on `origin/<base>`, which is what "its pull request has been merged" means. It runs each ready ticket as an ordinary session, one at a time, cutting ticket branches from `origin/<base>`. It works from a worktree of the project at `.isengard/base/` that it owns and resets to `origin/<base>` after each fetch, so the developer's checkout is never touched and may be on any branch with any changes. Records, logs and the live status go where `isengard run` writes them. Pushes and pull requests follow Isengard's usual rules (ADR 0003).

An unattended loop must not burn tokens on its own. The watch never starts a ticket again whose last attempt failed, committed nothing or stopped; that block lifts when the ticket's file changes on `origin/<base>` or when a human runs `isengard retry <ticket>`. It starts at most a set number of tickets a day (10 by default, resumes after an answer included). A fetch that fails starts nothing and is retried at the next check. Questions wait for an answer while the watch carries on with other tickets.

While a watch is alive in a project, `isengard run` refuses, and `isengard answer` records the answer and leaves the resume to the watch, so two sessions never work one project. The live status gains a `watch` section (last and next check, tickets started today, what it skips and why) that Palantír shows. Starting and stopping a watch from Palantír is left to Palantír actions.

## Considered options

- **Watch from the developer's checkout, pulling the base branch**: rejected because it would pull underneath the developer and could only start tickets while their checkout was on the base branch and clean.
- **GitHub webhooks or the GitHub API**: rejected because a webhook needs an endpoint reachable from outside the machine, and both tie Isengard to one host. `git fetch` works with any remote and costs almost nothing when nothing changed.
- **One watch for every project**: rejected because one project's failures, limits and remote problems would hold up the others.
- **Several tickets at once**: left to running several tickets at once, which will apply to `run` and `watch` alike.

## Consequences

Readiness can read either the local base branch (`isengard run`) or `origin/<base>` (a watch). Records gain a `retry` kind. The configuration gains an optional `watch` block (`intervalMinutes`, `maxTicketsPerDay`). The live status gains the `watch` section, so a watch counts as a running session for anything that checks.
