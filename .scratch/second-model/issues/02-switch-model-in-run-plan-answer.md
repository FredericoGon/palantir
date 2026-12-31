# 02: Switch to second model before roles in run, plan, and answer

**What to build:** Wire the shared model decision into `isengard run`, `isengard plan`, `isengard answer` (for ticket and plan resumes), and `isengard run --dry-run` so every role check uses `chooseModelBeforeRun` and the agent is always built with the exact model the decision returned.

1. **Carry the chosen model decision from pre-run checks into `runTicket`** in `engine/src/session.ts`, `engine/src/plan.ts`, and `engine/src/answer.ts`:
   - Add a helper (alongside `modelForRole` in `engine/src/session.ts`) to resolve a role's usual `model` and `secondModel` from `config.providerAgents[provider][role]` (with `settingsForTicket(settings, small)`).
   - Replace the boolean `firstRoleQuotaChecked` handoff with passing the decided first-role model choice (chosen `model` and optional `switchedFrom`) from:
     - `prepareNamedTicket` and `takeTicketHold` in `engine/src/session.ts`,
     - `checkPlanQuota` in `engine/src/plan.ts`, and
     - `quotaAndEnvironment` in `engine/src/answer.ts` (for ticket and plan resumes; leave `PULL_REQUEST_ROLES` (`merger`/`fixer`) on `checkQuotaBeforeRun` until ticket 03 updates `merge` and `fix` so no command ever checks one model and runs another).
   - Inside `runTicket` (`engine/src/session.ts`):
     - For the first role step (`runCount === 0 && step.fixUp === undefined`), use the passed-in decision if already decided by the caller, or run `chooseModelBeforeRun` otherwise (and if sandbox startup fails before `runCount` increments, record the decided model when present).
     - For every later role and every check fix-up or analysis fix-up (`laterRoleLowLimit`, including a continued `checkFixUp` / `analysisFixUp` pause after the check runs), run `chooseModelBeforeRun` with that role's usual model and `secondModel`. When both are low, pause with the combined reason and first known reset (`toRecordedLowLimit(decision.low)` so `lowLimit.resetsAt` records the first reset).
     - Build the agent with `{ ...settingsFor(role), model: chosen.model }` (never the unchecked usual model), and pass that `model` to `resolveRunFailure` and `runModelFields`.
     - Before starting the role, when `chosen.switchedFrom` is present, log `formatModelSwitchLine(role, chosen.model, chosen.switchedFrom)`.
     - Write `model` (the model that actually ran) and optional `switchedFrom` on the `RunRecord`.
     - Keep `runRetro` and `ticketReviewReports.capture` running on `baseAgent` (the model the role ran on).

2. **Continuing an existing agent session when the model changes** in `engine/src/records.ts`, `engine/src/tickets.ts`, and `engine/src/session.ts`:
   - Include `model?: string` on the return values of `lastAskedRun` (in `engine/src/records.ts`) and `resumeFor` / `resumeForPausedAnswer` / `Ticket["resume"]` (in `engine/src/tickets.ts`), and track both `sessionId` and `model` in `lastRoleSession` (`engine/src/records.ts`) / `lastSessions` (`engine/src/session.ts`) so `runTicket` knows the model of the session being continued.
   - When continuing a session (answered Question, check fix-up, or analysis fix-up) with a different model on Antigravity, still call `sandbox.run` with `resumeSession` and the new model's agent.
   - If Antigravity refuses to resume with the new model (a thrown error that is not an abort, `limit-reached`, or `went-silent`, and before any commits are made), fall back to a fresh session (`start: "fresh"`, `startReason` recording the refusal reason) with the existing fresh prompt, using clean stream/signal/totals wrappers so the failed resume's error signal does not leak into the fresh run.

3. **`isengard run --dry-run`** in `engine/src/session.ts`:
   - Update `logDryRunSuggestion` (or a dedicated dry-run helper called for all `taken` tickets, including single-provider Antigravity projects and `--provider antigravity` / paused / resumed tickets) so that when `!options.ignoreQuota && config.minQuotaPercent > 0`, it checks the first role (`isPullRequestResume(ticket) ? ticket.resume.role : startingRole(config, ticket)`) of each taken Antigravity ticket via the shared decision (reusing the quota reading already taken for reserve suggestions when available) and prints the switched model (and reason) for any ticket whose first role would switch.

4. **Docs** in `engine/README.md`:
   - Update the Quota / Run / Planning sections to note Antigravity model switching before roles, the terminal switch line, session continuation fallback on model change, and `--dry-run` naming the switched model.

Covers user stories 1, 2, 3, 5 (CLI, `--dry-run`, run records), and 6.

**Blocked by:** 01

**Status:** done

**Size:** medium (~400 lines)

- [x] `isengard plan` on Antigravity switches the planner (or reviewer) to its second model when the usual model's quota is low (in both directions), builds the fake agent with the switched model, prints the one-line switch notice, and records `model` and `switchedFrom` on the run record.
- [x] `isengard run` and `isengard run <ticket>` check each role before it starts (first role, later role, check fix-up, analysis fix-up): the implementer can run on its usual model while the reviewer switches, a later role returns to its usual model after a reset, and both-low before a later role pauses with both reasons and the first known reset.
- [x] `isengard answer` for a ticket or plan uses the shared decision and passes the chosen model to the resumed run; when the model changes on an Antigravity session resume (answer or fix-up), Isengard tries continuing the session with the new model and falls back to a fresh session with `start: "fresh"` and `startReason` if Antigravity refuses (without swallowing aborts, `limit-reached`, or `went-silent`).
- [x] Retro and review-report follow-ups run on the same model their role ran on; `--ignore-quota` and `minQuotaPercent: 0` start on the usual model without reading quota; `isengard run --dry-run` names the switched model for a ticket's first role when it would switch.
- [x] Engine tests (in `engine/test/quota-commands.test.ts`, `engine/test/pause.test.ts`, `engine/test/plan.test.ts`, `engine/test/answer.test.ts`, and `engine/test/dry-run.test.ts` or new focused test files) use fake agents and fixed quota readings, assert the exact `settings.model` passed to the agent factory (not only log text), and `npm run check` in `engine/` and `npm test` at the root pass.

## Comments

- Leaving `PULL_REQUEST_ROLES` (`merger` and `fixer`) in `answer.ts` and `takeResumeHold` (`session.ts`) unchanged until ticket 03 ensures the spec invariant ("No command may check one model and run another") holds at every commit.
- Added new focused test suites `engine/test/second-model-run.test.ts` and `engine/test/second-model-resume.test.ts` (and updated legacy tests that intentionally exercise single-group Antigravity blocking to set `secondModel: false`).
- On `isengard run --dry-run`, switched Antigravity tickets print `<ticket.path>: <formatModelSwitchLine(...)>`.
- On an Antigravity model-changed session resume refusal, `startReason` records `could not resume <previousModel> session with <chosenModel>: <detail>` where `<detail>` prefers the provider's `streamError` when present.
