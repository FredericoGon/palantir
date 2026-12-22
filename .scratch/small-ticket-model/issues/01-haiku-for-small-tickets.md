# 01: Haiku for small tickets, Opus for the rest

**What to build:** the implementer runs on Haiku when its ticket has a `**Size:** small` line and on Opus when it does not, and the planner writes that line. See the whole spec, `.scratch/small-ticket-model/spec.md`; this ticket covers all of it except the release.

- **Ticket:** read an optional `Size` field with `readField` in `engine/src/tickets.ts`, ignoring case. Only `small` counts; a missing line or any other value means "not small".
- **Role file:** `engine/roles/implementer.md` gets `model: opus` and `small-model: haiku`. `engine/src/roles.ts` accepts `small-model` as an optional front matter key for any role and refuses an empty one.
- **Configuration:** after the merge in `engine/src/config.ts`, nothing tells a role's default model from one the project set. Carry the small model in the merged settings, and drop it when the project sets that role's `model` (in `agents` or in a provider's entry) or when the settings are for a provider other than `claude-code`. Add no configuration key.
- **Choosing the model:** one helper answers "which model does this role use on this ticket", and every lookup goes through it: `settingsFor` in `engine/src/session.ts` (the agent, the low-limit check and the run records), `modelForRole` and its quota callers there, and the quota check in `engine/src/answer.ts`. Specs and the planner, merger and fixer have no small model, so their choice does not change.
- **Planner and reviewer:** `engine/roles/planner.md` tells the planner to add `**Size:** small` after `**Status:**` only when it expects at most 150 changed lines (added plus deleted, tests included; lockfiles, generated files and `.scratch/` left out), and to leave the line out when unsure. `engine/roles/reviewer.md` accepts the line as part of a ticket's format.
- **Docs:** `engine/README.md` describes the line, the limit, the `small-model` key, the new default and how to turn the rule off (set `agents.implementer.model`). Correct every place in the READMEs that names Sonnet as the implementer's default.

Covers stories 1 to 4.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] A ticket with `Size: small`, in any case and with or without bold, runs its implementer on Haiku; a ticket with no line or another value runs it on Opus
- [x] A `model` set for the implementer, in `agents` or in a provider's entry, is used for small and other tickets alike
- [x] A small ticket on Antigravity, or on another provider the project configured, keeps that provider's own model
- [x] The agent, the quota checks and the run record name the same model for a small ticket, including when it resumes after an answered Question
- [x] The reviewer, planner, merger and fixer use the same models as before
- [x] A role file with an empty `small-model` is refused with a clear message
- [x] The planner's and reviewer's role files and the READMEs describe the `Size` line and the 150-line limit
- [x] Tests cover each behaviour above, through `run` with a fake agent where a ticket runs; existing tests that expected Sonnet as the implementer's default are updated; `npm run check` in `engine/` and `npm test` at the root pass

## Comments

- Read `docs/agents/lessons.md` first: `runTicket` in `engine/src/session.ts` is at its lint limits, so the choice belongs in a small top-level helper, and new modules go in `engine/src/core/`, `adapters/` or `entrypoints/`.
- This ticket has no `Size` line: with its tests it is expected to pass 150 changed lines.
- The release is not part of this ticket: a human does it with `docs/releasing.md`. Its notes must name the change of default from Sonnet to Opus.
- Decisions: the small model travels as `smallModel` on `AgentSettings` and `small` on `Ticket`; `settingsForTicket` in `engine/src/core/model.ts` is the one helper. `mergeInto` in `config.ts` drops `smallModel` when the project sets `model` or the provider is not `claude-code`. `modelForRole` takes an optional `small` flag, passed by the quota callers and by `answer.ts`.
- No README named Sonnet as the implementer's default; `engine/README.md` now has a "Ticket size" section and the role-file key.
