# A click on Merge accepts a pull request, and code the human hasn't seen needs a second one

*ADR 0026 replaces what this record says about when the merger runs. The rest stands.*

A human accepts a ticket's pull request either on GitHub, where Isengard isn't involved, or with `isengard merge <ticket>` (Palantír's Merge button). With the second, Isengard does the rest: it brings the branch up to date, merges the pull request and cleans up. The merger role runs only when the branch is behind `origin/<base>`. It merges the base into the branch, resolves conflicts and runs the tests; it never pushes, comments or merges the pull request. Isengard does those on the host with `gh`, so the sandbox still needs no GitHub credentials.

Accepting covers the code the human reviewed, and nothing else. So before merging, Isengard redoes the merge with Git alone (`git merge-tree`) and compares. When Git merges cleanly and the branch holds exactly that result, Isengard merges the pull request. When there were conflicts, or the agent changed anything else, Isengard pushes the updated branch, comments on the pull request with what was resolved and how, and stops with the outcome `look-again`. A second Merge finishes it. Isengard works this out itself rather than taking the agent's word.

Only a human starts a merge. The watch never does, though it may resume a merger whose Question was answered, which always ends in `look-again`. A merge that fails pushes nothing and puts the local branch back where it was, because the branch holds finished work.

## Considered options

- **The merger only updates the branch, and the human then merges on GitHub** (the original idea): rejected because it leaves the human two steps for one decision, and leaves the cleanup undone.
- **Merge straight through after resolving conflicts**: rejected because a wrong resolution would reach the base branch unseen. An automatic fix had already picked the wrong side of a conflict once.
- **Rebase the ticket branch**: rejected because it needs a force-push to a branch under review, can repeat the same conflict for each commit, and can detach review comments.
- **Merge a branch that is behind without an agent when Git finds no conflict** (chosen later, in ADR 0026, with the project's check): rejected because the result can still be broken, and Isengard doesn't know how to run a project's tests; only a role does.
- **A reviewer run after the merger**: left out for now because the human looks at exactly the resolved part; the merger checks the ticket's changes before and after itself.

## Consequences

Isengard comments on pull requests and merges them for the first time, always as the result of a human's command. It respects GitHub's own rules: it never bypasses checks or required reviews, and merges only the exact commit it expects. Palantír reads the state of open pull requests with `gh`, read-only, extending what ADR 0009 allowed for ideas.

Deleting a merged ticket's branch removes what used to stop `isengard run` from taking a ticket whose `done` hasn't reached the local base yet. Isengard therefore keeps the local branch until the local base has the merge, and `isengard run` skips a ticket already done on `origin/<base>`.
