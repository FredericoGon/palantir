# Use Antigravity's other models when one quota is used up

**Status:** ready-for-planner

Decision record: `docs/adr/0030-antigravity-switches-to-its-other-model-group.md`.

## Problem Statement

Antigravity has two separate quotas: one for Gemini models, and one for Claude and GPT models. Each role is set to one model, so Isengard looks at only one of the two. When that one is low, it refuses, skips or pauses the work, even when the other has plenty left.

For example, a developer starts a plan on Antigravity. The planner uses Claude Opus, and the Claude and GPT quota is at 3%. Isengard refuses, although the Gemini quota is at 42%. The developer has to find out which role uses which model, edit the project's configuration, commit it and start again.

## Solution

On Antigravity, every role has a second model from the other group. Before a role starts, Isengard checks the quota of the role's usual model. If it is low, Isengard checks the second model's quota and uses that model when there is enough, saying so in one line. It refuses, skips or pauses only when both are low.

If an agent hits a limit while it is working, Isengard starts that role again by itself, once, on the other model. Work that earlier roles finished is kept.

This works after an upgrade, with no change to a project's configuration.

## User Stories

1. As a developer starting a plan, I want it to start on Gemini when the Claude and GPT quota is low, so that I don't have to edit the configuration.
2. As a developer whose roles use Gemini, I want them to switch to Claude when the Gemini quota is low, so that it works in both directions.
3. As a developer running a ticket, I want the check made before each role, so that a reviewer can switch even though the implementer didn't.
4. As a developer who isn't watching, I want a role cut off by a limit to start again on the other model, so that the ticket still finishes.
5. As a developer reading the output or Palantír, I want to see that a role switched, to which model and why, so that a different result doesn't surprise me.
6. As a developer whose quotas are both low, I want the refusal to give both reasons and the first reset, so that I know when to come back.
7. As a developer with several providers, I want Antigravity to count as available while either quota is enough, so that a reserve provider isn't suggested too early.
8. As a developer who knows which models suit a project, I want to choose a role's second model, or turn switching off for that role.

## Implementation Decisions

### Choosing the model

- A role's **usual model** is the one its settings resolve to today. Its **second model** belongs to the other model group.
- Default second models:

  | Role | Usual model in the Claude and GPT group | Usual model in the Gemini group |
  |---|---|---|
  | implementer, reviewer | `gemini-4-neon-high` | `claude-sonnet-5-5-medium` |
  | planner, fixer, merger | `gemini-4-neon-high` | `claude-opus-5-5-medium` |

- A project can set `secondModel` next to `model` in the `antigravity` entry's `agents.<role>`: a model name, or `false` to never switch that role. It is valid only for Antigravity. A name with no known group, or in the same group as the usual model, is a configuration error that says so. A usual model with no known group is never held back today and never switches. Neither does a role with no default second model, unless the project sets one.
- One shared decision takes the usual model, the second model, one quota reading and the known limit hits. It returns the model to use and, after a switch, the reason, or a refusal. Every command that checks a quota uses it, and the agent is built with the model it returned. No command may check one model and run another.
- The usual model always wins when it has enough quota, so a later role goes back to it after a reset.
- The existing rules decide what is low: `minQuotaPercent`, exact minimum is enough, an unknown figure counts as enough, and a limit hit earlier counts as used up until it resets. They apply to the second model too.
- `--ignore-quota` and `minQuotaPercent: 0` skip the check, so a role starts on its usual model.

### Where it applies

- `run`, `watch`, `plan`, `merge`, `fix`, and the work `answer` resumes. It applies before the first role, before each later role, and before a fix-up.
- The provider suggestion and the automatic choice of the merger's provider count Antigravity as available when either model can run. Both of its models are tried before another provider.
- The warning about low fixer quota appears only when both of the fixer's models are low.
- The ticket still stays on one provider from start to finish. Only the model changes.

### When a limit is hit during a run

- The cut-off run is recorded as `failed` with `limit-reached`, as today. The same role then starts again in a new agent session on the other model, if that one has enough quota.
- It restarts once per role run. If the second attempt hits a limit too, the ticket ends as it does today: failed, paused or not merged.
- What the cut-off run left behind follows today's rules for the next attempt. A first role starts over from the base, with its commits kept in a local ref. A later role keeps the commits already on the branch, and uncommitted changes are dropped. The merger and the fixer start from where their own run started.
- With `--ignore-quota` or `minQuotaPercent: 0`, this restart still happens. It is refused only when a recorded hit shows that the other model is also used up.
- A retro or a follow-up for the review report that hits a limit is not restarted.

### Continuing an agent session

- A fix-up, or work resumed after an answered Question, continues an existing agent session. When its model has changed, Isengard continues the same session with the new model. If Antigravity refuses, it starts a fresh session with the existing prompt for work that can't be resumed, and records why.
- A retro and a review-report follow-up run on the model their role ran on.

### Watch

- A ticket paused, skipped or failed on a limit no longer waits for that limit's reset when the other model has enough quota. The watch continues it at its next check.
- The automatic restart above doesn't count as another ticket against the daily maximum. The rule that a first role is retried only once after a limit still holds.

### What the developer sees

- One line in the terminal before the role starts, for example: `The planner runs on gemini-4-neon-high instead of claude-opus-5-5-medium: antigravity's Weekly Limit is at 3% (minimum 10%), resets 2027-01-01 19:21.`
- When both are low, the message gives both reasons and the first known reset. A pause records that first reset, so waiting ends as soon as either model can run.
- Run records keep the model that really ran, and an optional `switchedFrom` with the usual model and the reason. Older records without it stay valid.
- `isengard run --dry-run` names the model a ticket's first role would start on after a switch.
- `isengard quota --json` lists, for Antigravity, the roles that would switch now, with both models and the reason. Palantír shows this in the Run and Plan dialogs, before the developer confirms. It shows a switched run's model and reason in the ticket's details. With an older Isengard, Palantír looks as it does now.

## Testing Decisions

- Test the shared decision with fixed readings: usual model enough; only the usual one low, in both directions; both low; second one unknown; exactly at the minimum; an earlier limit hit on either group; `secondModel: false`; a model with no known group.
- For each command, use a fake agent and fixed readings, and assert the model the agent was built with, not only the message.
- Cover a limit hit during a first role, a later role, a fix-up, the fixer and the merger: one restart, on the other model, with the right commits kept. Cover a second limit hit.
- Cover a watch that continues a paused ticket before the reset because the other model is available.
- Cover the provider suggestion with a reserve provider: Antigravity is suggested while either quota is enough.
- Check Palantír's dialogs and ticket details with and without the new fields.
- Trial with real Antigravity before release: start a plan while one quota is low, and continue a Gemini session on a Claude model and the reverse. The fake agent can't show whether Antigravity accepts that.

## Out of Scope

- Moving a ticket or a plan to another provider.
- Second models for Claude Code or Codex. Isengard reads their limits as covering all their models.
- Choosing the group with the most quota left, or balancing the two.
- Predicting whether the quota left is enough for the whole ticket.
