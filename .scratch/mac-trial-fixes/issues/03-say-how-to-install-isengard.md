# 03: Palantír says how to fix "No Isengard installed"

**What to build:** when a project has no `node_modules/.bin/isengard`, the disabled **Chat about this run** button only says "No Isengard installed (node_modules/.bin/isengard)." Make the reason also say what to do: run `npm install` in the project's folder.

- The text is in `index.html`, in the function that decides the chat button's state.
- If other buttons give a reason for the same missing file, use the same words there. Change nothing else about when a button is disabled.
- Don't show the project's path.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Size:** small

- [ ] The reason names the missing file and the fix, and a test covers it
- [ ] `npm test` passes at the root
