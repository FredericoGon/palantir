# Spec: Estimates on the ticket and in the Run dialog

**Status:** planned

Follows `run-estimates` and ADR 0029. It replaces two points of `.scratch/run-estimates/spec.md`: the combined estimate on Palantír's feature title goes away, and the Run dialog, which that spec left out, now shows estimates.

## Problem Statement

Palantír shows a feature's combined estimate in its title, before anything is opened, and that is too much information there. The Run dialog, where the developer chooses a provider and decides to spend tokens, shows no estimate. Time and tokens differ between providers, so the choice is made without the numbers that would help it.

## Decisions

1. **The ticket card keeps its estimate.** The size badge and the estimate line inside the ticket's white box stay as they are.
2. **The feature title loses its estimate.** The title shows the name, progress and links only. No combined estimate moves elsewhere.
3. **The Run dialog shows an estimate under each ticket**, in the same format as the ticket card.
4. **The estimate follows the chosen provider.** Choosing another provider changes the estimates at once. With "alternate", each ticket shows the estimate for the provider it is due to run on.
5. **A provider without enough history says so.** The line reads `no estimate for Codex (ChatGPT) yet` when another provider does have an estimate for that ticket. When no provider has one, there is no line.
6. **Tickets that keep their provider**, because they resume after a Question or continue from a pause, show the estimate for that provider, and it doesn't change with the choice.
7. **The plain confirmation has it too.** A project with one provider, or a run where every ticket keeps its provider, gets the browser's confirmation instead of the dialog. It shows the same estimates as text.

Example, with Antigravity chosen:

```text
Tickets
- csv-export/02 · Antigravity
  14–22 min · 39–56k out · 3.2–6.2M total · ~38% rework
```

## Technical choices

- **Isengard computes one estimate per provider** and lists them in `isengard tickets --json` as `estimatesByProvider` on each ticket. Palantír only shows them, so the arithmetic stays in one place (ADR 0009).
- **The dialog opens with every estimate already loaded.** Changing the provider starts no command.
- **The list stays at schema 10.** No published Isengard has schema 10 yet, so the field joins it before release. Palantír treats a missing field as "no estimates in the dialog".
- **Isengard keeps the feature `estimate` in its JSON.** Only Palantír stops reading it.

## Testing Decisions

- Engine tests cover one estimate per provider, the model each provider uses for a small ticket, missing history, and a single Git measurement for all providers.
- Palantír tests cover the title without an estimate, the validation of the new field, the dialog when the provider changes, and the plain confirmation.
- By eye: open the Run dialog on a real ticket and switch between providers.

## Out of Scope

- A total for all the tickets in the "Run ready tickets" dialog.
- Estimates in the Plan, Fix, Merge, Start over and Watch confirmations.
- Estimates in the terminal.
- Changing how an estimate is computed.
