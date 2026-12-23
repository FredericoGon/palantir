# Triage Labels

The skills speak in terms of five canonical triage roles. This file maps those roles to the actual label strings used in this repo's issue tracker.

| Label in mattpocock/skills | Label in our tracker | Meaning                                  |
| -------------------------- | -------------------- | ---------------------------------------- |
| `needs-triage`             | `needs-triage`       | Maintainer needs to evaluate this issue  |
| `needs-info`               | `needs-info`         | Waiting on reporter for more information |
| `ready-for-agent`          | `ready-for-agent`    | Fully specified, ready for an AFK agent  |
| `ready-for-human`          | `ready-for-human`    | Requires human implementation            |
| `wontfix`                  | `wontfix`            | Will not be actioned                     |

When a skill mentions a role (e.g. "apply the AFK-ready triage label"), use the corresponding label string from this table.

Edit the right-hand column to match whatever vocabulary you actually use.

## Final status

Outside the triage roles, a finished ticket has the status `done`. The agent sets it on the ticket's own branch when the work is complete; the ticket counts as done for blocking purposes only once that branch's pull request is merged into the feature branch, or into the base branch when the feature has none. Tickets marked `wontfix` do not hold back the final pull request: a feature is ready to finish once every ticket on `origin/<feature branch>` is `done` or `wontfix`, with at least one `done`.

## Spec statuses

A spec (`.scratch/<feature>/spec.md`) has a `Status:` line too, read by Isengard's planner:

| Status              | Meaning                                                                                  |
| ------------------- | ---------------------------------------------------------------------------------------- |
| `ready-for-planner` | Written and waiting to be split into tickets. Only a human starts the plan (`isengard plan <feature>` or Palantír's Plan button). |
| `needs-info`        | The planner asked a Question on the spec, under `## Questions`; answer it with `isengard answer <feature>`, which sets the status back to `ready-for-planner` and resumes the plan. |
| `planned`           | Split: the planner set it on the plan branch, and the tickets are in `issues/` once that branch's pull request is merged. |

A spec written for agents directly, with its tickets made by hand, may carry a ticket status such as `ready-for-agent` instead.
