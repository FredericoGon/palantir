# 01: Build planner settings for every listed provider

**What to build:** In `engine/src/config.ts`, build the planner's merged settings in `config.providerAgents` for every listed provider, not only for the primary. Today `loadConfig` keeps both the planner and the merger in `primaryOnly`; take the planner out of it and leave the merger there, so the merger's settings stay with the primary only.

Each provider's settings for the planner come from the same merge as any other role (`providerSettings`): the provider's defaults (Claude Code's from `roles/planner.md`, Antigravity's `claude-opus-5-5-medium`, Codex's `gpt-6.2-sol` with effort `medium`), the project's top-level `agents.planner` when the provider is the primary, then the entry's own `agents.planner`. `model` and `effort` for the planner can already be set in an entry's `agents`; there is no new setting.

A provider with no default planner model (`copilot`, `cursor`, `opencode`, `pi`) and no `planner` setting in its entry must not make the configuration invalid when it is not the primary: leave its `planner` entry out, as `fixerHasNoModel` does for the fixer. The primary still needs a planner model, as today. Update the comments in `config.ts` (the `providerAgents` field and the "only the primary needs settings" line) to match.

Covers story 15.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Size:** small

- [ ] With `providers` listing two or more entries, `providerAgents[<provider>].planner` exists for every listed provider with a default or a setting, with that provider's defaults when nothing is set
- [ ] An entry's `agents.planner` (`model`, `effort`) overrides the defaults for that provider only, and the top-level `agents.planner` reaches only the primary
- [ ] `providerAgents[<provider>].merger` still exists only for the primary
- [ ] A non-primary `copilot` entry with no planner setting still loads, with no `planner` entry; a `copilot` primary without a planner model is still refused naming the role `planner`
- [ ] Tests in `engine/test/project-config.test.ts`: planner defaults and overrides for a provider that is not the primary (Antigravity and Codex), the merger still only on the primary, and the `copilot` cases above. Change the existing expectations that the second provider has no planner (`agy.planner` undefined in "puts the primary first…", `get("planner")` undefined for a second provider near line 563, and "gives a second Codex entry the defaults … not the planner or merger"); keep those for the merger

## Comments

- The spec says each provider's defaults already include the planner. That holds for Claude Code, Antigravity and Codex, not for `copilot`, `cursor`, `opencode` and `pi`. For those I chose the fixer's rule (no entry, the configuration stays valid) so that a project that lists one of them second does not stop loading after the upgrade. Note that `isengard plan` loads the configuration with the pipeline `planner`, `reviewer` (`PLAN_PIPELINE`), so it already builds and needs planner settings for every listed provider. This ticket changes the configuration that `isengard run`, `isengard quota` and the others load.
