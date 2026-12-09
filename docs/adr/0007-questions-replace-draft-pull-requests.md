# An agent that needs a human asks a Question instead of opening a draft pull request

When an agent cannot go on without a human (a decision the spec, `CONTEXT.md` and the ADRs don't settle and that would be costly to guess wrong, a contradiction, or something only a human can fix), it ends its run with a Question. It sets the ticket's status to `needs-info` on the ticket branch and writes the Question in the ticket's `## Questions` section: what it needs, why it stopped, and any options with its recommendation. Isengard opens no pull request and pushes nothing. The run's record has outcome `asked`, the retro is skipped at that stop, and the ticket record carries the Question's text so Palantír can show it from records alone (ADR 0005).

A human answers with `isengard answer`, either in a terminal or from Palantír, which runs the project's own installed Isengard (ADR 0003). Isengard commits the answer under the Question on the ticket branch from a temporary worktree, sets the status back to `ready-for-agent` there, and appends an answer record. It then resumes the ticket straight away, unless the human asked it not to or a session is already running in that project. In those cases the next `isengard run` picks the answered ticket up. The pipeline continues from the role that asked, in a new run that resumes the asking run's agent session. If the session can't be resumed, the same role starts fresh on the branch, and the ticket file gives it the Question and the answer.

## Considered options

- **Keep the draft pull request for a blocked ticket**: rejected because the agent's session is lost, so continuing means a human finishing the work or a fresh agent rebuilding the context. A draft pull request also publishes work that isn't ready for review.
- **Questions only for decisions, with machine problems ending the run as a setup issue**: rejected because it gives two ways to stop and two ways to continue. Answering "fixed it, carry on" covers machine problems too.
- **Palantír writes answers to an inbox that Isengard reads**: rejected because Palantír would be writing project state, and projects without Palantír would have no way to answer.

## Consequences

Readiness has to look at the ticket's status on its existing branch: `needs-info` means waiting for an answer, `ready-for-agent` with an answered Question means ready to resume, and `done` means awaiting review. The run and ticket record schemas gain the `asked` outcome, the Question's text and an answer record, and their schema versions go up. Retros run only when a run really ends, so after a Question one retro covers the work from before and after the answer. Dismissing a Question without answering it is left to Palantír actions.

A draft pull request still has one use: when the work is finished but a check only a human can do is left (such as looking at a page by eye), the role sets the ticket to `ready-for-human`, and Isengard opens a draft pull request for the human to check and then mark done. Nothing is waiting on an answer there, so it isn't a Question. A ticket that ends in any other state that isn't done, with no Question, is `blocked`: its branch is kept, no pull request opens, and the session summary and `isengard run` both say it stopped.
