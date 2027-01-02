# 05: Add the What's next view, fetch lifecycle, lessons box and project boxes

**What to build:** Add the fourth view (`?variant=D`, "What's next") to `index.html`, including its settings gating, hiding ideas in the other views, fetch lifecycle, header, `"THE COUNCIL: LESSONS FROM EVERY REALM"` box, project box ordering, quiet project boxes, and visual look.

**Fonts and look (`index.html` `<head>` and `<style>`):**

- Load `Atkinson Hyperlegible` (regular, bold, italic) in the existing Google Fonts `<link>` alongside `Press Start 2P` and `VT323`, with `"Atkinson Hyperlegible", ui-sans-serif, system-ui, sans-serif` as fallback.
- Scope What's next styling so it follows the spec's exact visual values without altering Council, Chronicle, or Realms:
  - Page `#2b2944` with 8px dot pattern `#34325a`, always light windows `#f8f8f0`, ink `#202030`, muted text `#5e5e74`, double pixel `.win` border with `16px` padding.
  - `Press Start 2P` for titles, signs, references, and buttons: view title ~`18px`, project title `16px`, lesson box title ~`12px`, button text ~`10px`.
  - `Atkinson Hyperlegible` at `17px` and line height `1.4` for all other text, with tags in bold.
  - Grids: project boxes `repeat(auto-fill, minmax(min(100%, 440px), 1fr))` with `20px` gap (1 column on narrow screens); lesson parts `minmax(min(100%, 340px), 1fr)`; quiet boxes `minmax(min(100%, 230px), 1fr)` with a `56px` high, slightly faded map strip.
  - Buttons: white with `2px` ink border, yellow `#f8d040` on hover, visible `:focus-visible`. Nothing scrolls sideways at `375px` wide.

**Settings gating, view switching, and hiding ideas:**

- Display `config.whatsNextError` on the page alongside `allowedAddressesError` (keep `#allowed-addresses-warning` equal to `state.config.allowedAddressesError` when only that error is present, or render `whatsNextError` in its own status element, so `test/other-devices.test.mjs` stays green).
- While `config.whatsNext` is `true`, hide the ideas list in Council (`A`) and Realms (`C`) (`ideasHtml` returns `""`) and never call `loadIdeas` / `GET /ideas`. While off, keep ideas in the other views exactly as today.
- Register `D: { name: "What's next", ... }` in `VARIANTS`, but compute available view keys dynamically: `D` is included only when `state?.config?.whatsNext === true` (ticket 08 adds `demo=1` availability alongside the demo dataset). When `whatsNext` is off, `?variant=D` falls back to `"C"` (Realms, still the default), and `#prev`/`#next` and `ArrowLeft`/`ArrowRight` skip `D`.
- On initial page load with `?variant=D`, do not overwrite the URL with `setUrl()` or fall back to `"C"` before the first `/state` response arrives (so reloading `?variant=D` stays on `D` when `whatsNext` is `true`, and falls back to `"C"` without calling `GET /whats-next` when `whatsNext` is off).
- If `/state` reports that `whatsNext` was turned off while viewing `D`, switch back to `C`, call `setUrl()`, and redraw.

**Fetch lifecycle and redraw isolation:**

- Fetch `GET /whats-next` ONLY when the view opens (initial load on `?variant=D` once `/state` confirms `whatsNext === true`, or switching into `D` from another view) and when Refresh is clicked. Never use a timer, minimum age, cache, or `visibilitychange`/`focus` listener.
- Palantír's regular `/state` `poll()` / `draw()` must never touch or overwrite `#app` while on variant `D`: return early in `draw()` for variant `D` BEFORE the `if (!s.projects.length)` empty-state branch (so a developer with only plain GitHub repos or session lessons and no `.sandcastle/logs` never sees `"The stone shows nothing"` overwrite What's next). Guard any helper called from `draw()` or `poll()` with `typeof ... === "function"` (and use `document.body?.classList` optional chaining) so existing slice tests in `test/other-devices.test.mjs` and `test/activity.test.mjs` keep working without new required globals.
- While the first reading is running, show a loading state in the view. During a refresh, keep the old content visible. If a refresh fails, keep the old content with its original read time and display an error message.

**Header, lessons box, and project boxes:**

- **Header:** view title, total counts of waiting (`!`), unfinished (`~`), and ideas (`?`), timestamp when data was read, and a Refresh button. Show any top-level warnings (such as `gh` not signed in). When `waitingOnMainPage > 0`, show `"<N> more waiting on the main page"` as a button that switches to Realms (`C`); hide it at `0`.
- **Lessons box (`"THE COUNCIL: LESSONS FROM EVERY REALM"`):**
  - **Session lessons**, told by Gandalf (using `spriteSheet("gandalf")` directly so custom `roles` overrides never swap him out): hidden when `lessons.session === null`; shows the config error when `lessons.session.error` is set; shows the warning when `lessons.session.warning` is set; copy button copies `lessons.session.command`.
  - **Agent lessons**, told by Sam (using `spriteSheet("sam")` directly): copy button copies `"/lesson-review"` with the note that it runs in a chat in Palantír's own repo.
  - Each valid part shows: total count, a scroll pile with one small scroll per lesson (the most common kind in one colour, the others in another), the kinds with their counts, the age of the oldest lesson, a closed `<details>` `"Read the scrolls"` listing escaped titles, and `"No scrolls are waiting."` at zero.
  - Copy buttons use the resilient copy helper (falling back to a selectable read-only input if clipboard access is refused, so it works from another device).
