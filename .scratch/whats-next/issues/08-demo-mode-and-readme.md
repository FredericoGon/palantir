# 08: Add What's next demo mode and document settings in README

**What to build:** Add full demo mode support (`demo=1`) for What's next in `index.html` and document the new view and settings in `README.md`.

**Demo mode (`index.html`):**

- When `demo=1` is set (via URL `?demo=1` or the `#demo` checkbox), extend the dynamic view-key gate from ticket 05 (`state?.config?.whatsNext === true || demo`) so variant `D` (`What's next`) is available in the switcher and reachable at `?variant=D&demo=1` regardless of whether `whatsNext` is on or off in `palantir.config.json`. When `#demo` is unchecked while on `D`, fall back to `C` if `whatsNext` is off, or load fresh real data if `whatsNext` is on.
- In demo mode, read nothing real: never call `GET /whats-next` on initial load, when switching to `D`, or when pressing Refresh (Refresh simply updates the demo read timestamp while keeping open quest state).
- Provide a rich, completely made-up demo dataset (using only fictional Middle-earth or generic names — no real project or person names) that exercises every part of the view:
  - Header with non-zero totals and a non-zero `"N more waiting on the main page"` link to Realms.
  - `"THE COUNCIL: LESSONS FROM EVERY REALM"` with both Session lessons (Gandalf, multiple kinds, scroll pile, oldest age, `"Read the scrolls"`, copy command) and Agent lessons (Sam, multiple kinds, scroll pile, oldest age, `"Read the scrolls"`, `/lesson-review` command and Palantír repo note).
  - Active projects covering every kind of row:
    - Waiting pull requests covering check statuses (`"Ready to review"`, `"Checks failed"`, `"Checks running"`, `"Draft"`, `"No checks"`) with rich Markdown bodies (headings, list, tasks, table, quote, code, bold, italics, safe link, image-as-link, and raw HTML shown as text) and comments;
    - A non-Isengard project with an unblocked `ready-for-human` / `needs-info` ticket listing unticked `- [ ]` steps, a blocked unfinished ticket showing `"Blocked by"`, and a spec without tickets;
    - Open non-idea issue, uncommitted files (more than six files so the first-six preview is exercised), and unpushed commits;
    - Ideas covering `high priority`, normal, and `low priority` (with high marked and low marked and faded).
  - A project with a warning (and one with a non-error note that Isengard tickets weren't counted, plus a `>200` limit notice).
  - A quiet project (zero items, zero warnings) appearing as a small box at the bottom with its 56px faded map strip and quiet line.
  - A crowded map project whose item count exceeds the number of markers that fit on its walkable tiles, so the map shows the first ones while the quest log lists them all.

**Documentation (`README.md`):**

- Under `## Run it`, update the layout switcher bullet (`?variant=A|B|C` -> mention `?variant=D`, What's next, when enabled in config or with `demo=1`).
- Under `## Config`, document both settings in the gitignored `palantir.config.json` (and note they are re-read on each request without a restart):
  - `whatsNext`: `true` turns the What's next view on (and hides the per-project ideas list in the other views); omitted or `false` keeps it off; any other value leaves it off and shows a configuration error on the page.
  - `sessionLessons`: optional object with `folder` (`~` allowed) and `command` (the command to copy for reviewing session lessons); omitting it hides the session lessons part, and an invalid value shows an error in that part.
- Keep `palantir.config.example.json` unchanged and valid without these settings.

**Blocked by:** 07

**Status:** done
**Size:** medium (~250 lines)

- [x] With `demo=1`, variant `D` is available in the switcher and at `?variant=D&demo=1` even when `whatsNext` is off or missing in `palantir.config.json`, and neither opening nor refreshing `D` calls `GET /whats-next`.
- [x] The demo data uses made-up projects and names only and renders every kind of row (PR check states, non-Isengard waiting ticket with unticked steps, blocked ticket, spec without tickets, non-idea issue, uncommitted files with >6 names, unpushed commits, high/normal/low priority ideas), a warning, a quiet project, a crowded map (fewer markers than quest rows), both lesson parts, and `"N more waiting on the main page"`.
- [x] `README.md` documents `?variant=D`, `whatsNext`, and `sessionLessons` (`folder` and `command`), and `palantir.config.example.json` stays valid without them.
- [ ] Add tests in `test/whats-next-demo.test.mjs` verifying demo availability when `whatsNext` is off, zero `/whats-next` network requests in demo mode, full coverage of every demo row kind/warning/quiet box/crowded map/lessons/escaping, and `palantir.config.example.json` loading with `whatsNext` off; verify `npm test` at root and `npm run check` in `engine/` pass.

## Comments

Keep demo fixtures strictly fictional (public repo rule in `docs/agents/working-on-palantir.md`). Verify that `test/hover-label.test.mjs` and `test/activity.test.mjs` section-comment slices (`demo data`..`wiring`) remain intact in `index.html`.

Decisions:
- The demo data reuses the names of the existing demo projects (`demo-shire (fake)` and so on), so each keeps the place it has in Realms.
- The crowded map is Erebor, which has room for 5 markers, with 8 ideas.
- Ticking or unticking demo while What's next is open starts a new visit, so made-up and real quests never mix and a pending real reading is discarded.
- The tests in `test/whats-next-demo.test.mjs` are written and pass. The last criterion stays unticked because it also needs `npm test` and `npm run check`, which wait for Isengard's check.
- Demo mode was looked at in headless Firefox at 1400px and 500px wide. The 375px width, the keyboard and the open window are left to ticket 09.
