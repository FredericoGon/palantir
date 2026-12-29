# Warn about low fixer quota before a ticket starts

**Status:** ready-for-planner

Source idea [#372](https://github.com/FredericoGon/palantir/issues/372).

## Problem Statement

The fixer can use a different model from the implementer on the same provider. A developer can build and review a ticket, then discover when they run `isengard fix` that a limit on the fixer's model is already too low. By that point the ticket has a provider, so the developer has missed the chance to choose a different one when starting the ticket.

## Solution

For new tickets a developer starts manually, warn when a known limit on a provider's configured fixer model is below the project's quota minimum. In the terminal picker and Palantír, put the warning next to the affected provider before the developer chooses. Show it in Palantír's single-provider confirmation or in terminal output before the ticket starts when the provider is already specified or implied.

The developer can still choose the provider and start the ticket. When they later start a fix, `isengard fix` evaluates quota at that time.

## User Stories

1. As a developer choosing a provider in the terminal, I want to see which providers have low fixer quota before I choose, so that I can factor it into my decision.
2. As a developer choosing a provider in Palantír, I want the warning beside the provider it applies to, so that I can compare my options.
3. As a developer using one provider in Palantír, I want the warning in the Run confirmation, so that I can choose whether to start now.
4. As a developer starting a ticket with the provider already specified in the terminal, I want the warning in the run output before the ticket starts, so that I know a later fix may have to wait.
5. As a developer starting several tickets, I want the same provider warning shown once per choice or confirmation, so that I can scan it alongside the provider options.
6. As a developer with separate model limits on a provider, I want the warning to use the fixer's configured model, so that healthy implementer quota does not hide a low fixer limit.
7. As a developer who sets a project quota minimum, I want the warning to use that same minimum, so that it reflects what would stop a fix now.
8. As a developer whose fixer quota is unknown, I want the run flow to continue quietly, so that an unavailable reading does not look like a low limit.
9. As a developer who expects quota to reset before review, I want to choose the warned provider and start the ticket anyway, so that I can use it when it suits the work.
10. As a developer resuming work or using `watch`, I want the fixer warning reserved for manual starts of new tickets, so that it appears where I can act on it.

## Implementation Decisions

- Evaluate the configured fixer model for each provider relevant to the choice. Use the same model resolution, applicable limits and project minimum as `isengard fix`. The default minimum is 10%. A known applicable limit below the minimum triggers the warning. A limit exactly at the minimum does not trigger it. A provider with no configured fixer model has no fixer quota warning.
- Use the existing quota data and policy in Isengard for both interfaces. Reuse readings where available and expose a provider-specific advisory alongside the quota data consumed by Palantír. Palantír displays the advisory when the run includes new tickets. An older Isengard version may omit the advisory, and the Run flow must still work.
- Identify the provider and fixer model in the warning. Include the binding limit and remaining percentage when available. Describe low quota as a condition at the time of the reading, since it can change before a fix.
- Where a provider picker is available, show the advisory before selection. Where the terminal resolves the provider without a picker, show it in the run output for the affected provider before the first new ticket assigned to it starts. In a mixed selection of new and resumed tickets, the advisory applies to the new tickets.
- Follow the existing quota controls. A project minimum of zero disables the warning, and a manual CLI run using `--ignore-quota` skips it. Unknown or unavailable quota does not produce a fixer warning.
- Keep provider suggestions and selection behaviour independent of the warning. The warning itself cannot block, pause or reassign a ticket. The usual quota checks for roles that actually run continue to apply.

## Testing Decisions

- Use the existing engine run and provider-choice tests with fixed quota readings and a fake agent. Assert that the picker warns before input and the terminal output warns before the run starts when a provider is already assigned. Select a warned provider and verify that the new ticket starts on it when its first role has enough quota.
- Use the existing Isengard quota command tests to check the advisory passed to Palantír. Cover a fixer's applicable limit at 8% with a 10% minimum while the implementer has enough, an unrelated model limit at 8%, a limit at the configured minimum, an unknown reading and an absent fixer model. Check the custom minimum and disabled quota checks through the existing quota controls.
- Exercise Palantír's Run dialog with a provider choice and a single-provider confirmation. Verify the warning is visible before starting, appears only for the affected provider, and leaves Run available. Check that the dialog still works with a quota report from an older Isengard.
- In the run and watch tests, verify that a resume-only run and an unattended watch produce no fixer quota warning. Cover a mixed run so resumed tickets do not suppress the warning for new ones.

## Out of Scope

- Configuring a separate threshold for the fixer advisory.
- Reserving quota, predicting quota at review time or changing the provider list or order based on fixer quota.
- Changing how `isengard fix` resolves the provider or handles low quota.

## Further Notes

The project needs no configuration change. The spec in the repository is the source of truth for ticket planning.
