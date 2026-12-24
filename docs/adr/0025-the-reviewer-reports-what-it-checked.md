# The reviewer reports what it checked

A ticket's pull request said that the agent had marked the ticket done, and nothing about what was checked. A reviewer that found nothing to change left no trace. So the developer checked everything again before accepting, which is the work the reviewer was there to save.

The reviewer now ends each ticket with a report: whether the work is ready or what to look at first, and how each acceptance criterion was checked, or why it wasn't. Isengard puts it at the top of the pull request's description. Isengard, not the reviewer, decides the first line: with an unchecked criterion, a failed check or a check left for a human, it never says "Ready for you". The report informs. It never makes a pull request a draft and never stops a merge.

The reviewer also looks for private details, because it is the last role to read the whole branch before it is published. It looks for passwords and keys in every project, and for names, other projects and work details when the project is public or Isengard can't tell. When it finds one it asks a Question, since only the developer knows whether a name may be published. If the detail must go, the reviewer replaces the branch's commits with one that never had it. That is safe only because nothing has been pushed at that point.

## Considered options

- **A separate final-check role**: rejected. It would read the same ticket, diff and guidance as the reviewer and cost one more agent run per ticket. The only thing it adds is a look at the reviewer's own fixes, which are small. It can be reconsidered if bugs still get through.
- **A comment on the pull request**: rejected because the description is what the developer reads first. The fixer comments because its work comes later (ADR 0018).
- **Hold the pull request back, or make it a draft, when the report is missing or says to look first**: rejected. A draft already means that the check failed or a human check is left, and finished work shouldn't wait for a description of it.
- **Remove a private detail without asking**: rejected because the reviewer can be wrong about what is private, and rewriting the branch on a guess can damage the work.
- **Edit each old commit to take the detail out**: rejected because it is easy to miss one, and an agent doing it unattended can break the branch.
- **A program that scans for passwords**: not now. It finds keys but not names or work details, and each project would need it installed.

## Consequences

The report is the reviewer's own account. Isengard can see that every criterion has an entry, not that the entry is true.

The retro and the fixer commit after the reviewer has looked. They are told never to write private details, but nothing checks it, so the scan before a push that some projects ask for is still needed.

A ticket can now stop on a Question when its work is finished.

After "Remove it", the branch has one commit where it had one or more per role, and earlier run records name commits that are no longer on it.
