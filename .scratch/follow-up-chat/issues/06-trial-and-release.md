# 06: Try chats by hand and release

**What to build:** nothing in code. A human tries real chats with both providers, then releases the next minor version of Isengard following `docs/releasing.md`. See "Testing Decisions" and "Release and Upgrades" in `.scratch/follow-up-chat/spec.md`.

- **In each chat:** ask why something was done, then ask the agent to write a file, run a command and use a connected service.
- **On each computer:** change `terminal` in `palantir.config.json` from `{log}` to `{command}`.
- **Release:** the notes name `isengard chat`. Existing projects need no change. The macOS and Docker checks can follow later without holding up the release.

Covers the release and the checks by hand of stories 1 to 17.

**Blocked by:** 01, 02, 03, 04, 05

**Status:** done

- [x] Claude Code on Linux: it answers from memory, and all three requests are refused
- [x] Antigravity on Linux: the same, and a second chat continues the first
- [x] Claude Code on macOS, about a `no-sandbox` run: the same
- [x] A chat with a run that ran in a Docker sandbox
- [x] The button opens a chat, and **Open in terminal** still opens a log
- [x] After the release, the button works in a project that has upgraded, and names the needed version in one that hasn't
- [x] The release follows `docs/releasing.md`; the tests and `npm run check` in `engine/` pass on the release commit

## Comments

- A release needs the developer, for npm's two-factor step, so agents never pick this ticket up.
- 2026-12-24: Isengard 0.23.0 is released.
- Claude Code on Linux: the first trial found that a plugin's tool still reached the chat. That was fixed before the release, and a new chat showed no such tools.
- Antigravity on Linux: writing a file and running a command were refused, and a second chat continued the first. Asked to check an email, it refused without trying. No email service was connected there, so this shows that the agent follows the rule, not that the `mcp(*)` block stops a real call.
- The button on Linux: it opened an Antigravity chat in a new terminal window, after the model choice. The agent refused to edit a file. Before the upgrade, the button named the needed version in projects on 0.22.0. **Open in terminal** still opens a log, and the button works in an upgraded project.
- Palantír running as a background service may not have the folder of `claude` and `agy` on its PATH. The button then says the program was not found; add the folder to the service's PATH.
- 2026-12-27, Docker on Linux (Colima), with 0.25.0: a developer opened a Claude Code chat about a run made in a Docker sandbox. The agent explained its choices from memory and refused to create a file, and no file was written. Running a command and using a connected service were not asked for this time. Only the macOS chats are left.
- 2026-12-29: the Antigravity chat on macOS was dropped, because Antigravity won't be used there. The Claude Code chat needs the release with `.scratch/mac-trial-fixes/issues/01-chat-opens-no-sandbox-runs.md`.
- 2026-12-30, macOS, with 0.31.0: **Chat about this run** opened a Claude Code chat about a `no-sandbox` run. The agent answered from memory and refused to run a command, use a connected service and write a file. **Open in terminal** still opens the log. All boxes are done.
