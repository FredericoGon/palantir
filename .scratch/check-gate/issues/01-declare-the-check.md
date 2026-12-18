# 01: A project declares its check, and agents are told the commands

**What to build:** a new optional key `check` in `.isengard/config.json`: a non-empty list of non-empty shell command strings, such as `["npm run check"]` or `["cd engine && npm run check", "npm test"]`. See the spec's "Declaring the check" and "Prompts".

- `engine/src/config.ts`: `Config` gains `check?: string[]`, absent by default. `loadConfig` accepts the key from `config.json` and from `config.local.json`, which replaces it as it replaces other top-level keys. Anything other than a non-empty list of non-empty strings (an empty list, a string, a list holding a number or an empty string) throws a `ConfigError` that names `"check"` and the problem. Without the key nothing changes: Isengard never finds a check by itself.
- `engine/src/roles.ts`: when `check` is set, `buildPrompt` adds to the `# Context` of every ticket role's prompt (implementer, reviewer, and any other pipeline role, including the fresh start after an answer, which goes through `buildPrompt`) the exact commands, in order, saying that Isengard runs them from the repository root before it opens the pull request, and that the role must run them and make them pass before it finishes. Without `check` the prompt is unchanged. The generic line in `engine/roles/shared/guidance.md` about finding the project's checks stays as it is.
- The engine README documents the key, its format, `config.local.json` and the prompt line. Ticket 02 adds when and where the commands run.

Nothing runs the commands yet: that is ticket 02.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] `"check": ["npm run check"]` and `"check": ["cd engine && npm run check", "npm test"]` load, keeping the order
- [ ] An empty list, a non-list, a list holding a non-string and a list holding an empty string are each refused when the config loads, with a message naming `check` and the problem
- [ ] `check` in `config.local.json` replaces the one in `config.json`, and can set it when `config.json` has none
- [ ] Without `check`, `Config` has no `check` and every prompt is exactly as before
- [ ] With `check`, the implementer's and the reviewer's prompts name every command in order and say to run them before finishing; the planner's and the merger's prompts don't mention them
- [ ] The engine README documents `check`
- [ ] Config tests cover valid lists, an empty list, non-strings and the local override (`engine/test/project-config.test.ts`), and prompt tests cover the line with and without `check`; `npm run check`, `npm run typecheck` and `npm test` pass in `engine/`

## Comments

- The spec says "each role's prompt". The planner and the merger are left out because the gate never runs for plans or merges (spec, "When and where it runs" and "Out of Scope"), so telling them the gate will run would be wrong. The reviewer should confirm.
