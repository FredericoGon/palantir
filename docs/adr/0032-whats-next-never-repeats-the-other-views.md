# What's next never repeats the other views

"What's next" shows lessons, ideas and loose ends across projects, so that a developer can choose what to pick up without asking an agent or opening GitHub. Much of what waits for a developer is already in Palantír's other views, next to the buttons that act on it.

Each thing has one home. Where Isengard is installed, tickets and plans stay in the other views, and so does a pull request that belongs to one of them. What's next only says how many wait there. A pull request that belongs to no unfinished ticket or plan shows in What's next, because nothing else would remind the developer of it. Ideas move to What's next, and the other views stop listing them while it is on.

What's next is off unless a local setting turns it on. It assumes one person, GitHub issues, and work that belongs to one project at a time. A team with its own issue tracker needs another design.

## Considered options

- **Show everything that waits in one place**: rejected because the same ticket would show twice, and the copy in What's next would lack the actions.
- **Act on tickets from What's next too**: rejected because merging, answering and planning are the end of a ticket's own flow.
- **Leave a ticket's pull request out without checking the ticket**: rejected because a pull request left open after its ticket is finished would show nowhere.

## Consequences

ADR 0009 keeps readiness rules in Isengard alone. That still holds wherever Isengard is installed. In a project without it, no agent runs and there is nothing to ask, so What's next reads the status and blockers written in the ticket files and shows them as they are.
