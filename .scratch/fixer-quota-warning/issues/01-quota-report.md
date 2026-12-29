# 01: Report low fixer quota for each affected provider

**What to build:** Add an optional `fixerAdvisory` to each provider entry in `isengard quota --json` (`QuotaReport.quotas` in `engine/src/quota.ts`). Have `projectQuotas` compute it from the readings it already takes. Make the same evaluation available to the terminal's manual run paths. The advisory contains `model`, `limit` and `remainingPercent`; the enclosing quota entry identifies the provider. Keep the existing schema version, limits and provider suggestion.

Share the model resolution used by `fixerSettings` in `engine/src/adapters/fix-refusals.ts`, including provider-specific defaults and the provider match. Keep the shared resolution independent of quota reading so `quota.ts` does not import the fixer preflight. Evaluate the resolved model with `checkQuota` from `engine/src/core/quota.ts` and the project's `minQuotaPercent`. Use the binding limit and display percentage selected by that policy. `isengard fix` continues to read and evaluate quota at fix time.

**Blocked by:** None

**Status:** ready-for-agent

- [ ] With the default 10% minimum, a known applicable fixer limit at 8% produces an advisory with the fixer model, binding limit and 8% remaining even when implementer quota is healthy. A limit at the minimum produces no advisory.
- [ ] A low limit for an unrelated model group, an unknown, unavailable or expired reading, and a provider with no resolved fixer model produce no advisory. The fixer model from provider defaults is used when no override is set. A custom minimum applies to the fixer and a zero minimum omits the advisory.
- [ ] Quota JSON remains additive and suggestions stay independent of the advisory. Advisory evaluation introduces no second provider quota read. The standalone text form of `isengard quota` retains its existing output.
- [ ] Extend the `isengard quota --json` tests in `engine/test/quota-commands.test.ts` using fixed readings based on `engine/test/fixtures/antigravity/usage.json` for distinct model groups. For the absent-model case, supply a known low reading for a provider with no resolved fixer model, so dropping the model guard would fail the test. Without a `providers` list, a project can use Claude Code for the implementer and name Copilot in `agents.fixer.provider`. Run the focused quota-command and fixer tests and `npm run check` in `engine/`.

## Comments

Stories 6–8. The advisory describes known quota readings. Recorded limit hits remain part of the actual-run preflight in `engine/src/adapters/quota-check.ts`; a run record alone supplies no advisory reading. An optional field on the existing provider entry gives both consumers a provider match and lets older reports keep their current shape.
