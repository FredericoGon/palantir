# 03: The fixer's role file and settings

**What to build:** the fixer as a role Isengard knows, with its role file and its settings, before anything runs it. See the spec's "The run" (**Role file**, **Role rules**) and ADR 0018. Use the terms Fixer, Note and Question from `CONTEXT.md`.

- `engine/roles/fixer.md`: front matter `provider: claude-code`, `model: opus`, `effort: medium`; then the same sections in the same order as `engine/roles/merger.md` (Purpose, Inputs, Steps, Must never, Done when, When to ask a Question), using the shared includes (`{{include guidance}}`, `{{include question}}`) as the merger does. Its rules, from the spec:
  - do what was asked, even when it disagrees, and say so in the report;
  - ask a Question when a comment is unclear or contradicts the spec;
  - never skip a comment silently: every label (`C1`, `C2`, …, `N` for the note, `K` for the check) gets an entry in the report;
  - explain the changes comment by comment in the commit message, in its own words;
  - never quote the note: not in a commit, a Question, the report or a lesson, since all of them can reach GitHub;
  - don't merge or rebase the base branch;
  - don't change the ticket's status, push or use `gh`.
  - Done when: the work is committed (or no change was needed) and the report is written. Say how to write the report (see Comments).
- `engine/src/config.ts`: `fixer` can't be part of `pipeline`, like the merger (its own message, saying it runs only through `isengard fix`). Unlike the merger, its settings are resolved for every listed provider, since any provider can be a ticket's. Project overrides of the fixer's role file, provider settings, model and effort work as for other roles.
- `engine/src/antigravity.ts`: `ANTIGRAVITY_DEFAULT_MODELS` gains `fixer`, with the merger's model.
- A listed provider with no default model for the fixer and no `fixer` setting must not make the configuration invalid: the project still loads, and the fixer simply has no model for that provider. Expose that (for example, an absent model for that provider) so that `isengard fix` (ticket 04, refusal 7) can refuse only a fix that needs that provider, naming the setting to add.
- `engine/README.md`: the fixer among the roles, and its settings.

Covers stories 18, 19, 21, 22 (the role's rules) and 39.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] `engine/roles/fixer.md` exists with the merger's sections in the same order, the defaults Opus and medium effort for Claude Code, and every rule above
- [x] The role file says how to write the structured report, with one entry per label (`changed`, `no-change` or `disagreed`, and a sentence or two)
- [x] A project with `fixer` in `pipeline` is refused with a message saying it runs only through `isengard fix`
- [x] With several providers listed, the fixer's settings are resolved for each of them, and a project can override its model and effort per provider
- [x] `ANTIGRAVITY_DEFAULT_MODELS` has an entry for `fixer`
- [x] A project listing a provider with no default model for the fixer and no `fixer` setting still loads, and the missing model can be told apart for that provider
- [x] Tests in `engine/test/project-config.test.ts` cover the pipeline refusal, settings for every provider, an override, and the project with a provider lacking a default model; `engine/test/role-files.test.ts` passes with the new role file

## Comments

- Decision: the report is written as JSON inside a `<fix-report>` tag in the agent's final output, the way the retro writes `<retro>` (see `parseRetro` in `engine/src/retro.ts`): an object keyed by label, each value `{ "result": "changed" | "no-change" | "disagreed", "explanation": "…" }`. The spec says only "a structured report"; this follows the one structured output Isengard already parses. Ticket 04 parses it.
- Decision: the Antigravity default is the merger's model, `claude-opus-5-5-medium`, matching the Claude Code default of Opus at medium effort.

- Decision: a provider with no fixer model is left out of `providerAgents[provider]` (no `fixer` key), so `providerAgents[p].fixer === undefined` tells it apart; a fixer setting for it (top-level on the primary, or in its entry's `agents`) makes it resolve, or fail if still without a model.
- Decision: the unknown-role messages in `run.test.ts` now list `fixer` among the available roles.
