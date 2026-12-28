# 07: Use the package cache in planning and fixing sessions

**What to build:** Extend the session integration to `engine/src/plan.ts` and `engine/src/adapters/fix.ts`. Keep the `Feature` from `loadFeatureConfig` for the shared base rule. Use the project's own `Feature.into` when set and otherwise its configured base branch. Read the last fetched `origin/<base>` or the local branch if there is no `origin`. Use the original project folder even for a fix carried on under a watch. In `planHeld` and `fixReady`, ask for the package cache with the claim held, after the provider, quota, shared glossary and Docker checks and after live status and Ctrl-C handling start. Do it before starting ticket activity, making a branch or writing records. Pass the usable fill and session warning scope down to `runTicket` for planning and to `runFixer` and its `openSandbox` in `adapters/fix-run.ts`. Unpack before project `setup`, using the same read-only mount and private copy as `run`. A stopped fill ends the session before the planner or fixer. A failed fill warns and the plan or fix goes ahead with the previous fill or without one. Apply the same eligibility and once-per-session logging. When `run` or `answer` carries on a fix, let the fix ask through the same path. It must reuse a current fill or skip the recorded failure for that fingerprint. Covers stories 1–7 and 10–12 for these sessions.

**Blocked by:** 06

**Status:** done

- [x] `plan` and `fix` each fill on first use and unpack before `setup`. A fill already made by `run` for the same fingerprint is reused. A feature-branch plan or fix uses the project's base branch for the fill.
- [x] No fill starts on provider, quota, glossary or sandbox readiness refusal. First Ctrl-C during a fill ends before planner or fixer activity and leaves no new branch, record or failed fill. A failed fill still lets an eligible plan or fix proceed.
- [x] Resuming an answered fix uses the fix's package cache path, including under `run`, and does not retry the same failed fingerprint. `answer` creates no package cache of its own.
- [x] Add offline command tests through `plan`, `fix` and the resume entry point, using throwaway repos, the existing fake agents and publisher patterns and an isolated sandbox test double. Start with `engine/test/plan.test.ts`, `engine/test/fix-fixture.ts` and `engine/test/answer.test.ts` for the seams. Run `npm run check` in `engine/`.

## Comments

- `run`, `plan` and `fix` share the session's base selection and eligibility checks. Docker package cache support is tracked in ticket 09.
- A fix stopped during a fill returns the existing `not-fixed` result with a stop reason. Ticket activity and watch accounting start once the fill decision allows the fix to proceed.
