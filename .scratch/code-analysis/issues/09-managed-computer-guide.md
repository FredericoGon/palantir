# 09: Add a guide for running Isengard on managed computers

**What to build:** Add generic guidance in `docs/agents/managed-computer.md` and link it from `engine/README.md` next to the Docker guide. When the organisation forces Claude Code's own sandbox and it cannot run inside `seatbelt`, show `"sandbox": "no-sandbox"` in `.isengard/config.local.json`. Explain that agents then run with the developer's rights, and that switching off the organisation's setting is unavailable. Use `docs/agents/docker-sandbox.md` as the reference for the nesting limitation.

Explain Claude Code allow rules for reading, editing and writing project files and running project shell commands. An unattended agent has nobody to ask and other operations are denied. For ignored instruction files, list them in `copyToWorktree`, verify paths because missing ones are skipped silently, and set `"projectLessons": "inbox"` if the lessons file is copied. Show how a `setup` command that downloads one package or reaches the model's address can surface an early failure before agents start or tokens are spent. Keep examples generic and name no organisation, analyzer or internal tool. Covers story 18.

**Blocked by:** None

**Status:** ready-for-agent

**Size:** small

- [ ] The new guide is linked alongside the Docker guide and covers sandbox nesting, rights, Claude Code allow rules, ignored instruction files and the early setup probe.
- [ ] By inspection, the local config examples and link paths agree with the engine README and Docker guide. Run Prettier in write mode on `engine/README.md` and run the engine's `npm run check`. The guide needs no engine release.
