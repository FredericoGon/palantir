# Spec — Typical reviewer correction size

**Status:** ready-for-planner

[Palantír issue #399](https://github.com/FredericoGon/palantir/issues/399)

## Problem Statement

Before starting a ticket, a developer sees how often the built-in reviewer committed a change on comparable finished tickets. The rate counts a one-line fix and a rewrite equally. In the example that prompted this idea, a provider reached 100% rework on large tickets, while its typical correction was about 35 lines. The rate alone gives the developer little sense of how much the reviewer usually changes.

## Solution

Show the reviewer rework rate and the typical reviewer correction size together on the ticket card and in the Run dialog. For example, an estimate could read `~35% rework · typically 12 lines when changed`. The Run dialog uses the estimate for the selected provider.

Calculate both figures from the same group of comparable tickets. Estimate size from the tickets in that group where the reviewer committed a change and the full correction can be measured. When fewer than five corrections can be measured, show the rate alone.

## User Stories

1. As a developer scanning ticket cards, I want to see how often the reviewer changes comparable tickets and how much it typically changes, so that I can tell routine touch-ups from more extensive rework.
2. As a developer choosing a provider in the Run dialog, I want both figures to follow my selection, so that I see the estimate for the provider that would run the ticket.
3. As a developer looking at a ticket whose size bucket has few measurable corrections, I want to see the rate by itself, so that I can keep using the rate without mistaking corrections on differently sized tickets for evidence about this ticket.
4. As a developer reading both figures, I want the line count to describe tickets where the reviewer made a change, so that reviews that accepted the work do not dilute the typical size.
5. As a developer whose run history includes tickets edited in several reviewer commits, I want each ticket to contribute one correction size, so that the number of commits does not change the weight of the ticket.
6. As a developer whose local repository is missing some old commits, I want incomplete measurements excluded from the size, so that a partial correction does not appear smaller than it was.
7. As a developer using an older Isengard version, I want Palantír to keep displaying the available estimates, so that I can upgrade on the project's normal schedule.

## Implementation Decisions

- Extend Isengard's existing estimator. Use the same group already selected for the rate under [ADR 0029](../../docs/adr/0029-estimates-come-from-a-per-model-curve-over-changed-lines.md). This is the project's recent comparable finished tickets with reviewer runs, matched by implementer provider and model and presence of the check. Use the target size bucket when the rate uses it. If the rate uses the wider model group, use that same group for size. Sparse correction data never widens the group independently.
- A ticket is eligible to contribute a size when it counts as reworked under the existing rate. Measure the unique commits attributed to its reviewer runs, counting additions plus deletions using Isengard's existing changed-line exclusions for ticket files, lockfiles, binaries and generated files. Keep only complete measurements. A missing commit or an unreadable change leaves that ticket's size unknown and does not change whether it counts toward the rate. A fully measured correction that touches only excluded files contributes zero lines.
- Each eligible, fully measured ticket contributes one number. Return the median when there are at least five such tickets, including the midpoint of the two middle counts for an even sample. The median limits the influence of occasional large corrections. Round to the nearest whole line for display.
- Use the existing reviewer commit references and batched Git measurement in the estimator adapter. Deduplicate lookups across ticket estimates and provider choices. Keep the existing run record format and leave historical records append-only. Preserve the normal timing, token, failure and rework-rate estimates if correction measurement is unavailable.
- Add an optional nullable `reviewerCorrectionSize` number to the existing per-ticket estimate in `isengard tickets --json`, including each provider-specific estimate. Current Isengard should emit `null` when the size is unavailable. Palantír should accept a missing field from older Isengard versions and show a count only for a valid finite nonnegative number, including zero.
- Isengard owns the calculation. Palantír forwards the estimate through its existing ticket endpoint and shows the conditional line count through the shared ticket estimate formatter on the ticket card and in the Run dialog. The wording must convey that the size is conditional on the reviewer making a change.

## Testing Decisions

- Exercise the estimator through the existing ticket estimate adapter and `isengard tickets --json`. Use the existing estimate fixtures and a small temporary Git history with reviewer commits whose line counts are known. With eight comparable reviewed tickets and five fully measured corrections of 2, 8, 12, 16 and 100 lines, the rate remains 5/8 and the correction size is 12. With eight reviewed tickets and six complete corrections of 0, 2, 8, 12, 16 and 100 lines, the size is 10.
- Verify that several reviewer commits on one ticket provide one total, repeated commit references count once, and the changed-line exclusions apply. Verify that a ticket with one missing reviewer commit still counts toward the rate but supplies no size. Verify that too few measurements in a size bucket give a null size even when other sizes have plentiful measurements. When the rate uses the model-wide group, verify that the size draws from that group.
- Extend the existing Palantír estimate and Run action tests through the ticket endpoint and their shared rendering path. Cover the card, provider switching in the Run dialog, zero, null, and an older engine response with the field absent. Existing estimates must still render when the size is absent.
- Before proposing a release, try the estimate on local run history, compare it with `isengard tickets --json`, and check the card and Run dialog by eye. Try a provider with enough history and a provider with a rate but no size. Check that opening the ticket list remains responsive and keep raw run records out of the repo.

## Out of Scope

- Changes to reviewer behavior, reviewer assignment, the current rework-rate calculation, and the second-review trial.
- Measuring human changes, standalone fixer or merger work, or changes made by a separate second reviewer.
- Provider rankings, cross-project estimates, feature totals for correction size, and new settings.

## Further Notes

Follow the standard Isengard minor release process after the feature is merged and tried. The developer chooses the release version. Palantír can ship the display support before projects upgrade Isengard because older responses still render. The size appears for a project after it upgrades and has enough measurable history.
