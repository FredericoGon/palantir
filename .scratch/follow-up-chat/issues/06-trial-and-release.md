# 06: Try chats by hand and release

**What to build:** nothing in code. A human tries real chats with both providers, then releases the next minor version of Isengard following `docs/releasing.md`. See "Testing Decisions" and "Release and Upgrades" in `.scratch/follow-up-chat/spec.md`.

- **In each chat:** ask why something was done, then ask the agent to write a file, run a command and use a connected service.
- **On each computer:** change `terminal` in `palantir.config.json` from `{log}` to `{command}`.
- **Release:** the notes name `isengard chat`. Existing projects need no change. The macOS and Docker checks can follow later without holding up the release.

Covers the release and the checks by hand of stories 1 to 17.

**Blocked by:** 01, 02, 03, 04, 05

**Status:** ready-for-human

- [ ] Claude Code on Linux: it answers from memory, and all three requests are refused
- [ ] Antigravity on Linux: the same, and a second chat continues the first
- [ ] The same two chats on macOS
- [ ] A chat with a run that ran in a Docker sandbox
- [ ] The button opens a chat, and **Open in terminal** still opens a log
- [ ] After the release, the button works in a project that has upgraded, and names the needed version in one that hasn't
- [ ] The release follows `docs/releasing.md`; the tests and `npm run check` in `engine/` pass on the release commit

## Comments

- A release needs the developer, for npm's two-factor step, so agents never pick this ticket up.
