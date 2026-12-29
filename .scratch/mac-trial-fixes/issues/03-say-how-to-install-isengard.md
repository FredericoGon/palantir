# 03: Palantír says how to fix "No Isengard installed"

**What to build:** when a project has no `node_modules/.bin/isengard`, the disabled **Chat about this run** button only says "No Isengard installed (node_modules/.bin/isengard)." Make the reason also say what to do: run `npm install` in the project's folder.

- The text is in `index.html`, in the function that decides the chat button's state.
- If other buttons give a reason for the same missing file, use the same words there. Change nothing else about when a button is disabled.
- Don't show the project's path.

**Blocked by:** None (can start immediately)

**Status:** done

**Size:** small

- [x] The reason names the missing file and the fix, and a test covers it
- [x] `npm test` passes at the root

## Comments

- Updated both `chatButtonState` (for **Chat about this run**) and `actionBlock` (for all disabled action buttons rendered by `actionBtn`: Run, Run ready tickets, Start watch, Stop, Stop now, Retry, Plan, Merge, Fix) in `index.html` to return `"No Isengard installed (node_modules/.bin/isengard). Run npm install in the project's folder."` without changing any disable conditions or showing the project's path.
- Kept the wording inline in both functions (matching how `versionAtLeast` and `chatVersionAtLeast` are kept separate) so existing tests that slice `actionBlock` and the `activity panel` section out of `index.html` independently remain intact.
- Left `answerBoxHtml` (which renders a prose notice rather than a disabled button and already instructs the user to install Isengard or use `isengard answer`) and `server.mjs` API error strings unchanged.
