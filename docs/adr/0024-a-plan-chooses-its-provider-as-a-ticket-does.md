# A plan chooses its provider as a ticket does

ADR 0023 kept the planner on the primary provider, as work that nobody is asked about. But only a human starts a plan (ADR 0010), so there is somebody to ask. It also meant that a primary marked as reserve was saved on tickets and still spent on every plan.

So a plan now chooses its provider as a ticket does. With two or more providers listed, `isengard plan` and Palantír's Plan button show what is left on each and ask, with the suggestion already selected, and `--provider` names one without asking. When there is no terminal and no provider was named, the plan starts on the suggestion and says which provider it took and why. The suggestion is the one tickets get, reserve providers included, and plans and tickets take turns together.

The whole plan stays on that provider: the planner, its reviewer, their retros, and a resume after a pause or a Question. If the provider can't run, the plan is refused. Isengard never moves it to another.

This replaces what ADR 0023 says about the planner. The merger and the watch keep using the primary provider. *(ADR 0026 changes this for the merger.)*

## Considered options

- **Keep the planner on the primary**: rejected for the reason above.
- **A setting that names the planner's provider**: rejected because it fixes the split in advance, as ADR 0012 found for one provider per role.
- **A different provider for the plan's reviewer**: rejected for now. A second opinion could be more independent, but it needs two providers available at once and a second choice, and a human reviews every plan anyway.
- **Refuse when there is no terminal and no provider is named, as `isengard run` does**: rejected because a plan is one piece of work started by name, so taking the suggestion spends no more than the human asked for. `run` can start many tickets, and there `--provider alternate` says the same thing explicitly.
- **Move to the next provider when the one named is low**: rejected because it would spend the quota the developer was saving, without asking.

## Consequences

A project that lists several providers and marks none as reserve sees its plans take turns among them after upgrading, where they always used the primary before.

A plan counts as a turn, so the ticket after it is suggested the next provider.

Until this is built, the planner stays on the primary, as ADR 0023 and the Codex feature's tickets say.
