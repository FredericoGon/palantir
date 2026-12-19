# A human starts the fixer on a pull request, and it acts only on that human's own words

When a human reviews a ticket's pull request and wants changes, they start the fixer on it with `isengard fix <ticket>` (Palantír's Fix button). It works on the ticket branch and the pull request updates. Like the merger (ADR 0011), it never pushes or comments: Isengard does that on the host with `gh`, so the sandbox needs no GitHub credentials. The watch never starts it, though it may resume a fixer whose Question was answered.

**What it acts on.** Comments on the pull request written by the account signed in to `gh`, and an optional note the human types when starting it. Anyone can comment on a public repo, and a comment becomes part of an agent's prompt, so other people's comments are listed as skipped and never sent. Isengard posts through the same account, so its own comments carry a hidden marker and are skipped too. Unresolved line threads count, as do review summaries and plain comments that no earlier successful fix handled; GitHub can't mark those two resolved, so Isengard records which comments each fix handled. The note stays in local records and is never quoted in a commit, a Question or a comment.

**What follows it.** Its retro and the project's check (ADR 0016), but no reviewer: the human asked for specific changes and looks at them next. Isengard posts one summary comment built from the fixer's report, which has an entry for every comment. It never resolves threads; the human does that.

**How it ends.** `fixed` puts the ticket back to awaiting review; needing no code change also counts as `fixed`. A check that still fails makes the pull request a draft and the ticket `check-failed`. A Question is committed on the local branch only. A fix that fails, is stopped, hits a limit or has its push rejected pushes nothing and puts the local branch back where it was, with any commits kept in a failed-branch ref (ADR 0015).

## Considered options

- **Only comments on GitHub** (the original idea): rejected because reviews often happen in an agent session on the human's machine, which leaves nothing on GitHub to read.
- **Comments from anyone, or from anyone who can write to the repo**: rejected for now because it lets other people's text steer an agent. A list of trusted reviewers can come later.
- **Run the reviewer after the fixer**: rejected because it costs another run and may change things the human didn't ask for.
- **Resume the implementer's session**: rejected because it may be gone or on another machine, and brings back a long, costly context.
- **Bring the branch up to date in the same run**: rejected because it hides what the fixer changed; the merger does that.
- **Pause when a limit is hit** (ADR 0014): rejected because a watch continues paused tickets by itself, and only a human starts the fixer.
- **End with `look-again`**: rejected because that means the human had already accepted the pull request.

## Consequences

Isengard reads pull request comments for the first time. Ticket records gain the outcome `fixed`, which is separate from a check fix-up's own `fixed` result, and the ids of the comments handled. A Question's run keeps its comments and note in the local records, so the resumed run works from the same list. `isengard fix <ticket> --list --json` shows what would be sent, so Palantír doesn't repeat the rules, and Palantír passes the note in a private temporary file rather than as an argument other processes can see. Plans can't be fixed this way for now.
