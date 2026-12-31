# 01: Configure Antigravity second models and shared model decision

**What to build:** Add Antigravity **second model** configuration, default second models, the shared model-choice decision, and `switchedFrom` on run records, so every command can decide which model to run from one place.

1. **Default second models and shared decision** in `engine/src/core/quota.ts`:
   - Add a pure lookup (for example `defaultAntigravitySecondModel(role, usualModel)`) using `antigravityModelGroup(usualModel)` and the spec's table:
     - `implementer`, `reviewer`: `gemini-4-neon-high` when the usual model is in `claude-and-gpt`, `claude-sonnet-5-5-medium` when the usual model is in `gemini`.
     - `planner`, `fixer`, `merger`: `gemini-4-neon-high` when the usual model is in `claude-and-gpt`, `claude-opus-5-5-medium` when the usual model is in `gemini`.
     - Any other role, or a usual model with no known group, returns `undefined`.
   - Add the shared decision (for example `chooseModel` with `ModelChoiceInput`, `ModelChoiceResult`, and `SwitchedFrom = { readonly model: string; readonly reason: string }`):
     - Takes `provider`, `model` (the usual model), optional `secondModel`, `minQuotaPercent`, `now`, `quota`, optional `hitLimits`, and optional `currentSession`.
     - Applies the existing `checkQuota` rules (`minQuotaPercent`, exact minimum is enough, unknown figure counts as enough, active `hitLimits` count as used up until reset, `minQuotaPercent <= 0` or unknown usual model group never blocks and never switches).
     - The usual model always wins when it has enough quota, returning `{ ok: true, model }`.
     - When `provider === "antigravity"`, the usual model is low, and `secondModel` is set: check `secondModel` against the same reading and `hitLimits` using the same rules. When `secondModel` has enough quota, return `{ ok: true, model: secondModel, switchedFrom: { model, reason: usualLow.reason } }`.
     - When both are low, return `{ ok: false, low }` where `low.reason` gives both low reasons and the first known reset (when at least one reset is known), and `low.resetsAt` is that first known reset (the earlier valid ISO timestamp, the sole known timestamp if the other is null, or `null` if neither is known).
   - Add a pure formatter (for example `formatModelSwitchLine(role, model, switchedFrom)`) producing the one-line terminal message: `The <role> runs on <model> instead of <usual>: <reason>.` (without doubling a trailing full stop).
   - Add a pure helper for mid-run limit-hit restarts (for example `checkRestartQuota`) that checks whether the other model (`currentModel === usual ? secondModel : usual`) can run now, refusing when `antigravityModelGroup(usual)` is undefined (so a usual model with no known group never switches), and applying the `--ignore-quota` / `minQuotaPercent: 0` rule where live quota is skipped and only an active recorded limit hit on the other model's group refuses the restart.
   - Add a helper in `engine/src/adapters/quota-check.ts` (for example `chooseModelBeforeRun`, alongside `checkQuotaBeforeRun`) that reads the provider's quota and `readLimitHits(cwd)` and delegates to `chooseModel`; when `ignoreQuota` is true or `minQuotaPercent <= 0`, skip reading the quota and return `{ ok: true, model }` with no switch.

