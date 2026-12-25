# 10: Save reserve providers in the terminal suggestion

**What to build:** Accept `"reserve": true` on entries in `engine/src/config.ts`, with an error when all entries are reserve. Preserve the configured order and the primary provider, even if the primary is marked reserve. Extend `engine/src/choice.ts` and the choice path in `engine/src/session.ts`. Without reserves, preserve `suggest` as it works today. With a reserve, use sign-in and Codex hold availability plus the same minimum-quota check that governs ticket work. Unknown quota counts as enough. Share the ordered provider cycle and optional reason so ticket 11 can expose the same suggestion in Palantír. Covers stories 7, 8, 13–17 and 24.

- Take turns among available providers outside reserve, starting after the provider the latest ticket used. If only one can take the ticket, suggest it for every ticket.
- If none outside reserve can take it, take turns among the available reserve providers. Give a reason naming each non-reserve provider and why it cannot run.
- If none can take it, take turns among the non-reserve providers and say none is available. The normal checks still refuse or skip work that cannot start.

Show the reason in the terminal and have `--provider alternate` use the shared suggestion and print the providers used and the reason. Keep all listed providers selectable by the human, the provider already chosen for a continuation, and the primary for new planner, merger and watch work. Use the run's ordinary per-provider checks after the choice, so a provider excluded from the chosen work cannot block work on the selected provider.

**Blocked by:** 09

**Status:** done

- [x] The configuration accepts reserve entries and rejects an all-reserve list, with the first provider still primary
- [x] The terminal and `--provider alternate` use the specified cycle and explanation for each case. Low quota, a missing sign-in and a competing hold each exclude an unavailable provider from the reserve-aware suggestion
- [x] Any listed provider can still be selected. A pause or Question keeps its provider, and planner, merger and watch keep using the primary for new work even if it is in reserve
- [x] `engine/test/choice.test.ts` covers each rule, manual selection, unknown quota, single eligible provider, rotation and the unchanged result without reserves. Check config through `project-config.test.ts` and confirm unattended selection at the existing planner, merger and watch entry points

## Comments

Rotate in configured order after the last-used provider, then omit ineligible entries. This also defines the next provider when the last-used provider is currently ineligible. With no last-used provider in the configuration, start from the first eligible entry.

Implementation notes:
- `engine/src/choice.ts` exports `suggestProviders`, `assignFromCycle`, and `ProviderSuggestion` (`{ providers, reason? }`), and `engine/src/adapters/provider-suggestion.ts` exports `resolveProviderSuggestion` so ticket 11 can reuse the exact same ordered cycle and reason in `isengard quota --json`.
- Removed the pre-choice `checkProviderUpFront(options, config.providers[0]!)` call in `engine/src/session.ts` so per-provider sign-in checks run only after provider selection on the chosen providers; pruned the two now-stale lint baseline entries with `npx numenor baseline --shrink`.
