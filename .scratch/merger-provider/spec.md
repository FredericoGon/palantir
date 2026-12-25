# Spec: Choose the provider the merger runs on

**Status:** ready-for-planner

Ticket 11 of `.scratch/codex-provider/` and tickets 01 to 12 of `.scratch/merge-flow/` are merged. The developer chose not to wait for ticket 13 of merge-flow, which is its trial and release. This feature builds on the code of both, and the planner must read that code to split this spec.

Idea #230, the provider half. Decisions behind it: ADR 0026 (Isengard brings an accepted branch up to date itself), ADR 0023 (a provider can be kept in reserve), ADR 0024 (a plan chooses its provider as a ticket does), ADR 0014 (low quota pauses, it never switches), and the terms Primary provider, Reserve provider, Quota and Merger in `CONTEXT.md`.

## Problem Statement

The merger always runs on a project's primary provider. A developer who marks the primary as reserve saves it on tickets and plans, yet every merge that needs an agent still spends it. When the primary is low, such a merge can't go on, even with another provider free.

## Solution

When a merge needs the merger, Isengard takes the first provider that can run, in the order it would suggest them for a ticket: the ones not in reserve take turns, and reserve ones come last. It doesn't ask, because the need shows up in the middle of a merge the developer already started. `isengard merge <ticket> --provider <name>` names one.

## User Stories

1. As a developer with a reserve provider, I want the merger to use the others first, so that the reserve one is saved on merges too.
2. As a developer, I want the merger to take another provider when the first is low, so that an accepted pull request isn't held up while one can still run.
3. As a developer, I want no question in the middle of a merge, so that it can finish without me.
4. As a developer, I want `--provider <name>` to name the merger's provider, so that the last word is mine.
5. As a developer, I want a line that says which provider the merger took and why, so that I can see what was spent.
6. As a developer, I want a merge refused or stopped, with each provider's reason and the first reset time, when none can run.
7. As a developer, I want a merger that asked a Question to continue on its provider, so that its session can be resumed.
8. As a developer with one provider, I want nothing to change.

## Implementation Decisions

### Choosing (`engine/src/merge.ts`, `engine/src/choice.ts`)

- `mergerProvider` picks the provider in this order:
  1. a merger that asked a Question keeps its provider, through `resumeProvider` as today. If `--provider` was given, a line says it was not used;
  2. the provider `--provider` names;
  3. the first one that can run, in the order of the shared suggestion that Codex tickets 10 and 11 build.
- This happens only when the merger is about to start. A merge that needs no agent looks at no provider and ignores `--provider`, except that an unlisted name is always refused, with exit code 2, before anything starts.
- "Can run" means what it does for the suggestion: signed in, not in use elsewhere, and not below the minimum quota for the merger's model. An unknown quota counts as enough.
- Unlike for a ticket, a low provider is passed over even when no provider is in reserve. Nobody is asked, so there is no choice to override.
- A provider named with `--provider` is never replaced. If it can't run, the merge is refused or stopped with the reason.
- If none can run, the message gives the reason for each one and the first known reset time. `--ignore-quota` starts the merger on the first in the order for which a low quota is the only obstacle.
- The provider is chosen once for each merge. The merger's second try after a failed check stays on it, and a limit hit during the run ends the merge `not-merged`. Isengard never moves it.
- A merger run doesn't count as a turn: the next ticket or plan is suggested the provider it would have been without it.

### Configuration (`engine/src/config.ts`)

- Merger settings are built for every listed provider, not only for the primary. `model` and `effort` can be set in the `agents` of any provider's entry, as today.
- A provider with no default model for the merger is no configuration error when it isn't the primary. It is passed over, and refused with that reason when named.

### Palantír

- No dialog and no new setting: Merge works as it does, and Isengard chooses.

### Changed from other features

- Story 24 and the decisions of `.scratch/codex-provider/spec.md`, and its tickets 04 and 10, keep the merger on the primary. The tests that check this for the merger change here. Those for the watch stay.

### Documents

- `engine/README.md`: the "Merge" section gains `--provider` and the choice, and the provider section says that only the watch always uses the primary.

## Testing Decisions

- Through `merge()` in `engine/test/merge.test.ts`, with a fake agent and a fake quota reader: a reserve primary is left alone, a low provider is passed over, the reserve one is taken last, a named one, an unlisted name, a named one that is low, none that can run, and `--ignore-quota`.
- A merge that needs no agent reads no quota, with and without `--provider`.
- The second try and a resumed Question stay on the same provider.
- In `engine/test/choice.test.ts`, a merger run doesn't move the turn.
- In `engine/test/project-config.test.ts`, merger settings for a provider that isn't the primary, and one with no model.
- Trial before the release, in a throwaway project: a conflict with the primary in reserve.

## Out of Scope

- Asking which provider to use, in the terminal or in Palantír.
- Changing provider when a limit is reached during a run.
- What the watch uses for new tickets.

## Release and Upgrades

- It ships in a minor release after the ones that bring Codex and the merge flow.
- The release notes say that in a project with several providers, the merger no longer always uses the primary.
