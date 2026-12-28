# A project can collect each feature on its own branch, which reaches the base branch in one pull request

*ADR 0028 lets a project have the whole feature analyzed before the final pull request opens. The rest stands.*

By default the spec, the plan and every ticket reach the base branch on their own. Some projects need a feature to stay in one piece, so that it can be held back or cherry-picked as a whole. A project can now set `featureBranch`, a branch name pattern such as `feature/{feature}`. Each of its features then has a feature branch that collects the spec, the plan and the tickets, and reaches the base branch in one pull request. A project that doesn't set it works exactly as before.

**Tickets keep their own pull requests.** Each ticket, and the plan, still has a branch and a small pull request, into the feature branch. Merging it is what makes the ticket done and unblocks the next one, so the fixer, the merger, drafts and Questions work as they do today.

**The choice is made once per project,** in the committed configuration, so that no machine and no feature can forget it.

**The developer creates the feature branch with plain Git,** before the spec is committed, because the spec and any glossary or decision changes belong to the feature too. Isengard finds the branch by its name. When it is missing or not checked out, Isengard refuses and prints the command to run.

**Isengard works on the feature that its folder has checked out,** and a watch on the one that was checked out when it started. To work on several features at once, the developer gives each its own Git worktree. Each worktree is a project folder of its own, with its own claim, watch and records (ADR 0013). Worktrees are optional, and Isengard neither creates nor removes them.

**On a feature branch, Isengard runs, plans and merges only that feature's work.** The branch also holds other features' tickets that were on the base branch, and running one of those would send its work to the wrong place.

**The developer opens the final pull request with one command,** when they consider the feature finished. It refuses while a ticket isn't done on the feature branch, leaving aside tickets marked `wontfix`. Running it again refreshes the open pull request's list of tickets. The project's own CI checks the feature as a whole, and the pull request says that Isengard checked only the tickets.

**The developer brings the base branch into the feature branch by hand,** with a merge and never a rebase, because open ticket branches are built on its commits. Isengard says when the feature branch is behind, and won't open the final pull request while the two conflict.

**The final pull request is merged on GitHub,** by whoever the project lets decide and with the method it prefers. `isengard merge` stays for tickets and plans. Changes asked for in its review are committed to the feature branch by the developer, or become new tickets.

## Considered options

- **Set `baseBranch` to a hand-made branch in `config.local.json`**: it worked in a trial, but it has to be changed for every feature and on every machine, and forgetting it sends work to the base branch.
- **Tickets go into the feature branch without a pull request, and only the final one is reviewed**: rejected because a mistake in an early ticket would be found only after later tickets were built on it, and because the fixer, the merger and drafts all need a pull request to work on. Merging ticket pull requests automatically could be added later.
- **Let one feature differ from its project**: left out until a project needs it.
- **Isengard creates the feature branch when it plans**: rejected because the spec is committed before that.
- **One session or watch that covers every feature branch**: rejected because readiness, the watch and the overview would each have to handle several bases at once, while a worktree per feature gives the same result without that.
- **Isengard creates and removes the worktrees**: left out for now. The developer copies the files Git ignores by hand, and loses a feature's run records when removing its worktree.
- **Open the final pull request automatically, or as a draft from the start**: rejected because Isengard isn't running when the last ticket is merged on GitHub, because only the developer knows whether another ticket is needed, and because an early draft tells the whole team too soon.
- **Let the merger role bring the base branch in**: left out for now. It stops for a review on the ticket's pull request, and a feature branch has none until the end.
- **Run the project's check on the whole feature first**: rejected because CI already does it on the final pull request, and no role is there to fix a failure.
- **Let `isengard fix` work on the final pull request**: rejected because its comments come mostly from other people, whom the fixer ignores on purpose (ADR 0018).
- **A blocked status that `run` and `watch` skip**: rejected because leaving the feature branch alone is enough: Isengard only works where the branch is checked out, and the base branch holds nothing to undo.
