# Spec: Commit attribution without the model name

**Status:** ready-for-agent

Idea #19. No ADR: the choice is easy to reverse.

## Problem Statement

Commits made by Isengard's agents end with a `Co-Authored-By` line that names the exact model, such as `Claude Sonnet 5.5`. Nobody chose that: it is Claude Code's default, and the role files never mention it. It puts a run detail into the permanent, often public, history of every project that uses Isengard, while the run record already holds the model.

## Solution

Agents' commits still credit Claude, without the model: `Co-Authored-By: Claude <noreply@anthropic.com>`. Isengard passes this to Claude Code as a setting each time it starts an agent, so it doesn't depend on an agent following an instruction. A project that has its own preference for the line keeps it.

This repo also carries the same setting in its committed `.claude/settings.json`, for interactive Claude Code sessions.

## User Stories

1. As a developer using Isengard, I want agents' commits to credit Claude without naming the model, so that my history shows AI wrote the code without carrying run details.
2. As a developer using Isengard, I want this without any setup in my project.
3. As a developer whose project already words or hides the line, I want Isengard's agents to follow my project's setting.
4. As a maintainer, I want interactive sessions in this repo to use the same line, so that its history is consistent.

## Implementation Decisions

- **The setting.** For the `claude-code` provider, Isengard adds `--settings` with `{"attribution":{"commit":"Co-Authored-By: Claude <noreply@anthropic.com>"}}` to the agent's command, next to the flags `buildAgent` already adds. It applies to every run of the agent: new, resumed and retro.
- **A project's preference wins.** `--settings` overrides a project's own settings file, so Isengard leaves the flag out when the project has a preference. A preference is any of these in `.claude/settings.json` as committed on the base branch:
  - `attribution` is `false`
  - `attribution.commit` is a string, including an empty one (which hides the line)
  - `includeCoAuthoredBy` (the older, deprecated setting) is a boolean
- Only that file counts. `attribution` with other keys but no `commit` is not a preference. A missing or unreadable file, or invalid JSON, means no preference and never fails a run.
- **Other providers** are unchanged.
- **Role files** are unchanged.
- **Docs.** A short note in the engine README says what the line is and how a project changes it.
- **Release.** Ships with the next Isengard release; it doesn't get one of its own.

## Testing Decisions

- Tests check the command Isengard builds for the agent, as `engine/test/project-config.test.ts` does for `tools` and `mcpServers`, and cover each form of preference and the cases that are not one.
- That Claude Code honours the setting was checked by hand with real commits in throwaway repos (Claude Code 2.1.330, `claude -p`): the default names the model, `.claude/settings.json` changes the line, and `--settings` wins over `.claude/settings.json`.

## Out of Scope

- Rewriting existing commits.
- Pull request descriptions, which don't name a model.
- Commit lines added by other providers.
- An Isengard config key for the line: a project uses Claude Code's own setting.
