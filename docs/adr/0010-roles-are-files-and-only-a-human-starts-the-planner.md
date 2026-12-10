# Roles are Markdown files with a fixed shape, and only a human starts the planner

Each Isengard role is a Markdown file shipped with the engine (`engine/roles/<role>.md`). Its front matter holds the role's default agent settings (provider, model, effort, tools, MCP servers), which a project may still change (ADR 0002); its body has the same sections in the same order for every role: Purpose, Inputs, Steps, Must never, Done when, and When to ask a Question. Parts every role shares, such as the Question rules and reading the project's own guidance, live in their own files that roles include. Every run record carries a short hash of the role file it ran with, so a result, a retro or a lesson can be traced to the wording that produced it. Role files change only through reviewed pull requests, so the hash is enough to tell versions apart; there are no separate version numbers per role.

Isengard gains a planner role that splits a spec into tickets, working from the spec and the codebase alone. A spec marked `ready-for-planner` waits until a human starts the planner for it by name (`isengard plan <feature>`, or Palantír's Plan button); `isengard run` and the watch never plan. If the spec isn't enough, the planner asks a Question on the spec instead of guessing, and what was missing feeds a spec checklist that Flow 1 follows. The planner commits its tickets on a branch, a reviewer run checks the split, and the tickets reach the base branch only through a pull request the human merges. Nothing starts on them until the human clicks Run or starts a watch.

The roles of Flow 1's conversations (Council members, discovery roles) are not Isengard roles and are not bound by this format.

## Considered options

- **Keep role descriptions as strings in the engine's code**: rejected because changes read as code diffs, defaults live apart from the instructions, and a lesson has no obvious place to land.
- **Free-form role descriptions**: rejected because a fixed shape makes roles comparable and tells a lesson review where a lesson belongs.
- **Per-role version numbers**: rejected as bookkeeping a content hash already does.
- **The planner commits tickets straight to the base branch so implementation can follow the same night**: rejected because tickets are the contract implementers follow, and a bad split costs more tokens than a morning review saves.
- **Planning as part of `isengard run` and the watch**: rejected because the human decides when tokens are spent, spec by spec.
- **The planner reads outside context (skills, notes on the developer's machine)**: rejected because everything needed to split a spec must be in the spec and the codebase; gaps are fixed by better specs.

## Consequences

The implementer and reviewer move into role files first, taking in the role lessons waiting in the inbox, and the reviewer gains checks against real data and real-world assumptions. Run records gain the role hash. Spec files gain the statuses `ready-for-planner`, `needs-info` and `planned`; `isengard tickets` and Palantír list specs waiting to be planned; `isengard answer` also answers a Question on a spec. The fixer and the merger follow as separate features, each started by hand.
