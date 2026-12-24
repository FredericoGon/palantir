# 07: Configure and choose Codex in the terminal

**What to build:** In `engine/src/config.ts` and a new `engine/src/core/codex.ts`, make `{ "name": "codex" }` sufficient in a project's `providers`. The default model is `gpt-6.2-sol` with effort `medium` for implementer, reviewer, planner, merger and fixer, including small tickets. Accept `model` and `effort` per role under that entry's `agents`. Use the existing choice in `engine/src/choice.ts`, `engine/src/session.ts` and `engine/src/run-command.ts` to choose Codex interactively or via `--provider codex`. Keep the first entry primary and preserve existing configuration behaviour for projects that have not opted in. Covers stories 3, 4 and 8 and the terminal part of story 9.

**Blocked by:** 05

**Status:** done

- [x] A project can add a single Codex entry and get the specified default for each of the five roles, with no smaller model for small tickets
- [x] A per-role model or effort override applies to that role on Codex only. Existing provider settings and legacy configurations continue to load as before
- [x] A developer can accept or change the terminal choice to Codex or pass `--provider codex`, with the chosen provider and merged settings reaching the ticket's roles
- [x] `engine/test/project-config.test.ts` covers the defaults and overrides. Exercise command arguments and the terminal choice with the fake terminal in `engine/test/choice.test.ts` and the normal run path with a fake agent

## Comments

- Codex's defaults live in `engine/src/core/codex.ts` (`codexDefaults(role)`), as the ticket asks, rather than next to `antigravity.ts` in `engine/src/`, since new modules must go under `core/`, `adapters/` or `entrypoints/`. A role other than the five (a project's own role) still needs a `model` in Codex's entry, as for Antigravity.
- `engine/src/config.ts` takes the defaults for a `codex` entry and counts Codex as having a fixer model. `effort` stays accepted per role, unlike Antigravity. `smallModel` was already dropped for every provider other than Claude Code, so a small ticket on Codex keeps `gpt-6.2-sol`.
- `choice.ts`, `session.ts` and `run-command.ts` needed no change: they already work for any listed provider. The new tests in `engine/test/choice.test.ts` show `--provider codex`, moving a ticket to Codex at the terminal question and accepting a suggested Codex, all reaching the roles with the merged settings.
- Tests that relied on Codex having no default model or fixer model (in `project-config.test.ts` and `fix.test.ts`) now use `copilot`, which still has no defaults, so those rules are still covered.
- `engine/README.md`'s Providers section now gives Codex's defaults and says that it needs `bwrap`. Ticket 13 still covers the rest of the Codex documentation.
