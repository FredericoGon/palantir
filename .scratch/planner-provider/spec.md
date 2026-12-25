# Spec: Choose the provider a plan runs on

**Status:** ready-for-planner

Set the status to `ready-for-planner` once ticket 11 of `.scratch/codex-provider/` is merged. This feature builds on the code of its tickets 07, 10 and 11, and the planner must read that code to split this spec.

Idea #220, the planner's half. Decisions behind it: ADR 0024 (a plan chooses its provider as a ticket does), ADR 0023 (a provider can be kept in reserve), ADR 0012 (a ticket runs on one provider, chosen by the human), ADR 0014 (low quota pauses, it never switches), ADR 0010 (only a human starts the planner), and the terms Provider, Primary provider, Reserve provider, Quota and Planner in `CONTEXT.md`.

## Problem Statement

A plan always runs on a project's primary provider, and `isengard plan` has no way to name another. A developer who lists several providers can spread tickets over them but not plans. Marking the primary as reserve saves it on tickets, yet every plan still spends it.

## Solution

A plan chooses its provider as a ticket does. In a terminal or with Palantír's Plan button, the developer sees what is left on each provider, with the suggestion selected, and accepts it or picks another. `isengard plan <feature> --provider <name>` names one without asking. With no terminal and no `--provider`, the plan starts on the suggestion and prints which provider it took and why.

The suggestion is the one tickets get: the providers that are not in reserve take turns, and a reserve provider is suggested only when none of the others can run. The planner, its reviewer and their retros all stay on the chosen provider.

## User Stories

### Choosing

1. As a developer, I want `isengard plan` to show what is left on each provider and ask which one to use, so that I choose where a plan's tokens are spent.
2. As a developer, I want the suggestion already selected, so that accepting it takes one key.
3. As a developer, I want `--provider <name>` to run a plan on any listed provider without a question, so that I, or an agent working for me, can name it.
4. As a developer, I want `--provider alternate` to take the suggestion without a question, so that it means the same as in `isengard run`.
5. As a developer, I want a plan started without a terminal and without `--provider` to use the suggestion and print the provider and the reason, so that it can start with nobody there and I can see what it spent.
6. As a developer, I want Palantír's Plan button to ask in a dialog like the Run dialog, so that I can choose there too.
7. As a developer with one provider, I want no question, so that nothing changes for me.

### The suggestion

8. As a developer with a reserve provider, I want a plan to be suggested one of the others, and the reserve one only when none of them can run, with the reason, so that the reserve one is saved on plans too.
9. As a developer, I want plans and tickets to take turns together, so that a plan's tokens count in the split.
10. As a developer, I want the terminal and Palantír to suggest the same provider for a plan, so that where I start it doesn't matter.

### Running

11. As a developer, I want the planner, its reviewer and their retros on the provider I chose, so that a plan has one clear owner.
12. As a developer, I want a plan that paused or asked a Question to continue on its provider without asking, so that its agent session can be resumed.
13. As a developer, I want a plan refused, with the reason and any known reset time, when its provider is low, not signed in or in use elsewhere, so that Isengard never spends another provider without asking me.
14. As a developer, I want `--ignore-quota` to start a plan on a low provider, as today, so that the last word is mine.
15. As a developer, I want to set the planner's model for each provider, with a default when I don't, so that any listed provider can plan.
16. As a developer with an older Isengard in a project, I want Palantír's Plan button to work as before, so that I can upgrade projects one by one.

## Implementation Decisions

### Command line (`engine/src/cli.ts`, `engine/src/plan.ts`)

- The usage becomes `isengard plan <feature> [--provider <name>|alternate] [--ignore-quota]`.
- An unlisted name is refused with the message `isengard run` gives, and exit code 2. Nothing starts.
- `planCommand` passes `standardTerminal()` to `plan()`, as `runCommand` does for `run()`. Without a terminal, `plan()` takes the suggestion. `requireChoice` stays a rule of `isengard run` only.
- `planProvider` in `plan.ts` picks the provider in this order:
  1. a paused or answered plan keeps its provider, through `resumeProvider` as today. If `--provider` was given, a line says it was not used;
  2. the provider `--provider` names;
  3. the suggestion, if `--provider alternate` was given or there is no terminal;
  4. the answer to the question.
- With one provider there is no question and no suggestion.
- The refusals that don't depend on the provider (the spec's status, existing tickets, the plan branch, the git checks) come before the question, so nobody chooses for a plan that can't start. The checks of the chosen provider (program, sign-in, the Codex hold, quota) come after it.
- The claim on the project is held while the question waits, as for `isengard run`. Ctrl-C at the question starts nothing.
- After the choice, one line names the provider. For a suggestion with a reason, the line includes it.
- `runTicket` already runs every role of a plan on the one provider it is given, so the reviewer needs no change.

