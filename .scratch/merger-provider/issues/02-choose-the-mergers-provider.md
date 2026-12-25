# 02: Choose the merger's provider when a merge starts it up front

**What to build:** When a merge needs the merger from the start (a conflict, a behind ticket in a project with no `check`, or an answered Question of the merger), Isengard takes the first provider that can run, in the order of the shared suggestion, instead of always the primary. Change `engine/src/merge.ts` and `engine/src/adapters/provider-suggestion.ts` (or a new module under `engine/src/adapters/`, since `merge.ts` is not under `core/`/`adapters/`).

The provider (`mergerProvider` in `merge.ts`), in this order:

1. A merger that asked a Question keeps its provider, through `resumeProvider` as today. Only that provider is checked then: drop the check of the primary in `checkMergerProviders` for a resume.
2. (`--provider`: ticket 04.)
3. The first provider that can run, in this order: the providers not in reserve, rotated after the latest ticket or plan's provider (`latestTicketProvider(cwd)`, as `suggestProviders` in `engine/src/choice.ts` rotates them), then the reserve ones in the same rotation.

"Can run" means what it means for the suggestion (`unavailableReason` in `provider-suggestion.ts`): signed in (`options.providerRefusal`, else the real check), not held by another project for Codex (a hold of kind `quota` doesn't count, as there), and not below `minQuotaPercent` for the merger's model on that provider, with an unknown quota counting as enough. Reuse those rules, with two differences for the merger: the quota is checked against the merger's model (`modelForRole(config, provider, "merger", rolesDir)`), not the pipeline's first role, and the providers are checked even when none is in reserve. A provider with no merger model (ticket 01) can't run either, with that reason. Read each provider's quota through `options.readQuota` (else the real reader) and the recorded limit hits, as `checkQuotaBeforeRun` in `engine/src/adapters/quota-check.ts` does, and stop at the first that can run. Keep `resolveProviderSuggestion`'s result, and so `isengard quota --json`, `isengard run` and `isengard plan`, unchanged.

- With one listed provider, nothing changes: no choice, no new line, and the existing checks refuse as today (story 8).
- With two or more, one line before the merger starts names the provider and why, for example `The merger runs on antigravity: next in turn.`, `The merger runs on codex: antigravity's <reason>.`, or, for a reserve one, `The merger runs on claude-code (reserve): antigravity: <reason>; codex: <reason>.`, naming each provider passed over with its reason. A resumed Question logs no line.
- When none can run, the merge is refused before anything starts (as the quota refusal is today: no claim left, no ticket record), with a message giving each provider's reason and the first known reset time among them, for example `No provider can run the merger: claude-code: <reason>; codex: <reason>. The first reset is <date time>.` (use `formatLocalDateTime` from `engine/src/core/quota.ts`; leave the reset sentence out when none is known).
- `--ignore-quota` takes the first in the order for which a low quota is the only obstacle (the quota is then not checked in the choice, as `ignoreQuota` does in `resolveProviderSuggestion`).
- After the choice, the checks of the chosen provider stay as today and use it: `checkProvider`, the glossary, Docker (`checkDocker(options, config, [provider])`), the Codex hold and the quota check (`checkMergerQuota`, skipped when `quotaChecked`).
- A merge that needs no agent (up to date, Git update, or `check` without an agent) reads no quota and looks at no provider, as today.

The provider is chosen once for each merge. Keep it on the merge's state (`MergeFlow`) and pass it to `runMerger`, which today works out `provider` itself from `resume` or the primary; `runMerger`'s settings must come from `config.providerAgents[provider]["merger"]`, never from the primary's `config.agents["merger"]` for another provider (see `modelForRole` in `engine/src/session.ts` too, which falls back to `config.agents`). The check fix-up after a resolved conflict (`fixUp`, through `readyLateMerger`) runs on the same provider: give `readyLateMerger` the chosen provider when there is one, and keep the primary as its fallback for now (ticket 03 changes that). A limit hit during the run ends the merge `not-merged` as today; Isengard never moves it.

A merger run doesn't count as a turn: `latestTicketProvider` already leaves `merger` and `merge` runs out (`NOT_TICKET_ROLES` in `engine/src/records.ts`); keep it so.

This replaces story 24 of `.scratch/codex-provider/spec.md` for the merger: change `describe("isengard merge: primary provider in reserve")` in `engine/test/merge.test.ts`. Leave the watch's tests of the same kind (`engine/test/watch.test.ts`) as they are.

Covers stories 1, 2, 3, 5, 6, 7 (without `--provider`) and 8.

**Blocked by:** 01

**Status:** done

- [x] With a reserve primary and another provider that can run, a conflict's merger runs on the other one, and the line says why
- [x] With no reserve provider, a provider that is low for the merger's model, not signed in or held is passed over for the next in the order, and the line names it with its reason; an unknown quota counts as enough
- [x] The reserve provider is taken only when no other can run, and the line says so
- [x] The order rotates after the latest ticket or plan's provider, and a merger run does not move it
- [x] When none can run, the merge is refused before anything starts with each provider's reason and the first known reset time; `--ignore-quota` starts it on the first provider whose only obstacle is a low quota
- [x] A resumed merger Question continues on its provider, and the check fix-up after a resolved conflict runs on the provider the merger was given
- [x] With one provider, merges behave and print as before
- [x] A merge that needs no agent reads no quota (a `readQuota` that fails the test when called)
- [x] Tests through `merge()` in `engine/test/merge.test.ts`, with a fake agent and a fake quota reader (`readQuota`, a fixed `now`; see `docs/agents/lessons.md` on low-quota refusals, on `signInCodexForTest` and on making the base move on a file the branch changed): a reserve primary left alone, a low provider passed over, the reserve one taken last, none that can run, `--ignore-quota`, the fix-up and a resumed Question on the same provider (check the providers through the agent factory's `settings.provider` and the run records). In `engine/test/choice.test.ts`, a merger run on another provider doesn't change the next suggestion. Start new `describe` blocks (`max-lines-per-function` is 80)

## Comments

- The spec gives no wording for the line (story 5) or for the "none can run" message (story 6). The texts above are my proposal; the reviewer may prefer others. With one provider I print no line, reading story 8 ("nothing to change") strictly.
- The spec says "in the order of the shared suggestion". `suggestProviders` leaves unavailable providers out and doesn't check them at all without reserves, so the merger can't just take `resolveProviderSuggestion(...).providers[0]`. I ask for the same rotation and the same availability rules, applied always and with the merger's model, so there is still one set of rules.
- A merge that needs the merger only after a failed check (Git merged cleanly, then `check` failed) still runs it on the primary after this ticket; ticket 03 makes that case choose too.
- Implementation: the choice lives in `engine/src/adapters/merger-provider.ts` (`chooseMergerProvider`, `mergerOrder`, `mergerSettings`). It reuses the suggestion's rules through `signInOrHoldReason` (split out of `unavailableReason` in `provider-suggestion.ts`) and `describeProviderUnavailable` (now exported from `choice.ts`), so `resolveProviderSuggestion`'s result is unchanged.
- A reason that already names its provider is used as it is, as the suggestion does: the line reads `The merger runs on claude-code: codex's 5-hour is at 1% ...`, not `codex: codex's ...`. A provider with no merger model reads `copilot has no model for the merger`.
- The merger's model for the quota is the one in `config.providerAgents[provider]["merger"]`; `runMerger` takes its settings from there alone and refuses (`<provider> has no model for the merger.`) when there are none, which up front can only happen for a resumed Question whose provider lost its merger model.
- The chosen provider's quota is read twice (once in the choice, once in `checkMergerQuota`, which stays as it was). I kept that rather than skip the later check, to keep "the checks of the chosen provider stay as today".
- With one listed provider, no quota is read in the choice: `checkMergerQuota` alone refuses, with the same message as before.

