# 09: Check What's next by eye, with the keyboard, and on real projects

**What to build:** Before shipping the feature, a human checks What's next in a real browser in demo mode and then on real projects, following the spec's Testing Decisions and `docs/agents/working-on-palantir.md`.

1. **Demo mode visual and keyboard check:** Start Palantír on a free port (`PORT=4399 npm start`) from a separate worktree and open `http://localhost:4399/?variant=D&demo=1`.
   - Inspect at desktop full width and at `375px` mobile width: verify the `#2b2944` dotted background, light double-bordered windows, `Press Start 2P` + `Atkinson Hyperlegible` typography, grid layouts, quiet boxes at the bottom, marker colors/bobbing/open states, crowded map overflow, reduced-motion behavior, and zero horizontal scrolling at `375px`.
   - Navigate solely with the keyboard: switch views with arrow keys, move focus through lesson controls, map markers, quest rows, copy buttons, and the expand modal; verify visible focus rings, `Escape` / backdrop / Close button closing the modal, and focus returning to the expand button.
2. **Real projects trial:** Add `"whatsNext": true` (and optional `sessionLessons`) to your local gitignored `palantir.config.json` without restarting Palantír.
   - Open `?variant=D` and compare every project's counts and items against `git status`, `git rev-list`, `gh pr list`, `gh issue list`, your lesson folders, and Palantír's Realms view (`"N more waiting on the main page"` and verifying ticket/plan PRs are not repeated).
   - Confirm ideas are hidden in Council and Realms while `whatsNext` is on.
   - Press Refresh while a quest is open and verify the quest stays open without scrolling; confirm regular polling does not reset the view.
   - If `allowedAddresses` is configured, verify What's next also loads cleanly from another device.
   - Set `"whatsNext": false` (or remove it) without restarting and verify `?variant=D` falls back to Realms, `D` leaves the switcher, and ideas reappear in Council and Realms.
3. **Record results:** Record the trial results under `## Comments` (scrubbing any real project names, paths, or private details per `docs/agents/working-on-palantir.md`). Per `docs/releasing.md`, Palantír-only changes require no Isengard npm release.

**Blocked by:** 08

**Status:** ready-for-human

- [ ] Demo mode (`?variant=D&demo=1`) looks right at full width and at `375px` with no horizontal scrolling, proper fonts and colors, quiet boxes, crowded map handling, and readable expand modal.
- [ ] Every marker, quest row, copy button, expand modal control, and view switcher works cleanly with the keyboard, with visible focus and proper focus return on modal close.
- [ ] On real projects, project selection, PR filtering, open issues, ideas priority order, uncommitted files, unpushed commits, lesson counts, and `"N more waiting on the main page"` match `git`, `gh`, and Palantír's other views.
- [ ] Toggling `whatsNext` on and off takes effect without restarting, hiding/restoring ideas in the other views and falling back cleanly from `?variant=D` when off.
- [ ] Trial results are recorded under `## Comments` with no private details, and the Palantír-only row of `docs/releasing.md` is confirmed (no release needed).