2. **Configuration and role settings** in `engine/src/roles.ts` and `engine/src/config.ts`:
   - Add optional `secondModel?: string` to `AgentSettings` in `engine/src/roles.ts`.
   - In `engine/src/config.ts` (`parseProviders`, `mergeInto`, `providerSettings`, `loadConfig`):
     - Accept `secondModel` next to `model` in the `antigravity` entry's `agents.<role>` (and top-level `agents.<role>` when `antigravity` is primary; note `loadConfig`'s `mergeTop` validates top-level `agents` against `claude-code` defaults before `providerSettings` runs, so validate `secondModel`'s provider restriction against the actual provider): either a non-empty string or `false`. Any other value (such as `true`, `""`, or a number) is a `ConfigError`.
     - Refuse `secondModel` on any provider other than `antigravity` with a `ConfigError` saying it is only valid for Antigravity.
     - Validate `secondModel` in `providerSettings` after merging both top-level and provider-entry settings (so a provider entry's `model` or `secondModel: false` overrides top-level settings cleanly): when `secondModel` is a string, refuse a model name with no known Antigravity group (`antigravityModelGroup(secondModel) === undefined`) or in the same group as the role's usual model (`antigravityModelGroup(secondModel) === antigravityModelGroup(merged.model)`) with a `ConfigError` saying so.
     - When `secondModel` is `false`, omit `merged.secondModel` so the role never switches.
     - When `secondModel` is omitted on an `antigravity` role, populate `merged.secondModel` from `defaultAntigravitySecondModel(role, merged.model)` after merging `model`; leave it unset when the usual model has no known group or the role has no default.

3. **Run records and docs** in `engine/src/records.ts` and `engine/README.md`:
   - Add optional `switchedFrom?: { readonly model: string; readonly reason: string }` to `RunRecord` in `engine/src/records.ts`, bump `RECORD_SCHEMA_VERSION` from `12` to `13`, and keep older schema 1–12 records valid to read.
   - Update `engine/README.md` (Providers and Records sections) to document `secondModel`, the default second models, and `switchedFrom` in schema 13.

Covers user stories 2 (foundation), 6 (combined refusal and first reset), and 8.

**Blocked by:** None (can start immediately)

**Status:** done

**Size:** medium (~350 lines)

- [x] `loadConfig` resolves the default Antigravity `secondModel` for `implementer`, `reviewer`, `planner`, `fixer`, and `merger` in both directions (Claude/GPT -> Gemini and Gemini -> Claude/GPT), leaves it unset for a usual model with no known group or a role with no default unless configured, honours `secondModel: false`, and throws `ConfigError` when `secondModel` is set on a non-Antigravity provider, has no known group, is in the same group as the usual model, or has an invalid type.
- [x] `chooseModel` returns the usual model whenever it has enough quota (including exact minimum, unknown figure, `minQuotaPercent: 0`, unknown group, or non-Antigravity provider), switches to `secondModel` with `switchedFrom` when only the usual model is low (in both directions, including when `secondModel`'s quota is unknown), respects active `hitLimits` on either group, and returns both reasons and the first known reset when both models are low.
- [x] `checkRestartQuota` allows restarting onto the other model when `--ignore-quota` or `minQuotaPercent: 0` is set unless an active recorded limit hit shows the other model's group is also used up.
- [x] `RunRecord` carries optional `switchedFrom` under `RECORD_SCHEMA_VERSION = 13`, and older records without `switchedFrom` remain readable.
- [x] Engine unit tests in `engine/test/core-quota.test.ts`, `engine/test/quota-check.test.ts`, `engine/test/project-config.test.ts`, and `engine/test/check.test.ts` cover every case above (usual enough, usual low in both directions, both low with first known reset and unknown reset, second unknown, exact minimum, earlier limit hit on either group, `secondModel: false`, unknown usual group, custom role, invalid configs, and legacy schema readability), and `npm run check` in `engine/` and `npm test` at the root pass.

## Comments

- `RECORD_SCHEMA_VERSION` is bumped to `13` for the new optional `switchedFrom` field on `RunRecord`, matching how prior optional record fields (schema 8–12) were introduced in `engine/src/records.ts` and `engine/README.md`. Update existing tests that assert the literal `12` for newly written records, while keeping legacy fixtures at their original versions.
- Putting `defaultAntigravitySecondModel`, `chooseModel`, `checkRestartQuota`, and `formatModelSwitchLine` in `engine/src/core/quota.ts` keeps pure decision logic inside `core/` (satisfying `dependency-cruiser`) so `config.ts`, `quota-check.ts`, and later commands share one implementation.
- Implementation notes:
  - When both models are low, `chooseModel` returns `{ ok: false, low }` with `low.resetsAt` set to the earlier valid ISO reset (or sole known reset, or `null` when neither is known), `low.limit`/`remaining`/`remainingPercent` taken from that first-resetting limit, and `low.reason` combining both reasons (`<usual>; <second>`) with `; first reset <YYYY-MM-DD HH:MM>` appended when a reset is known.
  - `checkRestartQuota` returns `{ ok: true, model }` or `{ ok: false, low? }`; under `--ignore-quota` or `minQuotaPercent <= 0`, live quota is skipped and only active recorded hits on the other model's group refuse the restart (omitting `(minimum 0%)` from the reason when `minQuotaPercent <= 0`).
  - `rejectForeignSecondModel` runs before the missing-model check in `providerSettings`, so setting `secondModel` on a non-Antigravity provider without a configured model reports the Antigravity-only error directly.
