# 05: Document the merger's choice of provider

**What to build:** Update `engine/README.md`.

- "Merge": the usage lines gain `isengard merge <feature>/<NN> --provider <name>`. Describe the choice: when the merger is about to start (up front, or after a failed check), Isengard takes the first provider that can run (signed in, not in use elsewhere, not below `minQuotaPercent` for the merger's model, an unknown quota counting as enough), the non-reserve ones in turn and the reserve ones last, without asking; a low provider is passed over even with no reserve provider; one line names the provider and why. `--provider <name>` names one, which is never replaced; an unlisted name is refused with exit code 2; a merge that needs no agent ignores it. A resumed merger Question keeps its provider (a `--provider` given then is not used, and a line says so). When none can run, the merge is refused, or ends `not-merged` after a failed check, with each provider's reason and the first known reset time; `--ignore-quota` starts the merger on the first one only low. The provider is chosen once per merge, also for the check fix-up and a start-over, and a limit hit during the run ends it `not-merged`. Merger runs don't count as a turn. Update the list of refusals in step 2 and the paragraph on a merger needed after a failed check ("the primary provider, …").
- "Providers" (the line on the planner's and fixer's settings), "Reserve providers" (the **Primary provider** bullet), "Choosing a provider" (the line that the merger and the watch always use the primary) and any other place that says the merger always uses the primary: the merger's settings are resolved for every listed provider (and a non-primary provider with no default merger model and no setting simply has none, and is passed over), and only the watch always uses the primary.
- The general usage block near "Merge" (`isengard merge <feature>/<NN> [--head <sha>] [--ignore-quota]`).

Run `npx prettier --write README.md` in `engine/` afterwards (see `docs/agents/lessons.md`).

Covers the documents the spec asks for.

**Blocked by:** 04

**Status:** done

**Size:** small

- [x] "Merge" gives the new usage, the choice, `--provider`, the line, the refusals and `--ignore-quota`
- [x] The provider sections say that the merger's model can be set for each provider and that only the watch always uses the primary
- [x] No sentence in `engine/README.md` still says the merger always runs on the primary
- [x] `npx prettier --check .` and `npm run check` pass in `engine/`

## Comments

- The choice is described in a new `### Choosing the merger's provider` subsection under "Merge", with the refusals of step 2 and the usage lines pointing to it. The wording follows `engine/src/merge.ts` and `engine/src/adapters/merger-provider.ts` (the `--provider` line, the `No provider can run the merger` refusal, the one-line choice).
- An unlisted `--provider` name is refused with exit code 2 whether or not the merge needs the merger, so the README says that apart from "a merge that needs no agent ignores it".
- A non-primary provider with no merger model is passed over, not a configuration error; the primary still needs a merger model when it is the primary, as before.
- The watch keeps the primary; the planner's and fixer's text is unchanged except for the merger's settings sentence.
- Docs only. `npm run check` (engine) and `npm test` (root) both pass. No real merge was run against a throwaway project; the trial in the spec is a separate step.
