# 01: Build merger settings for every listed provider

**What to build:** In `engine/src/config.ts`, build the merger's merged settings in `config.providerAgents` for every listed provider, not only for the primary. Today `loadConfig` keeps the merger in `primaryOnly` ("The merger runs on the primary only, so only the primary needs settings for it."); treat it as the planner already is, in `extraRoles`, and remove `primaryOnly`.

Each provider's merger settings come from the same merge as any other role: the provider's defaults (Claude Code's from `roles/merger.md`, Antigravity's `claude-opus-5-5-medium`, Codex's `gpt-6.2-sol` with effort `medium`), the project's top-level `agents.merger` when the provider is the primary, then the entry's own `agents.merger`. `model` and `effort` can already be set there; there is no new setting.

A provider with no default merger model (`copilot`, `cursor`, `opencode`, `pi`) and no `merger` setting in its entry must not make the configuration invalid when it is not the primary: leave its `merger` entry out, as is done for the planner on a non-primary provider (the `optional` set in `loadConfig`). The primary still needs a merger model, as today. Update the comment on `providerAgents` and the one removed with `primaryOnly`.

This ticket only builds the settings; the merger still runs on the primary until ticket 02.

Covers the configuration decisions of the spec (`engine/src/config.ts`).

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Size:** small

- [ ] With two or more listed providers, `providerAgents[<provider>].merger` exists for every listed provider that has a default or a setting, with that provider's defaults when nothing is set
- [ ] An entry's `agents.merger` (`model`, `effort`) overrides the defaults for that provider only, and the top-level `agents.merger` reaches only the primary
- [ ] A non-primary `copilot` entry with no merger setting still loads, with no `merger` entry; a `copilot` primary without a merger model is still refused naming the role `merger`
- [ ] Without a `providers` list, nothing changes
- [ ] Tests in `engine/test/project-config.test.ts`: merger defaults and overrides for a provider that isn't the primary (Antigravity and Codex) and the `copilot` cases above. Change the existing expectations that only the primary has merger settings (`agy.merger` undefined near line 275, "needs planner and merger models only from the primary", "gives a second Codex entry the defaults … not the merger", `get("merger")` undefined near line 564, "builds planner defaults for every listed provider and keeps the merger on the primary only", and the `copilot` merger expectations near lines 645 and 655)
