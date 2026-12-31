# 03: Switch to second model in merge, fix, provider suggestion, and fixer warnings

**What to build:** Apply the shared model decision to `isengard merge`, `isengard fix` (including its check and analysis fix-ups), `answer` / `run` resumes of `merger` and `fixer` Questions, provider suggestion with reserve providers, automatic merger provider selection, and low fixer quota warnings.

1. **Provider suggestion, merger provider choice, and fixer quota advisories**:
   - In `engine/src/adapters/provider-suggestion.ts` (`unavailableReason` and `modelForFirstRole`): resolve both `model` and `secondModel` for the starting role and use `chooseModel` so Antigravity counts as available while either model can run; when both are low, report the combined reason from `chooseModel`.
   - In `engine/src/adapters/merger-provider.ts` (`Availability.blocked`): pass `settings.model` and `settings.secondModel` into `chooseModel` so Antigravity counts as available for the merger when either of its merger models can run (trying both of Antigravity's models before moving to another provider); when both are low, return the combined reason and first known reset in `Blocked`.
   - In `engine/src/core/quota.ts` (`evaluateFixerAdvisory`, `FixerAdvisoryInput`) and `engine/src/adapters/fixer-advisory.ts` (`fixerAdvisoryForProvider`): accept optional `secondModel` from `resolveFixerSettings` and delegate to `chooseModel` so the low fixer quota warning appears only when both of the fixer's models are low (covering `projectQuotas`, the interactive picker, and `warnAssignedFixerQuotas`).

2. **Merger (`engine/src/merge.ts` and `engine/src/adapters/pull-request-branch.ts`)**:
   - Update `checkMergerQuota` in `engine/src/merge.ts` to call `chooseModelBeforeRun` with the merger's usual `model` and `secondModel` and return the chosen model decision (chosen `model` and optional `switchedFrom`).
   - Accept an already-decided model choice on `MergeOptions` (when `answer.ts` or `session.ts`'s `takeResumeHold` checked quota for a resumed merger Question), store the decided model on `MergeFlow` / `ReadyMerger` for round 1, and refresh it via `readyLateMerger` on restart rounds and `fixCheckWithMerger`.
   - Pass the decided `model` and optional `switchedFrom` into `runMerger`: build the merger agent with `{ ...settings, model: chosen.model }`, log `formatModelSwitchLine("merger", chosen.model, chosen.switchedFrom)` before starting when switched, pass `chosen.model` to `resolveRunFailure` and `runModelFields`, record `switchedFrom` on the merger's `RunRecord`, and run the merger's retro on `baseAgent`. Carry the previous run's `model` on `MergerResume`, `MergerRun`, and `LateMerger["fixUp"]` (alongside `agentSession`) so `runMerger` detects model changes on both resumed merger Questions and merger check fix-ups.
   - Update `runAfterAnswer` in `engine/src/adapters/pull-request-branch.ts` to support an optional `modelChanged?: boolean` (for Antigravity session resumes whose chosen model differs from the previous session's model): continue the existing session with the new model, and if Antigravity refuses (an error that is not abort, `limit-reached`, or `went-silent`), start a fresh session with `freshPrompt` and record the refusal in `startReason` (resetting stream wrappers before the fresh attempt).

3. **Fixer (`engine/src/adapters/fix.ts`, `engine/src/adapters/fix-refusals.ts`, `engine/src/adapters/fix-run.ts`)**:
   - Update `quotaRefusal` (`fix-refusals.ts`) and `refuseQuota` (`fix.ts`) to call `chooseModelBeforeRun` with the fixer's usual `model` and `secondModel` (and accept an already-decided model choice on `FixOptions` when `answer.ts` or `session.ts`'s `takeResumeHold` checked quota for a resumed fixer Question).
   - Forward `ignoreQuota` onto `FixRunOptions` and propagate the asking run's `model` from `resumeFor` onto `Resuming` (`fix.ts`) and `FixResume` (`fix-run.ts`), and track the active session's model across `main` and `AnalysisFixState`.
   - Pass the decided `model` and optional `switchedFrom` through `Ready` into `runFixer`: build the fixer agent with `{ ...settings, model: chosen.model }`, log `formatModelSwitchLine("fixer", chosen.model, chosen.switchedFrom)` when switched, record `model` and optional `switchedFrom` on the fixer's `RunRecord`, and keep `reportFrom` and `runRetro` on that same `baseAgent`.
   - Before each check fix-up (`checkFixerCommits` in `fix-run.ts`) and analysis fix-up (`analysisFixStep` in `fix-run.ts`), run `chooseModelBeforeRun` for the fixer:
     - If both models are low, fail the fix cleanly with the combined low-quota reason.
     - Otherwise build the fix-up agent with the decided model, log any switch, pass that fix-up's decided `model` and `switchedFrom` into `executeAgent`, `failedRun` (`resolveRunFailure`), and `writeRunRecord`, continue the fixer's session with the decided model, and if Antigravity refuses when the model changed, fall back to a fresh session (`start: "fresh"`, `startReason`) with the fix-up prompt.
   - Update `answer.ts` (`quotaAndEnvironment`) and `session.ts` (`takeResumeHold`) to use `chooseModelBeforeRun` for `merger` and `fixer` resumes too and pass the decided model choice into `merge()` and `fix()`.

4. **Docs** in `engine/README.md`:
   - Update the Reserve providers, Merge, and Fix sections to describe Antigravity's second model in provider suggestions, automatic merger provider choice, fixer advisories, and merge/fix runs.

Covers user stories 2, 3 (fix-ups in merge/fix), 5 (CLI & records for merge/fix), 6, and 7.

**Blocked by:** 01, 02

**Status:** ready-for-agent

**Size:** medium (~450 lines)

- [ ] `resolveProviderSuggestion` counts Antigravity as available while either model of the starting role has enough quota (so a reserve provider is not suggested early), and marks Antigravity unavailable with both reasons only when both models are low.
- [ ] `chooseMergerProvider` counts Antigravity as available while either merger model can run (trying both before another provider), and `isengard merge` (up front, after a failed check, and when resumed after a Question) builds the merger agent with the model returned by the shared decision, logs the switch line, records `model` and `switchedFrom`, and handles Antigravity session-resume refusal on model change.
- [ ] `isengard fix` (initial run, resumed Question, check fix-up, and analysis fix-up) builds the fixer agent with the model returned by the shared decision, logs the switch line, records `model` and `switchedFrom`, keeps `reportFrom` and `runRetro` on the model the fixer ran on, and handles Antigravity session-resume refusal on model change.
- [ ] The low fixer quota advisory (`evaluateFixerAdvisory`, `fixerAdvisoryForProvider`, `warnAssignedFixerQuotas`) appears for Antigravity only when both of the fixer's models are low.
- [ ] Engine tests (covering `provider-suggestion`, `merger-provider`, `merge`, `fix`, `answer` resuming merger/fixer, and fixer advisories) use fake agents and fixed readings, assert the exact `settings.model` the agent was built with, and `npm run check` in `engine/` and `npm test` at the root pass.
