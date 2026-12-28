# 03: Analyze ticket commits before opening their pull request

**What to build:** Add the analysis notice to the implementer, reviewer, fixer and merger prompts before their work. Put it with `checkLine` in `engine/src/roles.ts` and carry the setting's presence through the prompt builders in `session.ts`, `adapters/fix-run.ts` and `merge.ts`. Say Isengard runs the analysis afterwards, agents cannot run it, and they should follow the project's standards, including any coverage target. Include no commands, variable names or env file name.

In `runTicket` in `engine/src/session.ts`, analyze the exact commit about to be published for each `done` or `ready-for-human` ticket with commits, including small tickets. Run after the check passes and work is committed. An absent check permits analysis. A check that fails for good, a plan and a ticket with no commits skip it. Use the actual pull request base, including a feature branch when set. For this first slice, pass and `not-analyzed` use the existing pull request route and a refusal takes the draft route with ticket outcome `check-failed`. Ticket 04 adds the analysis fix-ups before the draft fallback.

Add the optional `analysis` object to ticket records in `engine/src/records.ts`, patterned after `check`. The outcome vocabulary is `passed`, `fixed`, `refused`, `not-analyzed`. Each attempt holds its commit, commands, and redacted output tail for a non-pass. Add optional analysis progress and result to `engine/src/status.ts` in the shape of the check and without output. Add a reusable public summary for the analyzed commit using only the disposition and short SHA for a pass, including the passed-after-fix-up wording when applicable. For refusal point to the local ticket record. Never disclose commands, output or the reason in public. Covers stories 3–5, 9, 10 and 15.

**Blocked by:** 02

**Status:** done

- [x] The four named roles get the notice before writing code when analysis is configured. Prompts without analysis remain byte-for-byte identical.
- [x] Analysis runs after the check and before any push for every eligible committed ticket. Existing normal and human-review draft routes are preserved on pass or `not-analyzed`. Refusal publishes a draft that the watch and fixer recognize through `check-failed`.
- [x] Ticket records have the redacted attempt and actual commit. Live status presents progress and result without findings. The pull request presents the public disposition without exposing commands, findings or reasons. No-analysis pull request text is byte-for-byte identical.
- [x] Extend the existing session/check tests with fake agents and the local analysis script. Test an immediate pass, refusal, unreachable analyzer, small and `ready-for-human` tickets, no check, failed check, no commits, and a plan. Print a dummy token and inspect prompts, sandbox environment, local records, logs, live status and pull request body so none contains the value.

## Comments

The first ticket slice fails closed on refusal until ticket 04 adds the fix-up sequence. Keep the existing check behavior and baseline limits around `runTicket` by following the extraction guidance in `docs/agents/lessons.md`.

- Kept `RECORD_SCHEMA_VERSION` at 11 and `STATUS_SCHEMA_VERSION` at 2 since `analysis` is an optional additive field on ticket records and live status.
- Stored each attempt in `AnalysisRecord.attempts` as `AnalysisResult` so local records keep the commit, commands with redacted non-pass output tails, per-attempt outcome and redacted `not-analyzed` reason while `analysisSummaryLine` / `withAnalysisSummary` only expose the public disposition and short commit SHA (or `.isengard/runs.jsonl` pointer on refusal).
- Passed `analysisOutcome` into `reviewFirstLine` so a reviewer's `ready` verdict switches to `look-first` when Analysis refuses the change.
- Passed `config.baseBranch` (the actual pull request base, including a configured feature branch) to `runProjectAnalysis`, and read the exact tip commit from `refs/heads/<branch>` after `sandbox.close()`.
