# Isengard brings an accepted branch up to date itself, and the merger runs only when something is wrong

*ADR 0028 has the merger's code analyzed before the push, in projects that set an analysis. The rest stands.*

ADR 0011 starts the merger whenever an accepted branch is behind the base. It rejected merging without an agent because Isengard didn't know how to run a project's tests. Since ADR 0016 it does, through `check`. In the merges recorded so far, most merger runs ended with exactly what Git makes on its own.

So when the branch is behind, Git merges the base into it and Isengard runs the project's check in a sandbox, with no agent. When both succeed, Isengard pushes, waits up to 20 minutes for the pull request's GitHub checks, and merges. The merger starts only on a conflict or a failed check, and Isengard runs the check again after it. After a failed check, Isengard first runs the check on the base alone. When the base fails too, it stops and says so.

A project with no `check` keeps what ADR 0011 describes: the merger runs whenever the branch is behind. A plan needs no check, since it holds only ticket files.

The merger no longer always runs on the primary provider. It takes the first provider that can run, in the order Isengard suggests them for tickets, with reserve providers last. Nobody is asked, because the need shows up in the middle of a merge, and `--provider` names one.

The core of ADR 0011 stays. Accepting covers only the code the human saw, so anything the merger changed needs a second look. Only a human starts a merge, by clicking, by typing the command or by telling a session to run it. A merge that fails before it pushes leaves the branch where it was.

This replaces what ADR 0011 says about when the merger runs, what ADR 0016 says about merges having no check, and what ADR 0023 and ADR 0024 say about the merger's provider.

## Considered options

- **Merge on Git's word when a project has no `check`**: rejected because nobody would then have tested the result.
- **Require `check` for merging a branch that is behind**: rejected because it would stop projects that work today.
- **Start the merger on every failed check**: rejected because on a broken base it would repair somebody else's problem inside the wrong pull request.
- **Check a branch that is already up to date too**: rejected because the same code was checked before the pull request opened or after a fix. A commit a human pushed by hand since then is left to them.
- **Keep the second click after GitHub's checks**: rejected because the human has already accepted that code.
- **Finish by itself when a quota resets**: rejected because it could merge hours later with nobody there.
- **Ask which provider to use, as for tickets and plans**: rejected because the merge would stop halfway to wait for an answer.
- **Detect whether a session typed the command**: rejected because Isengard can't tell reliably. A session passes the commit the human looked at, and Isengard refuses when the branch has moved.

## Consequences

Most merges need no tokens, no provider and no second click. They take longer, because the check runs, twice when it fails, and the project stays claimed until the merge ends.

Isengard's comment after a merger run can say what it verified, instead of repeating the agent.

Until this is built, merging works as ADR 0011 says. The provider part also waits for the Codex feature, and until then the merger stays on the primary.
