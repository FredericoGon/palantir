# 01: Agents' commits credit Claude without the model name

**What to build:** Isengard starts every Claude Code agent with the setting that makes its commits end with `Co-Authored-By: Claude <noreply@anthropic.com>`, unless the project's committed `.claude/settings.json` has its own preference for that line (spec, "The setting" and "A project's preference wins"). Other providers and the role files don't change.

**Blocked by:** none

**Status:** done

- [x] With no preference in the project, the agent's command carries `--settings` with the commit line from the spec, quoted safely for the shell
- [x] The flag is left out when `.claude/settings.json` on the base branch has `attribution: false`, a string `attribution.commit` (empty included) or a boolean `includeCoAuthoredBy`
- [x] A missing file, invalid JSON, or `attribution` without `commit` counts as no preference and doesn't fail the run
- [x] The setting still works together with `tools` and `mcpServers`
- [x] Other providers' commands are unchanged
- [x] The engine README says what the line is and how a project changes it
- [x] Tests cover each case above

## Comments

- `buildAgent` takes a third argument saying the project has a preference; `session.ts` reads `.claude/settings.json` from the base branch with `git show` when it builds each agent. The session wiring itself has no test of its own; the parsing and the command are tested.
- Not run against a real Claude Code; the spec records that the setting was checked by hand.
