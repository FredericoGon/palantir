# A failed ticket's branch is still removed, but its commits are kept in a local ref

When a ticket's first role fails, or a run ends with no commits, Isengard removes the ticket branch so that the next attempt starts over (ADR 0014 for a limit; the stopping rules for the rest). It decided whether a branch held work from the commits the run reported. A run that crashed after committing never reports its commits, so its branch was deleted with them. A first role that hit a limit after committing lost its commits on purpose.

Before Isengard removes a ticket or plan branch, it now copies any commits the branch holds beyond the base to a local ref, `refs/isengard/failed/<branch>/<time>`, with the time in UTC (`2026-12-15T140000Z`). It then removes the branch as before and says in its log where the commits are. Whether the branch holds commits is asked of git, not of the run.

The ticket still starts over, and the watch still retries a first role that hit a limit (ADR 0014). Nothing an agent committed is lost.

## Considered options

- **Keep the branch when a crashed run committed**: rejected because the ticket would then look awaiting review with no pull request, and no run or watch would touch it again until a human acted. Commits from a role that crashed are unreviewed anyway.
- **Keep the branch on every first-role failure, a limit included**: rejected for the same reason, and because it would stop the watch's retry after a limit.

## Consequences

The refs are local only: they are never pushed or fetched, and git's garbage collection keeps their commits. They pile up until a human removes them. To look at one or take it back:

    git for-each-ref refs/isengard/failed/
    git log main..refs/isengard/failed/<branch>/<time>
    git branch <new-name> refs/isengard/failed/<branch>/<time>
    git update-ref -d refs/isengard/failed/<branch>/<time>

A branch whose only commits came from a retro is backed up the same way. Its project lessons also go to the lesson inbox, as before. The run records don't name the ref yet, so Palantír doesn't show it.