- **Project boxes and ordering:**
  - Projects already in Realms keep the same place here. `assignPlaces` picks unconfigured places from the whole set of names it gets, so calling it once with What's next's longer list can move them. Assign the Realms projects first, with the same names Realms passes, then give the remaining projects the free places (reusing places when none are free). Configured `places` still win.
  - Sort active projects (those with at least one item or warning): projects with waiting items first, ordered by waiting count descending, then total items descending, then name.
  - Render each active project box with `projectTitle(p.name)` at top, place name small on the right just above its map (`placeBackground(place.id, 0)` on a `canvas.wn-map` — never class `map`, because `index.html`'s 70ms walker loop and hover/activity listeners bind to `canvas.map`), any project warnings, `>200` truncation notices, non-error notes (such as Isengard tickets not counted), and its three groups in order (`!`, `~`, `?`) ready for ticket 06's interactive markers and quest cards.
  - Render quiet projects (0 items and 0 warnings) in the quiet grid at the bottom, each with a `56px` high slightly faded strip of its map (`bannerURL(place.id)`), `projectTitle(p.name)`, place name, `place.quiet`, and any non-error note.
  - Escape all untrusted text from GitHub and files.

**Blocked by:** 03, 04

**Status:** done
**Size:** medium (~450 lines)

- [x] When `whatsNext` is off, `D` is absent from the view switcher, `?variant=D` falls back to `C` (Realms) without requesting `/whats-next`, and Council and Realms still show and fetch ideas. When `whatsNext` is on, `D` is reachable via `?variant=D` (including page reload), arrows, and left/right keys, and Council and Realms hide ideas and never request `/ideas`.
- [x] An invalid `whatsNext` setting displays `config.whatsNextError` on the page without breaking `test/other-devices.test.mjs`'s `#allowed-addresses-warning` behavior.
- [x] Opening `D` triggers one `GET /whats-next` fetch, pressing Refresh triggers one fetch, and regular `/state` redraws and tab focus/visibility changes never fetch or overwrite `D`. Loading, in-flight refresh (keeping old content), and failed refresh (keeping old content + timestamp + error message) all behave as specified.
- [x] The header shows totals for `!`, `~`, and `?`, read time, Refresh, top-level warnings, and `"N more waiting on the main page"` (switching to Realms when clicked, hidden at zero).
- [x] `"THE COUNCIL: LESSONS FROM EVERY REALM"` renders Session lessons (Gandalf) and Agent lessons (Sam) with scroll piles (most common kind vs others), kinds/counts, oldest age, closed `"Read the scrolls"`, `"No scrolls are waiting."` at zero, copy buttons with fallback, hidden session part when omitted, error when invalid, and warning when folder missing.
- [x] A project shown in Realms has the same place in What's next, with and without configured `places`, when What's next also lists projects that Realms doesn't.
- [x] Projects with waiting items sort first (waiting count desc, then total items desc), active boxes show `projectTitle`, place name, map, warnings/notes/truncation, and quiet projects (no items, no warnings) render small at the bottom with a 56px faded map strip and quiet line, all using the specified colors, fonts (`Press Start 2P` + `Atkinson Hyperlegible`), and responsive grids with no horizontal overflow at `375px`.
- [ ] Add tests in `test/whats-next-ui.test.mjs` exercising the page's gating, fetch lifecycle, header, lessons box, project ordering, quiet boxes, and HTML escaping; verify all existing `index.html` slice tests (`test/other-devices.test.mjs`, `test/activity.test.mjs`, `test/waiting-for-you.test.mjs`, `test/hover-label.test.mjs`, `test/ideas.test.mjs`), `npm test` at root, and `npm run check` in `engine/` pass.

## Comments

Watch existing `index.html` slice anchors documented in `docs/agents/lessons.md`:
- `test/other-devices.test.mjs` slices `function draw()` and `async function poll()` with fixed stub globals (`document.body` is `undefined`), and asserts `warning.textContent === state.config.allowedAddressesError`.
- `test/activity.test.mjs` slices `function draw()` and `function spriteElFor(...)` with fixed stub globals (`document.body` is `undefined`), and `test/hover-label.test.mjs` / `test/activity.test.mjs` anchor on DOM order around `<main id="app">`. Place any `#whats-next-warning` element before `<main id="app">`.
- `test/waiting-for-you.test.mjs` slices `// A feature with nothing left to do`..`// ---- ideas, from GET /ideas`.
Keep new What's next helpers in their own section of `index.html` outside those sliced blocks, and guard any call inside `draw()`/`poll()` with `typeof ... === "function"`.

The view keeps a reading for the current visit and applies only the latest request for that visit. Realms gets first use of unconfigured places, and What's next gives its additional projects the free places.

The new UI tests, all five named slice tests and the related server tests passed. A headless browser trial used the actual server with temporary Git repositories and a stand-in for `gh`. It checked a painted map, the quiet strip, keyboard switching and page width at 375px and 1280px. The final acceptance item awaits Isengard's root `npm test` and engine `npm run check`.
