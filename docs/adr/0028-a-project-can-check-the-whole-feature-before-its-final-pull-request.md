# A project can check the whole feature on the developer's machine before its final pull request

ADR 0019 leaves checking the feature as a whole to the project's CI. Some projects need a code analyzer to accept the change before it may reach the base branch. The analyzer needs a token, and finding out only once the final pull request is open means that the whole team was asked too soon.

A project can now list a final check under `finalCheck`. `isengard finish` runs it after everything else it verifies and before it opens or refreshes the final pull request. When it fails, no pull request opens or changes. Projects that don't set it keep what ADR 0019 describes.

**It runs once per feature, not per ticket.** Ticket pull requests go into the feature branch, where nothing is final yet.

**Isengard runs it on the host, in the developer's folder and environment.** ADR 0016 rejected the host for the ticket check, because that runs code no human has seen. By the time a feature is finished, the developer has reviewed and merged every ticket. The host also keeps the token away from the agents' prompts and sandboxes. With `no-sandbox` there is no such wall, and the README says so.

**The folder must be exactly what is on `origin`,** so that the commit that passed is the one the pull request shows.

**No agent fixes a failure.** The developer commits a fix or adds tickets, as after a final review.

**A failure always stops, and only the developer can go ahead without the check.** Isengard sees an exit code and can't tell a refused feature from an analyzer that didn't answer. `--skip-final-check` goes ahead, and the pull request says so.

## Considered options

- **Put the analyzer in `check`**: rejected because agents run those commands themselves, several times per ticket, and would need the token.
- **Run it before each ticket's pull request**: rejected because it is slow, and a ticket may leave something for the next one to complete.
- **Leave it to a skill**: it would work, but nothing would make anyone use it, and `isengard finish` is already the one command that opens the final pull request.
- **Run it in a sandbox**: rejected because the token would have to go into it.
- **Run it in a temporary worktree**: rejected because installed packages and files that Git ignores would be missing.
- **Start the fixer when it fails**: left out for now. ADR 0019 gives the final pull request no agent, and what an analyzer reports is often a choice between more work and an accepted exception.
- **Open a draft when it fails**, as for a ticket: rejected because a ticket's draft keeps an agent's work from being stranded, while a feature branch is already on `origin`.
- **Go ahead by itself when the analyzer can't be reached**: rejected because Isengard can't tell that case apart.
