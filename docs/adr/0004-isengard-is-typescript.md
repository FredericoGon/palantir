# Isengard is written in TypeScript because it builds on Sandcastle as a library

Isengard is written in TypeScript and runs on Node, although the maintainer's own background is Java and Spring. This follows from ADR 0001: Isengard uses Sandcastle as an unmodified library, and Sandcastle is a TypeScript library for Node. Isengard calls it directly to run roles, receive stream events, read token usage, cancel runs and resume sessions, and plugs its own agent providers into Sandcastle's interfaces; only code running on Node can do that. Palantír's server stays plain, dependency-free JavaScript, and its UI is a browser page, so JavaScript there is not a choice.

## Considered options

- **Java, calling Sandcastle's command-line tool**: rejected because it loses the typed integration (stream events, session resume, custom agent providers), still needs Node installed, and joins two languages through text output.
- **Java, reimplementing Sandcastle**: rejected because it means rebuilding sandboxes, worktrees, agent providers and session capture, and giving up upstream improvements, which is what ADR 0001 avoids.

## Consequences

The maintainer reviews agent-written TypeScript rather than Java, so more of the judging has to come from automated checks: strict TypeScript, type-checked linting and architecture rules. The projects that use Isengard are TypeScript too, so the same checks and knowledge apply to all of them.
