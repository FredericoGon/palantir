# 04: Show fixer quota in Palantír's Run provider choice

**What to build:** In `index.html`, use `fetchQuota` and the existing `GET /quota?project=…` response when `askProvider` opens for Run or Run ready tickets. `quotaReport` in `server.mjs` forwards the project's `isengard quota --json` as `quota`. Read optional `quota.quotas[].fixerAdvisory` (the `model`, `limit` and `remainingPercent` from 01, belonging to the enclosing `provider`). Present it beside the affected provider's existing quota row when the Run choice includes new tickets. Use an advisory sentence that 05 can also use in a text confirmation. Name the provider and fixer model, present the limit and percentage when available, and say that the quota was low when read. Escape provider, model and limit values rendered in HTML.

Use the Run flow's selected ticket or ready batch and `keepsProvider` distinction for answered or paused tickets. For advisory visibility in a batch, apply the known `limitsOf(p).maxTickets` to the ready order before looking for new tickets. Mixed choices still warn for new tickets. Plan and Watch show no fixer advisory. Keep the existing suggestion, radio options and submitted provider value. Handle reports without the optional field and failed quota requests through the existing Run flow.

**Blocked by:** 01

**Status:** done

- [x] Before the developer picks a provider, its warning is beside that provider only, once for the dialog even with several new tickets. The warning is visible in a mixed choice with new tickets inside the session limit and absent if the batch within the limit contains only continuations. Plan has no advisory.
- [x] A warned provider remains selectable and Run sends the normal action with the selected provider. A report from older Isengard still allows the same choice.
- [x] In `test/action.test.mjs`, verify the quota endpoint forwards the advisory unchanged. Use `openRunDialog` to check placement, deduplication and mixed selection, and adapt the existing click-handler harness to verify the warned provider reaches `POST /action`. Include an older report with the field omitted. Run the focused root test and `npm test` at the root.

## Comments

Stories 2, 5 and 8–10. The quota row is already keyed by provider and rendered once. The endpoint already forwards the full report.

The session limit applies to advisory visibility. Ticket 05 can reuse `includesNewRunTickets` and the plain-text `fixerAdvisoryText` in the confirmation. The Run dialog also rendered the advisory fetched through `GET /quota` from the built Isengard in a throwaway project. The focused action tests, the engine check and the root tests passed.

For a capped batch, advisory visibility follows Isengard's feature collation and keeps the ticket order within each feature. The dialog keeps its existing display order and provider suggestions.
