# 03: The `providers` key in the configuration

**What to build:** A new optional key, `providers`, in `.isengard/config.json`, read in `engine/src/config.ts` (spec, "Configuration"):

    "providers": [
      { "name": "claude-code" },
      { "name": "antigravity", "agents": { "reviewer": { "model": "gemini-4-carbon-high" } } }
    ]

- A non-empty list; the first entry is the primary provider. Each entry has a `name` (one of `PROVIDERS`, no repeats) and an optional `agents` object of role settings (`model`, `effort` only) for that provider. Unknown keys are refused.
- Without `providers`, configuration works exactly as today, including a role's own `provider`. The config's provider list is then the one provider the pipeline's roles use.
- With `providers`, the top-level `agents` settings belong to the primary, and `agents.<role>.provider` is refused, because the list decides it. An entry's own `agents` win over the top-level ones for the primary.
- `Config` gains the provider list (primary first) and every listed provider's merged agent settings by role, for the pipeline's roles and for the planner and merger. `config.agents` stays the primary's settings, so every existing caller keeps working unchanged until ticket 05 and 07 pick a provider per ticket.
- Defaults: Claude Code's come from the role file's front matter, unchanged (ADR 0010). Antigravity's live with its provider in `engine/src/antigravity.ts`: `claude-sonnet-5-5-medium` for the implementer and reviewer, `claude-opus-5-5-medium` for the planner and merger.
- For any other non-Claude provider (codex, copilot, cursor, opencode, pi), a role with no `model` in that entry's `agents` is a configuration error naming the role and the entry.
- `effort` is refused for Antigravity, saying the level is part of its model names.
- `antigravity` anywhere in the configuration requires `"sandbox": "bwrap"`; anything else is a configuration error that says why (other sandboxes would give the agent the whole machine or let it out, ADR 0012). The default sandbox is already `bwrap`.
- `tools` and `mcpServers` stay Claude Code only, as today.

The engine README's "Config" section documents `providers`, the primary, the per-provider `agents`, Antigravity's default models and the `bwrap` rule.

**Blocked by:** 02

**Status:** done

- [x] A config with no `providers` loads exactly as before (existing `project-config.test.ts` tests pass untouched)
- [x] `providers` loads with the primary first and each provider's merged settings per role; the entry's `agents` win over top-level `agents` for the primary
- [x] Antigravity's roles default to the models above; a project's model for one provider never reaches the other
- [x] Refused, each with its reason: an empty list, an unknown or repeated name, an unknown key, `agents.<role>.provider` alongside `providers`, `effort` for Antigravity, a non-Claude, non-Antigravity role with no model, and `antigravity` with any sandbox other than `bwrap`
- [x] The engine README documents the key and its rules
- [x] Covered by tests in `engine/test/project-config.test.ts`; `npm run typecheck` and `npm test` pass in `engine/`

## Comments

- `Config` gains `providers` (primary first) and `providerAgents` (provider, then role). Without `providers`, the list is the provider of the first pipeline role, and `providerAgents` holds `config.agents` plus the planner and merger.
- With `providers`, a model for a provider whose defaults are absent (codex etc.) may also come from the top-level `agents` if that provider is the primary.
- Fixed in review: only the primary needs settings (and so models) for the planner and the merger, because they always run on it; a second provider is asked only for the pipeline's roles.
- Fixed in review: each loaded configuration gets its own `providers` and `providerAgents`; they were shared through the defaults, so one load's providers showed up in the next (the watch loads the configuration again and again in one process).
