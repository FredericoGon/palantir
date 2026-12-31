# On Antigravity, Isengard switches to the other model group before it waits

ADR 0014 makes Isengard wait for a reset when a limit on a role's model is low. Antigravity has two separate quotas, one for Gemini models and one for Claude and GPT models. Waiting for one while the other is mostly unused stops work for no benefit, and the way around it is to edit the project's configuration.

So on Antigravity each role has a second model, from the other group. Isengard uses it when the usual model's quota is low, and says so. When an agent hits a limit during a run, its role starts again once on the other model. Work waits only when both quotas are low.

The rule that a ticket never changes provider stays. ADR 0012 and ADR 0014 rejected a silent switch because it would spend a subscription the developer was saving. Here both quotas belong to the provider the developer chose, the switch is announced, and a project can turn it off for a role.

This replaces what ADR 0014 says about waiting, for Antigravity only.

## Considered options

- **Set every role to Gemini**: rejected because it only moves the problem to the other quota.
- **Always use the group with the most left**: rejected because the model would change from run to run for no visible reason, and a project's choice of model would mean little.
- **Stop when a limit is hit during a run, and switch only at the next start**: rejected by the developer. Nobody may be there to start it again, and the cost is one role's tokens.
- **Ask before switching**: rejected because the need often shows up when nobody is watching.

## Consequences

The implementer and the reviewer of one ticket can run on models from different groups, or from the same group when the project had set them apart. The run records say which model did what.

A switch to Claude can use up its smaller quota faster. A project that wants to save it sets `secondModel` to `false`.
