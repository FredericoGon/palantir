# 03: Run a plan on a named or suggested provider

**What to build:** `isengard plan` stops always using the primary provider. Change `engine/src/cli.ts` and `engine/src/plan.ts`.

Command line (`planCommand` in `cli.ts`):

- The usage becomes `isengard plan <feature> [--provider <name>|alternate] [--ignore-quota]`, in `planCommand` and in the general usage text at the end of `cli.ts`.
- `--provider` takes one value; a missing value or one starting with `--` is a usage error (exit 2), as `runCommand` in `engine/src/run-command.ts` does.
- Pass the value to `plan()` as `provider` (`PlanOptions` already has `provider` through `RunOptions`).
- An unlisted name is refused before anything starts, with the message `run()` gives in `engine/src/session.ts` (`Unknown provider "<name>". Use one of: <list>, or alternate.`) as a `ChoiceError`, and `isengard plan` exits with code 2 for a `ChoiceError` (1 for other errors, as today).
- This ticket does not pass a terminal yet: that is ticket 04. `requireChoice` stays a rule of `isengard run` only, and `plan()` never refuses for want of a terminal.

The provider (`planProvider` in `plan.ts`), in this order:

1. A paused plan or one with an answered Question keeps its provider, through `resumeProvider` as today. If `--provider` was given, log one line saying that it was not used and naming the provider the plan continues on.
2. The provider `--provider` names.
3. The suggestion, when `--provider alternate` was given or there is no terminal (in this ticket, always).
4. The answer to the question (ticket 04).

With one listed provider there is no suggestion: the plan runs on it, as today.

The suggestion is the first provider of the shared one from `resolveProviderSuggestion` (`engine/src/adapters/provider-suggestion.ts`), with its reason. There is no second set of rules. Its quota check must use the model of the role about to start, which for a plan is the planner's. The plan loads its configuration with `PLAN_PIPELINE`, so `config.pipeline.at(0)` is already `planner` there; check this, and add a test that fails if the reviewer's or implementer's model is used. Read the quotas as `suggestForSession` in `session.ts` does: only when there are reserve providers and the quota counts (no `--ignore-quota`, `minQuotaPercent` above 0), through `options.readQuota` in tests. With no reserve provider, the suggestion takes turns without looking at quotas; if the suggested provider then turns out to be low, the plan is refused by the quota check below.

The order of the checks in `planClaimed`:

- The refusals that don't depend on the provider come before the choice: the spec's status, existing tickets, the plan branch (`resolvePlanTicket`) and the git checks (`preflight`). Today `checkProvider` runs before `preflight`; move `preflight` (still only when `options.checkout === undefined`) ahead of the choice.
- After the choice, the checks of the chosen provider, as today: its program and sign-in (`checkProvider`), the Codex hold (`holdCodexForWork`), then the quota (`checkPlanQuota`).
- Then one line names the provider, such as `Planning on codex.`, with the suggestion's reason on it when the provider came from a suggestion with a reason.

Refusals, all starting nothing:

- The named or suggested provider is low (the quota check's reason, with the reset time it gives), not signed in, or held by another project (the Codex hold's message). Isengard never moves the plan to another provider.
- With reserve providers, when no provider can run, a plan whose provider was not named is refused with the reason for each provider and any known reset time, which is the suggestion's `No provider is available: …` reason. Tell this case apart without parsing the reason text (for example a field on `ProviderSuggestion`), and keep the `suggestion` of `isengard quota --json` as it is (only additive changes).
- `--ignore-quota` starts the plan on a low provider as today. When a low quota is the only obstacle, it starts the plan on the suggestion: pass `ignoreQuota` to `resolveProviderSuggestion`.

`runTicket` already runs every role of a plan on the one provider it is given, so the planner, its reviewer and their retros stay on the chosen provider with no change to `session.ts`. `answer` resumes a plan through `plan({ resume: true })` and must keep the plan's provider.

This replaces story 24 of `.scratch/codex-provider/spec.md` for the planner: change `describe("isengard plan: primary provider in reserve")` in `engine/test/plan.test.ts` so that a reserve primary is not suggested for a plan while another provider can run. Leave the merger's and the watch's tests of the same kind (`engine/test/merge.test.ts`, `engine/test/watch.test.ts`) as they are.

Covers stories 3, 4, 5, 7 (no suggestion and no extra line with one provider), 8, 11, 12, 13 and 14, and the terminal part of story 10.

**Blocked by:** 02

**Status:** ready-for-agent

- [ ] `isengard plan <feature> --provider <name>` runs the plan on that listed provider, and `--provider alternate` and a plan with no terminal take the suggestion, each logging the provider and, when there is one, the reason
- [ ] An unlisted name is refused with `isengard run`'s message and exit code 2, before the claim or any record is written
- [ ] A paused plan and a plan with an answered Question continue on their provider, with and without `--provider`; with `--provider`, a line says it was not used
- [ ] The spec, tickets, plan branch and git refusals come before the choice; the program, sign-in, Codex hold and quota checks of the chosen provider come after it
- [ ] The named provider being low, not signed in or held is refused with the reason (and the reset time when known), and so is a plan with no provider named when no provider can run; `--ignore-quota` starts it on a low provider or on the suggestion
- [ ] With a reserve primary, a plan is suggested another provider while one can run, and the reserve one, with the reason, only when none can; the quota check behind the suggestion uses the planner's model
- [ ] With one provider, the plan runs on it as before
- [ ] Tests through `plan()` in `engine/test/plan.test.ts`, with a fake agent and a fake quota reader (`readQuota`, a fixed `now`; see `docs/agents/lessons.md` on low-quota refusals and on `signInCodexForTest`): a named provider, `alternate`, no terminal, one provider, an unlisted name (through the same code path the CLI uses, for exit code 2), a refusal that comes before the choice, each refusal above and `--ignore-quota`. Check from the run records that the planner and the reviewer (and their retros) ran on the chosen provider. Start new `describe` blocks rather than growing old ones (`max-lines-per-function` is 80)

## Comments

- `PlanOptions` extends `RunOptions` without `dryRun`, `maxTickets`, `ticket`, `only`, `cap` and `watch`, so `provider`, `terminal`, `providerFor` and `requireChoice` are already on it. Leave `requireChoice` and `providerFor` unused by `plan()`.
- The test names for the unlisted provider: `run()` checks the name before it claims the project (`session.ts` near `ChoiceError`); do the same in `plan()` before `underClaim`.
- `answer.ts` calls `plan()` with no `provider` and no terminal; the resume rule (1) comes first, so an answered plan never reaches the suggestion.