### The question (`engine/src/choice.ts`)

- The terminal question reuses `askProviders`, with the plan (`<feature>/plan`) as its only entry. Its texts say "plan" instead of "tickets" there. Enter accepts, and `1` moves the plan to the next provider, as for a ticket.

### The suggestion (`engine/src/choice.ts`, `engine/src/records.ts`)

- A plan takes the first provider of the shared suggestion that Codex tickets 10 and 11 build, with its reason. There is no second set of rules. "Can take the ticket" there also means "can take the plan". The quota check uses the model of the role about to start, which is the planner's for a plan.
- With no reserve provider, the suggestion takes turns without looking at quotas, as for tickets. If the suggested provider then turns out to be low, the plan is refused.
- If no provider can run, a plan started without a choice is refused with the reason for each one and any known reset time. `--ignore-quota` starts it on the suggestion when a low quota is the only obstacle.
- `latestTicketProvider` counts a plan's runs (the planner's, and its reviewer's) when it looks for the latest provider of the project. Merges and fixes are still left out, including a merge of a plan's pull request. A call for one named ticket gives the same answer as before.

### Configuration (`engine/src/config.ts`)

- Planner settings are built for every listed provider, not only for the primary. Each provider's defaults already include the planner. The merger's settings stay with the primary.
- `model` and `effort` for the planner can be set in the `agents` of any provider's entry, as today. There is no new setting.

### Palantír (`server.mjs`, `index.html`)

- `/action` accepts `provider` for `plan`, checks it against the project's listed providers as it does for `run`, and passes `--provider`.
- The Plan button opens the provider dialog when the project lists two or more providers and its Isengard is new enough. The dialog shows the quotas, the reason if there is one, and the providers, with the first one of `suggestion` from `isengard quota --json` selected.
- If the quotas can't be read, the dialog still offers every provider, and selects a "suggested by Isengard" choice that sends `alternate`.
- A paused or answered plan is confirmed as today, with no choice.
- With an older Isengard, the button works as today, and the server refuses `provider` for `plan`, naming the version needed. That version is a constant beside `PLAN_NEEDS`, set to the release this ships in.
- An older Palantír sends no provider, so a newer Isengard starts the plan on the suggestion.

### Changed from the Codex feature

- Story 24 of `.scratch/codex-provider/spec.md` and ticket 10 keep the planner on the primary. The tests that check this for the planner change here. Those for the merger and the watch stay.

### Documents

- `engine/README.md`: the planning section gains the choice, `--provider`, what happens without a terminal and the refusals. The provider section says that the merger and the watch, and no longer the planner, always use the primary.

## Testing Decisions

- The choice is tested through `plan()` in `engine/test/plan.test.ts`, with a fake agent, a fake terminal and a fake quota reader: accepting, changing, a named provider, `alternate`, no terminal, one provider, an unlisted name, Ctrl-C, and a refusal that comes before the question.
- Every role of the plan is checked to have run on the chosen provider, from the run records.
- A paused and an answered plan keep their provider, with and without `--provider`.
- Refusals: the named provider is low, not signed in or in use; no provider can run; and `--ignore-quota` with a low one.
- The suggestion in `engine/test/choice.test.ts`: a plan moves the turn on for the next ticket and a ticket does for the next plan, while a merge of a plan's pull request does not. A reserve primary is not suggested for a plan while another provider can run.
- Configuration in `engine/test/project-config.test.ts`: planner defaults and overrides for a provider that is not the primary, and the merger still only on the primary.
- Palantír in `test/action.test.mjs`, with the fake Isengard: `plan` with a provider, with `alternate`, with an unlisted one, and with an older version. The dialog follows the existing dialog tests, with and without `suggestion`.
- By eye: the terminal question and the Plan dialog.

## Out of Scope

- The merger: its provider, and how its test result is checked. That is idea #230.
- A reviewer on another provider than the planner.
- Better instructions for reviewing a plan, such as on the size of tickets.
- Any change to `isengard run`, or to what the watch uses.
- Planning without a human starting it.
- Switching provider when a limit is reached.

## Release and Upgrades

- It ships in a minor release after the one that brings Codex.
- The release notes say that a project with several providers and no reserve one will see its plans take turns, where they always used the primary. A project that wants to save a provider marks it as `"reserve": true`.
- Projects can be upgraded one by one, and Palantír before or after them.
- Trial before the release, in a throwaway project: a plan on each listed provider, one of them started from Palantír, and one started without a terminal.
