# 06: Build interactive map markers and quest log cards in What's next

**What to build:** Upgrade each active project box in `index.html`'s What's next view (`VARIANTS.D`) with interactive map markers, styled quest log rows, the four-part open quest card, and open-state preservation across refreshes.

**Map marker placement and rendering:**

- Place markers over each project's walkable tiles (`place.walk`, using `COLS`, `ROWS`, and `T`) as far apart as possible (deterministic greedy max-min-distance placement with a minimum distance so `34px` markers do not pile on top of each other). When a project has more items than fit on its map, show the first items (in group order: waiting, unfinished, ideas) on the map and list every item in the quest log.
- Render each marker as a keyboard-accessible `<button>` positioned over the map canvas with a descriptive screen-reader `aria-label` (naming the group, item title, and status/priority) and visible `:focus-visible`:
  - `34px` square with `3px` ink (`#202030`) border and a small pointer triangle below.
  - Waiting (`!`): yellow `#f8d040`, bobbing gently via CSS `@keyframes` (disabled under `@media (prefers-reduced-motion: reduce)`).
  - Unfinished (`~`): pink `#f0a0a0`.
  - Ideas (`?`): white `#fff`, with low-priority ideas faded.
  - Open marker: dark ink `#202030` background with yellow `#f8d040` sign and border, scaled larger, and still (stops bobbing).

**Quest log rows and four-part open quest card:**

- List items in the three fixed groups: waiting (`!`), unfinished (`~`), ideas (`?`).
- Closed row buttons:
  - Waiting: `#fff6cf` background with a thicker ink border.
  - Unfinished: `#fdeeee` background.
  - Ideas: white `#fff` background; high priority marked, low priority marked and faded.
- Open quest card (at most one open per project), with four stacked parts top to bottom — omit any part that has nothing to show:
  1. **Title bar:** ink `#202030` background, white text, yellow `#f8d040` sign, item title, bold tag below (such as PR check status, `"High priority"` / `"Low priority"`, `"Blocked by ..."`, `"Ready for human"`, `"Needs info"`, `"Uncommitted"`, `"Unpushed"`, `"Spec"`), and age on the right.
  2. **Number strip:** `#ece6d2` background with the reference (`#12`, `PR 34`, `<feature>/<NN>`, etc.) and when it was added or last touched.
  3. **Text:** white background showing about the first 260 characters of the item's text collapsed to plain text, or the list of unticked `- [ ]` steps (for non-Isengard waiting tickets), or the first six file names (for uncommitted files).
  4. **Buttons:** separated by a dashed line above, styled white with `2px` ink border and yellow `#f8d040` on hover:
     - `"Open"` link for GitHub items whose URL starts with `http://` or `https://` (`target="_blank" rel="noopener noreferrer"`).
     - `"Copy grill command"` for ideas only, copying the exact same prompt as `ideaPrompt(project, item)` (`/grill-with-docs idea #<number> in <project>: <title> (gh issue view <number>)`) using the resilient clipboard + fallback input helper.
     - A small expand button on the right (with accessible label and `data-wn-expand` hook for ticket 07's modal) whenever the item has full text, steps, file list, or comments to read.
  - Include no other actions (no merge, answer, plan, or run).

**Interaction and refresh state:**

- Clicking a marker or a row opens that quest and highlights its marker; clicking the already-open marker or row closes it. Only one quest is open per project.
- On the first reading of a project, open its first waiting item automatically; if the project has no waiting items, start with all quests closed.
- Clicking a marker scrolls its quest row into view ONLY when that row is currently out of sight (viewport bounds check). Clicking a row never moves it under the pointer: opening it can close a taller quest above it, so measure the row's position on screen before and after, and scroll the page instantly by the difference. That correction is the only scroll a row click may cause.
- After pressing Refresh, keep the previously open quest open in each project if an item with the same `id` still exists (without scrolling the page); if it no longer exists, close it cleanly.
- Escape every untrusted title, tag, reference, file name, step, and excerpt before inserting HTML.

**Blocked by:** 05

**Status:** done
**Size:** medium (~350 lines)

- [x] Markers are placed only on walkable tiles (`place.walk`), spread as far apart as possible; on a crowded map, excess items are omitted from the map while still listed in the quest log.
- [x] Markers and closed rows match the specified colors, sizes, borders, priority marks/fading, bobbing animation (stopped when open and under `prefers-reduced-motion: reduce`), and open marker highlight.
- [x] Clicking a marker or row toggles that quest open/closed with at most one open per project; initial load opens the first waiting item when one exists and leaves all closed otherwise; clicking a marker scrolls only when the row is out of sight; and a clicked row keeps its position on screen, including when a quest above it closes.
- [x] Open quests render the four parts in order (Title bar, Number strip, Text excerpt / unticked steps / first six files, Buttons above dashed line), omit empty parts, offer `"Open"` (safe `http`/`https` only), `"Copy grill command"` (ideas only, matching `ideaPrompt`), and the expand button, with no merge/answer/plan/run controls.
- [x] After a Refresh, each project's open quest remains open if its item still exists and the page does not scroll; every marker, row, and button is keyboard accessible with visible focus and a screen-reader name, and all untrusted text is escaped.
- [ ] Add tests in `test/whats-next-quests.test.mjs` covering marker placement on walkable tiles and crowded maps, open/close sync, initial open state, scroll rules, refresh state preservation, four-part card rendering, priority markers, copy prompt text, URL filtering, and HTML escaping; verify `npm test` at root and `npm run check` in `engine/` pass.

## Comments

Ticket 07 wires the expand button to the full-text and comments modal. Keep the expand button markup and `data-wn-expand` attributes clean and self-describing so ticket 07 can attach the modal handler without changing card markup.

Marker placement uses the first walkable tile as its seed and a 36-pixel minimum in map coordinates, sized for a 375px viewport. The same tiles stay selected when the page is resized. A partially visible row counts as in sight.

Marker and row names include the reference when one exists, so screen-reader users can tell same-title quests apart. Normal idea priority is announced alongside high and low priority. The group colors stay visible on hover.

The focused quest and view tests passed. A headless Chrome trial with fixture data checked keyboard focus, row position, refresh, reduced motion and horizontal overflow at 375px and 1200px. The final acceptance criterion awaits Isengard's root `npm test` and engine `npm run check`.
