# 02: Warn beside the provider in the terminal picker

**What to build:** In `engine/src/session.ts`, use the advisory from 01 in the interactive `isengard run` choice. `chooseInteractively` already reads the quotas and hands formatted quota text to `askProviders` in `engine/src/choice.ts`. Attach the advisory to the affected provider in that display before the first `Terminal.ask`. Reuse the report and its reading time. Make the advisory sentence reusable by the assigned-run output in 03. Identify the provider and fixer model, include the binding limit and percentage, and describe what was low at the time of the reading.

Use the existing `ticketsNeedingChoice` selection, which excludes tickets resuming after a Question or continuing from a pause. A mixed session still offers its new tickets in the picker. Suppress the advisory with `--ignore-quota` or `minQuotaPercent: 0`. Preserve existing picker quota output, suggestions, provider order, cancellation and the provider chosen for each ticket. The advisory adds no eligibility check. Keep the shared Plan picker free of fixer advisories.

**Blocked by:** 01

**Status:** done

- [x] The provider's warning is visible before input and printed once for the choice, even with multiple new tickets or repeated prompts after changing a selection. Healthy providers have no warning.
- [x] A developer can choose the warned provider and the new ticket starts on it when its first role has enough quota. Resumed or paused tickets retain their provider in a mixed session.
- [x] The advisory is absent when the project disables quota checks, the developer uses `--ignore-quota`, or no new ticket enters the picker.
- [x] Extend `engine/test/choice.test.ts` through `runCommand` or `run` with an injected fixed quota reader, fake terminal and fake agent. Assert warning order at the first input, deduplication, selection and the provider that actually starts. Run the focused choice tests and `npm run check` in `engine/`.

## Comments

Stories 1, 5 and 7–10. The quota block is printed once by `askProviders`, ahead of its input loop.

The Run picker opts in to advisory formatting with the same quota report and reading time it already uses. Ticket 03 can reuse `formatFixerAdvisory` for the assigned-run output. The focused choice, quota and Plan tests, the full engine check and the root tests passed.
