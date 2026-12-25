# 04: Ask in the terminal which provider a plan runs on

**What to build:** With two or more listed providers, a terminal and no `--provider`, `isengard plan` shows what is left on each provider and asks which one to use, with the suggestion selected.

- `planCommand` in `engine/src/cli.ts` passes `standardTerminal()` (from `engine/src/run-command.ts`) to `plan()` as `terminal`, as `runCommand` does for `run()`. Without a terminal, `plan()` keeps taking the suggestion (ticket 03).
- In `planProvider` (`engine/src/plan.ts`), the question is step 4 of the order ticket 03 set: after a resume, a named provider and the suggestion. A paused or answered plan is never asked about.
- The question reuses `askProviders` in `engine/src/choice.ts`, with the plan ticket (`<feature>/plan`) as its only entry, the quotas formatted as `chooseInteractively` in `engine/src/session.ts` does (`choiceQuotas`, `formatQuotas`), the suggestion from ticket 03 already selected, and its reason. Enter accepts, and `1` moves the plan to the next provider, as for a ticket.
- The texts of `askProviders` and `parseAnswer` say "plan" instead of "tickets" for a plan: the heading (`Providers for the plan (…)`), the prompt and the message for an answer that isn't understood. Give `askProviders` a way to say which, and keep the texts of `isengard run` as they are.
- The claim on the project is held while the question waits, as for `isengard run`: the question runs inside `planClaimed`.
- Ctrl-C at the question starts nothing: no Codex hold, no status, no run or ticket record, no branch, and the plan returns or exits as for a stopped `isengard run` question. `chooseWhileStoppable` in `session.ts` does this for `run()`; reuse it, or move what both need into a module under `engine/src/adapters/`. `standardTerminal()` only re-emits `SIGINT`, so a `process.on("SIGINT", …)` handler must close the terminal (see `docs/agents/lessons.md`).
- After the choice, the line from ticket 03 names the provider.

Covers stories 1, 2 and 7 (no question with one provider).

**Blocked by:** 03

**Status:** done

- [x] With two providers, a terminal and no `--provider`, the plan prints the quotas, the reason if there is one and the plan with its suggested provider, and Enter starts the plan on the suggestion
- [x] `1` moves the plan to the next provider before Enter, and the plan then runs on it; another answer prints the plan's own help text and asks again
- [x] The texts say "plan" for a plan, and `isengard run`'s question is unchanged
- [x] With one provider, with `--provider`, and for a paused or answered plan, nothing is asked
- [x] Ctrl-C at the question starts nothing and leaves no claim, hold, record or branch behind
- [x] Tests in `engine/test/plan.test.ts` with a fake terminal (`Terminal` from `engine/src/choice.ts`) and a fake quota reader: accepting, changing, one provider, a resumed plan and Ctrl-C (a waiting terminal and `process.emit("SIGINT")`, as `describe("a run waiting at the provider question")` in `engine/test/claim.test.ts` does for `run()`, also checking that the claim is held while it waits); the run records show both roles on the chosen provider. Check `isengard run`'s existing question tests in `engine/test/choice.test.ts` still pass unchanged. Checking the question by eye is left to ticket 08

## Comments

- `session.ts` is near several baselined limits (`docs/agents/lessons.md`): if `chooseWhileStoppable` needs changing to be shared, extract it rather than growing it.
- Extracted `runStoppableChoice` and `readChoiceQuotas` into `engine/src/adapters/provider-choice.ts` so `session.ts` and `plan.ts` share the Ctrl-C/stop handling and quota reading without growing `session.ts`.
- On Ctrl-C at the plan provider question, `plan()` logs `"Stopped before the plan started."` and returns `{ feature, outcome: "stopped" }` (exiting 0 from the CLI, matching a stopped `isengard run` question), leaving no claim, hold, live status, record or branch.
- `askProviders` keeps its 6-parameter signature (matching ESLint's `max-params` limit and all existing callers) by accepting either `reason?: string` or `{ reason?, subject?: "tickets" | "plan" }`, and `parseAnswer` accepts an optional `subject` parameter defaulting to `"tickets"`. Plan wording uses `"Providers for the plan (…):"` for the heading, `"Enter accepts; 1 moves the plan to the next provider: "` for the prompt, and `"Press Enter to accept, or type 1 to move the plan to the next provider."` for unrecognised answers.
