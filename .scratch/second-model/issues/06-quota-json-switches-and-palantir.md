# 06: Report Antigravity role switches in quota JSON and show switches in Palantír

**What to build:** Expose Antigravity's currently switching roles in `isengard quota --json` (and text output), forward run `switchedFrom` data from Palantír's server, and display both in Palantír's Run dialog, Plan dialog, and ticket details while staying backward compatible with older Isengard versions and records.

1. **`isengard quota --json` and text output** in `engine/src/quota.ts` (and `engine/src/core/quota.ts` / `engine/src/adapters/quota-check.ts` / `engine/src/session.ts` / `engine/src/plan.ts`):
   - Add `RoleModelSwitch = { readonly role: string; readonly from: string; readonly to: string; readonly reason: string }` and optional `switches?: RoleModelSwitch[]` on `ProviderQuota` (keeping `QuotaReport.schemaVersion: 1`).
   - Add a reusable helper (for example `withAntigravitySwitches(quotas, config, cwd, now, ignoreQuota)`, mirroring `withFixerAdvisories`): for the `antigravity` quota entry when `config.minQuotaPercent > 0` and `!ignoreQuota`, evaluate every role configured in `config.providerAgents.antigravity` (pipeline roles in configured order, then any remaining roles such as `planner`, `fixer`, `merger`) using `chooseModel` with the Antigravity quota reading just taken and `readLimitHits(cwd)`. Attach `switches` when at least one role would switch; omit it when none would switch or when `minQuotaPercent === 0`.
   - Call `withAntigravitySwitches` in `projectQuotas(cwd, now)` (`engine/src/quota.ts`) and in the interactive provider pickers (`chooseInteractively` in `engine/src/session.ts` and `askPlanProvider` in `engine/src/plan.ts`), so both `isengard quota` and the interactive pickers receive `switches`.
   - In `formatQuotas`: when `q.switches` is non-empty, print one indented line per switch under that provider (for example `  <role> would run on <to> instead of <from>: <reason>`), so both `isengard quota` and the interactive provider picker show it.

2. **Palantír server** in `server.mjs`:
   - In `buildTickets` and `applyRecord`, read optional `switchedFrom` (`{ model, reason }`, or `null` when absent/invalid) from `RunRecord` lines in `.isengard/runs.jsonl`, keeping older schema 1–12 records valid.
   - Confirm `quotaReport` (`GET /quota`) passes `switches` through unchanged and returns no error when an older Isengard omits `switches`.

3. **Palantír UI** in `index.html`:
   - In `quotaHtml` and `askProvider`: when Antigravity's quota entry includes `switches`, show the roles relevant to the dialog (`planner` and `reviewer` in the Plan dialog; ticket pipeline roles — roles other than `planner`, `fixer`, and `merger` — in the Run and Run-ticket dialogs) with both models and the switch reason before the developer confirms.
   - In the `confirm(...)` branch (used for single-provider Antigravity projects, and when continuing paused or resumed tickets/plans on Antigravity where `askProvider` is skipped): fetch `/quota` for Run and Plan actions when `singleProviderOfList(list) === "antigravity"` or when continuing paused/resumed work on `"antigravity"`, and include any relevant role switches in the confirmation prompt before the developer confirms.
   - In `ticketCard`: when a run carries `switchedFrom`, show the model that actually ran, that it ran instead of `switchedFrom.model`, and `switchedFrom.reason` (escaped as plain text).
   - When `switches` or `switchedFrom` is absent (older Isengard or older records), render identically to today.

4. **Docs** in `engine/README.md`:
   - Document `switches` in `isengard quota --json` under the Quota section.

Covers user story 5 (`isengard quota --json` and Palantír).

**Blocked by:** 03

**Status:** done

**Size:** medium (~350 lines)

- [x] `isengard quota --json` (`projectQuotas`) includes `switches` on the Antigravity entry listing each role that would switch now with `{ role, from, to, reason }` (taking active `hitLimits` into account), omits `switches` when no role would switch or for other providers, and keeps `schemaVersion: 1`.
- [x] `formatQuotas` displays any Antigravity role switches clearly in plain text output.
- [x] `server.mjs` exposes `switchedFrom` (`{ model, reason }` or `null`) on runs in `/state` / `/tickets` for switched runs and `null` for unswitched or older records.
- [x] `index.html` shows relevant Antigravity switches (both models and reason) in the Run and Plan dialogs (and single-provider Antigravity confirmations) before confirming, shows a switched run's model and reason in ticket details, and looks unchanged when `switches` or `switchedFrom` is absent.
- [x] Engine tests (`engine/test/quota.test.ts`) and Palantír tests (`test/action.test.mjs`, `test/state.test.mjs`, and `test/tickets.test.mjs`) cover with and without `switches` and `switchedFrom`, and `npm run check` in `engine/` and `npm test` at the root pass.

## Comments

- Filtering `switches` in Palantír's Plan dialog to `planner` and `reviewer`, and in the Run dialog to pipeline roles (roles other than `planner`, `fixer`, and `merger`), keeps each dialog focused on the roles that will actually run without requiring another CLI round-trip.
- `withAntigravitySwitches` lives in `engine/src/adapters/antigravity-switches.ts`. It skips a role whose settings name another provider, which can happen in a project without a `providers` list.
- `switches` is also reported when Antigravity's quota is unknown but a recorded limit hit makes a role switch, because a run would switch then too. The text output and Palantír show it in that case as well.
- `isengard tickets --json` doesn't say which provider a paused or answered plan continues on. Palantír takes it from the plan's records, with Isengard's rule that a provider no longer listed gives way to the primary. Without any record it asks for no quota and confirms as before.
- The confirmation for a paused or answered ticket lists the pipeline's roles, as this ticket asks, also when only a later role is left to run or when the ticket continues with the merger or the fixer.
- The tests use `agy usage --json` output from the existing fixture with one figure lowered. No signed-in Antigravity was available. The review tried the quota report on a throwaway project with a recorded limit hit, and looked at the Run and Plan dialogs and a switched run's details in headless Chrome. Left for a human: `isengard quota` with a signed-in Antigravity while one quota is low.
