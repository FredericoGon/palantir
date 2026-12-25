# 06: Ask for the plan's provider in Palantír's Plan dialog

**What to build:** In `index.html`, the Plan button opens the provider dialog when the project lists two or more providers (`providersOfList`) and its Isengard is at least the version constant ticket 05 added. Otherwise the button works as today.

- In the click handler, `providers` is only computed for `run` and `run-ticket` today; also compute it for `plan` when the feature's plan is `ready` (a new plan). A paused or answered plan (`f.plan` of `paused` or `answered`) is confirmed as today, with `confirmText` and no choice.
- The dialog follows the Run dialog (`askProvider`): the quotas (`fetchQuota`, `quotaHtml`), the reason if there is one (`suggestionOf`), and one radio button per listed provider with its display name (`providerLabel`). Its title names the plan, such as `Plan <feature> in <project>`, and its button says Plan. Keep the Run dialog unchanged.
- With a `suggestion` in `isengard quota --json`, the first provider of `suggestion.providers` is selected and marked "(suggested)".
- If the quotas can't be read, or the report has no `suggestion`, the dialog still offers every listed provider, and selects a "suggested by Isengard" choice that sends `alternate`.
- The chosen value goes to `/action` as `provider`, which ticket 05 passes on as `--provider`. Cancel starts nothing.
- Keep new helpers where `docs/agents/lessons.md` says the root tests' slices of `index.html` need them, and keep the demo data working.

Covers stories 6, 7 (no dialog with one provider), 10 (the dialog selects Isengard's suggestion) and 16.

**Blocked by:** 05

**Status:** done

- [x] With two or more providers and a new enough Isengard, Plan on a ready feature opens the dialog with the quotas, the reason and every provider, the suggestion selected
- [x] Without quotas or without `suggestion`, the dialog offers every provider and selects "suggested by Isengard", which sends `alternate`
- [x] The choice is sent as `provider` with the `plan` action; Cancel sends nothing
- [x] A paused or answered plan, a project with one provider, and a project with an older Isengard get the confirmation as today and send no provider
- [x] Tests following "Run dialog uses shared suggestion order and reason…" and "Run dialog preserves older ticket-list behaviour when /quota omits suggestion" in `test/action.test.mjs`: the Plan dialog with and without `suggestion`, and the cases that get no dialog. Checking the dialog by eye is left to ticket 08

## Comments

- Story 10 asks for the same suggestion in the terminal and in Palantír. Plans and tickets share the turn (ticket 02), so without reserve providers both pick the same provider. With a reserve provider, `isengard quota --json` checks quotas with the model of the configured pipeline's first role, while `isengard plan` checks them with the planner's model (ticket 03). The two can differ only when one model's limit is low and the other's is not. The spec names `quota --json`'s `suggestion` for the dialog, so I kept that and added no plan-specific quota option. The reviewer should judge whether that gap matters.

- Demo Plan uses the sample quotas and the `alternate` default. In a throwaway project with a reserve provider, the Plan dialog selected and submitted the suggestion from a real `isengard quota --json` report.

- Review kept the ticket's `quota --json` contract. For ticket 08's visual trial, compare the preselected provider in Palantír and the terminal when a non-reserve provider has a low limit for one of the two role models. The two suggestions can differ in that setup, which affects story 10.
