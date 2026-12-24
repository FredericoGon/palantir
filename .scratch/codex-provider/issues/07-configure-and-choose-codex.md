# 07: Configure and choose Codex in the terminal

**What to build:** In `engine/src/config.ts` and a new `engine/src/core/codex.ts`, make `{ "name": "codex" }` sufficient in a project's `providers`. The default model is `gpt-6.2-sol` with effort `medium` for implementer, reviewer, planner, merger and fixer, including small tickets. Accept `model` and `effort` per role under that entry's `agents`. Use the existing choice in `engine/src/choice.ts`, `engine/src/session.ts` and `engine/src/run-command.ts` to choose Codex interactively or via `--provider codex`. Keep the first entry primary and preserve existing configuration behaviour for projects that have not opted in. Covers stories 3, 4 and 8 and the terminal part of story 9.

**Blocked by:** 05

**Status:** ready-for-agent

- [ ] A project can add a single Codex entry and get the specified default for each of the five roles, with no smaller model for small tickets
- [ ] A per-role model or effort override applies to that role on Codex only. Existing provider settings and legacy configurations continue to load as before
- [ ] A developer can accept or change the terminal choice to Codex or pass `--provider codex`, with the chosen provider and merged settings reaching the ticket's roles
- [ ] `engine/test/project-config.test.ts` covers the defaults and overrides. Exercise command arguments and the terminal choice with the fake terminal in `engine/test/choice.test.ts` and the normal run path with a fake agent
