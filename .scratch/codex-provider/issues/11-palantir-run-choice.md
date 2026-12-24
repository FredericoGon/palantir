# 11: Use the shared provider suggestion in Palantír

**What to build:** Add `suggestion` to `isengard quota --json` through the quota command in `engine/src/cli.ts` and `engine/src/quota.ts`. Return the shared ordered provider cycle from ticket 10, starting with the next provider, with the reason if any. In `engine/src/overview.ts`, omit reserves from ticket-list turns without reading quota or checking live availability. Keep provider IDs on the tickets and preserve recorded providers on answered or paused work.

Forward the quota report through `server.mjs` and use it in the Run dialog in `index.html`. Use its order for both a named ticket and the ready-ticket split. Put the reason above the choices. Show “Claude Code”, “Antigravity” and “Codex (ChatGPT)” as display names, using provider IDs in commands, settings and run records. Show when cached Codex figures were read, along with percentages and reset times. Retain the current dialog behaviour if an older Isengard omits `suggestion`. Covers the Palantír part of stories 9–12 and 16–17.

**Blocked by:** 10

**Status:** ready-for-agent

- [ ] `isengard quota --json` returns the shared ordered suggestion and optional reason. Listing tickets leaves reserves out of new-ticket turns without reading quota
- [ ] The Run dialog uses the shared order and reason, and shows all listed providers as choices with the specified labels. Single and batch runs pass provider IDs or `alternate` through the existing action
- [ ] Paused and answered tickets retain their provider. Saved Codex figures show their time, and reports without `suggestion` preserve the older behaviour
- [ ] Use the existing fake Isengard in `test/action.test.mjs` for `/quota` both with and without `suggestion` and for starting Codex. Cover rendered choices and the fallback with the existing dialog test pattern, and cover the JSON and ticket list through `engine/test/quota-commands.test.ts` and `engine/test/tickets.test.ts`
