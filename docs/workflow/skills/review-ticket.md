# Review a ticket

> Reference copy, for reading only. Its scripts and paths are not in this repo.

**When it runs:** Review an agent's finished ticket or pull request. Use when the developer says "agent done", asks to review a ticket's PR, or goodnight reaches its review step.

Return a verdict on a specific pull request commit. A review permits local inspection and verification. Ask before changing the PR, posting findings or merging it. When called by `goodnight`, return the verdict to that workflow, which already defines when it can fix or merge.

## 1. Find the ticket and pin the commit

- Read the project's workflow and review rules. Resolve the named ticket or PR from GitHub and, when configured, Isengard's ticket list. With no ID, use the PR already in the conversation or the only finished ticket awaiting review. If several fit, list them and ask. Review each separately if the developer names more than one.
- Record the PR URL, target branch, and full head commit from GitHub. Fetch the PR and target if needed, verify the local object matches the head, and create a detached worktree at that exact commit in the session's scratch directory. Keep the main checkout alone. Read the ticket and compare the pinned commit with the PR target from their merge base.
- Inspect the diff and the project's instructions before running build or test commands. Use the project's approved review environment. Keep private details and credentials out of prompts and reports.

## 2. Verify the change

- Map every acceptance criterion to evidence. Review the diff for regressions and confirm findings against the target branch. A problem already on the base blocks only if this change worsens it or the ticket requires correcting it.
- Run the project's review checks and record each exit status. Check GitHub checks for the same head commit. Exercise the changed behavior through its normal entry point with representative real data or a concrete reproduction. Report any check that needs a person, an unavailable service, or other missing access.
- On a public repo, follow its privacy rules and check the diff, commit messages and PR text for private details before recommending a merge.
- When `goodnight` requests a second review, use an allowed provider other than the implementer's, with read-only access. Give it the ticket, exact commit and diff. Ask for concrete findings and whether each is new. For unattended Antigravity, include the required source and diff in the prompt and tell it to read the supplied material without shell commands. Prefer Codex for prompts larger than about 100 KB when the project allows it. An empty or failed second review leaves that check incomplete. Confirm any findings yourself.

## 3. Report the verdict

- Recheck the PR head. If it moved, the earlier verdict applies only to the old commit. Review the new head before recommending a merge.
- Give the PR link and reviewed commit, then the findings in severity order with file and line, the failing case and the expected behavior. State which criteria and checks passed, and name anything incomplete.
- End with **ready to merge**, **needs a fix**, or **needs verification**. A `ready-for-human` ticket needs its documented human check. In an interactive review, offer the next fix or merge and wait for the developer to decide. Pass the reviewed commit to `isengard merge --head` when the merge is authorized. Review again after any fix.
- Clean up the scratch worktree when it has no changes and no project run is using it. Follow the literal-path rule for removal.
