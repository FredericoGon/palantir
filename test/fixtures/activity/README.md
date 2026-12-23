# Activity fixtures

Real Sandcastle logs used by `test/activity.test.mjs`, scrubbed per `docs/agents/working-on-palantir.md`:

- `claude-heredoc-implementer.log` and `claude-heredoc-implementer-retro.log`: copied from `test/fixtures/retros/projects/palantir/.sandcastle/logs/` (Claude Code). Contains multi-line `Bash(...)` commands with here-documents whose bodies hold Markdown headings, bullet lists, prose and a commit message, plus a real retro log.
- `claude-two-attempts-implementer.log` and `claude-two-attempts-implementer-retro.log`: copied from `test/fixtures/questions/projects/questions-trial/.sandcastle/logs/` (Claude Code). Contains two attempts in one log file (the first asked a Question, the second resumed and committed) plus a retro log.
- `claude-live-implementer.log`: copied from `test/fixtures/watch/projects/watching/.sandcastle/logs/` (Claude Code). An in-progress run with no end marker.
- `antigravity-implementer.log`: written by `@ai-hero/sandcastle` with Isengard's `antigravity()` provider replaying the captured real `agy` NDJSON fixture `engine/test/fixtures/antigravity/first-turn.ndjson` (with no retro). Contains multi-line `Bash(...)` commands with here-documents whose bodies end lines in `)` and a truncated command ending in `…)`.
