# 05: Show fixer quota in Palantír's single-provider Run confirmation

**What to build:** Update the Run action click handler in `index.html` where it uses `confirmText` and `confirm` without `askProvider`. For a known single-provider project and a Run or Run ready tickets selection containing new tickets, fetch quota before showing the existing confirmation. Select the sole provider's optional `fixerAdvisory` from `quota.quotas` (`model`, `limit`, `remainingPercent`) and append the sentence from 04 once. Keep the existing action pending while reading quota, and keep the normal confirmation and submission path available when quota is missing, old or unreadable.

Use the provider list and ticket batch already supplied to the action handler. Reuse 04's advisory eligibility for the ready batch within the session limit. An answered or paused ticket keeps its provider and does not qualify as a new ticket. A mixed selection with a new ticket qualifies. The warning describes the reading and leaves the decision with the developer.

**Blocked by:** 04

**Status:** ready-for-agent

- [ ] Run and Run ready tickets on a single provider show that provider's warning before sending `POST /action`. Multiple new tickets produce one warning and a mixed selection still shows it. Accepting starts the same Run action. Cancelling sends no action and leaves Run available again.
- [ ] Resume-only confirmations and non-Run actions display no fixer warning. An older Isengard report or unavailable quota leaves the confirmation usable with its ordinary text.
- [ ] Extend the click-handler harness in `test/action.test.mjs` to cover the single-provider confirmations, submission, cancellation and older reports. Run the focused root test and `npm test` at the root.

## Comments

Stories 3, 5 and 8–10. Keep the native confirmation used by the single-provider path. The optional JSON field allows Palantír and Isengard to upgrade independently.

Before release, review the confirmation and provider picker in Palantír with a throwaway project using the built Isengard. Check that the warning is legible alongside the quota figures in the picker and in the native confirmation, and that Run remains available in both. The normal minor-release policy in `docs/releasing.md` applies.
